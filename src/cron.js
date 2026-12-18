// Cronproof — a cron expression parser and next-run calculator that
// treats hostile input as the normal case.
//
// Design notes (the decisions that matter):
//  * Every parse failure is a CronError carrying the field name and the
//    character position in the original expression, so a UI can point
//    at the exact character that is wrong.
//  * Nothing is guessed. Ambiguous constructs that cron dialects
//    disagree on (a bare "L" in day-of-week, "@reboot") are rejected
//    with an explanation instead of silently picking a meaning.
//  * Schedules are wall-clock in a named IANA time zone. A wall time
//    that falls in a DST spring-forward gap never fires; a wall time
//    in a fall-back overlap fires once, at its first occurrence.
//  * The day-of-month / day-of-week rule follows Vixie cron: when both
//    fields are restricted, a day matches if EITHER matches. A field
//    starting with "*" (including "*/2") counts as unrestricted for
//    this rule, exactly as in Vixie cron.
//  * Input size is capped before parsing, so a megabyte of commas is
//    a clean error, not a hang.

export class CronError extends Error {
  constructor(message, { field = null, position = null, token = null } = {}) {
    super(message);
    this.name = "CronError";
    this.field = field;
    this.position = position;
    this.token = token;
  }
}

const MAX_EXPRESSION_LENGTH = 1000;
const MAX_LIST_ITEMS = 200;
const MAX_COUNT = 10000;
const SEARCH_HORIZON_YEARS = 40;
const MAX_SEARCH_STEPS = 2000000;

const MONTH_NAMES = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};
const DOW_NAMES = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};

const ALIASES = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const FIELD_DEFS = {
  second: { min: 0, max: 59, label: "second" },
  minute: { min: 0, max: 59, label: "minute" },
  hour: { min: 0, max: 23, label: "hour" },
  dayOfMonth: { min: 1, max: 31, label: "day-of-month" },
  month: { min: 1, max: 12, label: "month", names: MONTH_NAMES },
  dayOfWeek: { min: 0, max: 7, label: "day-of-week", names: DOW_NAMES },
};

function fail(message, field, position, token) {
  throw new CronError(message, { field, position, token });
}

// ---------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------

function parseValue(text, def, field, position) {
  const lower = text.toLowerCase();
  if (def.names && Object.hasOwn(def.names, lower)) return def.names[lower];
  if (!/^\d+$/.test(text)) {
    fail(
      `Invalid ${def.label} value "${text}": expected a number` +
        (def.names ? " or a name" : ""),
      field, position, text,
    );
  }
  if (text.length > 10) {
    fail(`${def.label} value "${text}" is far too large`, field, position, text);
  }
  const value = Number(text);
  if (value < def.min || value > def.max) {
    fail(
      `${def.label} value ${value} is out of range (${def.min}-${def.max})`,
      field, position, text,
    );
  }
  return value;
}

