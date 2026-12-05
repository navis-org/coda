/**
 * `seam:findParents`' tables (`docs/seam-deorphan-plan.md`, phase 2): what one searched end
 * offers the chain walk, the two tables the node publishes, and the reader that turns them back
 * into chains for the review card and Submit.
 *
 * - `linkCandidates`: an end's ranked list, as `ChainWalk.offer` takes it — each candidate with
 *   its `conf`, size and organelle flag read the way Find Merge Candidates' tables read them, and
 *   the contact it was found at (`LinkContact`).
 * - `chainsTable` / `linksTable`: one row per finished chain (and one for an orphan with none,
 *   saying why); one row per contact of every link. Both name a chain by its path (`pathKey`), the
 *   spelling the walk's rejected set uses, so a verdict and a row cannot disagree about which
 *   chain they mean.
 * - `chainsFromTables`: the two read back, beside the writers (invariant 3).
 *
 * Headless and pure.
 */

import { ID_COLUMN_NAME, idText } from '../../core/ids'
import type { CellValue, TableValue } from '../../core/values'
import { tableFromRows } from '../../core/values'
import type { Chain, Link, LinkCandidate, OrphanChains } from './chains'
import { chainPath, compareChains } from './chains'
import { pathKey } from './pieces'
import type { PublishedEnd, TipRow } from './searchTips'
import { cell, idOrNull, searchCell } from './searchTips'
import type { Field } from './suggestionTables'
import { field, numberAt, pointAt, schemaOf } from './suggestionTables'

/**
 * Where one candidate (`Link.to`) touches the piece whose end listed it (`Link.from`): a link's
 * contact. `conf`, `l2Chunks` and `nucleus` repeat the candidate's own (`LinkCandidate`) because
 * the walk carries a contact as an opaque `R`, and a reader of a chain needs them per contact.
 */
export interface LinkContact {
  readonly endUid: number
  readonly conf: number | null
  /** The contact, in nanometres, where the search found one. */
  readonly contactNm: readonly [number, number, number] | null
  readonly minDistUm: number | null
  /** The candidate's supervoxel nearest the piece: its side of the contact. */
  readonly candSv: string | null
  /** The piece's supervoxel nearest the tip, where one was within reach. */
  readonly tipSv: string | null
  /** The candidate's level-2 chunk count, as the search read it. */
  readonly l2Chunks: number | null
  /** Whether the nucleus table holds a nucleus in the candidate; null where it was not asked. */
  readonly nucleus: boolean | null
  /*
   * What a verdict on the link sends to SEAM's log (`orphanVerdicts.ts`), as Find Merge
   * Candidates' `Tips` and `Candidates` carry it for a tip: null from a table written before.
   */
  /** Which ranker and assessor scored the end (`runSource`). */
  readonly source: string | null
  /** The candidate's place in the end's published list, 1 the first. */
  readonly rank: number | null
  /** Where the end is, in nanometres. */
  readonly tipNm: readonly [number, number, number] | null
  /** The end's own numbers (`AssessedTip`), where an assessor ran. */
  readonly q: number | null
  readonly r: number | null
  readonly pTip: number | null
  /** The candidate's organelle flag, where the search set one. */
  readonly organelle: boolean | null
}

/** One row's contact, where all three axes are known. */
function contactAt(
  columns: Readonly<Record<string, Float64Array>>,
  row: number,
): readonly [number, number, number] | null {
  const x = cell(columns['contact_x_nm'], row)
  const y = cell(columns['contact_y_nm'], row)
  const z = cell(columns['contact_z_nm'], row)
  return x === null || y === null || z === null ? null : [x, y, z]
}

/**
 * One finished end's list, in its published order, as the walk is offered it. `tip` is the end's
 * own tip — the row its `end.tip` names.
 */
