import { describe, expect, it } from 'vitest'
import { ID_COLUMN_NAME } from '../../core/ids'
import type { LayersValue } from '../../core/values'
import type { EvalContext } from '../../core/node'
import { defaultParams } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import '../../nodes'
import type { Chain, OrphanChains } from './chains'
import type { LinkContact, OrphanState } from './parentTables'
import { chainsTable, linksTable } from './parentTables'
import {
  arrangeRows,
  rowFiltersOf,
  currentTable,
  decodeChainVerdicts,
  encodeChainVerdicts,
  freshChains,
  nextLink,
  nextToJudge,
  orphanRows,
  rejectedByOrphan,
  rejectedTable,
  rejectedText,
  shownChain,
  withChainVerdict,
  unfoundVerdicts,
} from './orphanReview'
import type { ChainVerdict, OrphanRow } from './orphanReview'
import { chain, withAnchors } from './__fixtures__/orphanChains'
import { chainContactLayer } from './scene'
import { encodeFollowed } from './orphanFollow'

const RESULT = (orphan: string, chains: Chain<LinkContact>[]): OrphanChains<LinkContact> => ({
  orphan,
  chains,
  searches: 3,
})
const STATES: OrphanState[] = [
  {
    orphan: '1',
    result: RESULT('1', [chain(['1', '5', '900'], 0.25), chain(['1', '901'], 0.2)]),
  },
  { orphan: '2', result: { orphan: '2', chains: [], reason: 'budget', searches: 20 } },
  { orphan: '3', waiting: true },
  { orphan: '4', result: RESULT('4', [chain(['4', '902'])]) },
]
const ROWS = orphanRows(chainsTable(STATES), linksTable(STATES))

describe('the verdicts', () => {
  it('round-trips, sorted, whatever order they were given in', () => {
    const verdicts = new Map<string, ChainVerdict>([
      ['4/902', 'reject'],
      ['1/5/900', 'accept'],
    ])
    const text = encodeChainVerdicts(verdicts)
    expect(text).toBe('1/5/900=a;4/902=r')
    expect(decodeChainVerdicts(text)).toEqual(new Map([...verdicts].reverse()))
    expect(decodeChainVerdicts('nonsense;1=a;1/2=x')).toEqual(new Map())
  })

  it('clears on a second press, and keeps one accepted chain per orphan', () => {
    let verdicts = withChainVerdict(new Map(), '1/5/900', 'accept')
    expect(withChainVerdict(verdicts, '1/5/900', 'accept').size).toBe(0)
    verdicts = withChainVerdict(verdicts, '4/902', 'accept')
    verdicts = withChainVerdict(verdicts, '1/901', 'accept')
    expect([...verdicts]).toEqual([
      ['4/902', 'accept'],
      ['1/901', 'accept'],
    ])
    // A reject beside an accept stands.
    expect(withChainVerdict(verdicts, '1/5/900', 'reject').get('1/901')).toBe('accept')
  })
})

describe('the rows', () => {
  it('lists each orphan once, with its chains, why it has none, or that it waits', () => {
    expect(
      ROWS.map((row) => [row.orphan, row.chains.length, row.reason, row.searched]),
    ).toEqual([
      ['1', 2, undefined, true],
      ['2', 0, 'budget', true],
      ['3', 0, undefined, null],
      ['4', 1, undefined, true],
    ])
  })

  it('shows the chain the cursor names, else the best', () => {
    expect(shownChain(ROWS[0], '1/901')!.parent).toBe('901')
    expect(shownChain(ROWS[0], 'gone')!.parent).toBe('900')
    expect(shownChain(undefined, '')).toBeUndefined()
  })

  it('moves on to the next orphan with a chain to judge, going round', () => {
    const none = new Map<string, ChainVerdict>()
    expect(nextToJudge(ROWS, none, 0, new Set())).toBe(3)
    expect(nextToJudge(ROWS, none, 3, new Set())).toBe(0)
    const both = new Map<string, ChainVerdict>([
      ['1/901', 'unsure'],
      ['4/902', 'reject'],
    ])
    expect(nextToJudge(ROWS, both, 0, new Set())).toBeUndefined()
  })

  it('comes back to an orphan with chains not looked at since a reject', () => {
    const rejected = new Map<string, ChainVerdict>([
      ['1/5/900', 'reject'],
      ['4/902', 'unsure'],
    ])
    expect(freshChains(ROWS[0]!, rejected, new Set()).map((one) => one.parent)).toEqual(['901'])
    expect(nextToJudge(ROWS, rejected, 3, new Set())).toBe(0)
    // Looked at, or an accept on the orphan: nothing to come back for.
    expect(nextToJudge(ROWS, rejected, 3, new Set(['1/901']))).toBeUndefined()
    const accepted = new Map(rejected).set('1/901', 'accept')
    expect(freshChains(ROWS[0]!, accepted, new Set())).toEqual([])
    // Never rejected: an unsure orphan's chains not looked at are not asked about.
    expect(freshChains(ROWS[3]!, rejected, new Set())).toEqual([])
  })
})

