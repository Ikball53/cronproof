#!/usr/bin/env node
// Cronproof command line.
//
//   node src/cli.js "*/15 9-17 * * MON-FRI" [--count 5]
//                   [--tz Asia/Jakarta] [--from 2026-12-19T00:00:00Z]
//                   [--explain] [--validate] [--json]
//
// Exit codes: 0 = ok, 1 = the expression or options are invalid,
// 2 = usage error. Invalid input prints one clear line (with a caret
// under the offending character), never a stack trace.

import { parseCron, CronError } from "./cron.js";

const USAGE = `Usage: cronproof "<cron expression>" [options]

Options:
  --count <n>     how many upcoming runs to show (default 5)
  --tz <zone>     IANA time zone, e.g. Asia/Jakarta (default UTC)
  --from <time>   start from this ISO 8601 time (default now)
  --explain       print a plain-English description
  --validate      only check the expression, print ok / the error
  --json          machine-readable output
  --help          this text

Examples:
  cronproof "*/15 9-17 * * MON-FRI" --tz Asia/Jakarta
  cronproof "0 9 L * *" --explain
  cronproof "30 2 * * *" --tz America/New_York --count 3`;

function usageError(message) {
  console.error(`error: ${message}\n\n${USAGE}`);
  process.exit(2);
}

function main(argv) {
  const options = { count: 5, timeZone: "UTC", from: new Date(), explain: false, validate: false, json: false };
  let expression = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const takeValue = (name) => {
      if (i + 1 >= argv.length) usageError(`${name} needs a value`);
      return argv[++i];
    };
    switch (arg) {
      case "--help": case "-h": console.log(USAGE); return;
      case "--explain": options.explain = true; break;
      case "--validate": options.validate = true; break;
      case "--json": options.json = true; break;
      case "--count": {
        const raw = takeValue("--count");
        if (!/^\d+$/.test(raw)) usageError(`--count must be a whole number, got "${raw}"`);
        options.count = Number(raw);
        break;
      }
      case "--tz": options.timeZone = takeValue("--tz"); break;
      case "--from": options.from = takeValue("--from"); break;
      default:
        if (arg.startsWith("--")) usageError(`unknown option "${arg}"`);
        if (expression !== null) usageError("give exactly one cron expression (quote it)");
        expression = arg;
    }
  }
  if (expression === null) usageError("missing cron expression");

  let schedule;
  try {
    schedule = parseCron(expression);
  } catch (err) {
    if (err instanceof CronError) {
      if (options.json) {
        console.log(JSON.stringify({
          ok: false, error: err.message, field: err.field, position: err.position,
        }, null, 2));
      } else {
        console.error(`error: ${err.message}`);
        if (err.position !== null && !expression.startsWith("@")) {
          console.error(`  ${expression}`);
          console.error(`  ${" ".repeat(err.position)}^`);
        }
      }
      process.exit(1);
    }
    throw err;
  }

  if (options.validate) {
    console.log(options.json
      ? JSON.stringify({ ok: true, expression, explanation: schedule.explain() }, null, 2)
      : `ok: ${schedule.explain()}`);
    return;
  }

  let runs;
  try {
    runs = schedule.nextN(options.count, options.from, { timeZone: options.timeZone });
  } catch (err) {
    if (err instanceof CronError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  if (options.json) {
    console.log(JSON.stringify({
      ok: true,
      expression,
      explanation: schedule.explain(),
      timeZone: options.timeZone,
      next: runs.map((d) => d.toISOString()),
    }, null, 2));
    return;
  }

  if (options.explain) console.log(schedule.explain());
  if (runs.length === 0) {
    console.log("No upcoming runs: this schedule never fires (within 40 years).");
    return;
  }
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: options.timeZone, hourCycle: "h23",
    weekday: "short", year: "numeric", month: "short", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  for (const run of runs) {
    console.log(`${run.toISOString()}  (${local.format(run)} ${options.timeZone})`);
  }
}

main(process.argv.slice(2));
