import { describe, expect, it } from 'vitest'
import { ID_COLUMN_NAME } from '../../core/ids'
import { schemaOf } from './suggestionTables'
import type { Chain, OrphanChains } from './chains'
import type { LinkContact } from './parentTables'
import {
  CHAIN_FIELDS,
  LINK_FIELDS,
  chainsFromTables,
  chainsTable,
  linkCandidates,
  linksTable,
} from './parentTables'
import type { PublishedEnd, TipRow } from './searchTips'

const TIP: TipRow = { neuronId: '100', endUid: 7, nm: [0, 0, 0], eTip: 0.5, row: 7 }

/**
 * An end with two candidates, published in the assessor's order (row 1 first), as
 * `publishedEnd` leaves one: `order` indexes the rows, `conf` is in row order.
 */
function end(): PublishedEnd {
  return {
    end: {
      tip: 0,
      rows: 2,
      candRoot: BigUint64Array.from([201n, 202n]),
      repSupervoxel: BigUint64Array.from([9001n, 0n]),
      tipSupervoxel: 8001n,
      columns: {
        n_l2: Float64Array.from([3, 500]),
        enclosed: Float64Array.from([0.1, 0.9]),
        contact_x_nm: Float64Array.from([10, 40]),
        contact_y_nm: Float64Array.from([20, 50]),
        contact_z_nm: Float64Array.from([30, Number.NaN]),
        min_dist_um: Float64Array.from([0.1, 0.2]),
      },
    } as unknown as PublishedEnd['end'],
    order: Int32Array.from([1, 0]),
    scores: {
      columns: { conf: Float64Array.from([0.2, 0.6]) },
    } as unknown as PublishedEnd['scores'],
  }
}

describe('what one end offers the walk', () => {
  it('lists candidates in published order, each with its cells and contact', () => {
    const offered = linkCandidates(end(), TIP, 'model:r@1/a@2')
    expect(offered.map((one) => [one.id, one.conf, one.organelle, one.l2Chunks])).toEqual([
      ['202', 0.6, true, 500],
      ['201', 0.2, false, 3],
    ])
    expect(offered[1]!.ref).toEqual({
      endUid: 7,
      conf: 0.2,
      contactNm: [10, 20, 30],
      minDistUm: 0.1,
      candSv: '9001',
      tipSv: '8001',
      l2Chunks: 3,
      nucleus: null,
      // What a verdict on it sends: the run, its place in the list, the end and its numbers.
      source: 'model:r@1/a@2',
      rank: 2,
      tipNm: [0, 0, 0],
      q: null,
      r: null,
      pTip: null,
      organelle: false,
    })
    // A contact with a missing axis is no contact; a supervoxel of 0 is none.
    expect(offered[0]!.ref).toMatchObject({ contactNm: null, candSv: null })
  })
})

const contact = (candidate: string, conf = 0.5): LinkContact => ({
  endUid: 1,
  conf,
  contactNm: [1, 2, 3],
  minDistUm: 0.1,
  candSv: '9',
  tipSv: null,
  l2Chunks: candidate === '900' ? 400 : 2,
  nucleus: candidate === '900' ? true : null,
  source: 'model:r@1/a@2',
  rank: 1,
  tipNm: [4, 5, 6],
  q: 0.7,
  r: null,
  pTip: 0.9,
  organelle: null,
})

const CHAIN: Chain<LinkContact> = {
  orphan: '100',
  path: ['100', '201', '900'],
  links: [
    { from: '100', to: '201', conf: 0.8, refs: [contact('201', 0.8)] },
    { from: '201', to: '900', conf: 0.5, refs: [contact('900'), contact('900', 0.3)] },
  ],
  parent: '900',
  score: 0.4,
  weakest: 0.5,
}
const DONE: OrphanChains<LinkContact> = { orphan: '100', chains: [CHAIN], searches: 2 }

