import { describe, expect, it } from 'vitest'

import { parseRows, pickRows, rowsOf } from './setRows'

const LIST = ['a', 'b', 'c', 'd', 'e']
const pick = (text: string) => {
  const parsed = parseRows(text)
  if ('error' in parsed) throw new Error(parsed.error)
  return parsed.ranges ? pickRows(LIST, parsed.ranges) : { ids: LIST, beyond: 0 }
}

describe('Rows', () => {
  it('is every row where empty', () => {
    expect(parseRows('')).toEqual({ ranges: undefined })
    expect(parseRows('  ')).toEqual({ ranges: undefined })
  })

  it('reads ranges and single rows, 1-based and inclusive, in the list’s order, each once', () => {
    expect(pick('2-3').ids).toEqual(['b', 'c'])
    expect(pick('4, 1-2').ids).toEqual(['a', 'b', 'd'])
    expect(pick('1-3 2-4').ids).toEqual(['a', 'b', 'c', 'd'])
    expect(pick('4-').ids).toEqual(['d', 'e'])
    // As pasted from a message: spaces around the hyphen, or a dash.
    expect(pick('2 - 3').ids).toEqual(['b', 'c'])
    expect(pick('2–3, 5').ids).toEqual(['b', 'c', 'e'])
  })

  it('counts rows asked for past the end, and takes the rest', () => {
    expect(pick('4-7')).toEqual({ ids: ['d', 'e'], beyond: 2 })
    expect(pick('9-10')).toEqual({ ids: [], beyond: 2 })
    expect(pick('3-')).toEqual({ ids: ['c', 'd', 'e'], beyond: 0 })
    // Overlapping ranges past the end count each row once.
    expect(pick('4-8, 6-9')).toEqual({ ids: ['d', 'e'], beyond: 4 })
  })

  it('refuses what is not a row or a range, in a sentence naming it', () => {
    for (const text of ['0', '3-1', 'a-b', '1-2-3', '-4', '1--3']) {
      const parsed = parseRows(text)
      expect('error' in parsed && parsed.error).toMatch(/`Rows` cannot read/)
    }
  })

  it('refuses numbers written with thousands separators, rather than reading other rows', () => {
    for (const text of ['1,001-1,200', '2,000', '5, 1,500-2,000']) {
      const parsed = parseRows(text)
      expect('error' in parsed && parsed.error).toMatch(/without thousands separators/)
    }
    // A plain list of rows is still a list.
    expect(pick('1,2, 3').ids).toEqual(['a', 'b', 'c'])
    const leadingZero = parseRows('001-2')
    expect('error' in leadingZero && leadingZero.error).toMatch(/cannot read “001-2”/)
  })

  it('warns about rows past the end on a run, and throws on what it cannot read', () => {
    const said: string[] = []
    expect(rowsOf({ rows: '5-6' }, LIST, 'orphans', (m) => said.push(m))).toEqual(['e'])
    expect(said[0]).toMatch(/asks for 1 row past the end of the set, which lists 5 orphans/)
    // An open range starting past the end takes nothing, and says so.
    said.length = 0
    expect(rowsOf({ rows: '9-' }, LIST, 'orphans', (m) => said.push(m))).toEqual([])
    expect(said[0]).toMatch(/takes none of the 5 orphans the set lists/)
    expect(() => rowsOf({ rows: 'x' }, LIST, 'orphans', () => {})).toThrow(/cannot read “x”/)
    // Every row is no cut at all.
    expect(rowsOf({ rows: '' }, LIST, 'orphans', () => {})).toBeUndefined()
  })
})
