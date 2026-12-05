/**
 * De-orphaning's core: from an orphan fragment, the best chains of pieces to its parent neuron,
 * and the accepted chains turned into trees Submit can merge (`docs/seam-deorphan-plan.md`,
 * phase 1).
 *
 * No I/O. The walk asks the node for one search at a time (`ChainWalk.next`) and is handed what
 * that search found (`ChainWalk.offer`); the node does the reading.
 *
 * ## The walk is best-first, and its answers come out in their true order
 *
 * A chain's score is the product of its links' `conf`. Every `conf` is at most 1, so extending a
 * chain never raises its score. A finished chain (one that reached a parent) waits in the same
 * queue as the partial ones and is taken out only when it is the best entry left. Then nothing
 * still waiting can beat it, so the first `maxChains` taken out are the best `maxChains` the
 * limits allow.
 *
 * **One search in flight per orphan.** Which partial chain is searched next depends on what the
 * last search found. With two in flight, the choice would depend on which answered first, and
 * under a budget the result would depend on timing. Orphans are independent, so the node runs
 * them side by side instead.
 *
 * **Ties are broken by the path** (`compareIds`, element by element), never by arrival, so equal
 * inputs give equal answers (invariant 4).
 *
 * ## Most of a walk used to come after its answer
 *
 * A finished chain is taken only once nothing above it is left to search, so proving a second and
 * third chain at scores like 0.015 meant searching every partial chain above them, usually until
 * the budget ran out: 28 of 62 benchmark orphans did, taking 61% of the time, and on six timed
 * orphans 70% of the wall time came after the best chain was complete
 * (`docs/seam-deorphan-plan.md`, "Speed"). Three things answer that:
 *
 * - **`stopScore`**: a best chain at or above it ends the walk. Its alternatives are the finished
 *   chains already waiting (`result`), found on the way and costing nothing more.
 * - **`minScore` is 0.05**, not 0.001. Where both numbers come from is on `CHAIN_LIMITS`.
 * - **`next(upTo)`** lets the node pause a walk once its best chain is taken, so every orphan's
 *   best chain is out before any orphan's alternatives are searched for. The walk is the same walk: paused
 *   and resumed it takes the same chains in the same order.
 *
 * ## The trees are rooted at the parent
 *
 * Merging an orphan's chain *into* the parent, rather than the parent into the orphan, lets
 * every orphan that reached one parent be a single tree. Today's Submit already merges a tree
 * like that, following the parent's root as each merge changes it (`mergePlan.ts`). Built
 * per orphan, the second orphan's plan would find the parent outdated and refuse it.
 *
 * Headless and pure.
 */

import { groupBy } from '../../core/collections'
import { compareIds } from '../../core/ids'
import { pathKey, takeablePiece } from './pieces'

/** The walk's limits. Every one is a param on the node; these are its defaults (D2). */
export interface ChainLimits {
  /** How many finished chains to keep per orphan, for the card to page through. */
  readonly maxChains: number
  /** The most links a chain may have, the one into the parent included. */
  readonly maxLinks: number
  /** The most searches one orphan may cost, the orphan's own included. */
  readonly maxSearches: number
  /** The least chain score worth keeping, finished or not. */
  readonly minScore: number
  /**
   * A best chain scoring at least this ends the walk: its alternatives are then the finished
   * chains already found, not ones searched for. At 1 or above nothing stops it: a one-link chain
   * can score exactly 1 (`conf` is held to it), and "1" has to be an off switch a reader can set.
   */
  readonly stopScore: number
  /**
   * The level-2 chunk count from which a piece is a parent (D1), where it has no nucleus. Well
   * above `LARGE_PIECE_CHUNKS`, since a medium orphan can be over 41.
   */
  readonly parentChunks: number
}

/**
 * The defaults the plan settled on (D2), save three. `parentChunks` is a first guess (D6).
 * `minScore` and `stopScore` are read off the benchmark of 62 proofread Aedes orphans
 * (`docs/seam-deorphan-plan.md`): no right chain scored below 0.08, and of the 26 orphans whose
 * best chain scored 0.5 or more, 22 were right and none had a right alternative.
 */
export const CHAIN_LIMITS: ChainLimits = {
  maxChains: 3,
  maxLinks: 6,
  maxSearches: 20,
  minScore: 0.05,
  stopScore: 0.5,
  parentChunks: 200,
}