// Parses one comma-separated item of a plain numeric field.
// Returns the set of values it contributes.
function parseItem(item, def, field, position) {
  const values = new Set();
  let base = item;
  let step = 1;
  let hasStep = false;

  const slash = item.indexOf("/");
  if (slash !== -1) {
    if (item.indexOf("/", slash + 1) !== -1) {
      fail(`Too many "/" in "${item}"`, field, position, item);
    }
    base = item.slice(0, slash);
    const stepText = item.slice(slash + 1);
    if (base === "") fail(`Missing range before "/" in "${item}"`, field, position, item);
    if (!/^\d+$/.test(stepText)) {
      fail(`Step "${stepText}" in "${item}" is not a positive whole number`,
        field, position + slash + 1, stepText);
    }
    if (stepText.length > 10) {
      fail(`Step "${stepText}" is far too large`, field, position + slash + 1, stepText);
    }
    step = Number(stepText);
    if (step === 0) {
      fail(`Step in "${item}" must be at least 1`, field, position + slash + 1, stepText);
    }
    hasStep = true;
  }

  let lo, hi;
  if (base === "*") {
    lo = def.min;
    // Day-of-week "*" means 0-6; 7 is only an alias for Sunday (0).
    hi = field === "dayOfWeek" ? 6 : def.max;
  } else if (base.includes("-")) {
    const parts = base.split("-");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
      fail(`Malformed range "${base}"`, field, position, base);
    }
    lo = parseValue(parts[0], def, field, position);
    hi = parseValue(parts[1], def, field, position + parts[0].length + 1);
    // "FRI-SUN" is unambiguous to a human: Sunday at the end of a range
    // means the Sunday that closes the week (7), not the one that opens it.
    if (field === "dayOfWeek" && hi === 0 && lo > 0 && /^[a-z]+$/i.test(parts[1])) {
      hi = 7;
    }
    if (lo > hi) {
      fail(
        `Range "${base}" runs backwards (${lo} > ${hi}); ` +
          (field === "dayOfWeek"
            ? "write e.g. 5-7 for Friday to Sunday"
            : "ranges must go from low to high"),
        field, position, base,
      );
    }
  } else {
    lo = parseValue(base, def, field, position);
    // "5/15" means "from 5 to the maximum, every 15" (Vixie cron).
    hi = hasStep ? (field === "dayOfWeek" ? 7 : def.max) : lo;
  }

  for (let v = lo; v <= hi; v += step) {
    values.add(field === "dayOfWeek" && v === 7 ? 0 : v);
  }
  return values;
}

// Parses a plain field (second/minute/hour/month) into a sorted array.
function parsePlainField(text, field, position) {
  const def = FIELD_DEFS[field];
  const items = text.split(",");
  if (items.length > MAX_LIST_ITEMS) {
    fail(`${def.label} list has ${items.length} items; the limit is ${MAX_LIST_ITEMS}`,
      field, position, text);
  }
  const values = new Set();
  let offset = position;
  for (const item of items) {
    if (item === "") {
      fail(`Empty item in ${def.label} list "${text}" (check for stray commas)`,
        field, offset, text);
    }
    for (const v of parseItem(item, def, field, offset)) values.add(v);
    offset += item.length + 1;
  }
  return [...values].sort((a, b) => a - b);
}

