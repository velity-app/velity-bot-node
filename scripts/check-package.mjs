import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "bot-package-"));
try {
  const [pack] = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", dir],
      { encoding: "utf8" },
    ),
  );
  const allowed = [
    "LICENSE",
    "README.md",
    "dist/index.d.ts",
    "dist/index.js",
    "package.json",
  ];
  assert.deepEqual(pack.files.map((f) => f.path).sort(), allowed.sort());
  for (const file of [...allowed, "package-lock.json"]) {
    const str = readFileSync(file, "utf8");
    assert.doesNotMatch(
      str,
      /npm\.pkg\.github\.com|_authToken|BEGIN [A-Z ]*PRIVATE KEY|\/Users\/|file:\.\.\//i,
    );
  }
  execFileSync(
    "npm",
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefix",
      dir,
      join(dir, pack.filename),
    ],
    { cwd: dir },
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "import { Client } from 'velity'; if(typeof Client !== 'function') process.exit(1)",
    ],
    { cwd: dir },
  );
  const consumer = join(dir, "consumer.mts");
  writeFileSync(
    consumer,
    `
    import { Client } from "velity";
    const bot = new Client("fixture");
    bot.on("command", ctx => ctx.send(ctx.name + ctx.args));
    bot.on("message", ctx => ctx.send(ctx.text, {media: []}));
    bot.on("groupAdded", ctx => ctx.send(ctx.chatId));
    bot.on("chatStarted", ctx => ctx.send(ctx.chatId));
    bot.on("commentMention", async ctx => {
      const {commentId} = await ctx.send(ctx.post.text);
      // @ts-expect-error comments cannot include attachments
      await ctx.send(commentId, {media: []});
    });
    // @ts-expect-error unsupported events are not silently ignored
    bot.on("other", () => {});
    // @ts-expect-error commands have no comment thread
    bot.on("command", ctx => ctx.send(ctx.post.text));
    // @ts-expect-error proactive sends must carry an idempotency key
    bot.sendMessage("chat", "hi");
  `,
  );
  execFileSync(
    process.execPath,
    [
      join(process.cwd(), "node_modules/typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--types",
      "node",
      "--typeRoots",
      join(process.cwd(), "node_modules/@types"),
      consumer,
    ],
    { cwd: dir, stdio: "inherit" },
  );
  if (process.argv[2]) {
    copyFileSync(join(dir, pack.filename), process.argv[2]);
  }
  console.log("Verified tarball, clean offline import and TypeScript consumer");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
