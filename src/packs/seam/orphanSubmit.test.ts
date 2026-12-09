import { describe, expect, it } from 'vitest'
import { DEFAULT_CAVE_SERVER } from '../../data/cave/deployments'
import { decodeRecord } from './mergeRecord'
import { NOTHING_FOLLOWED } from './orphanFollow'
import type { PlanRefusal, PlannedMerge, ReadyPlan, RejectedMerge } from './mergePlan'
import { acceptedTree } from './mergePlan'
import type { ChainVerdict } from './orphanReview'
import { orphanRows } from './orphanReview'
import {
  orphanMergeRows,
  orphanSubmit,
  submitStanding,
  tickRow,
  tickedMerges,
} from './orphanSubmit'
import type { OrphanState } from './parentTables'
import { chainsTable, linksTable } from './parentTables'
import { acceptedPieces, tipsOf } from './reviewQueue'
import { chain, withAnchors } from './__fixtures__/orphanChains'

/** No root edited since: the currency check answered nothing. */
const NONE_EDITED = () => false

const RESULT = (orphan: string, paths: string[][]): OrphanState => ({
  orphan,
  result: { orphan, chains: paths.map((path) => chain(path)), searches: 3 },
})

/** Two orphans into 900 through a shared piece 5, one into 901, one held back with a conflict. */
const STATES = [
  RESULT('1', [['1', '5', '900']]),
  RESULT('2', [['2', '5', '900']]),
  RESULT('3', [['3', '901']]),
]
const ROWS = orphanRows(chainsTable(STATES), linksTable(STATES))
const ALL = new Map<string, ChainVerdict>([
  ['1/5/900', 'accept'],
  ['2/5/900', 'accept'],
  ['3/901', 'accept'],
])

describe('the queue Submit plans', () => {
  it('turns each chain around: a tip on the root merged onto, its piece the candidate', () => {
    const submit = orphanSubmit(ROWS, ALL, NOTHING_FOLLOWED, NONE_EDITED)
    expect(submit.parents).toEqual(['900', '901'])
    expect(submit.conflicting.size).toBe(0)
    const merges = submit.queue.map((tip) => [
      tip.seed,
      tip.neuronId,
      tip.candidates[0]!.candidateId,
    ])
    expect(merges).toEqual([
      ['900', '5', '1'],
      ['900', '900', '5'],
      ['900', '5', '2'],
      ['901', '901', '3'],
    ])
    expect([...submit.verdicts.keys()].sort()).toEqual(['5/1', '5/2', '900/5', '901/3'])
    // Nothing SEAM scored is sent to its verdict log from here.
    expect(submit.queue.every((tip) => tip.source === undefined)).toBe(true)
  })

  it('is a tree Proofread Merges’ plan merges from the parent outwards', () => {
    const submit = orphanSubmit(ROWS, ALL, NOTHING_FOLLOWED, NONE_EDITED)
    const { pathOf } = acceptedTree(
      acceptedPieces(tipsOf(submit.queue, '900'), submit.verdicts),
      ['900'],
    )
    // `pathOf` is what lies between a piece and the parent, nearest first.
    expect(pathOf.get('5')).toEqual([])
    expect(pathOf.get('1')).toEqual(['5'])
    expect(pathOf.get('2')).toEqual(['5'])
  })

  it('carries a piece’s own size, read off the link that took it in', () => {
    const states = [
      {
        orphan: '1',
        result: {
          orphan: '1',
          searches: 2,
          chains: [
            {
              ...chain(['1', '5', '900']),
              links: chain(['1', '5', '900']).links.map((link, i) => ({
                ...link,
                refs: [
                  {
                    ...link.refs[0]!,
                    endUid: 40 + i,
                    candSv: `o${i}`,
                    tipSv: `p${i}`,
                    l2Chunks: 10 + i,
                  },
                ],
              })),
            },
          ],
        },
      },
    ]
    const submit = orphanSubmit(
      orphanRows(chainsTable(states), linksTable(states)),
      new Map([['1/5/900', 'accept']]),
      NOTHING_FOLLOWED,
      NONE_EDITED,
    )
    const onto5 = submit.queue.find((tip) => tip.neuronId === '5')!
    // 5's size is on the link that took 5 in; the orphan has none.
    expect(submit.queue.find((tip) => tip.neuronId === '900')!.candidates[0]!.l2Chunks).toBe(10)
    expect(onto5.candidates[0]!.l2Chunks).toBeUndefined()
    // The contact's two sides turn around with the merge, and the end is the one that found it.
    expect(onto5).toMatchObject({ endUid: 40, tipSv: 'o0' })
    expect(onto5.candidates[0]!.candSv).toBe('p0')
  })

  it('holds back chains that would join two parents', () => {
    const states = [RESULT('1', [['1', '5', '900']]), RESULT('2', [['2', '5', '901']])]
    const submit = orphanSubmit(
      orphanRows(chainsTable(states), linksTable(states)),
      new Map([
        ['1/5/900', 'accept'],
        ['2/5/901', 'accept'],
      ]),
      NOTHING_FOLLOWED,
      NONE_EDITED,
    )
    expect(submit.parents).toEqual([])
    expect(submit.queue).toEqual([])
    expect([...submit.conflicting].sort()).toEqual(['1/5/900', '2/5/901'])
  })

  it('counts the accepted chains reaching each parent', () => {
    expect(orphanSubmit(ROWS, ALL, NOTHING_FOLLOWED, NONE_EDITED).perParent).toEqual(
      new Map([
        ['900', 2],
        ['901', 1],
      ]),
    )
  })
})