// Day-of-month additionally supports L, L-n, LW and nW.
function parseDayOfMonth(text, position) {
  const field = "dayOfMonth";
  const result = {
    values: new Set(),       // plain days 1-31
    lastDay: false,          // L
    lastDayOffsets: new Set(), // L-1, L-2, ...
    lastWeekday: false,      // LW
    nearestWeekdays: new Set(), // 15W
    any: text === "?",
    restricted: !text.startsWith("*") && text !== "?",
  };
  if (text === "?") return result;

  const items = text.split(",");
  if (items.length > MAX_LIST_ITEMS) {
    fail(`day-of-month list has ${items.length} items; the limit is ${MAX_LIST_ITEMS}`,
      field, position, text);
  }
  let offset = position;
  for (const rawItem of items) {
    const item = rawItem.toUpperCase();
    if (rawItem === "") {
      fail(`Empty item in day-of-month list "${text}" (check for stray commas)`,
        field, offset, text);
    }
    if (item === "L") {
      result.lastDay = true;
    } else if (item === "LW" || item === "WL") {
      result.lastWeekday = true;
    } else if (/^L-\d+$/.test(item)) {
      const n = Number(item.slice(2));
      if (n > 30) {
        fail(`"${rawItem}": L-${n} can never exist (offset must be 0-30)`,
          field, offset, rawItem);
      }
      if (n === 0) result.lastDay = true;
      else result.lastDayOffsets.add(n);
    } else if (/^\d+W$/.test(item)) {
      const n = Number(item.slice(0, -1));
      if (n < 1 || n > 31) {
        fail(`"${rawItem}": the day before W must be 1-31`, field, offset, rawItem);
      }
      result.nearestWeekdays.add(n);
    } else if (/[LW#]/.test(item)) {
      fail(
        `"${rawItem}" is not valid day-of-month syntax ` +
          `(supported: numbers, ranges, steps, lists, L, L-n, LW, nW)`,
        field, offset, rawItem,
      );
    } else {
      for (const v of parseItem(rawItem, FIELD_DEFS.dayOfMonth, field, offset)) {
        result.values.add(v);
      }
    }
    offset += rawItem.length + 1;
  }
  return result;
}

// Day-of-week additionally supports xL (last x of month) and x#n.
function parseDayOfWeek(text, position) {
  const field = "dayOfWeek";
  const result = {
    values: new Set(),        // 0-6, Sunday = 0
    lastOfMonth: new Set(),   // 5L -> last Friday
    nthOfMonth: [],           // 5#3 -> third Friday: { dow, nth }
    any: text === "?",
    restricted: !text.startsWith("*") && text !== "?",
  };
  if (text === "?") return result;

  const items = text.split(",");
  if (items.length > MAX_LIST_ITEMS) {
    fail(`day-of-week list has ${items.length} items; the limit is ${MAX_LIST_ITEMS}`,
      field, position, text);
  }
  let offset = position;
  for (const rawItem of items) {
    const item = rawItem.toUpperCase();
    if (rawItem === "") {
      fail(`Empty item in day-of-week list "${text}" (check for stray commas)`,
        field, offset, text);
    }
    if (item === "L") {
      fail(
        'A bare "L" in day-of-week is ambiguous across cron dialects; ' +
          'write e.g. "5L" for the last Friday of the month, or "6" for Saturday',
        field, offset, rawItem,
      );
    } else if (/^([0-7]|[A-Z]+)L$/.test(item)) {
      const dowText = item.slice(0, -1);
      let dow = parseValue(dowText, FIELD_DEFS.dayOfWeek, field, offset);
      if (dow === 7) dow = 0;
      result.lastOfMonth.add(dow);
    } else if (item.includes("#")) {
      const parts = item.split("#");
      if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
        fail(`Malformed "${rawItem}": expected e.g. "5#3" for the third Friday`,
          field, offset, rawItem);
      }
      let dow = parseValue(parts[0], FIELD_DEFS.dayOfWeek, field, offset);
      if (dow === 7) dow = 0;
      if (!/^\d+$/.test(parts[1])) {
        fail(`"${rawItem}": the number after # must be 1-5`, field, offset, rawItem);
      }
      const nth = Number(parts[1]);
      if (nth < 1 || nth > 5) {
        fail(`"${rawItem}": the number after # must be 1-5 (a month has at most five of a weekday)`,
          field, offset, rawItem);
      }
      result.nthOfMonth.push({ dow, nth });
    } else if (/^\d+[LW]/.test(item) || item === "W") {
      // Note: names like WED/WEDNESDAY contain a W but are fine;
      // only digit-led constructs (5W, 5L handled above) are invalid here.
      fail(
        `"${rawItem}" is not valid day-of-week syntax ` +
          `(supported: numbers, names, ranges, steps, lists, xL, x#n)`,
        field, offset, rawItem,
      );
    } else {
      for (const v of parseItem(rawItem, FIELD_DEFS.dayOfWeek, field, offset)) {
        result.values.add(v);
      }
    }
    offset += rawItem.length + 1;
  }
  return result;
}