export function linkCandidates(
  published: PublishedEnd,
  tip: TipRow,
  /** The run's `source` (`runSource`). */
  source: string,
): LinkCandidate<LinkContact>[] {
  const { end, order, scores } = published
  const out: LinkCandidate<LinkContact>[] = []
  const said = scores?.tip
  for (const [at, row] of order.entries()) {
    const candidate = String(end.candRoot[row]!)
    const organelle = searchCell(end.columns, 'organelle', row)
    const l2Chunks = cell(end.columns['n_l2'], row)
    const conf = cell(scores?.columns['conf'], row)
    out.push({
      id: candidate,
      conf,
      organelle: typeof organelle === 'boolean' ? organelle : null,
      l2Chunks,
      ref: {
        endUid: tip.endUid,
        conf,
        contactNm: contactAt(end.columns, row),
        minDistUm: cell(end.columns['min_dist_um'], row),
        candSv: idOrNull(end.repSupervoxel[row]),
        tipSv: idOrNull(end.tipSupervoxel),
        l2Chunks,
        nucleus: null,
        source,
        rank: at + 1,
        tipNm: tip.nm,
        q: said?.q ?? null,
        r: said?.r ?? null,
        pTip: said?.p_tip ?? null,
        organelle: typeof organelle === 'boolean' ? organelle : null,
      },
    })
  }
  return out
}

/**
 * `Chains`' columns. `path` is the chain's name (`pathKey`); `parent_by` says which half of the
 * parent rule it met (`nucleus` or `size`). `searched` is the run's own, three states as on Find
 * Merge Candidates' `Tips`: true once the orphan's walk is done, empty while it waits or has
 * only its best chain so far, false where it never will be. `piece`, `ends_done` and `ends_total`
 * are the run's own too: set only in what is published while a walk is on the orphan (`Searching`).
 * `rejected` marks a chain the reader rejected and the walk found again (`OrphanChains.rejected`):
 * listed among the others by score, with no `rank`, so Review Orphans keeps it on the row.
 */
export const CHAIN_FIELDS: readonly Field[] = [
  field(ID_COLUMN_NAME, ID_COLUMN_NAME, 'str'),
  field('rank', 'rank', 'i64'),
  field('path', 'path', 'str'),
  field('parent', 'parent', 'str'),
  field('parent_l2', 'parent_l2', 'i64'),
  field('parent_by', 'parent_by', 'str'),
  field('links', 'links', 'i64'),
  field('score', 'score', 'f64'),
  field('weakest', 'weakest', 'f64'),
  field('reason', 'reason', 'str'),
  field('searches', 'searches', 'i64'),
  field('searched', 'searched', 'bool'),
  // While the orphan is being searched (`Searching`); empty before and after.
  field('piece', 'piece', 'i64'),
  field('ends_done', 'ends_done', 'i64'),
  field('ends_total', 'ends_total', 'i64'),
  field('rejected', 'rejected', 'bool'),
]

/** `Links`' columns: one row per contact of each link, `listing` 1 the best. Joined on `path`. */
export const LINK_FIELDS: readonly Field[] = [
  field(ID_COLUMN_NAME, ID_COLUMN_NAME, 'str'),
  field('path', 'path', 'str'),
  field('step', 'step', 'i64'),
  field('from', 'from', 'str'),
  field('to', 'to', 'str'),
  field('conf', 'conf', 'f64'),
  field('listing', 'listing', 'i64'),
  field('end_uid', 'end_uid', 'i64'),
  field('contact_x', 'contact_x', 'f64', 'nm'),
  field('contact_y', 'contact_y', 'f64', 'nm'),
  field('contact_z', 'contact_z', 'f64', 'nm'),
  field('min_dist_um', 'min_dist_um', 'f64'),
  field('cand_sv', 'cand_sv', 'str'),
  field('tip_sv', 'tip_sv', 'str'),
  field('cand_l2', 'cand_l2', 'i64'),
  field('nucleus', 'nucleus', 'bool'),
  // For the verdict log (`LinkContact.source` and after).
  field('source', 'source', 'str'),
  field('rank', 'rank', 'i64'),
  field('tip_x', 'tip_x', 'f64', 'nm'),
  field('tip_y', 'tip_y', 'f64', 'nm'),
  field('tip_z', 'tip_z', 'f64', 'nm'),
  field('q', 'q', 'f64'),
  field('r', 'r', 'f64'),
  field('p_tip', 'p_tip', 'f64'),
  field('organelle', 'organelle', 'bool'),
]

