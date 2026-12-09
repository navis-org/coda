/**
 * Review Orphans' Submit, as Proofread Merges' Submit reads it (`docs/seam-deorphan-plan.md`,
 * phase 4): the accepted chains turned around into the queue and verdicts `planMerges` takes, one
 * plan per parent (`planNeurons`), one batch for every parent out of one pool (`prepareBatch`), on
 * the one write chain there is (`mergeBatch.ts` ← `mergeSession.ts`). The overlay lists a row per
 * chain (`orphanMergeRows`), merged whole or not at all.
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
import { countStrings, groupBy } from '../../core/collections'
import type { PlannedMerge, PlanRefusal, ReadyPlan, RejectedMerge } from './mergePlan'
import { IN_ANYWAY, withWaitedFor, withoutOrphans } from './mergePlan'
import type { LinkContact } from './parentTables'
import type { ChainNow, Followed } from './orphanFollow'
import { brokenMessage, chainNowAt, foundKey } from './orphanFollow'
import type { ChainVerdict, OrphanRow } from './orphanReview'
import { pathKey, verdictKey } from './pieces'
import type { Candidate, QueueTip, Verdict } from './reviewQueue'
import { acceptedPieces, mergedAs, stillToMerge, tipsOf } from './reviewQueue'

/** What Submit is handed for the card: every parent's merges as one queue, and their accepts. */
export interface OrphanSubmit {
  /**
   * Every accepted chain's merges, turned around: tips on the root merged onto, seeded with
   * their parent. One queue for every parent, so a piece that is another parent is flagged
   * (`joinsNeuron`); each parent's plan takes its own tips from it (`tipsOf`).
   */
  readonly queue: readonly QueueTip[]
  readonly verdicts: ReadonlyMap<string, Verdict>
  /** The parents, by id (`parentTrees`). */
  readonly parents: readonly string[]
  /**
   * Every accepted chain, those held back included, **as it stands after the edits followed**
   * (`chainNow`): its ids now, its verdict's key `foundKey`. A broken one is listed, and refused.
   */
  readonly accepted: readonly ChainNow[]
  /**
   * Accepted chains held back because they would join two parents (`parentTrees`' conflicts),
   * by the path they were found on: what the card tags `joins two parents`, and Submit leaves out.
   */
  readonly conflicting: ReadonlySet<string>
  /** How many accepted chains reach each parent: a wrong large body collects many orphans. */
  readonly perParent: ReadonlyMap<string, number>
}

/** One contact as the same contact, whichever chain listed it. */
const contactKey = (ref: LinkContact) => `${ref.endUid}|${ref.contactNm?.join(',') ?? ''}`

/**
 * The accepted chains of the rows, as Submit reads them: each as it stands after the edits
 * followed (`chainNow`), so a chain into one part of a split parent goes into that part's tree.
 * A broken chain goes into no tree — one through a root somebody `edited` since included.
 */
export function orphanSubmit(
  rows: readonly OrphanRow[],
  verdicts: ReadonlyMap<string, ChainVerdict>,
  followed: Followed,
  edited: (id: string) => boolean,
): OrphanSubmit {
  const accepted = rows.flatMap((row) =>
    row.chains
      .filter((chain) => verdicts.get(pathKey(chain)) === 'accept')
      .map((chain) => chainNowAt(chain, followed, edited)),
  )
  // An orphan an edit merged into its parent has no link left: nothing to merge.
  const whole = accepted.filter((chain) => !chain.broken && chain.links.length > 0)
  const { trees, conflicts } = parentTrees(whole, contactKey)
  const sizeOf = sizes(whole)
  // A merge with no contact of its own is framed at one the trees have; with none anywhere,
  // there is nothing to merge (every merge would be refused for want of a contact).
  const anywhere = whole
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
    conflicting: new Set(conflicts.flatMap((one) => one.chains.map(foundKey))),
    perParent: countStrings(whole.map((each) => each.parent)),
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
    if (as.every((one) => one === 'merged')) merged.add(foundKey(chain))
    if (as.some((one) => one === 'merged' || one === 'joined')) locked.add(foundKey(chain))
  }
  return { standings, merged, locked }
}

/**
 * One accepted chain as Submit's overlay lists it (user, 2026-12-05): a row per chain, ticked
 * whole. `ready`: every piece not yet in the parent has a planned merge, and `merges` are they.
 * `refused`: some piece cannot be merged, so **none of the chain is** (user, 2026-12-05) —
 * `piece` and `reason` say which and why (no reason: the parent could not be checked, or the plan
 * does not list the piece), and `merges` are the pieces that could have been, for the viewer only.
 */
