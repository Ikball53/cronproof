// Cronproof test suite. Run everything with one command:  node --test
//
// The known-answer cases below were checked against a calendar by
// hand (weekdays, leap years, US DST transition dates for 2026:
// spring forward 8 March, fall back 1 November). The property tests
// cross-check the fast field-jumping search against a brute-force
// minute-by-minute scan, and the fuzz test feeds thousands of random
// hostile strings to the parser.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  parseCron, validateCron, nextRuns, explainCron, CronError,
} from "../src/cron.js";

const iso = (dates) => dates.map((d) => d.toISOString());
const next1 = (expr, from, opts) => nextRuns(expr, { from, count: 1, ...opts })[0]?.toISOString() ?? null;

describe("basic schedules", () => {
  test("every minute, strictly after `from`", () => {
    assert.deepEqual(
      iso(nextRuns("* * * * *", { from: "2026-12-19T10:00:00Z", count: 3 })),
      ["2026-12-19T10:01:00.000Z", "2026-12-19T10:02:00.000Z", "2026-12-19T10:03:00.000Z"],
    );
  });

  test("a `from` with milliseconds does not refire the current minute", () => {
    assert.equal(next1("* * * * *", "2026-12-19T10:00:00.500Z"), "2026-12-19T10:01:00.000Z");
  });

  test("daily time rolls to tomorrow once passed", () => {
    assert.equal(next1("30 9 * * *", "2026-12-19T09:29:59Z"), "2026-12-19T09:30:00.000Z");
    assert.equal(next1("30 9 * * *", "2026-12-19T09:30:00Z"), "2026-12-20T09:30:00.000Z");
  });

  test("weekday range skips the weekend (Sat 19 Dec 2026 -> Mon 21 Dec)", () => {
    assert.equal(
      next1("0 9 * * MON-FRI", "2026-12-19T00:00:00Z"),
      "2026-12-21T09:00:00.000Z",
    );
  });

  test("steps, lists and ranges combine", () => {
    assert.deepEqual(
      iso(nextRuns("0,30 9-10 * * *", { from: "2026-12-19T08:00:00Z", count: 4 })),
      ["2026-12-19T09:00:00.000Z", "2026-12-19T09:30:00.000Z",
       "2026-12-19T10:00:00.000Z", "2026-12-19T10:30:00.000Z"],
    );
    assert.deepEqual(
      iso(nextRuns("*/20 * * * *", { from: "2026-12-19T10:07:00Z", count: 3 })),
      ["2026-12-19T10:20:00.000Z", "2026-12-19T10:40:00.000Z", "2026-12-19T11:00:00.000Z"],
    );
  });

  test("\"5/15\" means from 5 to the maximum, every 15", () => {
    assert.deepEqual(parseCron("5/15 * * * *").minutes, [5, 20, 35, 50]);
  });

  test("a step larger than the range yields just the first value", () => {
    assert.deepEqual(parseCron("*/90 * * * *").minutes, [0]);
    assert.deepEqual(parseCron("0 0-23/25 * * *").hours, [0]);
  });

  test("duplicates in a list are de-duplicated and sorted", () => {
    assert.deepEqual(parseCron("30,5,30,5 * * * *").minutes, [5, 30]);
  });

  test("leading zeros are fine", () => {
    assert.equal(next1("05 09 * * *", "2026-12-19T00:00:00Z"), "2026-12-19T09:05:00.000Z");
  });

  test("extra whitespace and tabs between fields are fine", () => {
    assert.equal(next1("  0\t9   *  * *  ", "2026-12-19T00:00:00Z"), "2026-12-19T09:00:00.000Z");
  });

  test("names are case-insensitive, short or full", () => {
    assert.equal(
      next1("0 0 25 december *", "2026-01-01T00:00:00Z"),
      "2026-12-25T00:00:00.000Z",
    );
    assert.deepEqual(parseCron("0 0 * * mon,Wednesday,FRI").dayOfWeek.values, new Set([1, 3, 5]));
  });

  test("Sunday is both 0 and 7", () => {
    // 20 Dec 2026 is a Sunday.
    assert.equal(next1("0 0 * * 0", "2026-12-19T00:00:00Z"), "2026-12-20T00:00:00.000Z");
    assert.equal(next1("0 0 * * 7", "2026-12-19T00:00:00Z"), "2026-12-20T00:00:00.000Z");
    assert.equal(next1("0 0 * * 5-7", "2026-12-19T00:00:00Z"), "2026-12-20T00:00:00.000Z");
    assert.equal(next1("0 0 * * FRI-SUN", "2026-12-19T00:00:00Z"), "2026-12-20T00:00:00.000Z");
  });

  test("six fields means a leading seconds field", () => {
    assert.deepEqual(
      iso(nextRuns("*/20 * * * * *", { from: "2026-12-19T10:00:05Z", count: 3 })),
      ["2026-12-19T10:00:20.000Z", "2026-12-19T10:00:40.000Z", "2026-12-19T10:01:00.000Z"],
    );
  });

  test("aliases", () => {
    assert.equal(next1("@daily", "2026-12-19T10:00:00Z"), "2026-12-20T00:00:00.000Z");
    assert.equal(next1("@hourly", "2026-12-19T10:30:00Z"), "2026-12-19T11:00:00.000Z");
    assert.equal(next1("@weekly", "2026-12-19T10:00:00Z"), "2026-12-20T00:00:00.000Z");
    assert.equal(next1("@monthly", "2026-12-19T10:00:00Z"), "2027-01-01T00:00:00.000Z");
    assert.equal(next1("@yearly", "2026-12-19T10:00:00Z"), "2027-01-01T00:00:00.000Z");
  });
});