/**
 * How far the search of an orphan has got, while a walk is on it: which piece it is searching
 * (1 the orphan itself), and how many of that piece's ends are done. An orphan without one is
 * queued, or finished.
 */
export interface Searching {
  readonly piece: number
  readonly endsDone: number
  /** Undefined until the piece's ends are found. */
  readonly endsTotal: number | undefined
}

/**
 * Where one orphan stands: done (`result`), waiting, or never to be searched (`never`, why).
 * `more` is a walk paused at its best chain, its alternatives still to search: the chains listed
 * are final, and `searched` stays empty until the rest are in. `searching` says a walk is on the
 * orphan now.
 */
export type OrphanState =
  | {
      readonly orphan: string
      readonly result: OrphanChains<LinkContact>
      readonly more?: true
      readonly searching?: Searching
    }
  | { readonly orphan: string; readonly waiting: true; readonly searching?: Searching }
  | { readonly orphan: string; readonly never: string }

/** `Chains`' three progress cells for an orphan a walk is on; none for any other. */
const progressCells = (searching: Searching | undefined): Record<string, CellValue> =>
  searching
    ? {
        piece: searching.piece,
        ends_done: searching.endsDone,
        ends_total: searching.endsTotal ?? null,
      }
    : {}

/** A result's chains and the rejected ones it found again, best first (`compareChains`). */
export function listedChains<R>(
  result: OrphanChains<R>,
): { chain: Chain<R>; rank: number | null }[] {
  const ranked: { chain: Chain<R>; rank: number | null }[] = result.chains.map((chain, at) => ({
    chain,
    rank: at + 1,
  }))
  if (!result.rejected?.length) return ranked
  const rejected = result.rejected.map((chain) => ({ chain, rank: null }))
  return [...ranked, ...rejected].sort((a, b) => compareChains(a.chain, b.chain))
}

/**
 * One row per finished chain, best first within its orphan, the rejected ones found again among
 * them; one row for an orphan with none.
 */
export function chainsTable(states: readonly OrphanState[]): TableValue {
  const rows: Record<string, CellValue>[] = []
  for (const state of states) {
    const orphan = { [ID_COLUMN_NAME]: state.orphan }
    if ('waiting' in state) {
      rows.push({ ...orphan, ...progressCells(state.searching) })
      continue
    }
    if ('never' in state) {
      rows.push({ ...orphan, reason: state.never, searched: false })
      continue
    }
    const { reason, searches } = state.result
    const searched = state.more ? null : true
    const listed = listedChains(state.result)
    if (listed.length === 0) {
      rows.push({ ...orphan, reason: reason ?? null, searches, searched })
      continue
    }
    for (const { chain, rank } of listed) {
      const into = chain.links.at(-1)?.refs[0]
      rows.push({
        ...orphan,
        rank,
        path: pathKey(chain),
        parent: chain.parent,
        parent_l2: into?.l2Chunks ?? null,
        parent_by: into?.nucleus === true ? 'nucleus' : 'size',
        links: chain.links.length,
        score: chain.score,
        weakest: chain.weakest,
        // Set only where the walk's own chains are none: then every row here is a rejected one.
        reason: reason ?? null,
        searches,
        searched,
        rejected: rank === null,
        ...progressCells(state.searching),
      })
    }
  }
  return tableFromRows(schemaOf(CHAIN_FIELDS), rows)
}

/**
 * One row per contact of every link of every finished chain, the rejected ones found again
 * included, in `Chains`' order and step order.
 */
