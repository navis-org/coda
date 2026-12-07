/**
 * The `time` dtype's reading and spelling. UTC throughout: run with `TZ=America/Los_Angeles` to
 * see a local reading fail.
 */

import { describe, expect, it } from 'vitest'

import { bucketTime, cellText, isoTime, parseTime, readTimeBucket } from './time'

const NOON = Date.parse('2024-06-01T12:00:00Z')

describe('parseTime', () => {
  it('reads ISO 8601, with no zone or a bare date as UTC', () => {
    expect(parseTime('2024-06-01T12:00:00Z')).toBe(NOON)
    expect(parseTime('2024-06-01T12:00:00')).toBe(NOON)
    expect(parseTime('2024-06-01 12:00')).toBe(NOON)
    expect(parseTime('2024-06-01T14:00:00+02:00')).toBe(NOON)
    expect(parseTime('2024-06-01T14:00:00+0200')).toBe(NOON)
    expect(parseTime('2024-06-01')).toBe(Date.parse('2024-06-01T00:00:00Z'))
    // Python's `str(datetime)`: a space and six fractional digits.
    expect(parseTime('2019-07-02 20:50:38.934000+00:00')).toBe(
      Date.parse('2019-07-02T20:50:38.934Z'),
    )
  })

  it('refuses what is not ISO, which a browser would read as something else', () => {
    // `Date.parse('12')` is December 2001 in Chrome.
    // A day that does not exist, which V8 would roll into the next month.
    for (const text of [
      '12',
      'June 2024',
      '2024-6-1',
      '06/01/2024',
      '',
      'now',
      '2024-02-30',
      '2024-06-01T24:00',
    ]) {
      expect(parseTime(text)).toBeUndefined()
    }
  })
})

describe('spelling a time', () => {
  it('writes ISO 8601: a date alone at midnight, the milliseconds only when present', () => {
    expect(isoTime(Date.parse('2024-06-01T00:00:00Z'))).toBe('2024-06-01')
    expect(isoTime(NOON)).toBe('2024-06-01T12:00:00Z')
    expect(isoTime(NOON + 120)).toBe('2024-06-01T12:00:00.120Z')
    // Past what a Date holds: the number, rather than a RangeError in a table render.
    expect(isoTime(9e15)).toBe('9000000000000000')
  })

  it('reads back as the same instant', () => {
    for (const ms of [NOON, NOON + 120, Date.parse('2024-06-01T00:00:00Z')]) {
      expect(parseTime(isoTime(ms))).toBe(ms)
    }
  })

  it('is what a column widened to text holds, and leaves other cells as they were', () => {
    expect(cellText(NOON, 'time')).toBe('2024-06-01T12:00:00Z')
    expect(cellText(NOON, 'i64')).toBe(String(NOON))
    expect(cellText(true, 'bool')).toBe('true')
    expect(cellText(null, 'time')).toBeNull()
  })
})

describe('bucketTime', () => {
  // Sunday 2 June 2024, the last millisecond of an ISO week.
  const SUNDAY = Date.parse('2024-06-02T23:59:59.999Z')

  it('takes a time to the start of its day, ISO week, month or year, in UTC', () => {
    expect(isoTime(bucketTime(SUNDAY, 'day') as number)).toBe('2024-06-02')
    expect(isoTime(bucketTime(SUNDAY, 'week') as number)).toBe('2024-05-27')
    expect(isoTime(bucketTime(SUNDAY, 'month') as number)).toBe('2024-06-01')
    expect(isoTime(bucketTime(SUNDAY, 'year') as number)).toBe('2024-01-01')
    // Before 1970: the week still starts on a Monday.
    expect(isoTime(bucketTime(Date.parse('1969-12-31T12:00:00Z'), 'week') as number)).toBe(
      '1969-12-29',
    )
  })

  it('keeps a year below 100 in its own century', () => {
    // `Date.UTC(50, 5, 1)` is 1950.
    expect(isoTime(bucketTime(Date.parse('0050-06-15T00:00:00Z'), 'month') as number)).toBe(
      '0050-06-01',
    )
  })

  it('reads a stored bucket no option has as "as is"', () => {
    expect(readTimeBucket({ timeBucket: 'quarter' })).toBe('asIs')
    expect(readTimeBucket({ timeBucket: 'week' })).toBe('week')
  })

  it('names the day of the week so it sorts Monday first, and keeps a missing time missing', () => {
    expect(bucketTime(SUNDAY, 'weekday')).toBe('7 Sun')
    expect(bucketTime(SUNDAY + 1, 'weekday')).toBe('1 Mon')
    expect(bucketTime(null, 'month')).toBeNull()
    // No instant, so no weekday — never a number in a text column.
    expect(bucketTime(Number.NaN, 'weekday')).toBeNull()
    // The earliest instant a Date holds: its month started before that, so there is no bucket.
    expect(bucketTime(-8.64e15, 'month')).toBeNull()
    expect(bucketTime(SUNDAY, 'asIs')).toBe(SUNDAY)
  })
})