export type OrphanMergeRow = {
  /** The path the chain was found on (`foundKey`): its verdict's key. */
  readonly key: string
  readonly chain: ChainNow
  readonly merges: readonly PlannedMerge[]
} & (
  | {
      readonly state: 'ready'
      readonly plan: ReadyPlan
      /**
       * The rows it cannot go without: on a tree two chains share, `piecesOf` can place a piece
       * of this chain onto a piece of another, which then has to go too. Ticked with it.
       */
      readonly needs: readonly string[]
    }
  | {
      readonly state: 'refused'
      /** Its parent's plan, where the parent could be checked. */
      readonly plan: ReadyPlan | undefined
      readonly piece: string
      /**
       * `joins-neuron`: a piece is, or is under, another neuron under review. `broken`: an edit
       * followed since parted the chain (`chainNow`).
       */
      readonly reason: PlanRefusal | 'joins-neuron' | 'broken' | undefined
      readonly message: string
    }
)

/**
 * The overlay's rows: each chain read against its parent's plan. A chain with nothing left to
 * send (every piece in its parent already) is not listed. A refused chain names the piece nearest
 * its parent with a reason of its own — `parent-refused` is the effect, never the cause — else the
 * nearest refused at all. **A chain that cannot go without a refused chain is refused too**, its
 * piece the one it waits for; `failed` are the parents whose check could not be made, with why.
 */
export function orphanMergeRows(
  chains: readonly ChainNow[],
  plans: readonly ReadyPlan[],
  failed: ReadonlyMap<string, string> = new Map(),
): OrphanMergeRow[] {
  // Each plan's pieces by root, read once for every chain into it.
  const planOf = new Map(
    plans.map((plan) => [
      plan.reviewedRoot,
      {
        plan,
        planned: new Map(plan.merges.map((merge) => [merge.candidateRoot, merge])),
        refusedAs: new Map(plan.rejected.map((one) => [one.candidateRoot, one])),
      },
    ]),
  )
  /** Every root a neuron of this Submit goes by, to it: a piece under one joins two neurons. */
  const neuronOf = new Map(
    plans.flatMap((plan) => [
      [plan.reviewedRoot, plan.reviewedRoot],
      [plan.currentRoot, plan.reviewedRoot],
    ]),
  )
  const rows: OrphanMergeRow[] = []
  /** Per ready row, by key: the pieces outside its chain it waits for. */
  const outside = new Map<string, string[]>()
  for (const chain of chains) {
    const key = foundKey(chain)
    /** The chain refused before any plan is read: it merges nothing. */
    const refuse = (piece: string, reason: 'broken' | undefined, message: string) =>
      rows.push({
        key,
        chain,
        merges: [],
        state: 'refused',
        plan: undefined,
        piece,
        reason,
        message,
      })
    if (chain.broken) {
      refuse(chain.broken.piece, 'broken', brokenMessage(chain.broken))
      continue
    }
    const read = planOf.get(chain.parent)
    if (!read) {
      refuse(chain.parent, undefined, failed.get(chain.parent) ?? 'Its parent was not checked.')
      continue
    }
    const { plan, planned, refusedAs } = read
    // From the parent outwards: the path runs orphan first, parent last.
    const pieces = chain.path.slice(0, -1).reverse()
    const merges = pieces.map((id) => planned.get(id)).filter((merge) => merge !== undefined)
    const refused = pieces
      .map((id) => ({ id, refusal: refusedAs.get(id) }))
      .filter(({ id, refusal }) => (refusal ? !IN_ANYWAY[refusal.reason] : !planned.has(id)))
    const cause =
      refused.find(({ refusal }) => refusal && refusal.reason !== 'parent-refused') ??
      refused[0] ??
      carrierRefused(pieces, planned, refusedAs)
    const joins = merges.find((merge) => {
      const other = neuronOf.get(merge.pieceRoot ?? merge.candidateRoot)
      return merge.joinsNeuron || (other !== undefined && other !== plan.reviewedRoot)
    })
    if (!cause && joins) {
      rows.push({
        key,
        chain,
        merges,
        state: 'refused',
        plan,
        piece: joins.candidateRoot,
        reason: 'joins-neuron',
        message:
          'This piece is, or is now part of, another neuron under review: merging it would join the two.',
      })
      continue
    }
    if (cause) {
      rows.push({
        key,
        chain,
        merges,
        state: 'refused',
        plan,
        piece: cause.id,
        reason: cause.refusal?.reason,
        message: cause.refusal?.message ?? 'Not in the plan for its parent.',
      })
      continue
    }
    // A joined piece goes in with the piece it was joined onto: that one is waited for too.
    const carriers = pieces.flatMap((id) => carrierOf(id, planned, refusedAs) ?? [])
    const roots = [...merges.map((merge) => merge.candidateRoot), ...carriers]
    const own = new Set(pieces)
    const waited = [...withWaitedFor(plan.merges, roots)].filter((id) => !own.has(id))
    if (merges.length > 0 || waited.length > 0) {
      outside.set(key, waited)
      rows.push({ key, chain, merges, state: 'ready', plan, needs: [] })
    }
  }
  return withNeeds(rows, outside)
}

/** A refusal as `orphanMergeRows` reads one: a piece, and what the plan says of it. */
type Refusal = { readonly id: string; readonly refusal: RejectedMerge | undefined }

/**
 * Where a `joined` piece goes in: the planned merge its joins lead to, followed through pieces
 * joined in turn — undefined where they end at a piece in already, or at a refused one.
 */