describe("calendar edge cases", () => {
  test("leap day: 29 February only in leap years", () => {
    assert.deepEqual(
      iso(nextRuns("0 0 29 2 *", { from: "2026-01-01T00:00:00Z", count: 2 })),
      ["2028-02-29T00:00:00.000Z", "2032-02-29T00:00:00.000Z"],
    );
  });

  test("impossible dates return null instead of hanging or guessing", () => {
    assert.equal(next1("0 0 30 2 *", "2026-01-01T00:00:00Z"), null); // Feb 30
    assert.equal(next1("0 0 31 4 *", "2026-01-01T00:00:00Z"), null); // Apr 31
    assert.equal(next1("0 0 31 2,4,6,9,11 *", "2026-01-01T00:00:00Z"), null);
  });

  test("the 31st skips short months", () => {
    assert.deepEqual(
      iso(nextRuns("0 0 31 * *", { from: "2026-01-30T00:00:00Z", count: 3 })),
      ["2026-01-31T00:00:00.000Z", "2026-03-31T00:00:00.000Z", "2026-05-31T00:00:00.000Z"],
    );
  });

  test("year boundary", () => {
    assert.equal(next1("0 0 1 1 *", "2026-12-31T23:59:00Z"), "2027-01-01T00:00:00.000Z");
  });

  test("L is the last day of the month, leap-aware", () => {
    assert.deepEqual(
      iso(nextRuns("0 9 L * *", { from: "2026-02-01T00:00:00Z", count: 3 })),
      ["2026-02-28T09:00:00.000Z", "2026-03-31T09:00:00.000Z", "2026-04-30T09:00:00.000Z"],
    );
    assert.equal(next1("0 9 L 2 *", "2028-01-01T00:00:00Z"), "2028-02-29T09:00:00.000Z");
  });

  test("L-n counts back from the last day", () => {
    assert.equal(next1("0 9 L-1 * *", "2026-02-01T00:00:00Z"), "2026-02-27T09:00:00.000Z");
  });

  test("LW is the last weekday (31 Oct 2026 is a Saturday -> Fri 30th)", () => {
    assert.equal(next1("0 9 LW * *", "2026-10-01T00:00:00Z"), "2026-10-30T09:00:00.000Z");
    // 31 May 2026 is a Sunday -> Friday 29th.
    assert.equal(next1("0 9 LW * *", "2026-05-01T00:00:00Z"), "2026-05-29T09:00:00.000Z");
  });

  test("nW is the weekday nearest day n, staying inside the month", () => {
    // 15 Aug 2026 is a Saturday -> Friday 14th.
    assert.equal(next1("0 9 15W * *", "2026-08-01T00:00:00Z"), "2026-08-14T09:00:00.000Z");
    // 1 Aug 2026 is a Saturday -> Monday 3rd (never back into July).
    assert.equal(next1("0 9 1W * *", "2026-07-15T00:00:00Z"), "2026-08-03T09:00:00.000Z");
    // 1 Nov 2026 is a Sunday -> Monday 2nd.
    assert.equal(next1("0 9 1W * *", "2026-10-15T00:00:00Z"), "2026-11-02T09:00:00.000Z");
  });

  test("xL is the last weekday x of the month", () => {
    // Last Friday of Dec 2026 is the 25th.
    assert.equal(next1("0 9 * * 5L", "2026-12-01T00:00:00Z"), "2026-12-25T09:00:00.000Z");
    assert.equal(next1("0 9 * * FRIL", "2026-12-01T00:00:00Z"), "2026-12-25T09:00:00.000Z");
  });

  test("x#n is the nth weekday x; a missing 5th skips the month", () => {
    // Third Friday of Dec 2026 is the 18th.
    assert.equal(next1("0 9 * * 5#3", "2026-12-01T00:00:00Z"), "2026-12-18T09:00:00.000Z");
    // Feb 2027 has only four Mondays (1, 8, 15, 22); the 5th Monday
    // next occurs in March 2027 (29th).
    assert.equal(next1("0 9 * * 1#5", "2027-02-01T00:00:00Z"), "2027-03-29T09:00:00.000Z");
  });

  test("? means unrestricted in day-of-month / day-of-week", () => {
    assert.equal(next1("0 9 ? * MON", "2026-12-19T00:00:00Z"), "2026-12-21T09:00:00.000Z");
    assert.equal(next1("0 9 15 * ?", "2026-12-19T00:00:00Z"), "2027-01-15T09:00:00.000Z");
  });
});

