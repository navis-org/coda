/**
 * Review Orphans' Submit, as Proofread Merges' Submit reads it (`docs/seam-deorphan-plan.md`,
 * phase 4): the accepted chains turned around, one parent at a time, into the queue and verdicts
 * `planMerges` takes. The plan, the anchors, the batch and the record then run **unchanged**, on
 * the one write chain there is (`mergeBatch.ts` ← `mergeSession.ts`).
 *
 * ## A chain turned around is a tree Submit already merges
 *
 * `parentTrees` roots every accepted chain at its parent: piece `P` is merged onto `O`, the piece
 * one step nearer the parent. Written as Proofread's queue, that is a tip on `O` (`neuronId`)
 * whose candidate is `P`, seeded with the parent (`seed`), with Accept on `verdictKey(O, P)`.
 * `acceptedTree` then places each piece by `piecesOf` (planned from the parent outwards; the batch
 * sends from the tips in), and the root the parent becomes after each merge is followed through
 * the record.
 *
 * The tip is not really on `O` — the search found the contact at one of `P`'s ends — but nothing
 * on Submit's path reads where a tip is: the anchors read the contact and its gap, and the
 * overlay frames the contacts (`tipNm`). The queue says what a merge needs and no more; the rest
 * of a tip's fields are the plain values a tip with no scores has.
 *
 * Headless and pure; it names nothing that writes (`importGraph.test.ts`).
 */

import type { MergeRecord, MergedSoFar, RecordScope } from './mergeRecord'
import { mergedSoFar } from './mergeRecord'
import type { Chain } from './chains'
import { parentTrees } from './chains'
import { countStrings } from '../../core/collections'
import type { LinkContact } from './parentTables'
import type { ChainVerdict, OrphanRow } from './orphanReview'
import { pathKey, verdictKey } from './pieces'
import type { Candidate, QueueTip, Verdict } from './reviewQueue'
import { acceptedPieces, mergedAs, stillToMerge, tipsOf } from './reviewQueue'

/** What Submit is handed for the card: every parent's merges as one queue, and their accepts. */
export interface OrphanSubmit {
  /**
   * Every accepted chain's merges, turned around: tips on the root merged onto, seeded with
   * their parent. One queue for every parent, so a piece that is another parent is flagged
   * (`joinsNeuron`); each Submit plans the parent it is pressed for (`tipsOf`).
   */
  readonly queue: readonly QueueTip[]
  readonly verdicts: ReadonlyMap<string, Verdict>
  /** The parents, by id (`parentTrees`). */
  readonly parents: readonly string[]
  /** Every accepted chain, those held back included. */
  readonly accepted: readonly Chain<LinkContact>[]
  /**
   * Accepted chains held back because they would join two parents (`parentTrees`' conflicts),
   * by path: what the card tags `joins two parents`, and Submit leaves out.
   */
  readonly conflicting: ReadonlySet<string>
  /** How many accepted chains reach each parent: a wrong large body collects many orphans. */
  readonly perParent: ReadonlyMap<string, number>
}

/** One contact as the same contact, whichever chain listed it. */
const contactKey = (ref: LinkContact) => `${ref.endUid}|${ref.contactNm?.join(',') ?? ''}`

