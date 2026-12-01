import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EvalContext } from '../../core/node'
import { CHAIN_LIMITS } from './chains'
import type * as OpenEnds from './openEnds'

/** Each question the reader puts to the data layer: the roots, and the moment. */
const asked: { ids: string[]; at: number }[] = []
let held = new Set<string>()
let failing: Error | undefined
vi.mock('../../data/cave/nuclei', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  nucleiHeldAt: async (
    _server: string,
    _datastack: string,
    _table: string,
    ids: string[],
    at: number,
  ) => {
    asked.push({ ids: [...ids], at })
    if (failing) throw failing
    return new Set(ids.filter((id) => held.has(id)))
  },
  nucleusTableAt: async () => undefined,
}))
vi.mock('../../data/cave/datastack', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  caveServerFor: async () => 'https://example.org',
}))
vi.mock('./openEnds', async (importOriginal) => ({
  ...(await importOriginal<typeof OpenEnds>()),
  nucleusReadFailure: async (error: unknown) => error,
}))
const { nucleusReader } = await import('./findParents')

const ctx = {
  params: { nucleusTable: 'nuclei', nucleusMinChunks: 10 },
} as unknown as EvalContext
const target = { deployment: 'https://example.org', datastack: 'stack' } as never
const reader = () => nucleusReader(ctx, target, {} as never, CHAIN_LIMITS)
const candidate = (id: string, l2Chunks: number) => ({
  id,
  l2Chunks,
  conf: 0.5,
  organelle: false,
  ref: {} as never,
})

describe('the nucleus lookup for candidates', () => {
  beforeEach(() => {
    asked.length = 0
    held = new Set()
    failing = undefined
  })

  it('asks about the candidates that could hold one, at the search’s moment, once each', async () => {
    held = new Set(['2'])
    const nuclei = reader()
    const marked = await nuclei.mark(
      [candidate('1', 20), candidate('2', 30), candidate('small', 3), candidate('big', 500)],
      1000,
    )
    // Too small to hold one, or a parent already: never asked about, and left unmarked.
    expect(asked).toEqual([{ ids: ['1', '2'], at: 1000 }])
    expect(marked.map((one) => one.nucleus)).toEqual([false, true, undefined, undefined])
    // Known now: the next piece's neighbours are asked about only where they are new.
    await nuclei.mark([candidate('2', 30), candidate('3', 40)], 1000)
    expect(asked.at(-1)).toEqual({ ids: ['3'], at: 1000 })
  })

  it('says the table was refused when it cannot be read', async () => {
    failing = new Error('no such table')
    const nuclei = reader()
    await expect(nuclei.mark([candidate('9', 20)], 1000)).rejects.toThrow('no such table')
    expect(nuclei.refused()).toBe(true)
  })
})