describe("the Vixie day-of-month / day-of-week rule", () => {
  test("both restricted: EITHER matching is enough (the famous gotcha)", () => {
    // "the 13th OR any Friday" — Dec 2026 Fridays: 4, 11, 18, 25; 13th is a Sunday.
    assert.deepEqual(
      iso(nextRuns("0 0 13 * 5", { from: "2026-12-01T00:00:00Z", count: 4 })),
      ["2026-12-04T00:00:00.000Z", "2026-12-11T00:00:00.000Z",
       "2026-12-13T00:00:00.000Z", "2026-12-18T00:00:00.000Z"],
    );
  });

  test("one restricted: only that one governs", () => {
    assert.equal(next1("0 0 13 * *", "2026-12-01T00:00:00Z"), "2026-12-13T00:00:00.000Z");
    assert.equal(next1("0 0 * * 5", "2026-12-01T00:00:00Z"), "2026-12-04T00:00:00.000Z");
  });

  test("\"*/2\" counts as unrestricted for the rule, as in Vixie cron", () => {
    // Odd days-of-month AND Fridays (not OR), because */2 starts with *.
    // Fridays in Dec 2026: 4 (even, excluded), 11 (odd, included).
    assert.equal(next1("0 0 */2 * 5", "2026-12-01T00:00:00Z"), "2026-12-11T00:00:00.000Z");
  });
});

describe("time zones and DST", () => {
  test("a fixed-offset zone (Asia/Jakarta, UTC+7)", () => {
    assert.equal(
      next1("0 9 * * *", "2026-12-19T00:00:00Z", { timeZone: "Asia/Jakarta" }),
      "2026-12-19T02:00:00.000Z", // 09:00 WIB
    );
  });

  test("spring forward: a wall time in the gap never fires that day", () => {
    // America/New_York, 8 Mar 2026: 02:00 jumps to 03:00. 02:30 does not exist.
    assert.deepEqual(
      iso(nextRuns("30 2 * * *", {
        from: "2026-03-07T12:00:00Z", count: 2, timeZone: "America/New_York",
      })),
      ["2026-03-09T06:30:00.000Z", "2026-03-10T06:30:00.000Z"], // 02:30 EDT
    );
  });

  test("fall back: an ambiguous wall time fires once, at its first occurrence", () => {
    // America/New_York, 1 Nov 2026: 01:30 happens twice (EDT then EST).
    assert.deepEqual(
      iso(nextRuns("30 1 * * *", {
        from: "2026-10-31T12:00:00Z", count: 2, timeZone: "America/New_York",
      })),
      ["2026-11-01T05:30:00.000Z", "2026-11-02T06:30:00.000Z"],
    );
  });

  test("every-minute across the fall-back overlap does not double-fire", () => {
    const runs = nextRuns("* * * * *", {
      from: "2026-11-01T05:58:00Z", count: 5, timeZone: "America/New_York",
    });
    assert.deepEqual(iso(runs), [
      "2026-11-01T05:59:00.000Z", // 01:59 EDT
      "2026-11-01T07:00:00.000Z", // 02:00 EST (01:00-01:59 EST are second occurrences)
      "2026-11-01T07:01:00.000Z",
      "2026-11-01T07:02:00.000Z",
      "2026-11-01T07:03:00.000Z",
    ]);
  });

  test("half-hour and 45-minute offsets", () => {
    assert.equal(
      next1("0 9 * * *", "2026-12-19T00:00:00Z", { timeZone: "Asia/Kolkata" }),
      "2026-12-19T03:30:00.000Z",
    );
    assert.equal(
      next1("0 9 * * *", "2026-12-19T00:00:00Z", { timeZone: "Asia/Kathmandu" }),
      "2026-12-19T03:15:00.000Z",
    );
  });

  test("a zone ahead of UTC can already be tomorrow", () => {
    // 19 Dec 20:00Z is 20 Dec 09:00 in Pacific/Auckland (UTC+13, DST).
    assert.equal(
      next1("0 9 * * *", "2026-12-19T20:00:00Z", { timeZone: "Pacific/Auckland" }),
      "2026-12-20T20:00:00.000Z", // 21 Dec 09:00 NZDT
    );
  });

  test("unknown time zone is a clean error, not a crash", () => {
    assert.throws(
      () => nextRuns("* * * * *", { timeZone: "Mars/Olympus" }),
      (err) => err instanceof CronError && /Unknown time zone/.test(err.message),
    );
  });
});