export function parseCron(expression) {
  if (typeof expression !== "string") {
    throw new CronError(
      `Cron expression must be a string, got ${expression === null ? "null" : typeof expression}`,
    );
  }
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw new CronError(
      `Cron expression is ${expression.length} characters; the limit is ${MAX_EXPRESSION_LENGTH}`,
      { position: MAX_EXPRESSION_LENGTH },
    );
  }
  const trimmed = expression.trim();
  if (trimmed === "") {
    throw new CronError("Cron expression is empty", { position: 0 });
  }

  let body = trimmed;
  let alias = null;
  if (trimmed.startsWith("@")) {
    const key = trimmed.toLowerCase();
    if (key === "@reboot") {
      throw new CronError(
        '"@reboot" has no schedule to compute (it means "at startup"), so it is not supported',
        { position: 0, token: trimmed },
      );
    }
    if (!Object.hasOwn(ALIASES, key)) {
      throw new CronError(
        `Unknown alias "${trimmed}" (supported: ${Object.keys(ALIASES).join(", ")})`,
        { position: 0, token: trimmed },
      );
    }
    alias = key;
    body = ALIASES[key];
  }

  // Split on runs of whitespace, remembering where each field started
  // in the original string so errors can point at the character.
  const leading = expression.length - expression.trimStart().length;
  const fields = [];
  const fieldPattern = /\S+/g;
  let match;
  const source = alias ? body : trimmed;
  while ((match = fieldPattern.exec(source)) !== null) {
    fields.push({ text: match[0], position: (alias ? 0 : leading) + match.index });
  }

  if (fields.length !== 5 && fields.length !== 6) {
    throw new CronError(
      `Expected 5 fields (minute hour day-of-month month day-of-week) ` +
        `or 6 with a leading seconds field, got ${fields.length}: "${trimmed}"`,
      { position: fields.length > 6 ? fields[6].position : 0 },
    );
  }

  const hasSeconds = fields.length === 6;
  const at = (i) => fields[hasSeconds ? i + 1 : i];

  const seconds = hasSeconds
    ? parsePlainField(fields[0].text, "second", fields[0].position)
    : [0];
  const minutes = parsePlainField(at(0).text, "minute", at(0).position);
  const hours = parsePlainField(at(1).text, "hour", at(1).position);
  const dayOfMonth = parseDayOfMonth(at(2).text, at(2).position);
  const months = parsePlainField(at(3).text, "month", at(3).position);
  const dayOfWeek = parseDayOfWeek(at(4).text, at(4).position);

  return new Schedule({
    expression: trimmed,
    alias,
    hasSeconds,
    seconds, minutes, hours, months, dayOfMonth, dayOfWeek,
  });
}

export function validateCron(expression) {
  try {
    parseCron(expression);
    return { ok: true, errors: [] };
  } catch (err) {
    if (err instanceof CronError) {
      return {
        ok: false,
        errors: [{ message: err.message, field: err.field, position: err.position }],
      };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------
// Time-zone conversion (wall clock <-> instant), via Intl only.
// ---------------------------------------------------------------------

const formatterCache = new Map();

function formatterFor(timeZone) {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      });
    } catch {
      throw new CronError(
        `Unknown time zone "${timeZone}" (expected an IANA name like "Asia/Jakarta" or "UTC")`,
      );
    }
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

// Wall-clock parts of an instant in a zone, as a pseudo-UTC timestamp:
// the milliseconds value those parts would have if read as UTC. All
// schedule arithmetic happens in this "wall space".
function instantToWallMs(instantMs, timeZone) {
  if (timeZone === "UTC") return instantMs;
  const parts = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(instantMs))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day,
    parts.hour, parts.minute, parts.second);
}

// Inverse: the instant at which a wall time occurs in a zone.
// Returns null if the wall time never occurs (DST gap). If it occurs
// twice (DST overlap), returns the first occurrence.
function wallMsToInstant(wallMs, timeZone) {
  if (timeZone === "UTC") return wallMs;
  // Guess the instant, measure the zone offset there, correct, repeat.
  // Two passes settle every real zone; the round-trip check then
  // separates the three cases (normal / gap / overlap).
  let guess = wallMs;
  for (let i = 0; i < 3; i++) {
    const offset = instantToWallMs(guess, timeZone) - Math.floor(guess / 1000) * 1000;
    const next = wallMs - offset;
    if (next === guess) break;
    guess = next;
  }
  if (instantToWallMs(guess, timeZone) !== wallMs) return null; // gap
  // Overlap: an earlier instant may carry the same wall time. Probe
  // backwards in 15-minute steps (the largest fall-back shifts are
  // 2 hours; 15 minutes is the finest historical granularity) and
  // keep the earliest instant that round-trips.
  let earliest = guess;
  for (let back = 15 * 60 * 1000; back <= 3 * 3600 * 1000; back += 15 * 60 * 1000) {
    const probe = guess - back;
    if (instantToWallMs(probe, timeZone) === wallMs) earliest = probe;
  }
  return earliest;
}