describe('what the card publishes', () => {
  it('colours the chain by part and looks at the merge in view', () => {
    const current = currentTable(chain(['1', '5', '900']), 2)
    expect(current.data[ID_COLUMN_NAME]).toEqual(['1', '5', '900'])
    expect(current.data['part']).toEqual(['candidate', 'accepted', 'neuron'])
    expect(current.data['x']).toEqual([1, 1, 1])
    // Out of range is held to the chain; no chain is an empty scene.
    expect(currentTable(chain(['1', '5', '900']), 9).data['x']).toEqual([1, 1, 1])
    expect(currentTable(undefined, 1).length).toBe(0)
  })

  it('maps the merges of the orphan the card is on, the chain in view apart from its others', () => {
    const row = ROWS[0]!
    const points = chainContactLayer(row, row.chains[1], 'merges')['annotations'] as {
      id: string
      props: string[]
    }[]
    // Orphan 1's two chains, and nothing of orphan 4's.
    expect(points.map((one) => one.id)).toEqual(['1/5/900#1', '1/5/900#2', '1/901#1'])
    expect(points[0]!.props).toEqual(points[1]!.props)
    expect(points[2]!.props).not.toEqual(points[0]!.props)
    // No orphan: nothing drawn.
    expect(chainContactLayer(undefined, undefined, 'merges')['annotations']).toEqual([])
  })

  it('lists what the filters pass, in the order asked for', () => {
    const ids = (rows: readonly { orphan: string }[]) => rows.map((row) => row.orphan)
    const none = new Map<string, ChainVerdict>()
    const any = rowFiltersOf({})
    expect(any).toEqual({ minScore: undefined, verdictFilter: 'any', sortBy: 'order' })
    expect(ids(arrangeRows(ROWS, none, any))).toEqual(['1', '2', '3', '4'])
    // By score, best first; a tie (1 and 4, both 0.25) and the orphans with no chain keep
    // `Chains`' order, the latter last.
    const better: OrphanState = { orphan: '5', result: RESULT('5', [chain(['5', '903'], 0.6)]) }
    const more = [...STATES, better]
    const sorted = arrangeRows(orphanRows(chainsTable(more), linksTable(more)), none, {
      ...any,
      sortBy: 'score',
    })
    expect(ids(sorted)).toEqual(['5', '1', '4', '2', '3'])
    // A floor is asked of the best chain, and an orphan with no chain does not pass one.
    expect(ids(arrangeRows(ROWS, none, rowFiltersOf({ minScore: '0.25' })))).toEqual(['1', '4'])
    expect(ids(arrangeRows(ROWS, none, rowFiltersOf({ minScore: 'x' })))).toHaveLength(4)
    const said = new Map<string, ChainVerdict>([
      ['1/901', 'unsure'],
      // Rejected and passed over by the search: no longer listed among orphan 4's chains.
      ['4/999', 'reject'],
    ])
    const by = (verdictFilter: string) =>
      ids(arrangeRows(ROWS, said, rowFiltersOf({ verdictFilter })))
    expect(by('unsure')).toEqual(['1'])
    expect(by('reject')).toEqual(['4'])
    expect(by('accept')).toEqual([])
    // Not judged: a chain, and no verdict on any chain listed.
    expect(by('none')).toEqual(['4'])
    // A verdict on a path the orphan no longer lists is on nothing its row shows.
    const stale = new Map<string, ChainVerdict>([['4/999', 'unsure']])
    expect(ids(arrangeRows(ROWS, stale, rowFiltersOf({ verdictFilter: 'unsure' })))).toEqual([])
    // The cursor's orphan is listed whatever the filters say, in its place.
    const floor = rowFiltersOf({ minScore: '0.9' })
    expect(ids(arrangeRows(ROWS, none, floor))).toEqual([])
    expect(ids(arrangeRows(ROWS, none, floor, '3'))).toEqual(['3'])
  })

  it('scores an orphan by its best chain not rejected, the rejected one still listed', () => {
    const ids = (rows: readonly { orphan: string }[]) => rows.map((row) => row.orphan)
    // Orphan 1's best (0.25) rejected: its 0.2 is what counts, below 4's 0.25.
    const rejected = new Map<string, ChainVerdict>([['1/5/900', 'reject']])
    const byScore = rowFiltersOf({ sortBy: 'score' })
    expect(ids(arrangeRows(ROWS, rejected, byScore))).toEqual(['4', '1', '2', '3'])
    expect(ids(arrangeRows(ROWS, rejected, rowFiltersOf({ minScore: '0.25' })))).toEqual(['4'])
    // Every chain rejected: none to score, as an orphan with no chain.
    const all = new Map(rejected).set('1/901', 'reject')
    expect(ids(arrangeRows(ROWS, all, rowFiltersOf({ minScore: '0.1' })))).toEqual(['4'])
    // Not judged: a rejected chain kept on the row does not judge the chains found since.
    const notJudged = rowFiltersOf({ verdictFilter: 'none' })
    expect(ids(arrangeRows(ROWS, rejected, notJudged))).toEqual(['1', '4'])
    expect(ids(arrangeRows(ROWS, all, notJudged))).toEqual(['4'])
  })

  it('reads how far the search of an orphan has got', () => {
    const states: OrphanState[] = [
      { orphan: '7', waiting: true, searching: { piece: 2, endsDone: 3, endsTotal: 9 } },
      { orphan: '8', waiting: true },
    ]
    const [on, queued] = orphanRows(chainsTable(states), linksTable(states))
    expect(on!.searching).toEqual({ piece: 2, endsDone: 3, endsTotal: 9 })
    expect(queued!.searching).toBeUndefined()
  })

  it('hands Find Parent Neurons the rejects alone, by orphan', () => {
    const verdicts = new Map<string, ChainVerdict>([
      ['1/5/900', 'reject'],
      ['1/901', 'accept'],
      ['4/902', 'reject'],
    ])
    const table = rejectedTable(rejectedText(verdicts))
    expect(table.data['path']).toEqual(['1/5/900', '4/902'])
    expect(rejectedByOrphan(table)).toEqual(
      new Map([
        ['1', new Set(['1/5/900'])],
        ['4', new Set(['4/902'])],
      ]),
    )
    expect(rejectedByOrphan(undefined)).toEqual(new Map())
  })
})