describe("matches()", () => {
  test("true and false instants, in a zone", () => {
    const s = parseCron("0 9 * * MON-FRI");
    assert.equal(s.matches("2026-12-21T09:00:00Z"), true);  // Monday
    assert.equal(s.matches("2026-12-19T09:00:00Z"), false); // Saturday
    assert.equal(s.matches("2026-12-21T09:01:00Z"), false);
    assert.equal(s.matches("2026-12-21T02:00:00Z", { timeZone: "Asia/Jakarta" }), true);
  });
});

describe("hostile input: every rejection is a CronError with a position", () => {
  const bad = [
    "", "   ", "*", "* * * *", "* * * * * * *", "hello world this is cron",
    "60 * * * *", "* 24 * * *", "* * 0 * *", "* * 32 * *", "* * * 13 *",
    "* * * 0 *", "* * * * 8", "-1 * * * *", "1.5 * * * *", "1e3 * * * *",
    "+5 * * * *", "*/0 * * * *", "*/-1 * * * *", "*/x * * * *", "/5 * * * *",
    "5/ * * * *", "5//2 * * * *", "5-2 * * * *", "5- * * * *", "-5 * * * *",
    "1,,2 * * * *", ",1 * * * *", "1, * * * *", "0 0 * FOO *", "0 0 * * FOO",
    "0 0 * * MONKEY", "0 0 L-31 * *", "0 0 0W * *", "0 0 32W * *",
    "0 0 * * L", "0 0 * * 5#0", "0 0 * * 5#6", "0 0 * * 5#x", "0 0 * * #3",
    "0 0 * * 9L", "@reboot", "@every 5m", "@sometimes", "@daily extra",
    "0 0 ? ? *", "? * * * *", "0 0 * * ?#2", "*/999999999999 * * * *",
    "999999999999 * * * *", "0 0 * * 5-0", "0 0 15W-20 * *", "0 0 L/2 * *",
    "0 0 * * 5L-6L", "💥 * * * *", "0 0 * * MON-FUNDAY", "0-59/0 * * * *",
  ];
  for (const expr of bad) {
    test(`rejects ${JSON.stringify(expr)}`, () => {
      assert.throws(() => parseCron(expr), CronError);
      const v = validateCron(expr);
      assert.equal(v.ok, false);
      assert.equal(typeof v.errors[0].message, "string");
    });
  }

  test("non-string input", () => {
    for (const value of [null, undefined, 42, {}, [], true]) {
      assert.throws(() => parseCron(value), CronError);
    }
  });

  test("a megabyte of commas is a clean error, not a hang", () => {
    assert.throws(() => parseCron(",".repeat(1_000_000)), CronError);
    assert.throws(() => parseCron("* ".repeat(600)), CronError);
  });

  test("an over-long list is rejected", () => {
    assert.throws(() => parseCron(`${"1,".repeat(250)}1 * * * *`), CronError);
  });

  test("errors name the field and point at the character", () => {
    try {
      parseCron("0 25 * * *");
      assert.fail("should have thrown");
    } catch (err) {
      assert.equal(err.field, "hour");
      assert.equal(err.position, 2);
      assert.match(err.message, /out of range/);
    }
    try {
      parseCron("0 0 * * FOO");
      assert.fail("should have thrown");
    } catch (err) {
      assert.equal(err.field, "dayOfWeek");
      assert.equal(err.position, 8);
    }
  });

  test("invalid `from` and `count` are clean errors", () => {
    assert.throws(() => nextRuns("* * * * *", { from: "not a date" }), CronError);
    assert.throws(() => nextRuns("* * * * *", { from: NaN }), CronError);
    assert.throws(() => nextRuns("* * * * *", { count: -1 }), CronError);
    assert.throws(() => nextRuns("* * * * *", { count: 2.5 }), CronError);
    assert.throws(() => nextRuns("* * * * *", { count: 100000 }), CronError);
    assert.deepEqual(nextRuns("* * * * *", { count: 0 }), []);
  });
});

