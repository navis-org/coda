import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = { whole: 0, byRoot: [] as string[][], countedAt: [] as number[] }
let wholeRows: { pt_root_id: string }[] | undefined
let tableSize = 2
let sizeAsked = 0
let tableMissing = false
let wholeFails = false
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queryWholeTableLive: async (
    _s: string,
    _d: string,
    _at: number,
    _q: unknown,
    counted: Promise<number>,
  ) => {
    calls.whole += 1
    await counted
    if (wholeFails) throw new Error('503')
    return wholeRows
  },
  queryTableLive: async (
    _s: string,
    _d: string,
    _at: number,
    query: { idsIn: { pt_root_id: string[] } },
  ) => {
    calls.byRoot.push(query.idsIn.pt_root_id)
    return query.idsIn.pt_root_id.filter((id) => id === '2').map((id) => ({ pt_root_id: id }))
  },
  materializedCount: async () => {
    sizeAsked += 1
    if (tableMissing) throw new CaveError('no such table', 404)
    return tableSize
  },
  countTable: async (_s: string, _d: string, version: number) => {
    calls.countedAt.push(version)
    return 1
  },
}))
// Versions newest first, each frozen at its own number of milliseconds.
vi.mock('./datastack', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  materializationsFor: async () => [300, 200, 100],
  versionFrozenAt: (_deployment: string, _datastack: string, version: number) => version,
}))
const { nucleiHeldAt, resetNuclei } = await import('./nuclei')
const { CaveError } = await import('./client')

const options = { deployment: 'https://example.org' }

describe('which roots hold a nucleus at a moment', () => {
  beforeEach(() => {
    resetNuclei()
    calls.whole = 0
    calls.byRoot = []
    calls.countedAt = []
    tableSize = 2
    wholeFails = false
    sizeAsked = 0
    tableMissing = false
  })

  it('answers from the whole table, counted at the materialization before the moment', async () => {
    wholeRows = [{ pt_root_id: '2' }, { pt_root_id: '7' }]
    const held = await nucleiHeldAt('s', 'stack', 'nuclei', ['1', '2'], 250, options)
    expect([...held]).toEqual(['2'])
    expect(calls.byRoot).toEqual([])
    expect(calls.countedAt).toEqual([200])
    // Read once for the moment, however many questions follow.
    await nucleiHeldAt('s', 'stack', 'nuclei', ['7'], 250, options)
    expect(calls.whole).toBe(1)
  })

  it('goes root by root where the whole table cannot be trusted, and does not read it again', async () => {
    wholeRows = undefined
    const held = await nucleiHeldAt('s', 'stack', 'nuclei', ['1', '2'], 250, options)
    expect([...held]).toEqual(['2'])
    expect(calls.byRoot).toEqual([['1', '2']])
    // Counted afresh: nothing leaks from the case before (`resetNuclei`).
    expect(calls.countedAt).toEqual([200])
    await nucleiHeldAt('s', 'stack', 'nuclei', ['3'], 250, options)
    expect(calls.whole).toBe(1)
    expect(calls.byRoot).toEqual([['1', '2'], ['3']])
  })
  it('forgets a read the caller cancelled, and still reads it whole for the next', async () => {
    wholeRows = [{ pt_root_id: '2' }]
    const stop = new AbortController()
    stop.abort()
    await expect(
      nucleiHeldAt('s', 'stack', 'nuclei', ['2'], 400, { ...options, signal: stop.signal }),
    ).rejects.toThrow()
    const held = await nucleiHeldAt('s', 'stack', 'nuclei', ['2'], 400, options)
    expect([...held]).toEqual(['2'])
    expect(calls.byRoot).toEqual([])
  })
  it('goes root by root for a table too big to read whole, without reading it', async () => {
    tableSize = 500_000
    wholeRows = [{ pt_root_id: '2' }]
    const held = await nucleiHeldAt('s', 'stack', 'big', ['1', '2'], 250, options)
    expect([...held]).toEqual(['2'])
    expect(calls.whole).toBe(0)
    expect(calls.byRoot).toEqual([['1', '2']])
  })

  it('does not keep a failed read: the next question reads the table again', async () => {
    wholeFails = true
    wholeRows = [{ pt_root_id: '2' }]
    await nucleiHeldAt('s', 'stack', 'nuclei', ['2'], 250, options)
    expect(calls.byRoot).toEqual([['2']])
    wholeFails = false
    const held = await nucleiHeldAt('s', 'stack', 'nuclei', ['2'], 250, options)
    expect([...held]).toEqual(['2'])
    expect(calls.whole).toBe(2)
    expect(calls.byRoot).toEqual([['2']])
  })
  it('keeps a table missing from the materialization as a judgement, not a failure', async () => {
    tableMissing = true
    await nucleiHeldAt('s', 'stack', 'nuclei', ['2'], 250, options)
    await nucleiHeldAt('s', 'stack', 'nuclei', ['3'], 250, options)
    expect(sizeAsked).toBe(1)
    expect(calls.whole).toBe(0)
    expect(calls.byRoot).toEqual([['2'], ['3']])
  })
})
