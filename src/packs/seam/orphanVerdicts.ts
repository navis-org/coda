/**
 * Review Orphans' verdicts as SEAM's log takes them (user, 2026-12-05) — the orphan half of
 * `verdictRecord.ts`, which queues them. Headless and pure: what to send, never when.
 *
 * A chain is a run of links, each an end of one piece and a candidate found there — the pair a
 * record is about, scored by the same ranker and assessor as Proofread Merges' tips. So:
 *
 *  - **An accepted chain** sends every link as `accept`, and every candidate ranked above a link
 *    at the same end as `auto-rejected` (`autoRejected`'s rule on Proofread Merges: an end has one
 *    continuation, and the reader confirmed a lower one).
 *  - **A rejected one-link chain** sends its link as `reject`. A rejected chain of several links
 *    sends nothing: which link was wrong is unknown.
 *
 * On the press, as Proofread Merges sends (user, 2026-12-05): a verdict taken back or changed
 * sends `cleared` for what it sent.
 *
 * Every record carries `context: 'orphan'`: an orphan's end is not a neuron's tip — a fragment's
 * end, searched with the chain read as one object — and SEAM must never fit the two as one.
 */

import type { Chain } from './chains'
import type { LinkContact } from './parentTables'
import type { Candidate } from './reviewQueue'
import { tipKey } from './reviewQueue'
import type { RecordEnd, VerdictInput, VerdictWord } from './verdictRecord'
import { candidateOf, recordOf } from './verdictRecord'

/**
 * Every searched end's candidates, by `tipKey` of the piece searched and its end, in rank order:
 * Find Parent Neurons' `Candidates` read once (`candidateLists`), for the ranks above a link.
 */
export type EndLists = ReadonlyMap<string, readonly Candidate[]>

/** A link's end as a record says it, or undefined for a link from a table too old to say. */
function endOf(chain: Chain<LinkContact>, piece: string, ref: LinkContact | undefined) {
  if (!ref || ref.source === null || ref.rank === null || ref.tipNm === null) return undefined
  const end: RecordEnd = {
    source: ref.source,
    /*
     * The orphan, the object the chain grows from — never the parent: the server reads the
     * latest record per `neuron` and `candidate`, and every orphan's last link into one parent
     * would share that pair with every other's.
     */
    neuron: chain.orphan,
    piece,
    endUid: ref.endUid,
    kind: null,
    nm: ref.tipNm,
    q: ref.q,
    r: ref.r,
    pTip: ref.pTip,
  }
  return { end, rank: ref.rank }
}

/**
 * Each link of `chain` as `verdict`, at the contact it was found by (its best) — and, given the
 * ends' lists, what ranked above it there as `auto-rejected`. A link written before the table
 * carried what a record needs (`LinkContact.source`) is left out.
 */
export function linkRecords(
  chain: Chain<LinkContact>,
  verdict: VerdictWord,
  coda: string | null,
  lists?: EndLists,
  /** Candidates never sent as `auto-rejected`: what goes into the parent with this Submit. */
  goingIn: ReadonlySet<string> = new Set(),
): VerdictInput[] {
  // Nor any piece of this chain, the parent among them.
  const kept = new Set([...goingIn, ...chain.path])
  return chain.links.flatMap((link) => {
    const ref = link.refs[0]
    const at = endOf(chain, link.from, ref)
    if (!ref || !at) return []
    const own = {
      id: link.to,
      rank: at.rank,
      conf: ref.conf,
      shown: null,
      organelle: ref.organelle,
    }
    // Once each: one piece searched in two orphans' walks is listed twice in `Candidates`.
    const seen = new Set<string>()
    const above = (lists?.get(tipKey(link.from, ref.endUid)) ?? []).filter((one) => {
      if (one.rank >= at.rank || kept.has(one.candidateId) || seen.has(one.candidateId)) {
        return false
      }
      seen.add(one.candidateId)
      return true
    })
    return [
      recordOf(at.end, own, verdict, coda, 'orphan'),
      ...above.map((one) =>
        recordOf(at.end, candidateOf(one, null), 'auto-rejected', coda, 'orphan'),
      ),
    ]
  })
}

/**
 * What a chain's verdict sends, on the press (user, 2026-12-05): an accept, every link and what
 * ranked above it (`goingIn`, the pieces of every chain accepted now, never auto-rejected); a
 * one-link chain's reject, its link. Anything else sends nothing — and taking a verdict back, or
 * changing it, sends `cleared` for what it sent (the caller keeps that).
 */
export function verdictRecords(
  chain: Chain<LinkContact>,
  verdict: string | undefined,
  lists: EndLists | undefined,
  goingIn: ReadonlySet<string>,
  coda: string | null,
): VerdictInput[] {
  if (verdict === 'accept') return linkRecords(chain, 'accept', coda, lists, goingIn)
  if (verdict === 'reject' && chain.links.length === 1)
    return linkRecords(chain, 'reject', coda)
  return []
}

/** `records` taken back: the same pairs, `cleared`. */
export const clearedRecords = (records: readonly VerdictInput[]): VerdictInput[] =>
  records.map((one) => ({ ...one, verdict: 'cleared' }))
