// Recurring schedules: parse, validate, and compute run times.
//
// A task carries `recurrence` as either
//   { kind: 'interval', every: number, unit: 'minutes'|'hours'|'days'|'weeks' }
// anchored to its scheduledAt instant, or
//   { kind: 'daily'|'weekly', time: 'HH:MM', timezone: IANA name,
//     weekdays?: number[] (0 = Sunday; required for weekly) }
// evaluated as a wall-clock time in the named timezone. Any rule may add
//   skipIfLateMinutes: number
// to skip an occurrence that starts too far after its grid time instead of
// delivering a stale run.
//
// Occurrences are computed by adding steps or matching wall-clock parts,
// never by re-reading "now", so a delayed run does not shift the schedule.
// The host decides how many missed occurrences to start (see engine.mjs):
// exactly one, the most recent.

export const MAX_INTERVAL_MINUTES = 10080; // one week
export const MIN_INTERVAL_MINUTES = 1;
const MINUTE = 60000;
const UNITS = { minutes: 1, hours: 60, days: 60 * 24, weeks: MAX_INTERVAL_MINUTES };
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_USAGE = 'Use weekday names, a range like monday-saturday, a list like monday,wednesday,friday, "weekday", or "weekend"';

export function parseRecurrence(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Describe the repeat, for example "every day at 5pm" or "every 30 minutes"');
  const rawBody = input.trim().replace(/\s+/g, ' ').replace(/^every\s+/i, '');
  const body = rawBody.toLowerCase();

  const interval = body.match(/^(\d+)\s+(minutes?|mins?|hours?|hrs?|days?|weeks?)$/);
  if (interval) {
    const every = Number(interval[1]);
    const unit = { m: 'minutes', min: 'minutes', mins: 'minutes', minute: 'minutes', minutes: 'minutes', h: 'hours', hr: 'hours', hrs: 'hours', hour: 'hours', hours: 'hours', d: 'days', day: 'days', days: 'days', w: 'weeks', week: 'weeks', weeks: 'weeks' }[interval[2]];
    return validateInterval({ kind: 'interval', every, unit });
  }
  const plain = body.match(/^(minute|hour|day|week)$/);
  if (plain) return validateInterval({ kind: 'interval', every: 1, unit: plain[1] + 's' });

  // Wall-clock rules: "<days> at HH:MM [in <timezone>]".
  let rest = body;
  let timezone = null;
  const zone = rest.match(/\sin\s+([a-z0-9_+-]+\/[a-z0-9_+\/-]+)$/i) || rest.match(/^in\s+([a-z0-9_+-]+\/[a-z0-9_+\/-]+)$/i);
  if (zone) {
    // Keep the caller's exact casing: IANA names are display text.
    timezone = rawBody.slice(body.length - rest.length).slice(zone.index).replace(/^\s*in\s+/i, '');
    rest = rest.slice(0, zone.index).trim();
  }
  const clock = rest.match(/(?:^|\s)(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!clock) throw new Error(`Add a time, for example "every Thursday at 5pm in America/New_York". ${DAY_USAGE}`);
  const time = clockTime(clock);
  const daySpec = rest.slice(0, clock.index).trim().replace(/^at\s+$/, '');
  const weekdays = parseWeekdays(daySpec);
  if (!weekdays) return { kind: 'daily', time, timezone };
  return { kind: 'weekly', weekdays, time, timezone };
}

// Returns null for "every day", a sorted weekday array, or throws on anything
// that mentions a weekday without forming a clear spec - never silently drops
// a day the caller wrote.
function parseWeekdays(spec) {
  if (!spec || /^day$/.test(spec) || /^daily$/.test(spec)) return null;
  if (/^weekdays?$/.test(spec)) return [1, 2, 3, 4, 5];
  if (/^weekend$/.test(spec)) return [0, 6];
  const day = token => {
    const index = WEEKDAYS.findIndex(name => token.length >= 3 && name.startsWith(token));
    return index < 0 ? null : index;
  };
  const range = spec.match(/^([a-z]+)\s*(?:-|to|through)\s*([a-z]+)$/);
  if (range) {
    const start = day(range[1]), end = day(range[2]);
    if (start === null || end === null) throw new Error(DAY_USAGE);
    if (end <= start) throw new Error('Weekday ranges run forward, for example monday-saturday. Reversed ranges are ambiguous.');
    return WEEKDAYS.map((_, index) => index).slice(start, end + 1);
  }
  const parts = spec.split(/\s*(?:,|\band\b)\s*/).filter(Boolean);
  if (parts.length > 1) {
    const days = parts.map(day);
    if (days.some(index => index === null)) throw new Error(DAY_USAGE);
    return [...new Set(days)].sort((a, b) => a - b);
  }
  const single = day(spec);
  if (single !== null) return [single];
  throw new Error(DAY_USAGE);
}

function clockTime(match) {
  let hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  const meridiem = match[3];
  if (meridiem) {
    if (hours < 1 || hours > 12) throw new Error('Use 1-12 with am/pm');
    hours = (hours % 12) + (meridiem === 'pm' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59) throw new Error('Use a valid 24-hour time');
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function validateInterval(rule) {
  if (!Number.isInteger(rule.every) || rule.every < 1) throw new Error('Use a whole number of ' + rule.unit);
  if (rule.every * UNITS[rule.unit] > MAX_INTERVAL_MINUTES) throw new Error('The longest repeat is every week');
  return rule;
}

export function validateRule(rule) {
  if (!rule || typeof rule !== 'object') throw new Error('A recurrence rule is required');
  if (rule.skipIfLateMinutes !== undefined && (!Number.isFinite(rule.skipIfLateMinutes) || rule.skipIfLateMinutes < 1 || rule.skipIfLateMinutes > 7 * 24 * 60)) throw new Error('skipIfLateMinutes must be between 1 and 10080');
  if (rule.kind === 'interval') return validateInterval({ ...rule });
  if (rule.kind === 'daily' || rule.kind === 'weekly') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(rule.time || '')) throw new Error('Use HH:MM for the repeat time');
    if (typeof rule.timezone !== 'string' || !rule.timezone) throw new Error('A timezone is required for clock-time repeats');
    try { new Intl.DateTimeFormat('en-US', { timeZone: rule.timezone }); }
    catch { throw new Error(`Unknown timezone "${rule.timezone}"`); }
    if (rule.kind === 'weekly') {
      // Accept the original single-weekday shape; store a sorted set.
      let weekdays = Array.isArray(rule.weekdays) ? [...rule.weekdays] : (Number.isInteger(rule.weekday) ? [rule.weekday] : []);
      weekdays = [...new Set(weekdays)].sort((a, b) => a - b);
      if (!weekdays.length || weekdays.some(index => !Number.isInteger(index) || index < 0 || index > 6)) throw new Error('Weekly repeats need at least one weekday');
      return { ...rule, weekdays, weekday: undefined };
    }
    return { ...rule };
  }
  throw new Error('Unsupported recurrence');
}

export function describeRule(rule) {
  const suffix = rule.skipIfLateMinutes ? `, skip if over ${rule.skipIfLateMinutes} min late` : '';
  if (rule.kind === 'interval') return `every ${rule.every === 1 ? rule.unit.replace(/s$/, '') : `${rule.every} ${rule.unit}`}${suffix}`;
  const set = rule.weekdays || (Number.isInteger(rule.weekday) ? [rule.weekday] : []);
  let days;
  if (set.length === 1) days = WEEKDAYS[set[0]];
  else if (set.join() === '1,2,3,4,5') days = 'weekday';
  else if (set.join() === '0,6') days = 'weekend';
  else if (set.length > 1 && set.every((day, index) => index === 0 || day === set[index - 1] + 1)) days = `${WEEKDAYS[set[0]]}-${WEEKDAYS[set.at(-1)]}`;
  else days = set.map(day => WEEKDAYS[day]).join(',');
  return `every ${rule.kind === 'weekly' ? days : 'day'} at ${rule.time} ${rule.timezone || 'UTC'}${suffix}`;
}

// The first occurrence after `afterMs`. For intervals the anchor is the base
// instant; for wall-clock rules the anchor supplies the starting date.
export function firstOccurrence(rule, anchorMs, afterMs) {
  const step = stepMs(rule);
  if (step) {
    if (anchorMs > afterMs) return anchorMs;
    return anchorMs + Math.floor((afterMs - anchorMs) / step + 1) * step;
  }
  return nextWallClock(rule, Math.max(anchorMs, afterMs + 1));
}

// The next occurrence strictly after `afterMs`.
export function nextOccurrence(rule, afterMs) {
  const step = stepMs(rule);
  if (step) return afterMs + step;
  return nextWallClock(rule, afterMs + 1);
}

export function stepMs(rule) {
  return rule.kind === 'interval' ? rule.every * UNITS[rule.unit] * MINUTE : 0;
}

// Smallest UTC instant strictly after `afterMs` whose local time in the rule's
// timezone equals the rule's wall time on an included weekday. DST gaps and
// folds are resolved by matching actual local parts: a wall time that does
// not exist on a spring-forward day is skipped to the next matching day, and
// an ambiguous fall-back minute resolves to its first occurrence.
function nextWallClock(rule, afterMs) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: rule.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const wantedHour = Number(rule.time.slice(0, 2)), wantedMinute = Number(rule.time.slice(3));
  const wantedDays = rule.kind === 'weekly' ? (rule.weekdays || [rule.weekday]) : null;
  // Scan minute by minute. 8 days covers a weekly rule across any DST change.
  const limit = afterMs + 8 * 24 * 60 * MINUTE;
  let cursor = Math.ceil(afterMs / MINUTE) * MINUTE;
  while (cursor <= limit) {
    const parts = dtf.formatToParts(new Date(cursor));
    const get = type => parts.find(part => part.type === type)?.value;
    const minuteMatches = Number(get('hour')) === wantedHour && Number(get('minute')) === wantedMinute;
    const weekdayName = (get('weekday') || '').toLowerCase();
    const dayMatches = !wantedDays || wantedDays.includes(WEEKDAYS.findIndex(day => day.startsWith(weekdayName)));
    if (minuteMatches && dayMatches) return cursor;
    cursor += MINUTE;
  }
  throw new Error('No occurrence within the next 8 days');
}