describe('where the work stands', () => {
  const scope = { deployment: DEFAULT_CAVE_SERVER, datastack: 'test_stack' }

  it('counts each parent’s pieces left, and marks a chain merged, by one reading', () => {
    const submit = orphanSubmit(ROWS, ALL, NOTHING_FOLLOWED, NONE_EDITED)
    expect(submitStanding(submit, [], scope)).toEqual({
      standings: [
        { parent: '900', left: 3 },
        { parent: '901', left: 1 },
      ],
      merged: new Set(),
      locked: new Set(),
    })
    const record = decodeRecord(
      JSON.stringify([
        {
          deployment: DEFAULT_CAVE_SERVER,
          datastack: 'test_stack',
          reviewedRoot: '901',
          candidateRoot: '3',
          endUid: 3,
          neuronRoot: '901',
          neuron: { supervoxel: '11', positionNm: [1, 2, 3] },
          candidate: { supervoxel: '12', positionNm: [1, 2, 3] },
          at: '2026-11-30T10:00:00.000Z',
          outcome: 'merged',
          newRoot: '999',
        },
      ]),
    )
    const now = submitStanding(submit, record, scope)
    expect(now.standings[1]).toEqual({ parent: '901', left: 0 })
    expect([...now.merged]).toEqual(['3/901'])
    expect([...now.locked]).toEqual(['3/901'])
    // With the Dataset away, the record is read for the datastack it names: the locks hold.
    expect([...submitStanding(submit, record, undefined).locked]).toEqual(['3/901'])
  })
})