function checkTimeZone(timeZone) {
  if (typeof timeZone !== "string" || timeZone === "") {
    throw new CronError("timeZone must be an IANA name like \"Asia/Jakarta\" or \"UTC\"");
  }
  formatterFor(timeZone); // throws CronError for unknown zones
  return timeZone;
}

function checkFrom(from) {
  const ms = from instanceof Date ? from.getTime()
    : typeof from === "number" ? from
    : typeof from === "string" ? Date.parse(from)
    : NaN;
  if (!Number.isFinite(ms)) {
    throw new CronError(
      `Invalid "from" time: ${JSON.stringify(from) ?? String(from)} ` +
        `(expected a Date, a millisecond timestamp, or an ISO 8601 string)`,
    );
  }
  return ms;
}

// ---------------------------------------------------------------------
// The schedule
// ---------------------------------------------------------------------

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

class Schedule {
  constructor(parts) {
    Object.assign(this, parts);
    this.secondSet = new Set(this.seconds);
    this.minuteSet = new Set(this.minutes);
    this.hourSet = new Set(this.hours);
    this.monthSet = new Set(this.months);
  }

  // Does the given wall-clock day (in wall space) satisfy the
  // day-of-month / day-of-week rule?
  dayMatches(year, month, day) {
    const dom = this.dayOfMonth;
    const dow = this.dayOfWeek;
    const dim = daysInMonth(year, month);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

    let domMatch = dom.values.has(day);
    if (!domMatch && dom.lastDay && day === dim) domMatch = true;
    if (!domMatch) {
      for (const n of dom.lastDayOffsets) {
        if (day === dim - n) { domMatch = true; break; }
      }
    }
    if (!domMatch && dom.lastWeekday) {
      let d = dim;
      while ([0, 6].includes(new Date(Date.UTC(year, month - 1, d)).getUTCDay())) d--;
      if (day === d) domMatch = true;
    }
    if (!domMatch) {
      for (const n of dom.nearestWeekdays) {
        if (n > dim) continue;
        let d = n;
        const wd = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
        if (wd === 6) d = n === 1 ? n + 2 : n - 1;       // Saturday -> Friday (or Monday the 3rd)
        else if (wd === 0) d = n === dim ? n - 2 : n + 1; // Sunday -> Monday (or Friday)
        if (day === d) { domMatch = true; break; }
      }
    }

    let dowMatch = dow.values.has(weekday);
    if (!dowMatch && dow.lastOfMonth.has(weekday) && day + 7 > dim) dowMatch = true;
    if (!dowMatch) {
      for (const { dow: d, nth } of dow.nthOfMonth) {
        if (weekday === d && Math.ceil(day / 7) === nth) { dowMatch = true; break; }
      }
    }

    if (dom.restricted && dow.restricted) return domMatch || dowMatch;
    // Otherwise both sides must match. A plain "*" matches every day
    // through its value set; "?" matches through the any flag; a
    // star-step like "*/2" restricts to its values, as in Vixie cron.
    return (dom.any || domMatch) && (dow.any || dowMatch);
  }