describe('the node', () => {
  const def = requireNodeDef('seam:reviewOrphans')
  const run = (params: Record<string, unknown>) =>
    def.evaluate!({
      params: { ...defaultParams(def), ...params },
      input: (id: string) =>
        id === 'chains' ? chainsTable(STATES) : id === 'links' ? linksTable(STATES) : undefined,
    } as unknown as EvalContext) as Record<string, unknown>

  it('publishes the cursor’s chain, the map and the rejects', () => {
    const out = run({ orphan: '1', chain: '1/901', verdicts: '1/5/900=r', sent: '1/5/900' })
    expect(
      (out['current'] as { data: Record<string, unknown[]> }).data[ID_COLUMN_NAME],
    ).toEqual(['1', '901'])
    expect((out['layers'] as LayersValue).items).toHaveLength(1)
    expect((out['rejected'] as { data: Record<string, unknown[]> }).data['path']).toEqual([
      '1/5/900',
    ])
  })

  it('names the roots an edit followed since moved the chain to', () => {
    const states: OrphanState[] = [
      {
        orphan: '1',
        result: {
          orphan: '1',
          chains: [
            withAnchors(chain(['1', '901']), (_, side) => (side === 'tip' ? '7000' : '7001')),
          ],
          searches: 1,
        },
      },
    ]
    const followed = encodeFollowed({
      retired: new Set(['901']),
      roots: new Map([['7001', '9010']]),
    })
    const out = def.evaluate!({
      params: { ...defaultParams(def), orphan: '1', followed },
      input: (id: string) =>
        id === 'chains' ? chainsTable(states) : id === 'links' ? linksTable(states) : undefined,
    } as unknown as EvalContext) as Record<string, unknown>
    expect(
      (out['current'] as { data: Record<string, unknown[]> }).data[ID_COLUMN_NAME],
    ).toEqual(['1', '9010'])
  })

  it('keeps `Merges` readable with Find Parent Neurons unwired, and warns', () => {
    const warned: string[] = []
    const out = def.evaluate!({
      params: defaultParams(def),
      input: () => undefined,
      warn: (text: string) => warned.push(text),
    } as unknown as EvalContext) as Record<string, unknown>
    expect(out['merges']).toMatchObject({ kind: 'table' })
    expect(out['current']).toBeUndefined()
    expect(warned[0]).toMatch(/Wire both `Chains` and `Links`/)
  })

  it('answers a reference to `Rejected` from its params alone, as `evaluate` does', () => {
    const params = { ...defaultParams(def), sent: '1/5/900' }
    expect(def.asReference!(params, 'rejected')).toEqual(run(params)['rejected'])
    expect(def.asReference!(params, 'current')).toBeUndefined()
    // Nothing sent answers as nothing wired, so the wire alone re-runs nothing.
    expect(def.asReference!({ ...params, sent: '' }, 'rejected')).toBeUndefined()
  })
})

