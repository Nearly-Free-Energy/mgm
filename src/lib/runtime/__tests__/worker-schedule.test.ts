/**
 * The interval of a worker's schedule (../worker-schedule.ts), which the
 * workers view's "no recorded run within three intervals" flag is worked
 * out from (RFC #398 § 4.8).
 */
import { describe, expect, it } from "vitest";
import { scheduleIntervalSeconds } from "../worker-schedule";

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("scheduleIntervalSeconds", () => {
  it.each([
    ["30 seconds", 30],
    ["1 seconds", 1],
    ["* * * * *", MIN],
    ["*/2 * * * *", 2 * MIN],
    ["*/5 * * * *", 5 * MIN],
    // 50, then 0 of the next hour: the longest gap is 50 minutes.
    ["*/50 * * * *", 50 * MIN],
    ["0,15 * * * *", 45 * MIN],
    ["7 * * * *", HOUR],
    ["0 */6 * * *", 6 * HOUR],
    ["30 3 * * *", DAY],
    ["0 9-17 * * *", 16 * HOUR],
    ["0 0 * * 1", 7 * DAY],
    // Sunday as 7, as cron reads it.
    ["0 0 * * 7", 7 * DAY],
    ["0 0 * * 1-5", 3 * DAY],
    ["0 0 1 * *", 31 * DAY],
    ["0 0 1 */3 *", 92 * DAY],
    // Both restricted: a day runs when either matches.
    ["0 0 1 * 1", 7 * DAY],
    ["0 0 29 2 *", (366 + 365 + 365 + 365) * DAY],
  ])("%s runs at most %i seconds apart", (schedule, seconds) => {
    expect(scheduleIntervalSeconds(schedule)).toBe(seconds);
  });

  it.each([
    "",
    "60 seconds",
    "0 seconds",
    "5 minutes",
    "@hourly",
    "* * * *",
    "* * * * * *",
    "60 * * * *",
    "0 24 * * *",
    "0 0 0 * *",
    "0 0 * 13 *",
    "0 0 * * 8",
    "5/10 * * * *",
    "*/0 * * * *",
    "0 0 $ * *",
    "0 0 * JAN *",
    // Never runs: 30 February.
    "0 0 30 2 *",
  ])("cannot read %j", (schedule) => {
    expect(scheduleIntervalSeconds(schedule)).toBeNull();
  });
});
