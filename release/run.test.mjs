import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getLogger, resolveConfig } from "@semantic-release/core";
import { prepare, publish, verifyConditions, verifyRegistry } from "./npm.mjs";

test("only the OIDC main workflow may publish the checked revision", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: "velity-app/velity-bot-node",
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF:
      "velity-app/velity-bot-node/.github/workflows/release.yml@refs/heads/main",
    GITHUB_TOKEN: "fixture",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.invalid",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
    GITHUB_SHA: "expected",
  };
  verifyConditions({}, { env });
  verifyConditions(
    {},
    { env: { ...env, GITHUB_EVENT_NAME: "workflow_dispatch" } },
  );
  for (const override of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REF: "refs/heads/other" },
    { NODE_AUTH_TOKEN: "fixture" },
  ]) {
    assert.throws(
      () => verifyConditions({}, { env: { ...env, ...override } }),
      /OIDC/,
    );
  }
  for (const key of Object.keys(env).filter((k) => k !== "GITHUB_SHA")) {
    assert.throws(
      () => verifyConditions({}, { env: { ...env, [key]: "" } }),
      /OIDC/,
    );
  }
  assert.throws(
    () => verifyConditions({}, { env: { ...env, NPM_TOKEN: "fixture" } }),
    /OIDC/,
  );
  assert.throws(
    () => publish({}, { env, nextRelease: { gitHead: "stale" } }),
    /revision/,
  );
});

test("real semantic-release configuration analyzes commits and generates notes", async () => {
  const { stdout, stderr, env } = process;
  const context = {
    cwd: process.cwd(),
    stdout,
    stderr,
    env,
    logger: getLogger({ stdout, stderr }),
  };
  const { options, plugins } = await resolveConfig(
    context,
    {},
    { buildPlugins: true },
  );
  assert.deepEqual(options.branches, ["main"]);
  for (const [message, expected] of [
    ["docs: clarify", null],
    ["fix: retry", "patch"],
    ["feat: upload", "minor"],
    ["feat!: breaking", "major"],
  ]) {
    const type = await plugins.analyzeCommits({
      ...context,
      options,
      commits: [{ message, hash: "deadbeef" }],
    });
    assert.equal(type ?? null, expected);
  }
  const notes = await plugins.generateNotes({
    ...context,
    options,
    commits: [{ message: "fix: retry", hash: "deadbeef" }],
    lastRelease: {},
    nextRelease: { version: "1.0.0", gitTag: "v1.0.0" },
  });
  assert.match(notes, /retry/);
});

test("prepare validates and packs the final version in an isolated directory", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdk-release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of [
    "package.json",
    "package-lock.json",
    "README.md",
    "LICENSE",
    "dist",
    "scripts",
  ]) {
    cpSync(path, join(cwd, path), { recursive: true });
  }
  symlinkSync(
    join(process.cwd(), "node_modules"),
    join(cwd, "node_modules"),
    "dir",
  );
  const nextRelease = { version: "1.2.3" };
  prepare({}, { cwd, nextRelease });
  const metadata = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"],
      { cwd, encoding: "utf8" },
    ),
  );
  assert.deepEqual(
    readFileSync(join(cwd, "verified.tgz")).subarray(0, 2),
    Buffer.from([31, 139]),
  );
  assert.equal(metadata[0].id, "velity-bot-node@1.2.3");
  const file = join(cwd, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(
    file,
    JSON.stringify({ ...pkg, version: "0.0.0-development", name: "other" }),
  );
  assert.throws(() => prepare({}, { cwd, nextRelease }), /manifest/);
});

test("registry checks tolerate delayed publication without resubmitting", async () => {
  let elapsed = 0;
  const options = {
    now: () => elapsed,
    pause: async (ms) => {
      elapsed += ms;
    },
    request: async (url, opts) => {
      assert.equal(url, "https://registry.npmjs.org/velity-bot-node/1.0.0");
      assert.equal(opts.redirect, "error");
      if (!elapsed) throw new TypeError("offline");
      if (elapsed < 30000) return new Response(null, { status: 503 });
      if (elapsed < 90000) return new Response(null, { status: 404 });
      return Response.json({
        name: "velity-bot-node",
        version: "1.0.0",
        dist: { integrity: "sha512-expected" },
      });
    },
  };
  const result = await verifyRegistry("1.0.0", "sha512-expected", options);
  assert.equal(result.name, "npm");
  assert.equal(elapsed, 90000);
  await assert.rejects(
    verifyRegistry("1.0.0", "different", options),
    /integrity mismatch/,
  );
  assert.equal(elapsed, 90000);
  await assert.rejects(
    verifyRegistry("1.0.0", "sha512-expected", {
      ...options,
      request: async () => new Response(null, { status: 403 }),
    }),
    /403/,
  );
  await assert.rejects(
    verifyRegistry("1.0.0", "sha512-expected", {
      ...options,
      request: async () => new Response(null, { status: 404 }),
    }),
    /eight minutes/,
  );
  assert.equal(elapsed, 570000);
});
