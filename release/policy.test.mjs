import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { analyzeCommits } from "@semantic-release/commit-analyzer";
const config = JSON.parse(
  readFileSync(new URL("../.releaserc.json", import.meta.url), "utf8"),
);
test("squash commit release policy", async () => {
  for (const [message, expected] of [
    ["docs: clarify setup", null],
    ["test: exercise a retry", null],
    ["fix: retry connection", "patch"],
    ["feat: new handler", "minor"],
    ["feat!: replace handler", "major"],
    ["feat: replace handler\n\nBREAKING CHANGE: new signature", "major"],
  ]) {
    const version = await analyzeCommits(config.plugins[0][1], {
      commits: [{ message }],
      logger: { log() {} },
    });
    assert.equal(version, expected, message);
  }
});