/** The overlay's rows: one per accepted chain, merged whole or not at all (user, 2026-12-05). */
describe('the rows Submit lists', () => {
  /** A planned merge, with what the rows read: its piece and the piece it waits for. */
  const planned = (candidateRoot: string, parent?: string) =>
    ({ candidateRoot, ...(parent ? { parent, needs: parent } : {}) }) as PlannedMerge
  const refusal = (candidateRoot: string, reason: PlanRefusal) =>
    ({
      candidateRoot,
      rows: [],
      reason,
      message: `${candidateRoot} ${reason}`,
    }) as RejectedMerge
  const plan = (
    reviewedRoot: string,
    merges: PlannedMerge[],
    rejected: RejectedMerge[] = [],
  ): ReadyPlan => ({
    ...({} as ReadyPlan),
    reviewedRoot,
    currentRoot: reviewedRoot,
    merges,
    rejected,
  })
  const CHAINS = [chain(['1', '5', '900']), chain(['2', '5', '900']), chain(['3', '901'])]
  const P900 = plan('900', [planned('5'), planned('1', '5'), planned('2', '5')])

  it('lists a chain ready with its merges from the parent outwards, or refused with why', () => {
    const rows = orphanMergeRows(CHAINS, [P900, plan('901', [], [refusal('3', 'outdated')])])
    expect(rows.map((row) => [row.key, row.state])).toEqual([
      ['1/5/900', 'ready'],
      ['2/5/900', 'ready'],
      ['3/901', 'refused'],
    ])
    expect(rows[0]!.merges.map((m) => m.candidateRoot)).toEqual(['5', '1'])
    expect(rows[2]).toMatchObject({ piece: '3', reason: 'outdated', message: '3 outdated' })
  })

  it('refuses the whole chain for one piece, naming the cause, not its effect', () => {
    const p900 = plan('900', [planned('5'), planned('2', '5')], [refusal('1', 'no-contact')])
    const rows = orphanMergeRows(CHAINS.slice(0, 2), [p900])
    expect(rows[0]).toMatchObject({ state: 'refused', piece: '1', reason: 'no-contact' })
    expect(rows[1]!.state).toBe('ready')
    // Refused nearer the parent, the pieces beyond are refused for it: the nearer is the cause.
    const deep = plan('900', [], [refusal('5', 'outdated'), refusal('1', 'parent-refused')])
    expect(orphanMergeRows(CHAINS.slice(0, 1), [deep])[0]).toMatchObject({
      piece: '5',
      reason: 'outdated',
    })
  })

  it('leaves out a chain already in its parent, and keeps one partly in', () => {
    const p900 = plan('900', [planned('1')], [refusal('5', 'already-merged')])
    const rows = orphanMergeRows(CHAINS.slice(0, 1), [p900])
    expect(rows).toMatchObject([{ state: 'ready' }])
    expect(rows[0]!.merges.map((m) => m.candidateRoot)).toEqual(['1'])
    const done = plan(
      '900',
      [],
      [refusal('5', 'already-merged'), refusal('1', 'already-merged')],
    )
    expect(orphanMergeRows(CHAINS.slice(0, 1), [done])).toEqual([])
  })

  it('refuses the chains of a parent whose check could not be made, saying why', () => {
    const rows = orphanMergeRows(CHAINS, [P900], new Map([['901', 'The server is away.']]))
    expect(rows[2]).toMatchObject({
      state: 'refused',
      plan: undefined,
      message: 'The server is away.',
    })
  })

  it('refuses a chain that would join its parent to another neuron under review', () => {
    const into901 = { ...planned('5'), pieceRoot: '901' } as PlannedMerge
    const p900 = plan('900', [into901, planned('1', '5')])
    const rows = orphanMergeRows(CHAINS.slice(0, 1), [p900, plan('901', [])])
    expect(rows[0]).toMatchObject({ state: 'refused', piece: '5', reason: 'joins-neuron' })
    const flagged = plan('900', [{ ...planned('5'), joinsNeuron: true }, planned('1', '5')])
    expect(orphanMergeRows(CHAINS.slice(0, 1), [flagged])[0]).toMatchObject({
      reason: 'joins-neuron',
    })
  })

  it('refuses a chain whose joined piece goes in with a refused one', () => {
    const joined = {
      ...refusal('1', 'joined'),
      onto: '7',
    } as RejectedMerge
    const p900 = plan('900', [planned('5')], [joined, refusal('7', 'outdated')])
    expect(orphanMergeRows(CHAINS.slice(0, 1), [p900])[0]).toMatchObject({
      state: 'refused',
      piece: '7',
      reason: 'outdated',
    })
  })

  it('sends the ticked chains’ merges in plan order, with what they wait for', () => {
    const rows = orphanMergeRows(CHAINS.slice(0, 2), [P900])
    const sent = (keys: string[]) =>
      tickedMerges(rows, new Set(keys)).map((m) => m.candidateRoot)
    expect(sent(['2/5/900'])).toEqual(['5', '2'])
    expect(sent(['2/5/900', '1/5/900'])).toEqual(['5', '1', '2'])
    expect(sent([])).toEqual([])
  })

  /** On a shared tree, `piecesOf` can place a piece of one chain onto a piece of another. */
  it('ticks the chain a chain needs with it, and refuses one that needs a refused chain', () => {
    const across = plan('900', [planned('5'), planned('6', '5'), planned('4', '6')])
    const [first, second] = orphanMergeRows(
      [chain(['5', '900']), chain(['4', '6', '900'])],
      [across],
    )
    expect(second).toMatchObject({ state: 'ready', needs: ['5/900'] })
    expect([...tickRow([first!, second!], new Set(), '4/6/900', true)].sort()).toEqual([
      '4/6/900',
      '5/900',
    ])
    expect([
      ...tickRow([first!, second!], new Set(['5/900', '4/6/900']), '5/900', false),
    ]).toEqual([])
    expect(
      tickedMerges([first!, second!], new Set(['5/900', '4/6/900'])).map(
        (m) => m.candidateRoot,
      ),
    ).toEqual(['5', '6', '4'])
    // 5 is planned, but its chain is refused for its orphan 3: the chain needing 5 goes neither.
    const refused3 = plan(
      '900',
      [planned('5'), planned('6', '5'), planned('4', '6')],
      [refusal('3', 'no-contact')],
    )
    const rows = orphanMergeRows(
      [chain(['3', '5', '900']), chain(['4', '6', '900'])],
      [refused3],
    )
    expect(rows[0]).toMatchObject({ state: 'refused', piece: '3' })
    expect(rows[1]).toMatchObject({ state: 'refused', piece: '5', reason: 'parent-refused' })
  })
})