export function linksTable(states: readonly OrphanState[]): TableValue {
  const rows: Record<string, CellValue>[] = []
  for (const state of states) {
    if (!('result' in state)) continue
    for (const { chain } of listedChains(state.result)) {
      const path = pathKey(chain)
      chain.links.forEach((link, step) => {
        link.refs.forEach((contact, listing) => {
          rows.push({
            [ID_COLUMN_NAME]: state.orphan,
            path,
            step: step + 1,
            from: link.from,
            to: link.to,
            conf: contact.conf,
            listing: listing + 1,
            end_uid: contact.endUid,
            contact_x: contact.contactNm?.[0] ?? null,
            contact_y: contact.contactNm?.[1] ?? null,
            contact_z: contact.contactNm?.[2] ?? null,
            min_dist_um: contact.minDistUm,
            cand_sv: contact.candSv,
            tip_sv: contact.tipSv,
            cand_l2: contact.l2Chunks,
            nucleus: contact.nucleus,
            source: contact.source,
            rank: contact.rank,
            tip_x: contact.tipNm?.[0] ?? null,
            tip_y: contact.tipNm?.[1] ?? null,
            tip_z: contact.tipNm?.[2] ?? null,
            q: contact.q,
            r: contact.r,
            p_tip: contact.pTip,
            organelle: contact.organelle,
          })
        })
      })
    }
  }
  return tableFromRows(schemaOf(LINK_FIELDS), rows)
}

const id = (value: CellValue | undefined): string | null =>
  value === undefined ? null : idText(value)

/**
 * The finished chains the two tables hold, in `Chains`' order — what the review card reads, and
 * what `parentTrees` takes for Submit. A link's two ends are read off the chain's path; its
 * contacts come back in `listing` order. A `Chains` row with no `path` (an orphan with none)
 * gives no chain, and nor does one missing a link.
 */
export function chainsFromTables(chains: TableValue, links: TableValue): Chain<LinkContact>[] {
  /** Each link's contacts, best first, by path and step. */
  const contacts = new Map<string, LinkContact[]>()
  for (let i = 0; i < links.length; i++) {
    const path = links.data['path']?.[i]
    const step = numberAt(links, 'step', i)
    if (typeof path !== 'string' || step === undefined) continue
    const nucleus = links.data['nucleus']?.[i]
    const source = links.data['source']?.[i]
    const organelle = links.data['organelle']?.[i]
    const contact: LinkContact = {
      endUid: numberAt(links, 'end_uid', i) ?? 0,
      conf: numberAt(links, 'conf', i) ?? null,
      contactNm: pointAt(links, ['contact_x', 'contact_y', 'contact_z'], i) ?? null,
      minDistUm: numberAt(links, 'min_dist_um', i) ?? null,
      candSv: id(links.data['cand_sv']?.[i]),
      tipSv: id(links.data['tip_sv']?.[i]),
      l2Chunks: numberAt(links, 'cand_l2', i) ?? null,
      nucleus: typeof nucleus === 'boolean' ? nucleus : null,
      source: typeof source === 'string' ? source : null,
      rank: numberAt(links, 'rank', i) ?? null,
      tipNm: pointAt(links, ['tip_x', 'tip_y', 'tip_z'], i) ?? null,
      q: numberAt(links, 'q', i) ?? null,
      r: numberAt(links, 'r', i) ?? null,
      pTip: numberAt(links, 'p_tip', i) ?? null,
      organelle: typeof organelle === 'boolean' ? organelle : null,
    }
    const key = `${path}|${step}`
    const held = contacts.get(key)
    if (held) held.push(contact)
    else contacts.set(key, [contact])
  }
  const out: Chain<LinkContact>[] = []
  for (let i = 0; i < chains.length; i++) {
    const path = chains.data['path']?.[i]
    const orphan = id(chains.data[ID_COLUMN_NAME]?.[i])
    const ids = chainPath(path)
    if (typeof path !== 'string' || !ids || !orphan) continue
    const linkList: Link<LinkContact>[] = []
    for (let step = 1; step < ids.length; step++) {
      const refs = contacts.get(`${path}|${step}`)
      if (!refs) break
      // A link's own conf is its best contact's, as the walk scored it.
      linkList.push({ from: ids[step - 1]!, to: ids[step]!, conf: refs[0]!.conf ?? 0, refs })
    }
    if (linkList.length !== ids.length - 1) continue
    out.push({
      orphan,
      path: ids,
      links: linkList,
      parent: ids.at(-1)!,
      score: numberAt(chains, 'score', i) ?? 0,
      weakest: numberAt(chains, 'weakest', i) ?? 0,
    })
  }
  return out
}
