/**
 * The `time` dtype: a point in time, held as **milliseconds since 1970-01-01 UTC** in a number
 * cell, and always read and written in UTC.
 *
 * A number rather than a `Date`, because every cell is a `CellValue` and every op that sorts,
 * hashes, joins or moves a cell already handles a number; what differs is only how it reads and
 * how it is spelled. Those two are this file, so a time typed into a filter, a time parsed from a
 * CSV and a time drawn in a table cannot disagree about what a date with no zone means.
 *
 * **UTC, never local.** A browser's `Date.parse` reads a date-time with no zone as local time, so
 * the same CSV would hold different instants in London and Los Angeles — and a count of edits per
 * day would move between days with the reader. Every reading here names UTC.
 */

import type { DType } from './types'
import type { CellValue } from './values'

/**
 * ISO 8601 as Coda accepts it: a date, optionally a time (`T` or a space between), optionally a
 * zone. Only this: a browser's `Date.parse` takes `12` as December 2001, and Firefox and Chrome
 * disagree on most of what is not ISO.
 */
export const ISO_TIME =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i

/** An ISO 8601 time to show beside a refusal, the one example every surface gives. */
export const TIME_EXAMPLE = '2024-06-01 or 2024-06-01T12:00:00Z'

/** The sentence for text that is not a time: `parseTime`'s refusal, said the same everywhere. */
export function notATime(text: string): string {
  return `"${text}" is not a time. Write it in ISO 8601, e.g. ${TIME_EXAMPLE}; no zone means UTC.`
}

/** Epoch ms for an ISO 8601 time; no zone, or a bare date, is UTC. Undefined for anything else. */
export function parseTime(text: string): number | undefined {
  const match = ISO_TIME.exec(text.trim())
  if (!match) return undefined
  const [, date, clock = '00:00:00', zone = 'Z'] = match
  if (!realDate(date!) || !realClock(clock)) return undefined
  // Six fractional digits are Python's and `+0200` is common; `.123` and `+02:00` are every
  // browser's. Only rewritten where needed: this runs per cell of a `Time columns` upload.
  const offset =
    zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone === 'z' ? 'Z' : zone
  const seconds = clock.length > 12 ? clock.slice(0, 12) : clock
  const at = Date.parse(`${date}T${seconds}${offset}`)
  return Number.isFinite(at) ? at : undefined
}

/**
 * Whether `YYYY-MM-DD` names a day that exists. `Date.parse` rolls `2024-02-30` into March in V8
 * where pandas and lubridate answer NaT/NA, so the check is made here rather than left to it.
 */
function realDate(date: string): boolean {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const day = new Date(Date.UTC(y, m - 1, d))
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d
}

/** `HH:MM[:SS]` within a day: `24:00` is the next day in V8, NaT elsewhere. */
function realClock(clock: string): boolean {
  return (
    Number(clock.slice(0, 2)) < 24 &&
    Number(clock.slice(3, 5)) < 60 &&
    !(Number(clock.slice(6, 8)) >= 60)
  )
}

/** Whether `ms` is an instant a `Date` can hold (±8.64e15 ms); `toISOString` throws past it. */
function holdable(ms: number): boolean {
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15
}

/**
 * A time as text, **one spelling everywhere** — a cell on screen, a CSV, a filter's match, a
 * column widened to text, and both notebooks (`pyIsoText`, `rIsoText`): ISO 8601 in UTC,
 * `2024-06-01T12:00:05Z`, the milliseconds only where there are some (`…:05.120Z`) and a bare
 * `2024-06-01` at midnight, which is what a Group By bucket holds. One spelling, so what somebody
 * reads in a cell is what a filter on that column matches, and every reader parses it back as the
 * same instant.
 */
export function isoTime(ms: number): string {
  if (!holdable(ms)) return String(ms)
  const iso = new Date(ms).toISOString()
  if (iso.endsWith('T00:00:00.000Z')) return iso.slice(0, 10)
  return iso.endsWith('.000Z') ? `${iso.slice(0, 19)}Z` : iso
}

