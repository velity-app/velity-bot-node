import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repo = "velity-app/velity-bot-node";
const registry = "https://registry.npmjs.org/";

export function verifyConditions(_, { env }) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REPOSITORY !== repo ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_WORKFLOW_REF !==
      repo + "/.github/workflows/release.yml@refs/heads/main" ||
    !env.GITHUB_TOKEN ||
    !env.ACTIONS_ID_TOKEN_REQUEST_URL ||
    !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ||
    env.NODE_AUTH_TOKEN ||
    env.NPM_TOKEN
  )
    throw new Error("Publishing requires the protected main workflow and OIDC");
}

export function prepare(_, { cwd, nextRelease }) {
  const file = join(cwd, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  if (
    pkg.name !== "velity-bot-node" ||
    pkg.version !== "0.0.0-development" ||
    pkg.repository.url !== "git+https://github.com/" + repo + ".git" ||
    pkg.publishConfig.access !== "public" ||
    pkg.publishConfig.registry !== registry ||
    !/^\d+\.\d+\.\d+$/.test(nextRelease.version)
  )
    throw new Error("Unexpected release manifest");
  // This runs in an ephemeral checkout. The tag points at the unmodified source.
  pkg.version = nextRelease.version;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
  execFileSync(
    process.execPath,
    ["scripts/check-package.mjs", "verified.tgz"],
    {
      cwd,
      stdio: "inherit",
    },
  );
}

export function publish(_, context) {
  verifyConditions(_, context);
  const { cwd, nextRelease, env } = context;
  if (nextRelease.gitHead !== env.GITHUB_SHA)
    throw new Error("Unexpected revision");
  const { GITHUB_TOKEN, ...publishEnv } = env;
  const expected =
    "sha512-" +
    createHash("sha512")
      .update(readFileSync(join(cwd, "verified.tgz")))
      .digest("base64");
  execFileSync(
    "npm",
    [
      "publish",
      "./verified.tgz",
      "--ignore-scripts",
      "--access=public",
      "--provenance",
      "--tag=latest",
      "--registry=" + registry,
    ],
    { cwd, env: publishEnv, stdio: "inherit" },
  );
  return verifyRegistry(nextRelease.version, expected);
}

// npm may acknowledge the upload minutes before it exposes the version.
// Retry only the public read. Never issue a second publish for the same tag.
export async function verifyRegistry(
  version,
  expected,
  { request = fetch, pause = sleep, now = Date.now } = {},
) {
  const deadline = now() + 8 * 60_000;
  let attempts = 0;
  while (now() < deadline) {
    let response;
    try {
      response = await request(registry + "velity-bot-node/" + version, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      if (!(err instanceof TypeError) && err.name !== "TimeoutError") throw err;
    }
    if (response?.ok) {
      const pkg = await response.json();
      if (
        pkg.name !== "velity-bot-node" ||
        pkg.version !== version ||
        pkg.dist?.integrity !== expected
      )
        throw new Error("Registry integrity mismatch");
      return {
        name: "npm",
        url: "https://www.npmjs.com/package/velity-bot-node/v/" + version,
      };
    }
    if (response) {
      await response.body?.cancel();
      if (![404, 408, 429].includes(response.status) && response.status < 500)
        throw new Error("Registry rejected verification: " + response.status);
    }
    if (attempts++ % 6 === 0)
      console.log("Waiting for npm registry visibility", version);
    await pause(Math.min(10000, Math.max(0, deadline - now())));
  }
  throw new Error(
    "Published version not visible after eight minutes. Check npm before retrying.",
  );
}