describe('the link E moves to', () => {
  const three = chain(['1', '2', '3', '900'])

  it('is the next, back to the first after the last', () => {
    expect([1, 2, 3].map((step) => nextLink(three, step))).toEqual([2, 3, 1])
  })

  it('passes a link with no contact, as its disabled button cannot be clicked', () => {
    const blind = {
      ...three,
      links: three.links.map((link, i) =>
        i === 1 ? { ...link, refs: [{ ...link.refs[0]!, contactNm: null }] } : link,
      ),
    }
    expect(nextLink(blind, 1)).toBe(3)
    expect(nextLink(blind, 3)).toBe(1)
  })

  it('is none on a one-link chain, or where there is no chain', () => {
    expect(nextLink(chain(['1', '900']), 1)).toBeUndefined()
    expect(nextLink(undefined, 1)).toBeUndefined()
  })
})

describe('verdicts on chains no longer found', () => {
  const row = (orphan: string, paths: string[][], searched: boolean | null): OrphanRow => ({
    orphan,
    chains: paths.map((path) => chain(path)),
    searched,
  })

  it('lists an accept or unsure on a done orphan whose chains no longer hold its path', () => {
    const rows = [row('1', [['1', '5', '9']], true), row('2', [['2', '8']], null)]
    const verdicts = new Map<string, ChainVerdict>([
      ['1/5/9', 'accept'],
      ['1/6/9', 'accept'],
      ['1/7/9', 'unsure'],
      // A reject passed over is what a reject asks for.
      ['1/4/9', 'reject'],
      // Still being searched: nothing is known yet.
      ['2/3/8', 'accept'],
      // Not listed at all.
      ['3/9', 'accept'],
    ])
    expect(unfoundVerdicts(rows, verdicts, new Set())).toEqual(['1/6/9', '1/7/9'])
    // A chain Submit merged keeps its accept.
    expect(unfoundVerdicts(rows, verdicts, new Set(['1/6/9']))).toEqual(['1/7/9'])
  })
})