/**
 * A cell as text, as a column widened to `str` holds it: a time as `isoTime`, since `String` of
 * one is a thirteen-digit count of milliseconds nobody can read; anything else as `String` has
 * always written it. A missing cell stays missing — `String(null)` is the word "null".
 */
export function cellText(cell: string | number | boolean, dtype: DType): string
export function cellText(cell: CellValue, dtype: DType): string | null
export function cellText(cell: CellValue, dtype: DType): string | null {
  if (cell === null) return null
  return dtype === 'time' && typeof cell === 'number' ? isoTime(cell) : String(cell)
}

/**
 * What Group By does to a time it groups by: nothing, or the start of the bucket it falls in —
 * still a time, so it sorts and plots on a time axis — or, for the day of the week, which is not
 * a point in time, a text label that sorts Monday first (`1 Mon` … `7 Sun`). Weeks are ISO weeks,
 * starting Monday. All in UTC.
 */
export type TimeBucket = 'asIs' | 'day' | 'week' | 'month' | 'year' | 'weekday'

export const TIME_BUCKETS: ReadonlyArray<{ value: TimeBucket; label: string }> = [
  { value: 'asIs', label: 'as is' },
  { value: 'day', label: 'day' },
  { value: 'week', label: 'week (from Monday)' },
  { value: 'month', label: 'month' },
  { value: 'year', label: 'year' },
  { value: 'weekday', label: 'day of the week' },
]

const DAY_MS = 86_400_000
/** The day-of-the-week buckets, Monday first — one list, which both notebooks spell from. */
export const WEEKDAYS: readonly string[] = [
  '1 Mon',
  '2 Tue',
  '3 Wed',
  '4 Thu',
  '5 Fri',
  '6 Sat',
  '7 Sun',
]

/**
 * The last day a month or year was looked up for, and its starts: grouping visits a log's rows
 * in time order, so one `Date` per day rather than per row.
 */
let lastDay = NaN
let lastMonth = 0
let lastYear = 0

/** `Time bucket` as a node's params hold it. */
export function readTimeBucket(params: Readonly<Record<string, unknown>>): TimeBucket {
  // A value no option has (a hand-edited or assistant-written graph) groups the time as it is.
  const stored = String(params.timeBucket)
  return TIME_BUCKETS.find((b) => b.value === stored)?.value ?? 'asIs'
}

/** The dtype a time column has once bucketed: still `time`, but text for the day of the week. */
export function bucketDType(bucket: TimeBucket): DType {
  return bucket === 'weekday' ? 'str' : 'time'
}

/** The first instant of a month, UTC. Not `Date.UTC`, which reads years 0–99 as 1900–1999. */
function startOf(year: number, month: number): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month, 1)
  return date.getTime()
}

/**
 * One time's bucket (`TimeBucket`); a missing time stays missing, and so does a bucket starting
 * before the earliest instant a `Date` holds.
 */
export function bucketTime(ms: CellValue, bucket: TimeBucket): CellValue {
  const start = bucketStart(ms, bucket)
  return typeof start === 'number' && !holdable(start) ? null : start
}

function bucketStart(ms: CellValue, bucket: TimeBucket): CellValue {
  if (bucket === 'asIs') return ms
  // No instant to bucket, which a text weekday column must not hold as a number either.
  if (typeof ms !== 'number' || !holdable(ms)) return null
  const day = Math.floor(ms / DAY_MS)
  // 1970-01-01 was a Thursday: day 0 is weekday 3, counting Monday as 0.
  const weekday = (((day + 3) % 7) + 7) % 7
  switch (bucket) {
    case 'day':
      return day * DAY_MS
    case 'week':
      return (day - weekday) * DAY_MS
    case 'weekday':
      return WEEKDAYS[weekday]!
    case 'month':
    case 'year': {
      if (day !== lastDay) {
        const date = new Date(day * DAY_MS)
        lastMonth = startOf(date.getUTCFullYear(), date.getUTCMonth())
        lastYear = startOf(date.getUTCFullYear(), 0)
        lastDay = day
      }
      return bucket === 'month' ? lastMonth : lastYear
    }
  }
}