/**
 * How often an orphan's **best** chain was right at its score, on the benchmark's 61 best chains
 * (`docs/seam-deorphan-plan.md`): a staircase of four wide steps, each `from` its score upward.
 *
 * | score | right |
 * |---|---|
 * | under 0.1 | 0 of 7 |
 * | 0.1 to 0.6 | 6 of 29 |
 * | 0.6 to 0.8 | 8 of 12 |
 * | 0.8 and up | 13 of 13 |
 *
 * 0.1-0.4 (4 of 23) and 0.4-0.6 (2 of 6) are one step: six chains are too few to say the second
 * is any better. Five of the 61 orphans have no known answer and count as wrong here, so the
 * steps lean low. **A label only** (user, 2026-12-05), as SEAM's `r` is on Proofread Merges:
 * never sorted, filtered or stopped on — the score is. One brain region of one dataset.
 */
const BEST_CHAIN_RIGHT: readonly { readonly from: number; readonly right: number }[] = [
  { from: 0.8, right: 13 / 13 },
  { from: 0.6, right: 8 / 12 },
  { from: 0.1, right: 6 / 29 },
  { from: 0, right: 0 / 7 },
]

/**
 * The estimate for a best chain of this score: the share of benchmark best chains at its step
 * that were right. Undefined for a score that is not one. **Only for an orphan's best chain** —
 * its other chains were right 3 times in 122, whatever they scored.
 */
export function bestChainEstimate(score: number): number | undefined {
  if (!Number.isFinite(score)) return undefined
  return BEST_CHAIN_RIGHT.find((step) => score >= step.from)?.right
}

/** What decides whether a piece is a parent (D1). */
export interface ParentFacts {
  /** The piece's level-2 chunk count; `null` or absent where it is not known. */
  readonly l2Chunks: number | null | undefined
  /** Whether the nucleus table holds a nucleus in it; `null` or absent where it was not asked. */
  readonly nucleus?: boolean | null | undefined
}

/** A parent: a piece with a nucleus, or at least `parentChunks` level-2 chunks (D1). */
export function isParent(facts: ParentFacts, parentChunks: number): boolean {
  return (
    facts.nucleus === true ||
    (typeof facts.l2Chunks === 'number' && facts.l2Chunks >= parentChunks)
  )
}

/** One candidate a search found at one of the last piece's ends. */
export interface LinkCandidate<R> extends ParentFacts {
  readonly id: string
  /** `p_tip × p_cand`, the assessor's. A candidate without one is never taken. */
  readonly conf: number | null | undefined
  readonly organelle: boolean | null | undefined
  /** Whatever the node needs later to find the contact again (the row, its end). */
  readonly ref: R
}

/** One step of a chain: `to` taken as the continuation of the chain ending in `from`. */
export interface Link<R> {
  readonly from: string
  readonly to: string
  /** The best `conf` of `to` at any of `from`'s ends: the one the score multiplies in. */
  readonly conf: number
  /**
   * Every listing of `to` at `from`'s ends, best `conf` first. Submit tries a piece's contacts in
   * its own order (nearest gap first, `mergePlan.ts`), so none is dropped here.
   */
  readonly refs: readonly R[]
}

/** A chain not yet at a parent: what the walk searches next. Its last piece is `path`'s last. */
export interface PartialChain<R> {
  readonly orphan: string
  /** The orphan first, with every piece taken since. */
  readonly path: readonly string[]
  /** `links[i]` joins `path[i]` to `path[i + 1]`. */
  readonly links: readonly Link<R>[]
  /** The product of the links' `conf`. */
  readonly score: number
}

/** A chain that reached a parent: `path` ends in it. */
export interface Chain<R> extends PartialChain<R> {
  readonly parent: string
  /** The smallest link `conf`: one bad link is what makes a chain wrong. */
  readonly weakest: number
}

/**
 * Why an orphan has no chain, in the order `result` asks: what the reader decided first, then what
 * a change of limits would fix. Read only where `chains` is empty.
 */
const NO_CHAIN_REASONS = [
  'already a parent',
  'rejected',
  'budget',
  'too long',
  'below floor',
  // Candidates were found and none could be taken (no `conf`, no size, an organelle): often a
  // failed lookup upstream, which is not the same as nothing nearby.
  'all refused',
  'no candidates',
] as const
export type NoChainReason = (typeof NO_CHAIN_REASONS)[number]

