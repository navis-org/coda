import { describe, expect, it } from 'vitest'

import { ID_COLUMN_NAME } from '../../core/ids'
import { column, tableSchema } from '../../core/types'
import { makeTable } from '../../core/values'
import type { Chain } from './chains'
import { chain } from './__fixtures__/orphanChains'
import { clearedRecords, linkRecords, verdictRecords } from './orphanVerdicts'
import type { LinkContact } from './parentTables'
import { candidateLists } from './reviewQueue'
import { candidateFields } from './searchTips'
import { schemaOf } from './suggestionTables'

const SOURCE = 'model:ranker@abc/assessor@def'

/** `chain(path)` with what a record needs on every link: link `i` found at rank `i + 2`. */
function sendable(path: string[]): Chain<LinkContact> {
  const plain = chain(path)
  return {
    ...plain,
    links: plain.links.map((link, i) => ({
      ...link,
      refs: link.refs.map((ref) => ({
        ...ref,
        endUid: 10 + i,
        source: SOURCE,
        rank: i + 2,
        tipNm: [i, 1, 2] as const,
        q: 0.4,
        r: 0.6,
        pTip: 0.9,
      })),
    })),
  }
}

/**
 * Find Parent Neurons' `Candidates` by its **published** column names (`candidateFields`, read
 * back through `tableOf`'s names): rows of (piece searched, end, candidate, rank, conf). Read the
 * way the card reads it (`candidateLists`).
 */
function candidates(rows: [string, number, string, number, number][]) {
  const table = makeTable(
    tableSchema(
      column(ID_COLUMN_NAME, 'str'),
      column('end_uid', 'i64'),
      column('candidateId', 'str'),
      column('rank', 'i64'),
      column('conf', 'f64'),
    ),
    {
      [ID_COLUMN_NAME]: rows.map((r) => r[0]),
      end_uid: rows.map((r) => r[1]),
      candidateId: rows.map((r) => r[2]),
      rank: rows.map((r) => r[3]),
      conf: rows.map((r) => r[4]),
    },
  )
  return candidateLists(table)
}

it('reads `Candidates` by the names Find Parent Neurons publishes', () => {
  const published = schemaOf(candidateFields(true)).columns.map((one) => one.name)
  for (const name of [ID_COLUMN_NAME, 'end_uid', 'candidateId', 'rank', 'conf']) {
    expect(published).toContain(name)
  }
})

describe('what a chain sends to SEAM’s log', () => {
  it('sends every link of a chain as one record, on the piece searched, for its orphan', () => {
    const records = linkRecords(sendable(['1', '5', '900']), 'accept', '1.0')
    expect(records).toEqual([
      expect.objectContaining({
        source: SOURCE,
        neuron: '1',
        piece: '1',
        end_uid: 10,
        candidate: '5',
        rank: 2,
        x: 0,
        q: 0.4,
        p_tip: 0.9,
        verdict: 'accept',
        context: 'orphan',
      }),
      expect.objectContaining({ piece: '5', candidate: '900', end_uid: 11, rank: 3 }),
    ])
  })

  it('leaves out a link from a table written before it carried what a record needs', () => {
    expect(linkRecords(chain(['1', '5', '900']), 'accept', null)).toEqual([])
  })

  it('sends what ranked above each merged link at its end as auto-rejected', () => {
    const table = candidates([
      ['1', 10, '7', 1, 0.8], // above 5 at 1's end
      ['1', 10, '5', 2, 0.6], // the link itself
      ['1', 10, '8', 3, 0.1], // below
      ['1', 99, '9', 1, 0.9], // another end of 1
      ['5', 11, '6', 1, 0.7], // above 900 at 5's end
      ['5', 11, '6', 1, 0.7], // the same, listed again by a second orphan's walk
      ['5', 11, '1', 1, 0.7], // this chain's own orphan: never auto-rejected
      ['5', 11, '42', 1, 0.7], // merged by this Submit on another chain: neither
    ])
    const sent = verdictRecords(
      sendable(['1', '5', '900']),
      'accept',
      table,
      new Set(['42']),
      null,
    )
    expect(sent.map((r) => [r.piece, r.candidate, r.rank, r.conf, r.verdict])).toEqual([
      ['1', '5', 2, 0.5, 'accept'],
      ['1', '7', 1, 0.8, 'auto-rejected'],
      ['5', '900', 3, 0.5, 'accept'],
      ['5', '6', 1, 0.7, 'auto-rejected'],
    ])
  })

  it('sends a one-link chain’s reject, and nothing for a longer one’s or for unsure', () => {
    const none = new Set<string>()
    expect(
      verdictRecords(sendable(['1', '900']), 'reject', undefined, none, null),
    ).toMatchObject([{ verdict: 'reject', candidate: '900' }])
    expect(
      verdictRecords(sendable(['1', '5', '900']), 'reject', undefined, none, null),
    ).toEqual([])
    expect(verdictRecords(sendable(['1', '900']), 'unsure', undefined, none, null)).toEqual([])
    expect(verdictRecords(sendable(['1', '900']), undefined, undefined, none, null)).toEqual([])
  })

  it('takes back what was sent as the same pairs, cleared', () => {
    const sent = verdictRecords(
      sendable(['1', '5', '900']),
      'accept',
      undefined,
      new Set(),
      null,
    )
    const cleared = clearedRecords(sent)
    expect(cleared.map((r) => [r.piece, r.candidate, r.verdict])).toEqual([
      ['1', '5', 'cleared'],
      ['5', '900', 'cleared'],
    ])
  })
})
