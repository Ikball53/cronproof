// CLI tests: spawn the real command line and check stdout, stderr
// and exit codes, including for hostile arguments.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

describe("cli", () => {
  test("prints upcoming runs", () => {
    const out = execFileSync(process.execPath,
      [CLI, "0 9 * * *", "--from", "2026-12-19T00:00:00Z", "--count", "2"],
      { encoding: "utf8" });
    assert.match(out, /2026-12-19T09:00:00\.000Z/);
    assert.match(out, /2026-12-20T09:00:00\.000Z/);
  });

  test("--explain and --tz", () => {
    const { stdout, status } = run(
      ["30 9 * * MON-FRI", "--explain", "--tz", "Asia/Jakarta",
       "--from", "2026-12-19T00:00:00Z", "--count", "1"]);
    assert.equal(status, 0);
    assert.match(stdout, /At 09:30, on Monday through Friday\./);
    assert.match(stdout, /2026-12-21T02:30:00\.000Z/);
  });

  test("--json is parseable", () => {
    const { stdout, status } = run(["@daily", "--json", "--from", "2026-12-19T10:00:00Z"]);
    assert.equal(status, 0);
    const data = JSON.parse(stdout);
    assert.equal(data.ok, true);
    assert.equal(data.next[0], "2026-12-20T00:00:00.000Z");
  });

  test("--validate accepts and rejects", () => {
    assert.equal(run(["0 9 * * *", "--validate"]).status, 0);
    const bad = run(["0 25 * * *", "--validate"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /out of range/);
    assert.match(bad.stderr, /\^/); // caret under the bad field
    assert.doesNotMatch(bad.stderr, /at .*\.js:/); // no stack trace
  });

  test("an impossible schedule says so and still exits 0", () => {
    const { stdout, status } = run(["0 0 30 2 *"]);
    assert.equal(status, 0);
    assert.match(stdout, /never fires/);
  });

  test("usage errors exit 2", () => {
    assert.equal(run([]).status, 2);
    assert.equal(run(["* * * * *", "--bogus"]).status, 2);
    assert.equal(run(["* * * * *", "--count"]).status, 2);
    assert.equal(run(["* * * * *", "--count", "-3"]).status, 2);
    assert.equal(run(["* * * * *", "* * * * *"]).status, 2);
  });

  test("a bad time zone exits 1 with a clear message", () => {
    const { stderr, status } = run(["* * * * *", "--tz", "Nowhere/Special"]);
    assert.equal(status, 1);
    assert.match(stderr, /Unknown time zone/);
  });

  test("--help exits 0", () => {
    const { stdout, status } = run(["--help"]);
    assert.equal(status, 0);
    assert.match(stdout, /Usage:/);
  });
});