export interface OrphanChains<R> {
  readonly orphan: string
  /** Best first. */
  readonly chains: readonly Chain<R>[]
  /** Set exactly where `chains` is empty. */
  readonly reason?: NoChainReason | undefined
  /**
   * The rejected chains the walk found again, apart from `chains` and never counted against
   * `maxChains` (user, 2026-12-05): Review Orphans keeps them on the row. Unordered — `listedChains`
   * orders them among the rest. Absent where there are none.
   */
  readonly rejected?: readonly Chain<R>[] | undefined
  /** How many searches the walk asked for. */
  readonly searches: number
}

/** A queue entry: a finished chain is the partial one that reached a `parent`. */
type Entry<R> = PartialChain<R> | Chain<R>

const finished = <R>(entry: Entry<R>): entry is Chain<R> => 'parent' in entry

/**
 * Best entry first: higher score, then a finished chain before a partial one (it is an answer
 * now, and nothing waiting can beat it), then by path.
 */
function compareEntries<R>(a: Entry<R>, b: Entry<R>): number {
  return (
    b.score - a.score ||
    Number(finished(b)) - Number(finished(a)) ||
    comparePaths(a.path, b.path)
  )
}

/** Best chain first: higher score, then by path — the walk's own order among finished chains. */
export const compareChains = <R>(a: Chain<R>, b: Chain<R>): number =>
  b.score - a.score || comparePaths(a.path, b.path)

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareIds(a[i]!, b[i]!)
    if (order !== 0) return order
  }
  return a.length - b.length
}

/**
 * One orphan's walk. Call `next` for the partial chain to search; search its last piece's ends,
 * with the whole path read as one object; hand what was found to `offer`; repeat until `next`
 * returns `undefined` and `done` is true. Then `result`.
 */
export class ChainWalk<R> {
  readonly orphan: string
  private readonly limits: ChainLimits
  /**
   * Chains the reader rejected, by `pathKey`. A finished chain with one of these paths is passed
   * over, so the walk goes on to the next best and the card still has `maxChains` to page.
   */
  private readonly rejected: ReadonlySet<string>
  /** The rejected chains found again, by path: published apart (`OrphanChains.rejected`). */
  private readonly foundRejected = new Map<string, Chain<R>>()
  /** Kept sorted best first (`compareEntries`). Small: a few hundred entries at the defaults. */
  private readonly queue: Entry<R>[] = []
  private readonly chains: Chain<R>[] = []
  private inFlight: PartialChain<R> | undefined
  private searches = 0
  /**
   * The pieces searched, and the parents a chain was taken to. Taken best first, so the first
   * route to a piece is its best: a later, weaker route to it is passed over, rather than spending
   * the budget on the same piece again or filling `maxChains` with copies of one route that differ
   * in a middle piece. The price: where the best route to a piece is the longer one, `maxLinks` can
   * cut it short of a parent a weaker, shorter route would have reached.
   */
  private readonly reached = new Set<string>()
  /** What passed over a chain, or ended the walk, that `NoChainReason` names. */
  private readonly seen = new Set<NoChainReason>()
  /** Whether any candidate was refused, and whether any could be taken: `all refused` is both. */
  private refused = false
  private takeable = false

  constructor(
    orphan: string,
    facts: ParentFacts,
    limits: ChainLimits = CHAIN_LIMITS,
    rejected: ReadonlySet<string> = new Set(),
  ) {
    this.orphan = orphan
    // At least one of each: a walk allowed no search or no chain would report "no candidates"
    // for an orphan it never looked at.
    this.limits = {
      ...limits,
      maxChains: Math.max(1, limits.maxChains),
      maxSearches: Math.max(1, limits.maxSearches),
    }
    this.rejected = rejected
    if (isParent(facts, limits.parentChunks)) this.seen.add('already a parent')
    else this.queue.push({ orphan, path: [orphan], links: [], score: 1 })
  }