/** The accepted chains of the rows, as Submit reads them. */
export function orphanSubmit(
  rows: readonly OrphanRow[],
  verdicts: ReadonlyMap<string, ChainVerdict>,
): OrphanSubmit {
  const accepted = rows.flatMap((row) =>
    row.chains.filter((chain) => verdicts.get(pathKey(chain)) === 'accept'),
  )
  const { trees, conflicts } = parentTrees(accepted, contactKey)
  const sizeOf = sizes(accepted)
  // A merge with no contact of its own is framed at one the trees have; with none anywhere,
  // there is nothing to merge (every merge would be refused for want of a contact).
  const anywhere = accepted
    .flatMap((chain) => chain.links.flatMap((link) => link.refs))
    .find((ref) => ref.contactNm)?.contactNm
  const queue: QueueTip[] = []
  const accepts = new Map<string, Verdict>()
  const usable = anywhere ? trees : []
  for (const tree of usable) {
    // Framed at a contact of the same tree where it has one, so the overlay is not stretched to
    // another parent's (`MergeSubmitHost` frames every tip's `tipNm`).
    const near =
      [...tree.joins.values()]
        .flatMap((joins) => joins.flatMap((join) => join.refs))
        .find((ref) => ref.contactNm)?.contactNm ?? anywhere!
    for (const [piece, joins] of tree.joins) {
      for (const { onto, refs } of joins) {
        accepts.set(verdictKey(onto, piece), 'accept')
        refs.forEach((ref, at) => {
          const candidate: Candidate = {
            candidateId: piece,
            // The order the chains listed the contact in: the better chain's first at a tie.
            rank: at + 1,
            geoRank: undefined,
            volumeUm3: undefined,
            l2Chunks: sizeOf.get(piece),
            // The two sides of the contact, turned around with the merge: the end that found it
            // was on the piece (`tipSv`), the candidate's side on the root merged onto.
            ...(ref.tipSv ? { candSv: ref.tipSv } : {}),
            minDistUm: ref.minDistUm ?? undefined,
            contactNm: ref.contactNm ?? undefined,
            pCand: undefined,
            conf: ref.conf ?? undefined,
            shown: true,
          }
          queue.push({
            // The end of the piece that found the contact (Find Parent Neurons' `Links`), so a
            // `Merges` row traces back to it — an end of the candidate, not of `neuronId`.
            endUid: ref.endUid,
            neuronId: onto,
            seed: tree.parent,
            junction: false,
            search: 'done',
            kind: 'tip',
            tipNm: ref.contactNm ?? near,
            ...(ref.candSv ? { tipSv: ref.candSv } : {}),
            r: undefined,
            q: undefined,
            pTip: undefined,
            shown: true,
            cleared: true,
            // No source: SEAM's verdict log skips a verdict it cannot file (`queueVerdict`),
            // and no accept here is Auto-extend's, so no merge is sent as `auto-accepted`.
            source: undefined,
            candidates: [candidate],
          })
        })
      }
    }
  }
  return {
    queue,
    verdicts: accepts,
    parents: usable.map((tree) => tree.parent),
    accepted,
    conflicting: new Set(conflicts.flatMap((one) => one.chains.map((each) => pathKey(each)))),
    perParent: countStrings(accepted.map((each) => each.parent)),
  }
}

/**
 * Each piece's own level-2 chunk count, where a chain read it: a link's contact carries its
 * candidate's (`LinkContact.l2Chunks`), so a piece's is on the link that took it in. An orphan
 * has none.
 */
function sizes(chains: readonly Chain<LinkContact>[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const chain of chains) {
    for (const link of chain.links) {
      const l2 = link.refs[0]?.l2Chunks
      if (typeof l2 === 'number') out.set(link.to, l2)
    }
  }
  return out
}

/** One parent's standing for Submit: the accepted pieces not yet in it. */
export interface ParentStanding {
  readonly parent: string
  /** What its Submit would send (`stillToMerge`). */
  readonly left: number
}

/** Where the work stands (`submitStanding`). */
export interface SubmitStanding {
  readonly standings: readonly ParentStanding[]
  /** The accepted chains whose every piece is merged into their parent: `✓ merged`. */
  readonly merged: ReadonlySet<string>
  /**
   * The accepted chains any piece of which Submit has merged or joined — the batch sends from the
   * tips in, so a stop can leave an orphan joined short of its parent. Their accepts are what was
   * merged: no verdict on them, or on another chain of their orphan, may change.
   */
  readonly locked: ReadonlySet<string>
}

/**
 * Where the work stands, from the card's merge record for the wired datastack — **one reading**
 * of it (`mergedSoFar` per parent, `mergedAs` per piece), the one Submit's own plan makes, so the
 * button's count and the rows' `✓ merged` cannot disagree.
 *
 * With no datastack wired (or not yet arrived) the record is read for the datastack its last
 * entry names, so the locks do not lift while the Dataset is away; Submit itself stays off.
 */
export function submitStanding(
  submit: OrphanSubmit,
  record: MergeRecord,
  scope: RecordScope | undefined,
): SubmitStanding {
  const last = record.at(-1)
  const readAt =
    scope ??
    (last?.deployment && last.datastack
      ? { deployment: last.deployment, datastack: last.datastack }
      : undefined)
  const byParent = new Map<string, MergedSoFar>()
  const mergedOf = (parent: string) => {
    let held = byParent.get(parent)
    if (!held) byParent.set(parent, (held = mergedSoFar(record, parent, readAt)))
    return held
  }
  const standings = submit.parents.map((parent) => {
    const accepted = acceptedPieces(tipsOf(submit.queue, parent), submit.verdicts)
    return { parent, left: stillToMerge(accepted, mergedOf(parent)).length }
  })
  const merged = new Set<string>()
  const locked = new Set<string>()
  for (const chain of submit.accepted) {
    const into = mergedOf(chain.parent)
    const as = chain.path.slice(0, -1).map((id) => mergedAs(into, id))
    // In *this* parent: a piece merged into another neuron, or split off again, is not.
    if (as.every((one) => one === 'merged')) merged.add(pathKey(chain))
    if (as.some((one) => one === 'merged' || one === 'joined')) locked.add(pathKey(chain))
  }
  return { standings, merged, locked }
}
