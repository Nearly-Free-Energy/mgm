/**
 * How often a worker's job runs, read from its pg_cron schedule in
 * WORKER_JOBS (./worker-jobs.ts), for the workers view's flag of a worker
 * that has stopped running: no recorded run within three times its
 * schedule's interval (RFC #398 § 4.8, ADR-010 decision 6).
 *
 * The schedule lives here and in the job's cron entry, never in the
 * database (fn_worker_job_spec has none), so the view, which is
 * TypeScript, reads it from WORKER_JOBS. worker-jobs.test.ts fails for a
 * job whose schedule this cannot read, so a job never goes unwatched by the
 * flag because its schedule is written in a form this does not know.
 *
 * Pure: no clock, no I/O.
 */

/** The flag's multiple of the interval (§ 4.8). */
export const STOPPED_AFTER_INTERVALS = 3;

const MINUTES_PER_DAY = 24 * 60;
const MS_PER_DAY = 86_400_000;
/**
 * The days the gaps between run days are measured over: eight whole years
 * from a leap year, so a schedule that names 29 February is seen twice.
 * Which days a schedule runs on depends on the date, the month and the
 * weekday alone, so a longer window finds no longer gap unless a schedule
 * runs less often than every four years, which none of a worker's should.
 */
const WINDOW_START = Date.UTC(2024, 0, 1);
const WINDOW_DAYS = 8 * 366;

/**
 * The values of one cron field, or null when it is not one this reads:
 * a comma list of `*`, `*\/n`, `a`, `a-b` and `a-b/n`, each within
 * [min, max]. Names (JAN, MON), `L`, `$` and `@`-macros are not read.
 */
function field(text: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[4] === undefined ? 1 : Number(m[4]);
    const from = m[1] === "*" ? min : Number(m[2]);
    const to = m[1] === "*" ? max : m[3] === undefined ? (m[4] === undefined ? from : max) : Number(m[3]);
    if (step < 1 || from < min || to > max || from > to) return null;
    // A step needs a range: "5/10" is not one cron reads.
    if (m[4] !== undefined && m[1] !== "*" && m[3] === undefined) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

/**
 * The longest time between two consecutive runs of `schedule`, in seconds:
 * pg_cron's interval form (`N seconds`, 1 to 59) or five cron fields
 * (minute, hour, day of month, month, day of week, in UTC, as pg_cron runs
 * them). Null for a schedule this cannot read, or one that runs on fewer
 * than two days of the window.
 *
 * The day of month and the day of week combine as cron combines them: when
 * both are restricted (neither starts with `*`), a day runs when either
 * matches; otherwise the restricted one decides.
 */
export function scheduleIntervalSeconds(schedule: string): number | null {
  const text = schedule.trim();
  const seconds = /^([1-9]\d?) seconds$/.exec(text);
  if (seconds) return Number(seconds[1]) <= 59 ? Number(seconds[1]) : null;

  const parts = text.split(/\s+/);
  if (parts.length !== 5) return null;
  const minutes = field(parts[0], 0, 59);
  const hours = field(parts[1], 0, 23);
  const doms = field(parts[2], 1, 31);
  const months = field(parts[3], 1, 12);
  const dows = field(parts[4], 0, 7);
  if (!minutes || !hours || !doms || !months || !dows) return null;
  if (dows.has(7)) dows.add(0);

  const times = [...hours].flatMap((h) => [...minutes].map((m) => h * 60 + m)).sort((a, b) => a - b);
  let longest = 0;
  for (let i = 1; i < times.length; i++) longest = Math.max(longest, times[i] - times[i - 1]);

  const domStar = parts[2].startsWith("*");
  const dowStar = parts[4].startsWith("*");
  let previous: number | null = null;
  let days = 0;
  for (let d = 0; d < WINDOW_DAYS; d++) {
    const date = new Date(WINDOW_START + d * MS_PER_DAY);
    if (!months.has(date.getUTCMonth() + 1)) continue;
    const dom = doms.has(date.getUTCDate());
    const dow = dows.has(date.getUTCDay());
    const runs = domStar || dowStar ? dom && dow : dom || dow;
    if (!runs) continue;
    days++;
    if (previous !== null) {
      longest = Math.max(longest, (d - previous) * MINUTES_PER_DAY - times[times.length - 1] + times[0]);
    }
    previous = d;
  }
  return days < 2 ? null : longest * 60;
}
