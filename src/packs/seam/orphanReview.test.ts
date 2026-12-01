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
  currentTable,
  decodeChainVerdicts,
  encodeChainVerdicts,
  nextToJudge,
  orphanRows,
  rejectedByOrphan,
  rejectedTable,
  rejectedText,
  shownChain,
  withChainVerdict,
} from './orphanReview'
import type { ChainVerdict } from './orphanReview'
import { chain } from './__fixtures__/orphanChains'
import { chainContactLayer } from './scene'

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
    expect(nextToJudge(ROWS, none, 0)).toBe(3)
    expect(nextToJudge(ROWS, none, 3)).toBe(0)
    const both = new Map<string, ChainVerdict>([
      ['1/901', 'unsure'],
      ['4/902', 'reject'],
    ])
    expect(nextToJudge(ROWS, both, 0)).toBeUndefined()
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

  it('maps every merge of every listed chain, by rank and never by verdict', () => {
    const { layer, drawn, dropped } = chainContactLayer(ROWS, 'merges')
    const points = layer['annotations'] as { id: string; props: string[] }[]
    expect(points.map((one) => one.id)).toEqual([
      '1/5/900#1',
      '1/5/900#2',
      '1/901#1',
      '4/902#1',
    ])
    expect([drawn, dropped]).toEqual([4, 0])
    // The best chain of an orphan in one ink, its others in another.
    expect(points[0]!.props).toEqual(points[3]!.props)
    expect(points[2]!.props).not.toEqual(points[0]!.props)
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
