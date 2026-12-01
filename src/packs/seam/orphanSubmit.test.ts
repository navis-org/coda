import { describe, expect, it } from 'vitest'
import { DEFAULT_CAVE_SERVER } from '../../data/cave/deployments'
import { decodeRecord } from './mergeRecord'
import { acceptedTree } from './mergePlan'
import type { ChainVerdict } from './orphanReview'
import { orphanRows } from './orphanReview'
import { orphanSubmit, submitStanding } from './orphanSubmit'
import type { OrphanState } from './parentTables'
import { chainsTable, linksTable } from './parentTables'
import { acceptedPieces, tipsOf } from './reviewQueue'
import { chain } from './__fixtures__/orphanChains'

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
    const submit = orphanSubmit(ROWS, ALL)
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
    const submit = orphanSubmit(ROWS, ALL)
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
    )
    expect(submit.parents).toEqual([])
    expect(submit.queue).toEqual([])
    expect([...submit.conflicting].sort()).toEqual(['1/5/900', '2/5/901'])
  })

  it('counts the accepted chains reaching each parent', () => {
    expect(orphanSubmit(ROWS, ALL).perParent).toEqual(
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
    const submit = orphanSubmit(ROWS, ALL)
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