function carrierOf(
  id: string,
  planned: ReadonlyMap<string, PlannedMerge>,
  refusedAs: ReadonlyMap<string, RejectedMerge>,
): string | undefined {
  const seen = new Set<string>()
  for (let at = refusedAs.get(id); at?.reason === 'joined' && at.onto !== undefined;) {
    const next = at.onto
    if (planned.has(next)) return next
    if (seen.has(next)) return undefined
    seen.add(next)
    at = refusedAs.get(next)
  }
  return undefined
}

/**
 * The first refused piece a `joined` piece of `pieces` waits on through its joins: then it does not
 * go in, whatever its own reason says.
 */
function carrierRefused(
  pieces: readonly string[],
  planned: ReadonlyMap<string, PlannedMerge>,
  refusedAs: ReadonlyMap<string, RejectedMerge>,
): Refusal | undefined {
  for (const id of pieces) {
    const seen = new Set<string>()
    for (let at = refusedAs.get(id); at?.reason === 'joined' && at.onto !== undefined;) {
      const next = at.onto
      if (planned.has(next) || seen.has(next)) break
      seen.add(next)
      at = refusedAs.get(next)
      if (at && !IN_ANYWAY[at.reason]) return { id: next, refusal: at }
    }
  }
  return undefined
}

/**
 * Each ready row's `needs`, from the pieces outside its chain it waits for: the first other ready
 * row of its parent whose chain holds each. Where no ready row holds one, the row is refused for
 * it — and so, in turn, are the rows waiting for that row.
 */
function withNeeds(
  rows: readonly OrphanMergeRow[],
  outside: ReadonlyMap<string, readonly string[]>,
): OrphanMergeRow[] {
  const out = [...rows]
  const holderOf = (piece: string, parent: string, self: string) =>
    out.find(
      (row) =>
        row.state === 'ready' &&
        row.key !== self &&
        row.chain.parent === parent &&
        row.chain.path.includes(piece),
    )
  for (let changed = true; changed;) {
    changed = false
    out.forEach((row, at) => {
      if (row.state !== 'ready') return
      const missing = (outside.get(row.key) ?? []).find(
        (piece) => !holderOf(piece, row.chain.parent, row.key),
      )
      if (missing === undefined) return
      changed = true
      out[at] = {
        key: row.key,
        chain: row.chain,
        merges: row.merges,
        state: 'refused',
        plan: row.plan,
        piece: missing,
        reason: 'parent-refused',
        message: `Merged onto ${missing}, of a chain that cannot be merged.`,
      }
    })
  }
  return out.map((row) => {
    if (row.state !== 'ready') return row
    const needs = new Set(
      (outside.get(row.key) ?? []).map(
        (piece) => holderOf(piece, row.chain.parent, row.key)!.key,
      ),
    )
    return { ...row, needs: [...needs] }
  })
}

/**
 * The ticks after one row is ticked or unticked, kept to what can be sent: **ticking a row ticks
 * every row it needs, and unticking one unticks every row that needs it** — `tickedWith`'s rule,
 * a chain at a time.
 */
export function tickRow(
  rows: readonly OrphanMergeRow[],
  ticked: ReadonlySet<string>,
  key: string,
  on: boolean,
): Set<string> {
  const next = new Set(ticked)
  if (!on) {
    next.delete(key)
    return keptTicks(rows, next)
  }
  const byKey = new Map(rows.map((row) => [row.key, row]))
  const todo = [key]
  for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
    const row = byKey.get(at)
    if (row?.state !== 'ready' || next.has(at)) continue
    next.add(at)
    todo.push(...row.needs)
  }
  return next
}

/** `ticked` kept to ready rows whose every needed row is ticked too. */
export function keptTicks(
  rows: readonly OrphanMergeRow[],
  ticked: ReadonlySet<string>,
): Set<string> {
  const ready = new Map(
    rows.flatMap((row) =>
      row.state === 'ready' && ticked.has(row.key) ? [[row.key, row]] : [],
    ),
  )
  for (let changed = true; changed;) {
    changed = false
    for (const [key, row] of ready) {
      if (row.needs.every((one) => ready.has(one))) continue
      ready.delete(key)
      changed = true
    }
  }
  return new Set(ready.keys())
}

/**
 * The merges the ticked rows send, each plan's in its own order — what `confirmSubmit` takes: a
 * ready row's merges, with every merge they wait for (`withWaitedFor`), which `keptTicks` keeps
 * to ticked rows.
 */
export function tickedMerges(
  rows: readonly OrphanMergeRow[],
  ticked: ReadonlySet<string>,
): PlannedMerge[] {
  const chosen = rows.filter((row) => row.state === 'ready' && ticked.has(row.key))
  return [...groupBy(chosen, (row) => row.plan!)].flatMap(([plan, group]) => {
    const roots = group.flatMap((row) => row.merges.map((merge) => merge.candidateRoot))
    const sent = withoutOrphans(plan.merges, withWaitedFor(plan.merges, roots))
    return plan.merges.filter((merge) => sent.has(merge.candidateRoot))
  })
}