/** Edits followed since the search (`orphanFollow.ts`): Submit plans the chains as they stand. */
describe('after an edit is followed', () => {
  /** A chain along `path`, link `i`'s contacts `<orphan>:t<i>` and `<orphan>:c<i>`. */
  const anchored = (path: string[]) =>
    withAnchors(chain(path), (i, side) => `${path[0]}:${side === 'tip' ? 't' : 'c'}${i}`)
  const rows = [
    { orphan: '1', chains: [anchored(['1', '5', '900'])], searched: true },
    { orphan: '3', chains: [anchored(['3', '900'])], searched: true },
  ]
  const accepts = new Map<string, ChainVerdict>([
    ['1/5/900', 'accept'],
    ['3/900', 'accept'],
  ])

  it('plans each chain into the part of a split parent it meets, keyed as found', () => {
    const followed = {
      retired: new Set(['900']),
      roots: new Map([
        ['1:c1', '910'],
        ['3:c0', '920'],
      ]),
    }
    const submit = orphanSubmit(rows, accepts, followed, NONE_EDITED)
    expect([...submit.parents].sort()).toEqual(['910', '920'])
    expect(submit.accepted.map((one) => one.found)).toEqual(['1/5/900', '3/900'])
    expect(submit.queue.map((tip) => tip.seed).sort()).toEqual(['910', '910', '920'])
  })

  it('plans no merge of a broken chain, and lists it refused with the piece that broke it', () => {
    const followed = {
      retired: new Set(['5']),
      roots: new Map([
        ['1:c0', '50'],
        ['1:t1', '51'],
      ]),
    }
    const submit = orphanSubmit(rows, accepts, followed, NONE_EDITED)
    expect(submit.parents).toEqual(['900'])
    expect(submit.queue.every((tip) => tip.candidates[0]!.candidateId === '3')).toBe(true)
    const [broken] = orphanMergeRows(submit.accepted, [])
    expect(broken).toMatchObject({
      key: '1/5/900',
      state: 'refused',
      piece: '5',
      reason: 'broken',
    })
  })
})
