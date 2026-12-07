/** Calendar ticks for a time axis: steps a reader expects, labelled only as finely as needed. */

import { describe, expect, it } from 'vitest'

import { timeTicks } from './timeAxis'

const at = (iso: string) => Date.parse(iso)
const labels = (min: string, max: string, count = 5) =>
  timeTicks({ min: at(min), max: at(max) }, count).labels

describe('a time axis', () => {
  it('steps by years, months, weeks from Monday, days and hours as the window narrows', () => {
    expect(labels('2019-03-01T00:00Z', '2024-08-01T00:00Z', 6)).toEqual([
      '2020',
      '2021',
      '2022',
      '2023',
      '2024',
    ])
    expect(labels('2024-01-15T00:00Z', '2024-06-20T00:00Z', 6)).toEqual([
      '2024-02',
      '2024-03',
      '2024-04',
      '2024-05',
      '2024-06',
    ])
    // 2024-06-03 is a Monday.
    expect(labels('2024-06-01T00:00Z', '2024-06-30T00:00Z')).toEqual([
      '2024-06-03',
      '2024-06-10',
      '2024-06-17',
      '2024-06-24',
    ])
    expect(labels('2024-06-03T08:00Z', '2024-06-03T20:00Z')).toEqual([
      '2024-06-03 09:00',
      '06-03 12:00',
      '06-03 15:00',
      '06-03 18:00',
    ])
  })

  it('lands a quarter step on January, April, July and October', () => {
    expect(labels('2023-11-01T00:00Z', '2024-12-01T00:00Z')).toEqual([
      '2024-01',
      '2024-04',
      '2024-07',
      '2024-10',
    ])
  })
  it('labels a window at its step even when only one tick falls in it', () => {
    // Twenty seconds, one 30-second tick: a clock, not a date.
    expect(labels('2024-06-03T14:00:20Z', '2024-06-03T14:00:40Z', 1)).toEqual([
      '2024-06-03 14:00:30',
    ])
  })
  it('reads one point — every row on one date — as that date, not a clock', () => {
    const month = at('2024-06-01T00:00:00Z')
    expect(timeTicks({ min: month - 0.5, max: month + 0.5 }).labels).toEqual(['2024-06-01'])
  })

  it('keeps a lone tick inside a sub-millisecond window, and draws none for no window', () => {
    const t = at('2024-06-01T12:00:00Z')
    const narrow = timeTicks({ min: t + 0.1, max: t + 0.95 })
    expect(narrow.ticks[0]).toBeGreaterThanOrEqual(t + 0.1)
    expect(narrow.ticks[0]).toBeLessThanOrEqual(t + 0.95)
    expect(timeTicks({ min: Number.NaN, max: t })).toEqual({ ticks: [], labels: [] })
  })

  it('steps by milliseconds inside a second, and keeps to count over millennia', () => {
    expect(labels('2024-06-03T14:00:00.100Z', '2024-06-03T14:00:00.400Z', 4)).toEqual([
      '2024-06-03 14:00:00.100',
      '14:00:00.200',
      '14:00:00.300',
      '14:00:00.400',
    ])
    const wide = timeTicks(
      { min: at('0001-01-01T00:00:00Z'), max: at('9999-01-01T00:00:00Z') },
      5,
    )
    expect(wide.ticks.length).toBeLessThanOrEqual(5)
  })

  it('spells a year past 9999 whole, and steps a fortnight from a Monday', () => {
    const far = Date.UTC(56000, 0, 1)
    expect(timeTicks({ min: far, max: far + 6 * 366 * 86_400_000 }, 6).labels[0]).toBe('56000')
    // 40 days, four ticks: fortnights on Mondays, not one month tick.
    const fortnights = labels('2024-06-02T00:00Z', '2024-07-12T00:00Z', 4)
    expect(fortnights.length).toBeGreaterThan(1)
    for (const day of fortnights) expect(new Date(`${day}T00:00Z`).getUTCDay()).toBe(1)
  })

  it('keeps a fortnight on the same Mondays while the window pans', () => {
    const before = labels('2024-06-02T00:00Z', '2024-07-12T00:00Z', 4)
    const panned = labels('2024-06-05T00:00Z', '2024-07-15T00:00Z', 4)
    const shared = before.filter((d) => panned.includes(d))
    expect(shared.length).toBeGreaterThan(0)
    expect(panned.filter((d) => d <= before.at(-1)!)).toEqual(shared)
  })

  it('draws at most count ticks, even where count steps fit the window exactly', () => {
    for (const [min, max] of [
      ['2024-06-03T14:00:00Z', '2024-06-03T14:00:04Z'],
      ['2024-06-03T00:00:00Z', '2024-06-08T00:00:00Z'],
      ['2024-06-03T14:00:00.000Z', '2024-06-03T14:00:00.005Z'],
    ] as const) {
      expect(labels(min, max, 5).length).toBeLessThanOrEqual(5)
    }
  })

  it('takes one tick over count rather than a lone tick where no step gives two', () => {
    // 4.95 s asking for two: 2 s steps give three ticks, 5 s steps one.
    expect(labels('2024-06-03T13:59:59.775Z', '2024-06-03T14:00:04.725Z', 2)).toEqual([
      '2024-06-03 14:00:00',
      '14:00:02',
      '14:00:04',
    ])
  })

  it('never leaves a window without a tick where a coarser step would skip it', () => {
    // 6.4 days asking for two: weekly steps miss it, 2-day steps give three.
    expect(labels('2024-07-08T10:07Z', '2024-07-14T20:48Z', 2).length).toBeGreaterThan(1)
    // 12 days asking for five.
    expect(labels('2024-07-01T00:00Z', '2024-07-13T00:00Z', 5).length).toBeGreaterThan(1)
  })

  it('dates the first tick after midnight on a sub-minute axis', () => {
    expect(labels('2024-06-03T23:59:30Z', '2024-06-04T00:00:30Z', 5)).toEqual([
      '2024-06-03 23:59:30',
      '23:59:45',
      '2024-06-04 00:00:00',
      '00:00:15',
      '00:00:30',
    ])
  })
})