describe('the tables', () => {
  it('has the schema inference promises, before and after a run (invariant 3)', () => {
    for (const states of [[], [{ orphan: '100', result: DONE }]] as const) {
      expect(chainsTable(states).schema).toEqual(schemaOf(CHAIN_FIELDS))
      expect(linksTable(states).schema).toEqual(schemaOf(LINK_FIELDS))
    }
  })

  it('writes a chain, an orphan with none, one waiting and one never searched', () => {
    const table = chainsTable([
      { orphan: '100', result: DONE },
      { orphan: '101', result: { orphan: '101', chains: [], reason: 'budget', searches: 20 } },
      { orphan: '102', waiting: true },
      { orphan: '103', never: 'not a root at any moment' },
    ])
    expect(table.data[ID_COLUMN_NAME]).toEqual(['100', '101', '102', '103'])
    expect(table.data['path']).toEqual(['100/201/900', null, null, null])
    expect(table.data['parent_l2']).toEqual([400, null, null, null])
    expect(table.data['parent_by']).toEqual(['nucleus', null, null, null])
    expect(table.data['reason']).toEqual([null, 'budget', null, 'not a root at any moment'])
    expect(table.data['searched']).toEqual([true, true, null, false])
  })

  it('leaves `searched` empty on a best chain whose alternatives are still to search', () => {
    const states = [{ orphan: '100', result: DONE, more: true }] as const
    const table = chainsTable(states)
    expect(table.data['path']).toEqual(['100/201/900'])
    expect(table.data['searched']).toEqual([null])
    // Its links are listed as a finished orphan's are: the chain is final.
    expect(linksTable(states).length).toBe(3)
  })

  it('writes one row per contact of every link', () => {
    const table = linksTable([
      { orphan: '100', result: DONE },
      { orphan: '102', waiting: true },
    ])
    expect(table.data['step']).toEqual([1, 2, 2])
    expect(table.data['listing']).toEqual([1, 1, 2])
    expect(table.data['from']).toEqual(['100', '201', '201'])
    expect(table.data['contact_z']).toEqual([3, 3, 3])
  })
})

describe('a rejected chain found again', () => {
  const REJECTED: Chain<LinkContact> = {
    ...CHAIN,
    path: ['100', '950'],
    links: [{ from: '100', to: '950', conf: 0.9, refs: [contact('950', 0.9)] }],
    parent: '950',
    score: 0.9,
    weakest: 0.9,
  }
  const states = [{ orphan: '100', result: { ...DONE, rejected: [REJECTED] } }]

  it('is listed among the chains by score, marked, with no rank', () => {
    const table = chainsTable(states)
    expect(table.data['path']).toEqual(['100/950', '100/201/900'])
    expect(table.data['rank']).toEqual([null, 1])
    expect(table.data['rejected']).toEqual([true, false])
    expect(linksTable(states).data['path']).toContain('100/950')
    expect(chainsFromTables(table, linksTable(states))).toEqual([REJECTED, CHAIN])
  })

  it('is listed where it is all the orphan has, with why it has no other', () => {
    const none = [
      {
        orphan: '100',
        result: {
          orphan: '100',
          chains: [],
          reason: 'rejected' as const,
          searches: 1,
          rejected: [REJECTED],
        },
      },
    ]
    const table = chainsTable(none)
    expect([table.data['path'], table.data['reason']]).toEqual([['100/950'], ['rejected']])
  })
})

describe('reading the tables back', () => {
  it('gives the chains the tables were written from (invariant 3)', () => {
    const states = [
      { orphan: '100', result: DONE },
      {
        orphan: '101',
        result: { orphan: '101', chains: [], reason: 'budget' as const, searches: 20 },
      },
    ]
    const back = chainsFromTables(chainsTable(states), linksTable(states))
    expect(back).toEqual([CHAIN])
  })

  it('drops a chain missing a link', () => {
    const states = [{ orphan: '100', result: DONE }]
    const links = linksTable(states)
    const kept = { ...links, data: { ...links.data }, length: 1 }
    for (const name of Object.keys(kept.data)) kept.data[name] = links.data[name]!.slice(0, 1)
    expect(chainsFromTables(chainsTable(states), kept)).toEqual([])
  })
})