  /**
   * The partial chain to search next, or `undefined`: while a search is in flight, and once the
   * walk is done. Finished chains that have become the best entry are taken as answers on the way.
   *
   * `upTo` pauses the walk where it has taken that many chains **and the next step is a search**:
   * `undefined` comes back with `done` still false, and a later call without it carries on from
   * the same place. Chains that cost no search are taken before the pause — a finished chain
   * above every partial one is proven now — and a walk with nothing left to ask is `done` at the
   * pause, not at a second call. Read `soFar` at a pause.
   */
  next(upTo = Infinity): PartialChain<R> | undefined {
    if (this.inFlight || this.seen.has('budget')) return undefined
    while (this.chains.length < this.limits.maxChains && !this.confident) {
      const top = this.queue[0]
      if (!top) return undefined
      const piece = lastOf(top)
      // A piece reached already, by a better route, is passed over before the budget is asked:
      // it would cost nothing, so it must not end the walk as "budget".
      if (this.reached.has(piece)) {
        this.queue.shift()
        continue
      }
      if (finished(top)) {
        this.queue.shift()
        this.reached.add(piece)
        this.chains.push(top)
        continue
      }
      if (this.searches >= this.limits.maxSearches) {
        this.seen.add('budget')
        return undefined
      }
      // Paused: the budget is asked first, so a walk out of searches is done, not paused.
      if (this.chains.length >= upTo) return undefined
      this.queue.shift()
      this.reached.add(piece)
      this.searches++
      this.inFlight = top
      return top
    }
    return undefined
  }

  /** What the search of `next`'s chain found, at every end of its last piece. */
  offer(searched: PartialChain<R>, found: readonly LinkCandidate<R>[]): void {
    if (searched !== this.inFlight) throw new Error('offer: not the chain in flight')
    this.inFlight = undefined
    const { maxLinks, minScore, parentChunks } = this.limits
    const from = searched.path[searched.path.length - 1]!
    for (const listed of byPiece(found)) {
      const candidate = factsOf(listed)
      if (searched.path.includes(candidate.id)) continue
      const conf = usableConf(candidate)
      const parent = isParent(candidate, parentChunks)
      if (
        conf === undefined ||
        !takeablePiece(candidate) ||
        // Neither a parent nor sized: it might be a whole neuron, and extending one costs minutes.
        (!parent && typeof candidate.l2Chunks !== 'number')
      ) {
        this.refused = true
        continue
      }
      this.takeable = true
      // A piece that is not a parent needs one more link after it, at least.
      if (searched.links.length + (parent ? 1 : 2) > maxLinks) {
        this.seen.add('too long')
        continue
      }
      const step = Math.min(conf, 1)
      const score = searched.score * step
      if (score < minScore) {
        this.seen.add('below floor')
        continue
      }
      const path = [...searched.path, candidate.id]
      const link = { from, to: candidate.id, conf: step, refs: listed.map((one) => one.ref) }
      const chain = { orphan: this.orphan, path, links: [...searched.links, link], score }
      const reaching = parent
        ? {
            ...chain,
            parent: candidate.id,
            weakest: Math.min(step, ...searched.links.map((one) => one.conf)),
          }
        : undefined
      // Rejected: kept to be listed apart, never queued, so the walk goes on to the next best.
      // The first found is kept: it was found by the best route.
      const key = reaching ? pathKey(reaching) : undefined
      if (reaching && key && this.rejected.has(key)) {
        this.seen.add('rejected')
        if (!this.foundRejected.has(key)) this.foundRejected.set(key, reaching)
        continue
      }
      this.insert(reaching ?? chain)
    }
  }

  /**
   * Whether the best chain reached `stopScore`, which ends the walk. Only the best is asked: it
   * is the one a reader accepts without looking further.
   */
  private get confident(): boolean {
    const { stopScore } = this.limits
    return stopScore < 1 && this.chains.length > 0 && this.chains[0]!.score >= stopScore
  }

  /** Whether the walk has nothing more to ask. */
  get done(): boolean {
    return (
      this.inFlight === undefined &&
      (this.confident ||
        this.chains.length >= this.limits.maxChains ||
        this.seen.has('budget') ||
        !this.queue.some((entry) => !finished(entry)))
    )
  }

  /**
   * The chains taken so far, for a walk paused at `next(upTo)`: each is final, and proven better
   * than anything the rest of the walk can find. Finished chains still queued below a partial one
   * are left out, since a resumed walk may yet find better ones.
   */
  soFar(): OrphanChains<R> {
    return {
      orphan: this.orphan,
      chains: [...this.chains],
      searches: this.searches,
      ...this.rejectedFound(),
    }
  }

  /** `OrphanChains.rejected`, where the walk has found any. */
  private rejectedFound(): { rejected?: Chain<R>[] } {
    return this.foundRejected.size === 0 ? {} : { rejected: [...this.foundRejected.values()] }
  }