  // Does this schedule fire at the given instant (wall time in zone)?
  // Note: during a fall-back overlap both occurrences of an ambiguous
  // wall time match here, but next() fires only the first.
  matches(instant, { timeZone = "UTC" } = {}) {
    checkTimeZone(timeZone);
    const wall = instantToWallMs(checkFrom(instant), timeZone);
    const d = new Date(wall);
    return (
      this.secondSet.has(d.getUTCSeconds()) &&
      this.minuteSet.has(d.getUTCMinutes()) &&
      this.hourSet.has(d.getUTCHours()) &&
      this.monthSet.has(d.getUTCMonth() + 1) &&
      this.dayMatches(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
    );
  }

  // The next instant strictly after `from` at which the schedule
  // fires, or null if there is none within 40 years (e.g. Feb 30).
  next(from = new Date(), { timeZone = "UTC" } = {}) {
    checkTimeZone(timeZone);
    const fromMs = checkFrom(from);
    const startWall = Math.floor(instantToWallMs(fromMs, timeZone) / 1000) * 1000;
    const horizon = startWall + SEARCH_HORIZON_YEARS * 366 * 24 * 3600 * 1000;

    let t = startWall;
    for (let step = 0; step < MAX_SEARCH_STEPS; step++) {
      if (t > horizon) return null;
      const d = new Date(t);
      const year = d.getUTCFullYear();
      const month = d.getUTCMonth() + 1;
      const day = d.getUTCDate();
      const hour = d.getUTCHours();
      const minute = d.getUTCMinutes();
      const second = d.getUTCSeconds();

      if (!this.monthSet.has(month)) {
        t = Date.UTC(year, month, 1); // 1st of next month, 00:00:00
        continue;
      }
      if (!this.dayMatches(year, month, day)) {
        t = Date.UTC(year, month - 1, day + 1);
        continue;
      }
      if (!this.hourSet.has(hour)) {
        const nextHour = this.hours.find((h) => h > hour);
        t = nextHour === undefined
          ? Date.UTC(year, month - 1, day + 1)
          : Date.UTC(year, month - 1, day, nextHour);
        continue;
      }
      if (!this.minuteSet.has(minute)) {
        const nextMinute = this.minutes.find((m) => m > minute);
        t = nextMinute === undefined
          ? Date.UTC(year, month - 1, day, hour + 1)
          : Date.UTC(year, month - 1, day, hour, nextMinute);
        continue;
      }
      if (!this.secondSet.has(second)) {
        const nextSecond = this.seconds.find((s) => s > second);
        t = nextSecond === undefined
          ? Date.UTC(year, month - 1, day, hour, minute + 1)
          : Date.UTC(year, month - 1, day, hour, minute, nextSecond);
        continue;
      }

      // Wall time matches. Convert: skip DST gaps, and skip the
      // candidate if its (first) occurrence is not after `from`.
      const instant = wallMsToInstant(t, timeZone);
      if (instant !== null && instant > fromMs) return new Date(instant);
      t += 1000;
    }
    return null;
  }

  nextN(count, from = new Date(), options = {}) {
    if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) {
      throw new CronError(`count must be a whole number between 0 and ${MAX_COUNT}`);
    }
    const results = [];
    let cursor = checkFrom(from);
    for (let i = 0; i < count; i++) {
      const next = this.next(cursor, options);
      if (next === null) break;
      results.push(next);
      cursor = next.getTime();
    }
    return results;
  }

  explain() {
    return explainSchedule(this);
  }

  toString() {
    return this.expression;
  }
}

export function nextRuns(expression, { from = new Date(), count = 5, timeZone = "UTC" } = {}) {
  return parseCron(expression).nextN(count, from, { timeZone });
}

// ---------------------------------------------------------------------
// Human-readable explanation
// ---------------------------------------------------------------------