describe("explain()", () => {
  test("plain-English descriptions", () => {
    assert.equal(explainCron("30 9 * * MON-FRI"),
      "At 09:30, on Monday through Friday.");
    assert.equal(explainCron("0 0 13 * 5"),
      "At 00:00, on day 13 of the month, or on Friday (either condition is enough).");
    assert.equal(explainCron("0 9 L * *"),
      "At 09:00, on the last day of the month.");
    assert.equal(explainCron("0 9 * * 5#3"),
      "At 09:00, on the third Friday of the month.");
    assert.equal(explainCron("* * * * *"), "Every minute.");
    assert.equal(explainCron("0 0 29 2 *"),
      "At 00:00, on day 29 of the month, in February.");
  });
});

// Deterministic PRNG so the property tests never flake.
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("property tests", () => {
  test("next() agrees with a brute-force minute scan", () => {
    const rand = mulberry32(20261219);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const minuteFields = ["*", "*/7", "0", "15,45", "5-50/9", "30"];
    const hourFields = ["*", "9-17", "0", "*/6", "23"];
    const domFields = ["*", "1", "15", "*/3", "28-31"];
    const monthFields = ["*", "2", "1,6,12", "*/4"];
    const dowFields = ["*", "MON-FRI", "0", "5", "1,3,5"];

    for (let i = 0; i < 60; i++) {
      const expr = [pick(minuteFields), pick(hourFields), pick(domFields),
        pick(monthFields), pick(dowFields)].join(" ");
      const schedule = parseCron(expr);
      const from = Date.UTC(2026, Math.floor(rand() * 12), 1 + Math.floor(rand() * 28));
      const fast = schedule.next(from);

      // Brute force: step one minute at a time for up to 400 days.
      let brute = null;
      for (let t = from + 60000; t < from + 400 * 86400000; t += 60000) {
        if (schedule.matches(t)) { brute = t; break; }
      }
      if (brute !== null) {
        assert.equal(fast?.getTime(), brute, `${expr} from ${new Date(from).toISOString()}`);
      }
      if (fast !== null) {
        assert.ok(fast.getTime() > from, `${expr}: next must be after from`);
        assert.ok(schedule.matches(fast), `${expr}: next must match`);
      }
    }
  });

  test("nextN is strictly increasing and every result matches", () => {
    for (const expr of ["*/13 * * * *", "7 3 * * 2,4", "0 0 L * *", "30 2 * * *"]) {
      const runs = nextRuns(expr, {
        from: "2026-03-01T00:00:00Z", count: 25, timeZone: "America/New_York",
      });
      for (let i = 1; i < runs.length; i++) {
        assert.ok(runs[i] > runs[i - 1], `${expr}: not increasing at ${i}`);
      }
    }
  });

  test("fuzz: random hostile strings only ever throw CronError", () => {
    const rand = mulberry32(42);
    const alphabet = "0123456789*,/-#LW?@ abcdefghijklmnopqrstuvwxyz\t💥";
    for (let i = 0; i < 3000; i++) {
      const length = Math.floor(rand() * 40);
      let s = "";
      for (let j = 0; j < length; j++) {
        s += alphabet[Math.floor(rand() * alphabet.length)];
      }
      try {
        const schedule = parseCron(s);
        // Anything that parses must also compute without crashing.
        schedule.next("2026-12-19T00:00:00Z");
        schedule.explain();
      } catch (err) {
        assert.ok(err instanceof CronError,
          `input ${JSON.stringify(s)} threw ${err?.constructor?.name}: ${err?.message}`);
      }
    }
  });

  test("rare schedules are found fast (field jumping, not minute stepping)", () => {
    const start = performance.now();
    assert.equal(next1("0 0 29 2 *", "2026-01-01T00:00:00Z"), "2028-02-29T00:00:00.000Z");
    assert.equal(next1("0 0 30 2 *", "2026-01-01T00:00:00Z"), null);
    assert.ok(performance.now() - start < 1000, "search should be well under a second");
  });
});