  result(): OrphanChains<R> {
    if (!this.done) throw new Error('result: the walk is not done')
    // Finished chains still queued are real answers. Out of budget, or stopped at a confident best
    // chain, they are not proven the best, since a partial chain above them was never searched;
    // they are still the best found. Still one chain per parent, as `next` takes them.
    const chains = [...this.chains]
    const reached = new Set(this.reached)
    for (const entry of this.queue) {
      if (chains.length >= this.limits.maxChains) break
      if (!finished(entry) || reached.has(entry.parent)) continue
      reached.add(entry.parent)
      chains.push(entry)
    }
    const found = {
      orphan: this.orphan,
      chains,
      searches: this.searches,
      ...this.rejectedFound(),
    }
    if (chains.length > 0) return found
    const seen = new Set(this.seen)
    if (this.refused && !this.takeable) seen.add('all refused')
    return {
      ...found,
      reason: NO_CHAIN_REASONS.find((one) => seen.has(one)) ?? 'no candidates',
    }
  }

  private insert(entry: Entry<R>): void {
    let low = 0
    let high = this.queue.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (compareEntries(this.queue[mid]!, entry) <= 0) low = mid + 1
      else high = mid
    }
    this.queue.splice(low, 0, entry)
  }
}

/** The piece a queue entry ends in: the parent of a finished chain, else the piece to search. */
const lastOf = <R>(entry: Entry<R>): string => entry.path[entry.path.length - 1]!

/**
 * One piece's facts from all its listings (best first): the best listing's `conf`, a nucleus or
 * an organelle if any listing says so, and the first size known. So whether a piece is taken, or
 * is a parent, does not depend on which of its ends scored highest.
 */
function factsOf<R>(listed: readonly LinkCandidate<R>[]): LinkCandidate<R> {
  const best = listed[0]!
  return {
    ...best,
    nucleus: listed.some((one) => one.nucleus === true) ? true : best.nucleus,
    organelle: listed.some((one) => one.organelle === true) ? true : best.organelle,
    l2Chunks: listed.find((one) => typeof one.l2Chunks === 'number')?.l2Chunks ?? best.l2Chunks,
  }
}

/** A candidate's `conf` where it can score a link — a finite number above 0 — else undefined. */
function usableConf(candidate: Pick<LinkCandidate<unknown>, 'conf'>): number | undefined {
  const { conf } = candidate
  return typeof conf === 'number' && Number.isFinite(conf) && conf > 0 ? conf : undefined
}

/**
 * Every listing of each piece, best usable `conf` first (at a tie, the first listed; the sort is
 * stable): a piece listed at two ends of the last piece is one step, scored at its best.
 */
function byPiece<R>(found: readonly LinkCandidate<R>[]): LinkCandidate<R>[][] {
  return [...groupBy(found, (candidate) => candidate.id).values()].map((listed) =>
    listed.sort((a, b) => (usableConf(b) ?? -1) - (usableConf(a) ?? -1)),
  )
}

/**
 * Where one piece of a turned-around chain is merged: onto `onto`, the piece one step nearer the
 * parent. The contacts are the search's listings of the piece at `onto`'s ends — or the other way
 * round: a link was found from the orphan's side, so **its tip is on the piece, not on `onto`**,
 * which is the opposite of a review card's row, whose tip is on the root merged onto.
 */
export interface Join<R> {
  readonly onto: string
  /**
   * Every chain's listings of this link, the better chain's first, each once by `parentTrees`'
   * `keyOf` (two walks build their own objects for one contact).
   */
  readonly refs: readonly R[]
}

/**
 * One parent and every accepted chain that reached it, turned around so the parent is the root.
 *
 * As **joins by piece**, not placed pieces — the shape `acceptedTree` (`mergePlan.ts`) reads:
 * where each piece sits is `piecesOf`'s to decide, once, on the merge side, as for every other
 * tree Submit merges.
 */
export interface ParentTree<R> {
  readonly parent: string
  /**
   * Every piece (orphans included) and what it may be merged onto: one join per distinct `onto`,
   * in the order of the chains, best first. A piece on two chains can have two.
   */
  readonly joins: ReadonlyMap<string, readonly Join<R>[]>
  /** The chains it was built from, best first. */
  readonly chains: readonly Chain<R>[]
}

/** Chains that cannot be merged as they stand: together they would join two parents. */
export interface ChainConflict<R> {
  readonly parents: readonly string[]
  readonly chains: Chain<R>[]
}

export interface ParentTrees<R> {
  /** By parent id (`compareIds`), so the order does not depend on the order of accepts. */
  readonly trees: readonly ParentTree<R>[]
  /**
   * Accepted chains that share a piece with a chain to another parent, or pass through another
   * chain's parent, with every chain they touch that way. Merging them all would join two
   * parents, which nobody accepted; merging one would put another's orphan into the wrong neuron.
   * So **none of them is merged**, and the reader rejects one. A chain that shares only its
   * parent with them is not held back.
   */
  readonly conflicts: readonly ChainConflict<R>[]
}

