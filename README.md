# Cronproof

**Discipline: Precision** — Code Olympics Winter Championship 2026.

A cron expression parser and next-run calculator built for hostile input.
Cron looks trivial and is not: leap years, month lengths, the
day-of-month/day-of-week rule, and DST gaps and overlaps are where
schedulers silently do the wrong thing. Cronproof's job is to be right
about all of them, and to say exactly where an expression is wrong when
it is wrong.

**Live demo:** https://ikball53.github.io/cronproof/

## Run it

Requires Node.js 18 or newer. There are no dependencies to install.

```sh
# The whole test suite, one command:
node --test

# Command line:
node src/cli.js "*/15 9-17 * * MON-FRI" --tz Asia/Jakarta --count 5
node src/cli.js "0 9 L * *" --explain
node src/cli.js "30 2 * * *" --tz America/New_York --count 3
node src/cli.js "0 25 * * *"          # error, with a caret under the bad field
```

The browser demo is `index.html`; it imports the same `src/cron.js`
module the tests cover, so there is no second implementation to drift.

## Use it as a library

```js
import { parseCron, nextRuns, explainCron, validateCron } from "./src/cron.js";

nextRuns("0 9 * * MON-FRI", { from: new Date(), count: 5, timeZone: "Asia/Jakarta" });
explainCron("0 0 13 * 5");
// "At 00:00, on day 13 of the month, or on Friday (either condition is enough)."
validateCron("61 * * * *");
// { ok: false, errors: [{ message: "minute value 61 is out of range (0-59)",
//                          field: "minute", position: 0 }] }
parseCron("0 9 * * 5#3").next(new Date()); // third Friday of the month, 09:00 UTC
```

## Syntax supported

Five fields (`minute hour day-of-month month day-of-week`), or six with a
leading seconds field. In each field: `*`, lists (`1,15`), ranges
(`9-17`), steps (`*/15`, `9-17/2`, `5/15` meaning 5-to-max every 15),
and month/weekday names, short or full, any case (`JAN`, `december`,
`Mon`, `FRIDAY`). Sunday is both `0` and `7`; `FRI-SUN` and `5-7` both
mean Friday to Sunday. Aliases: `@yearly`, `@annually`, `@monthly`,
`@weekly`, `@daily`, `@midnight`, `@hourly`.

Day-of-month extras: `L` (last day), `L-3` (three days before the last),
`LW` (last weekday), `15W` (weekday nearest the 15th, staying inside the
month), and `?` for "unrestricted".
Day-of-week extras: `5L` (last Friday of the month), `5#3` (third
Friday), and `?`.

## Decisions (where cron dialects disagree, this is what Cronproof does)

- **Day-of-month + day-of-week:** the Vixie cron rule. If both fields are
  restricted, a day matches when *either* matches — so `0 0 13 * 5` is
  "the 13th *or* any Friday", not Friday the 13th. A field starting with
  `*` (including `*/2`) counts as unrestricted for this rule, and then
  both sides must match.
- **Time zones:** schedules are wall-clock in a named IANA zone
  (`timeZone` option, default UTC). A wall time inside a DST
  spring-forward gap never fires that day. A wall time inside a
  fall-back overlap fires **once**, at its first occurrence.
  `matches()` reports both occurrences of an ambiguous wall time as
  matching; `next()` fires only the first.
- **Impossible schedules** (`0 0 30 2 *`, April 31st, …) return `null` /
  an empty list. The search horizon is 40 years, which covers every
  schedule that can occur at all in this syntax.
- **Ambiguity is rejected, not guessed.** A bare `L` in day-of-week
  (Saturday in Quartz, meaningless elsewhere) and `@reboot` (no schedule
  to compute) are errors with an explanation. `@every` is not supported.
- **Hostile input is capped before parsing:** expressions over 1000
  characters, lists over 200 items, absurd numbers, and `count` over
  10000 are clean `CronError`s. Every parse error carries the field name
  and the character position in the original string.
- `next(from)` is **strictly after** `from`, including when `from` has
  milliseconds.

## Edge cases the tests cover

`node --test` runs 111 tests. Named coverage includes:

- leap day (29 Feb only in leap years), the 31st skipping short months,
  year boundaries, month-end `L`/`LW`/`nW` on weekends, a missing fifth
  weekday (`1#5` skipping a month), `?` fields;
- the Vixie OR rule, and the `*/2` star-step variant of it;
- DST spring-forward gaps and fall-back overlaps (America/New_York,
  March/November 2026), every-minute schedules across an overlap not
  double-firing, half-hour and 45-minute offsets (Kolkata, Kathmandu),
  a zone already into tomorrow (Auckland);
- ~70 malformed expressions (out of range, backwards ranges, zero steps,
  stray commas, unknown names, `5#6`, emoji, a megabyte of commas, …),
  each asserted to throw a `CronError`, never anything else;
- a property test cross-checking the fast field-jumping search against a
  brute-force minute-by-minute scan over randomised expressions;
- a fuzz test feeding 3000 random hostile strings to the parser —
  anything that parses must also compute and explain without crashing;
- CLI behaviour: exit codes 0/1/2, `--json`, `--validate`, caret output,
  no stack traces for bad input.

Known-answer dates in the tests were checked against a calendar by hand.

## How it works

`src/cron.js` is the whole engine, with no dependencies. Parsing
produces value sets per field plus the special day constructs. `next()`
searches in "wall-clock space" — the schedule's local time read as if it
were UTC — jumping field by field (month, then day, then hour, minute,
second) instead of stepping minute by minute, so finding the next
29 February is as fast as finding the next minute. Wall times are
converted to real instants with `Intl.DateTimeFormat` only: the zone
offset is measured, corrected, and round-trip-checked, which is what
separates a normal time from a DST gap (no round trip) and an overlap
(two round trips; the earlier wins).

## AI tool use

Built with an AI coding assistant (Muse) under the competitor's
direction: the assistant wrote the code and tests, the competitor chose
the lane and reviewed the result. The test suite caught two real bugs
during the build (a weekday name tripping the `W`-syntax check, and
star-step day fields needing AND semantics), which is rather the point
of the Precision lane.

## Licence

MIT. See `LICENSE`.