const MONTH_LABELS = ["", "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const DOW_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function listText(items) {
  if (items.length === 1) return String(items[0]);
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function isContiguous(values) {
  return values.every((v, i) => i === 0 || v === values[i - 1] + 1);
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function explainSchedule(s) {
  const parts = [];

  // Time of day.
  if (s.hours.length === 24 && s.minutes.length === 60 && s.seconds.length === 60) {
    parts.push("Every second");
  } else if (s.hours.length === 24 && s.minutes.length === 60 && !s.hasSeconds) {
    parts.push("Every minute");
  } else if (s.minutes.length === 1 && s.hours.length === 24 && !s.hasSeconds) {
    parts.push(`At minute ${s.minutes[0]} of every hour`);
  } else if (s.hours.length * s.minutes.length <= 12 && s.seconds.length === 1) {
    const times = [];
    for (const h of s.hours) {
      for (const m of s.minutes) {
        times.push(s.hasSeconds
          ? `${pad(h)}:${pad(m)}:${pad(s.seconds[0])}`
          : `${pad(h)}:${pad(m)}`);
      }
    }
    parts.push(`At ${listText(times)}`);
  } else {
    const bits = [];
    if (s.hasSeconds) bits.push(`second ${listText(s.seconds)}`);
    bits.push(s.minutes.length === 60 ? "every minute" : `minute ${listText(s.minutes)}`);
    bits.push(s.hours.length === 24 ? "of every hour" : `of hour ${listText(s.hours)}`);
    parts.push(`At ${bits.join(", ")}`);
  }

  // Day rule.
  const dom = s.dayOfMonth;
  const dow = s.dayOfWeek;
  const domText = [];
  if (dom.values.size) {
    const days = [...dom.values].sort((a, b) => a - b);
    domText.push(days.length === 31
      ? "every day of the month"
      : `on day ${listText(days)} of the month`);
  }
  if (dom.lastDay) domText.push("on the last day of the month");
  for (const n of [...dom.lastDayOffsets].sort((a, b) => a - b)) {
    domText.push(`on the day ${n} day${n === 1 ? "" : "s"} before the last day of the month`);
  }
  if (dom.lastWeekday) domText.push("on the last weekday of the month");
  for (const n of [...dom.nearestWeekdays].sort((a, b) => a - b)) {
    domText.push(`on the weekday nearest day ${n} of the month`);
  }

  const dowText = [];
  if (dow.values.size) {
    const days = [...dow.values].sort((a, b) => a - b);
    if (days.length === 7) dowText.push("every day of the week");
    else if (days.length > 2 && isContiguous(days)) {
      dowText.push(`on ${DOW_LABELS[days[0]]} through ${DOW_LABELS[days[days.length - 1]]}`);
    } else {
      dowText.push(`on ${listText(days.map((d) => DOW_LABELS[d]))}`);
    }
  }
  for (const d of [...dow.lastOfMonth].sort((a, b) => a - b)) {
    dowText.push(`on the last ${DOW_LABELS[d]} of the month`);
  }
  const ordinals = ["", "first", "second", "third", "fourth", "fifth"];
  for (const { dow: d, nth } of dow.nthOfMonth) {
    dowText.push(`on the ${ordinals[nth]} ${DOW_LABELS[d]} of the month`);
  }

  const domMeaningful = dom.lastDay || dom.lastDayOffsets.size > 0 ||
    dom.lastWeekday || dom.nearestWeekdays.size > 0 ||
    (dom.values.size > 0 && dom.values.size < 31);
  const dowMeaningful = dow.lastOfMonth.size > 0 || dow.nthOfMonth.length > 0 ||
    (dow.values.size > 0 && dow.values.size < 7);

  if (dom.restricted && dow.restricted) {
    parts.push(`${domText.join(" or ")}, or ${dowText.join(" or ")} ` +
      `(either condition is enough)`);
  } else {
    const shown = [];
    if (domMeaningful) shown.push(domText.join(" or "));
    if (dowMeaningful) shown.push(dowText.join(" or "));
    if (shown.length) parts.push(shown.join(", and "));
  }

  // Months.
  if (s.months.length < 12) {
    if (s.months.length > 2 && isContiguous(s.months)) {
      parts.push(`in ${MONTH_LABELS[s.months[0]]} through ${MONTH_LABELS[s.months[s.months.length - 1]]}`);
    } else {
      parts.push(`in ${listText(s.months.map((m) => MONTH_LABELS[m]))}`);
    }
  }

  return parts.join(", ") + ".";
}

export function explainCron(expression) {
  return parseCron(expression).explain();
}