/**
 * The accepted chains grouped by parent, each turned around so the parent is the root (the
 * header's second section).
 *
 * Two orphans can share pieces: through the same piece to the same parent is one tree, and a
 * shared link is one join.
 */
export function parentTrees<R>(
  accepted: readonly Chain<R>[],
  /** What makes two contacts the same contact. By identity where not given. */
  keyOf: (ref: R) => unknown = (ref) => ref,
): ParentTrees<R> {
  const chains = [...accepted].sort(compareChains)
  /*
   * Which chains touch: a union-find over every root on any chain **but its parent**. Two chains
   * that share only their parent do not conflict, so a parent must not join them; they meet again
   * below, in one tree per parent.
   */
  const root = new Map<string, string>()
  const find = (id: string): string => {
    if (!root.has(id)) root.set(id, id)
    let at = id
    while (root.get(at) !== at) at = root.get(at)!
    root.set(id, at)
    return at
  }
  for (const chain of chains) {
    const a = find(chain.orphan)
    for (const id of chain.path.slice(1, -1)) {
      const b = find(id)
      if (b !== a) root.set(b, a)
    }
  }
  const allParents = new Set(chains.map((chain) => chain.parent))
  const merged: Chain<R>[] = []
  const conflicts: ChainConflict<R>[] = []
  for (const group of groupBy(chains, (chain) => find(chain.orphan)).values()) {
    const parents = [...new Set(group.map((chain) => chain.parent))].sort(compareIds)
    // Pieces shared between chains to two parents; or a chain that passes through some other
    // chain's parent, which would carry its orphan through one neuron into another.
    const through = group.some((chain) =>
      chain.path.slice(0, -1).some((id) => allParents.has(id)),
    )
    if (parents.length > 1 || through) {
      const touched = new Set(parents)
      for (const chain of group)
        for (const id of chain.path) if (allParents.has(id)) touched.add(id)
      conflicts.push({ parents: [...touched].sort(compareIds), chains: group })
    } else merged.push(...group)
  }
  /*
   * And the chains ending at a parent some conflicting chain passes through: merged on their own,
   * they would build the very tree the passing chain joins to another neuron, so they are held
   * back with it — "every chain they touch".
   */
  for (const conflict of conflicts) {
    // Only a parent passed *through*; one a conflicting chain merely ends at is shared, not joined.
    const passed = new Set(
      conflict.chains.flatMap((chain) =>
        chain.path.slice(0, -1).filter((id) => allParents.has(id)),
      ),
    )
    const caught = merged.filter((chain) => passed.has(chain.parent))
    if (caught.length === 0) continue
    conflict.chains.push(...caught)
    for (const chain of caught) merged.splice(merged.indexOf(chain), 1)
  }
  const trees: ParentTree<R>[] = []
  // `merged` keeps `chains`' order, best first, within each parent.
  for (const [parent, group] of groupBy(merged, (chain) => chain.parent)) {
    const joins = new Map<string, Array<{ onto: string; refs: R[] }>>()
    for (const chain of group) {
      for (const link of chain.links) {
        // Turned around: `from` is merged onto `to`, the piece nearer the parent.
        const held = joins.get(link.from) ?? []
        if (held.length === 0) joins.set(link.from, held)
        let join = held.find((one) => one.onto === link.to)
        if (!join) held.push((join = { onto: link.to, refs: [] }))
        for (const ref of link.refs) {
          const key = keyOf(ref)
          if (!join.refs.some((one) => keyOf(one) === key)) join.refs.push(ref)
        }
      }
    }
    trees.push({ parent, joins, chains: group })
  }
  trees.sort((a, b) => compareIds(a.parent, b.parent))
  conflicts.sort((a, b) => compareIds(a.parents[0]!, b.parents[0]!))
  return { trees, conflicts }
}

/**
 * A chain's path read back from its text (`pathKey`: ids joined by `/`), or undefined for text
 * that is not one — a chain is at least an orphan and a parent. The one reader of that spelling.
 */
export function chainPath(text: unknown): string[] | undefined {
  if (typeof text !== 'string') return undefined
  const ids = text.split('/')
  return ids.length >= 2 && ids.every((id) => id !== '') ? ids : undefined
}
