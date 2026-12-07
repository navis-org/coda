/**
 * The `time` dtype in both documents. A Filter on a time column: the typed value is read as the canvas
 * reads it (`parseTime`, UTC) and compared as an instant, with a missing time kept by `!=` alone.
 * The lines were run in pandas 2.3 and R 4.4 against the canvas (2026-12-07). R compares whole
 * milliseconds: one instant parsed two ways differs in the last bits of a double there.
 */

import { describe, expect, it } from 'vitest'

import { filterComparison } from './plans/table'
import { pyFilterMask } from './python/emitters/table'
import { pyTimeBucket } from './python/py'
import { rTimeBucket } from './r/r'
import { rFilterPredicate } from './r/emitters/table'
import { filterMasks } from './python/emitters/tableFilters'
import { filterPredicates } from './r/emitters/tableFilters'
import { column, tableSchema } from '../core/types'
import type { FieldTerm } from '../data/terms'

const compare = (op: string, value: string) =>
  filterComparison({ op, value }, 'when', 'time', 'ge')

describe('a filter on a time column', () => {
  it('compares pandas against a zoned Timestamp', () => {
    expect(pyFilterMask('df', compare('ge', '2024-06-01'))).toEqual({
      mask: "df['when'] >= pd.Timestamp('2024-06-01', tz='UTC')",
      notes: [],
    })
  })

  it('compares R in whole milliseconds, keeping a missing time under != as the canvas does', () => {
    expect(rFilterPredicate(compare('lt', '2024-06-01T14:00:00+02:00'))).toEqual({
      predicate: 'round(as.numeric(`when`) * 1000) < 1717243200000',
      notes: [],
    })
    expect(rFilterPredicate(compare('ne', '2024-06-01'))).toEqual({
      predicate: 'is.na(`when`) | round(as.numeric(`when`) * 1000) != 1717200000000',
      notes: [],
    })
  })
})

describe('a header filter on a time column', () => {
  const schema = tableSchema(column('when', 'time'))
  const term = (op: FieldTerm['op'], value: string): FieldTerm => ({
    kind: 'field',
    field: 'when',
    op,
    value,
    negate: false,
    ignoreCase: false,
  })

  it('compares as an instant, and matches a regex against the ISO text the canvas tests', () => {
    expect(
      filterMasks('df', [term('ge', '2024-06-01'), term('match', '2024-06')], schema),
    ).toEqual([
      "(df['when'].notna() & (df['when'] >= pd.Timestamp('2024-06-01', tz='UTC')))",
      "(df['when'].notna() & (df['when'].dt.strftime('%Y-%m-%dT%H:%M:%S.%f').str[:-3] + 'Z').str.replace(r'T00:00:00\\.000Z$', '', regex=True).str.replace(r'\\.000Z$', 'Z', regex=True).str.contains('2024-06', regex=True, case=True))",
    ])
    expect(filterPredicates([term('ge', '2024-06-01')], schema)).toEqual([
      '(!is.na(.data[["when"]]) & round(as.numeric(.data[["when"]]) * 1000) >= 1717200000000)',
    ])
  })
})

describe("Group By's time buckets", () => {
  // Each was run in pandas 2.3 and R 4.4 over a Sunday's last millisecond, a Monday midnight, a
  // year's last day, New Year and a leap day, and agreed with `bucketTime` on all of them.
  it('take a time to its bucket as the canvas does, weeks from Monday', () => {
    expect(pyTimeBucket('s', 'week')).toBe(
      "(s.dt.floor('D') - pd.to_timedelta(s.dt.weekday, unit='D'))",
    )
    expect(pyTimeBucket('s', 'month')).toBe(
      "(s.dt.floor('D') - pd.to_timedelta(s.dt.day - 1, unit='D'))",
    )
    expect(pyTimeBucket('s', 'weekday')).toBe(
      "s.dt.weekday.map({0: '1 Mon', 1: '2 Tue', 2: '3 Wed', 3: '4 Thu', 4: '5 Fri', 5: '6 Sat', 6: '7 Sun'})",
    )
    expect(rTimeBucket('x', 'week')).toBe('lubridate::floor_date(x, "week", week_start = 1)')
    expect(rTimeBucket('x', 'year')).toBe('lubridate::floor_date(x, "year")')
  })
})
