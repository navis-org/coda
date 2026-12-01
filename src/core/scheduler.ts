/**
 * DAG executor implementing Coda's hybrid evaluation model.
 *
 *   cheap nodes      re-run automatically as you edit (auto pass)
 *   expensive nodes  go `stale` and wait for an explicit Run (full pass)
 *
 * Freshness is decided by *provenance keys*, not by data comparison. Every node gets a
 * desired key derived from (type, params, upstream desired keys), computed for the whole
 * graph in topological order without touching any data. A node is fresh iff its cached
 * entry carries its current desired key. This means:
 *
 *   - editing a param upstream invalidates the whole downstream chain instantly,
 *   - undoing that edit makes the old cache entries valid again for free,
 *   - and nothing has to be re-hashed per row.
 */

import type { CodaGraph, GraphEdge, GraphNode } from './graph'
import {
  ancestors,
  inboundIndex,
  loopRegion,
  loopsIn,
  mayHaveLoops,
  nodeLabel,
  nodesById,
  portKey,
  referenceEdgeIds,
  topoSort,
} from './graph'
import { cacheExpired, lapsesAt } from './cachePolicy'
import type { CachePolicy } from './cachePolicy'
import { hashValue } from './hash'
import type { InferenceResult } from './inference'
import { hasErrors, inferGraph } from './inference'
import type {
  EvalContext,
  IssueFix,
  LoopIteration,
  LoopPlan,
  NodeDefinition,
  ParamValue,
  ParamValues,
  PortDef,
  RerunResult,
} from './node'
import { findParam, resolveColumn, resolveColumns, visibleParams, withDefaults } from './node'
import { getNodeDef } from './registry'
import { inputPorts, outputPorts } from './ports'
import type { CodaType } from './types'
import type { Value } from './values'
import { datasetIdentity } from './values'
import type { DataSource } from '../data/source'
import { errorFix, errorMessage } from './errors'
import { throwIfAborted } from './slice'
import { variantGraph } from './variantRun'
import { untilAborted } from '../data/memoPromise'

export type NodeRunState =
  /** Never evaluated, and nothing is asking it to be. */
  | 'idle'
  /** Inputs/params changed; needs an explicit Run (expensive) or the next auto pass. */
  | 'stale'
  /** Currently executing. */
  | 'running'
  /** Cached output is current. */
  | 'ok'
  /** `evaluate` threw, or the node has a blocking type error. */
  | 'error'
  /** Cannot run because something upstream is stale, errored or disabled. */
  | 'blocked'
  /** Muted by the user. */
  | 'disabled'

export interface NodeRunInfo {
  state: NodeRunState
  error?: string
  /** The button that answers `error`, where the node knows one (`IssueFix`, `FixableError`). */
  fix?: IssueFix
  /** Wall-clock of the last successful evaluation. */
  durationMs?: number
  /** 0..1 while running. */
  progress?: number
  note?: string
}

export interface RunOptions {
  /**
   * 'auto'  — execute only cheap stale nodes; expensive ones are left stale.
   * 'full'  — execute everything stale, expensive included.
   */
  mode: 'auto' | 'full'
  /**
   * Restrict to these nodes plus their ancestors. Used by "run this node" and by the
   * auto pass after a single param edit. Undefined means the whole graph.
   */
  targets?: readonly string[]
  /**
   * This run was started by the editor rather than by a person.
   *
   * Separate from `mode`, and it has to be: auto-run's whole point is that it runs the *full*
   * pass automatically, so `mode` is `'full'` there and the `cost: 'expensive'` deferral never
   * fires. For an ordinary expensive node that is exactly what was asked for. For a loop it is
   * four hundred queries and four hundred files, 700ms after a keystroke — the thing `For Each`
   * is marked expensive to prevent, arriving through the one door that marking does not cover.
   *
   * So loops read this instead of `mode`: **a loop iterates only when somebody asked it to.**
   */
  automatic?: boolean
}

export interface RunSummary {
  executed: string[]
  failed: string[]
  /** Expensive nodes deliberately left stale by an auto pass. */
  deferred: string[]
  /**
   * Every node that ran inside a loop's region, begin nodes included.
   *
   * Here because `executed` is a **set of node ids** and cannot say a node ran four hundred
   * times. Anything that acts on a finished run has to know the difference: a Download inside a
   * loop already wrote its files through `onIteration`, one per element, and would otherwise be
   * handed one more write at the end for the last element — a stray four-hundred-and-first file
   * nobody asked for and nothing explains.
   */
  loopNodes: string[]
  /** Loop passes made this run, across every loop. Zero on a graph with no loop in it. */
  iterations: number
  cancelled: boolean
  durationMs: number
}

/**
 * How far the run in flight has got, while it is still going.
 *
 * A **step is a node in the run's scope**, counted once each — which is the only denominator
 * anything outside this class could not work out for itself. A run's scope is not the graph: it
 * is the targets plus their ancestors (plus any loop region pulled in whole), so a surface
 * counting stale nodes instead would put a "run this node" at a third of the way along and leave
 * it there. `resolveScope` is the one place that knows, hence this.
 *
 * Two properties are worth stating because a bar that breaks either reads as broken rather than
 * as informative:
 *
 *  - **`done` never goes backwards within a run.** A node settles once, and a mid-flight loop
 *    contributes its region's share as a fraction that only grows — see `countLoopPass`.
 *  - **A node that was already fresh is done the moment the walk reaches it.** Re-running a
 *    cached graph fills the bar at once, which is the true answer: there was nothing to do.
 *
 * `undefined` between runs, and also *during* a run whose scope is empty — nothing to be a
 * fraction of, and a bar drawn over that would be a bar with no meaning.
 */
export interface RunProgress {
  /** Steps settled, including the share a loop part way through its passes has covered. */
  done: number
  /** Steps this run will attempt. Never zero — see above. */
  total: number
}

/** What one node's turn came to. `aborted` is the only one that ends the walk. */
type NodeVerdict = 'ran' | 'skipped' | 'blocked' | 'failed' | 'aborted'

/** What arrived on a node's input ports, and whether a required one was missing. */
interface GatheredInputs {
  inputs: Record<string, Value | undefined>
  inputKeys: Record<string, string>
  blocked: boolean
  /**
   * Why this node cannot run at all — a wired `reference` that resolved to nothing.
   *
   * Composed here rather than thrown by the node, because this is the one layer that can tell
   * the two states apart: `datasetIdentity` collapses "no wire" and "a wire whose dataset has
   * not resolved" into the same `undefined`, and every reference reader therefore refused with
   * a sentence about the *wiring* — `Wire a CAVE Dataset` on a card with a Dataset wired to it.
   * See `unresolvedReference`.
   */
  refusal?: string
}

/**
 * Everything one run carries between its nodes.
 *
 * `keys` and `available` are deliberately **mutable**: a loop advances its index between passes,
 * which re-keys its whole region, so freshness cannot be settled once before the walk. Every
 * other field is fixed for the run.
 */
interface RunPass {
  graph: CodaGraph
  inference: InferenceResult
  nodes: Map<string, GraphNode>
  inbound: Map<string, GraphEdge>
  scope: Set<string>
  summary: RunSummary
  controller: AbortController
  generation: number
  mode: 'auto' | 'full'
  /** See `RunOptions.automatic`. Read by loops, which defer on it whatever the mode says. */
  automatic: boolean
  keys: Map<string, string>
  /**
   * The step count behind `Scheduler.runProgress`, or `undefined` for a run with an empty scope
   * — nothing to be a fraction of, and a bar drawn over that would be a bar with no meaning.
   *
   * The three are kept apart rather than summed as they arrive because they move on different
   * clocks: a node settles once and for good, while a loop's share and the running node's share
   * are each *replaced* as they go and forgotten wholesale the moment what they stand for is
   * counted as settled.
   */
  steps: { total: number; settled: number; loop: number; running: number } | undefined
  available: Set<string>
  /**
   * What each loop exit returned on the pass before this one — the accumulator of a fold.
   *
   * Not a cache entry, for `previews`' reason: a half-finished total stored under a provenance
   * key would be the answer *for* that key, so a loop cancelled at element 40 of 300 would leave
   * a Collect claiming to hold all three hundred.
   */
  accumulations: Map<string, Readonly<Record<string, Value>>>
}

/** How an evaluation came out, before any walk has recorded it. */
type Outcome = 'ran' | 'failed' | 'aborted' | 'retired'

/**
 * One top-level evaluation in flight, which **belongs to its key rather than to a run**.
 *
 * Its key is the whole of what the work answers (invariant 4), so the work is still worth having
 * for exactly as long as the graph still asks for that key — however many runs supersede the one
 * that started it, a ten-minute NBLAST included. A newer walk
 * reaching the node *adopts* the evaluation and awaits it; an edit that moves the key *retires*
 * it, which is the only thing besides `cancel` that aborts one.
 *
 * Top-level only. A loop's region re-keys on every pass, so its evaluations still take the run's
 * own signal and a newer run still stops a loop — see `docs/core.md`.
 */
interface Evaluation {
  key: string
  /** Aborted with `RETIRED` as the reason when the graph stopped asking for `key`. */
  controller: AbortController
  done: Promise<Outcome>
  /**
   * The walk currently awaiting this, whose progress bar its `ctx.progress` feeds.
   *
   * Three fields copied out rather than the pass itself: an evaluation outlives the walk that
   * started it, and holding the `RunPass` would hold that walk's graph, inference and key map for
   * as long as the node runs — ten minutes, for the NBLAST this exists for.
   */
  walk: Walk
}

/** What an evaluation may read of a walk — see `Evaluation.walk`. */
type Walk = Pick<RunPass, 'steps' | 'generation' | 'controller'>

function walkOf(pass: RunPass): Walk {
  return { steps: pass.steps, generation: pass.generation, controller: pass.controller }
}

/** Who an evaluation answers to: whose signal stops it, and whose bar its progress moves. */
type Owner = Pick<Evaluation, 'controller' | 'walk'>

/** The abort reason that tells a retired evaluation from a cancelled one. */
const RETIRED = Symbol('retired')

/**
 * One loop pass, as the host is told about it.
 *
 * Extends `LoopIteration` rather than restating its three fields: they were copied across one by
 * one at the call site, so adding a field to a pass meant editing two interfaces and a copy, and
 * a missed one is a field that is silently always absent host-side.
 */
export interface IterationInfo extends LoopIteration {
  /** The `For Each` node driving this loop. */
  nodeId: string
  /** The region's other nodes, in the order they just ran. */
  region: readonly string[]
}

interface CacheEntry {
  key: string
  outputs: Record<string, Value>
  /**
   * When the oldest data behind these outputs was read from a server, if the node said.
   *
   * Here rather than in `NodeRunInfo` because this is a property of the *result*: it has to
   * survive the result being restored from this very cache, which is precisely when a node does
   * not run and anything recorded in run state would be gone.
   */
  fetchedAt?: number
  /**
   * What `ctx.warn` said about this result, in the order it was said.
   *
   * Here rather than in `NodeRunInfo` for `fetchedAt`'s reason, and it matters more: a caveat
   * that expired on the next unrelated run would leave the caveated result on screen with
   * nothing beside it. Absent when the node warned about nothing, so the common case allocates
   * nothing.
   */
  warnings?: readonly string[]
}

/** Shared instance for nodes with no recorded state — see `Scheduler.info`. */
const IDLE: NodeRunInfo = Object.freeze({ state: 'idle' })

/**
 * The longest a full run waits for a referenced node to name itself (`Scheduler.settle`) before
 * going on without it — a cold CAVE listing is every datastack's materializations, measured at a
 * few seconds, and a server that never answers must not hold every Run behind it.
 */
const SETTLE_CEILING_MS = 20_000

export interface SchedulerHost {
  /** Resolve a DataSource id from a DatasetValue to the live source object. */
  resolveSource(sourceId: string): DataSource
  /** Called whenever node run state changes, so the UI can repaint. Should be cheap. */
  onStateChange?(): void
  /**
   * The run in flight has got further through its scope. Read back with `runProgress`.
   *
   * Its own channel, and the reason is what the other two cost. `onStateChange` re-walks the
   * graph for observed schemas — right once at the end of a run, wrong `scope.size` times
   * during one, since a step reveals no schema the run's final notification will not. And
   * `onPreview` moves what a viewer *draws*, which a step does not. A host that only wants to
   * repaint a badge or a bar wants neither of those walks.
   */
  onRunProgress?(): void
  /**
   * Called when a running node publishes or drops a partial result.
   *
   * Separate from `onStateChange` because the two ask different questions of the UI. A state
   * change moves a badge, and a card subscribes to it through its *own* node's state; a preview
   * changes what is on somebody *else's* card — the 3D viewer draws from its inputs, so the node
   * whose value moved is not the node that has to repaint. Nothing about the publishing node's
   * state changed, so a host listening only to `onStateChange` would compute the same answer and
   * never re-render.
   *
   * Also cheaper: `onStateChange` re-walks the graph for observed schemas, which a partial
   * geometry value cannot have changed, and this fires four times a second during a fetch.
   */
  onPreview?(): void
  /**
   * Called after every pass of a `For Each`, and **awaited** before the next one starts.
   *
   * The seam a loop's side effects come through, and it has to be a moment rather than a report
   * for two reasons that are separately sufficient. `RunSummary.executed` is a set of node ids,
   * so a Download that ran four hundred times is in it once; and a chart or a 3D scene is
   * captured off a **live canvas**, which means React has to have committed this element's
   * geometry before anything reads pixels — a thing only the host can wait for.
   *
   * Awaited, so a host that writes a file or waits a frame actually holds the loop up rather
   * than racing the next pass. A throw is recorded against the element and the loop continues:
   * one unwritable file is not a reason to abandon the other three hundred and ninety-nine.
   */
  onIteration?(info: IterationInfo): Promise<void> | void
  /**
   * A held result has reached the end of its node's cache lifetime (`GraphNode.cache`).
   *
   * The host answers with `refreshStates`, which is where the lapse is taken — this only says
   * *when*. Nothing else: a lapse turns a badge stale and fetches nothing, so a host that ignores
   * this (a document in the background) loses only a badge, and derives it on the way back in.
   */
  onLapseDue?(): void
  /**
   * A running node recorded what it decided (`EvalContext.record`, `ParamBase.runRecord`): write
   * it into the document's `paramId` of `nodeId`. The host owns the document; the scheduler only
   * relays. Out of the key, so the write re-keys nothing and runs nothing.
   */
  onRecord?(nodeId: string, paramId: string, value: ParamValue): void
}

/**
 * The longest a lapse timer is set for. `setTimeout` takes a signed 32-bit delay, and anything
 * past it — the thirty-day lifetime is — fires *at once*. Firing early instead is harmless: the
 * host re-derives, nothing has lapsed, and the timer is set again.
 */
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * How many times any Scheduler's held results have changed — for the memory readout, which walks
 * every held value only when this has moved rather than on every tick of its clock.
 *
 * One counter across every document rather than one each: the readout's question is only "has
 * anything changed", and a background document's Scheduler is reachable only through the store.
 */
let heldChanges = 0

export function heldResultsVersion(): number {
  return heldChanges
}

/** A map that counts its writes into `heldChanges`, so no call site has to remember to. */
class HeldMap<V> extends Map<string, V> {
  override set(key: string, value: V): this {
    heldChanges += 1
    return super.set(key, value)
  }
  override delete(key: string): boolean {
    const had = super.delete(key)
    if (had) heldChanges += 1
    return had
  }
  override clear(): void {
    if (this.size > 0) heldChanges += 1
    super.clear()
  }
}

export class Scheduler {
  private cache = new HeldMap<CacheEntry>()
  private states = new Map<string, NodeRunInfo>()
  /**
   * Nodes asked to ignore their persistent data cache on the next run they actually execute.
   *
   * Session state, never the document — see `clearNodeCache`. Spent on execution rather than on
   * the run, so a request made against an expensive node survives every cheap pass in between.
   */
  private forceRefresh = new Set<string>()
  /**
   * How many times each node's result has lapsed — folded into its provenance key, like
   * `loopIndex`.
   *
   * **The key has to move, and nothing in the document moved it.** A lapsed node re-fetches under
   * the same params and the same upstream, so its key would be unchanged — and every node
   * downstream would go on answering, fresh by key, from data the lapse exists to replace. Bumping
   * this re-keys the node and its descendants at once, which turns them all stale while their old
   * outputs stay on screen: what an edit does, without anybody making one. Session state, for
   * `loopIndex`'s reasons.
   */
  private lapses = new Map<string, number>()
  /**
   * Entries that have already lapsed once, so a stale entry left in place does not lapse again on
   * every `refreshStates` — which would move the key each time and retire a run of the very node
   * it asked for. Weak, because an entry replaced in the cache must not be kept alive by this.
   */
  private lapsed = new WeakSet<CacheEntry>()
  /** The timer for the soonest result due to lapse, and when it fires. See `setLapseAlarm`. */
  private lapseAlarm: { due: number; timer: ReturnType<typeof setTimeout> } | undefined
  /**
   * Partial outputs a still-running node has published through `ctx.publish`.
   *
   * Deliberately *not* a `CacheEntry`. A cache entry is keyed by provenance and is the answer
   * for that key (invariant 4); a preview is a half-finished value that happens to be worth
   * drawing. Storing one as the other is how a run cancelled at body 40 of 300 would leave a
   * scene that looks complete and that nothing would ever re-fetch — the entry's key would
   * match, so no later run would even be scheduled.
   *
   * Read *before* the cache by `output`/`outputs`, because while a node is running the preview
   * is the newer truth and whatever the cache holds belongs to a key that has already moved.
   *
   * **Kept until something newer replaces it, or nothing is coming to** (`docs/core.md`, "A
   * partial result, while the node is still running"). Newer: a publish, or a run of the node
   * ending on its own (the evaluation's `finally`). Nothing coming: Cancel, `invalidateAll`, or
   * a node no longer `stale` (`dropUnawaited`). A run that was stopped drops nothing, so a
   * retired run's partial stands until the run replacing it publishes.
   */
  private previews = new HeldMap<Record<string, Value>>()
  /**
   * Which entries in `previews` were **derived** — computed by `derivePreviews` from somebody
   * else's partial, rather than published by the node itself.
   *
   * Kept apart for two reasons. A derive starts from the partials that are genuinely a node's
   * own, so without this it would feed on its own output and walk the graph one node per pass.
   * And the whole derived chain is dropped together when the partial under it is, since every
   * one of them answers a question about a value that no longer exists.
   */
  private derived = new Set<string>()
  /**
   * The graph as `refreshStates` last saw it — what a derive runs against.
   *
   * **Not the running pass's graph**, and that is the point rather than an economy: the case a
   * derive exists for is a reader clicking a row in a card while the node above it is still
   * fetching, which is an edit, and the pass's graph is the one from before they clicked.
   */
  private latest: { graph: CodaGraph; inference: InferenceResult } | undefined
  /** The derive in flight, and whether another was asked for while it ran. See `askDerive`. */
  private deriving: Promise<void> | undefined
  private deriveAgain = false
  /**
   * The in-flight derive's signal, so anything that invalidates its answers can stop it.
   *
   * **A derive awaits an `evaluate` while the walk runs other nodes**, so between the await and
   * the write the partial it was computed from can be gone — the node settled, or a Cancel came
   * in. Without a signal the write still lands, and because `outputs()` prefers a preview to the
   * cache, that half-input value then shadows the node's real result for as long as the session
   * lasts, with nothing left to drop it. It is also how a derived `evaluate` sees Cancel at all.
   */
  private deriveAbort: AbortController | undefined
  /**
   * Warnings raised by the node currently executing, before there is a cache entry to hold them.
   *
   * The point of `ctx.warn` is that it is heard *while* the work runs — "4,000 skeletons is
   * about four minutes" is only useful next to a Cancel button — and the entry that keeps it
   * afterwards does not exist until the node returns. So: copied into the entry on success and
   * dropped either way, since a failed run's caveat would sit under an error message explaining
   * something else.
   */
  private liveWarnings = new Map<string, string[]>()
  /**
   * Which element each `For Each` is currently on.
   *
   * **Session state that takes part in the provenance key**, which is the unusual combination
   * and the whole design. In the key because that is what makes a loop work at all: advancing
   * it re-keys the begin node, invariant 4 carries that to every descendant, and the region
   * re-runs without the scheduler knowing anything about what is in it.
   *
   * Out of the document because a param would make four hundred passes four hundred undo steps,
   * four hundred autosaves and an `index: 399` in the file you shared — a number that means
   * nothing to whoever opens it. It is `refreshParam`'s nonce with the same job and none of the
   * cost, and it is why running a loop leaves the graph byte-identical.
   *
   * Cleared per loop at the top of every run, so Run means "iterate", not "carry on from 411".
   */
  private loopIndex = new Map<string, number>()
  /**
   * Loops that reached their last element, as opposed to stopping part way.
   *
   * **The index alone cannot answer this**, and that is the bug it was written for. Cancel a
   * four-element loop after the second: the region's cache entries all answer the key for the
   * pass that completed, and `loopIndex` sits at 1 — so "is every region result still current?"
   * says yes, the next Run settles the loop untouched, and elements three and four are silently
   * never processed. Freshness is a fact about a *pass*; finishing is a fact about the loop, and
   * nothing in the key can carry it.
   *
   * Session state beside `loopIndex` and dropped with it, for the same reasons.
   */
  private loopDone = new Set<string>()
  /**
   * The snapshot `runProgress` hands out, replaced — never mutated — when it moves.
   *
   * The **only** part of the count that is instance state, and it is here because it is read
   * from outside a run. The counters themselves ride `RunPass` with everything else one run
   * owns, so a superseded run cannot reach a newer one's tally at all rather than being caught
   * on the way past a generation check.
   *
   * The store passes this straight to a zustand selector, which compares by identity: a mutated
   * object is a progress bar that never repaints, and it would look exactly like a stuck run.
   */
  private progress: RunProgress | undefined
  private abort: AbortController | undefined
  /** Top-level evaluations in flight, by node — see `Evaluation`. */
  private evaluations = new Map<string, Evaluation>()
  /**
   * Nodes a full run was asked for and no walk has finished with yet.
   *
   * Every walk takes this set into its scope and runs its expensive members, so a cheap pass that
   * supersedes a Run finishes the Run's work rather than deferring the rest of it back to
   * `stale`. Spent per node as a walk settles it, `forceRefresh`'s pattern; a retired node leaves
   * it too, so an accidental edit does not restart a long evaluation. See `docs/core.md`.
   */
  private requestedFull = new Set<string>()
  /** Bumped on every run; a superseded run's progress is not published. */
  private generation = 0
  private inFlight: Promise<RunSummary> | undefined
  private host: SchedulerHost

  constructor(host: SchedulerHost) {
    this.host = host
  }

  // -------------------------------------------------------------------------
  // State access
  // -------------------------------------------------------------------------

  /**
   * Returns a *stable* reference for unknown nodes. React's `useSyncExternalStore`
   * compares snapshots by identity, so allocating `{ state: 'idle' }` per call would
   * make every selector reading this look permanently changed.
   */
  info(nodeId: string): NodeRunInfo {
    return this.states.get(nodeId) ?? IDLE
  }

  /**
   * How far the run in flight has got, or `undefined` when nothing is running.
   *
   * Stable by identity between changes, for `info`'s reason exactly — see `RunProgress`.
   */
  runProgress(): RunProgress | undefined {
    return this.progress
  }

  /**
   * One or more nodes have settled for good.
   *
   * Called from the **top-level** walk only, which is what `iteration` says: `runNodes` is
   * handed one by each of a loop's passes and by nothing else, so "inside a pass" needs no
   * counter of its own. Inside a pass the same nodes run again on the next element, and
   * counting them there would take `done` past `total` on pass two and mean nothing on pass
   * three; the loop reports its region as one share instead.
   *
   * Clearing `loop` here is what makes the hand-over monotonic: the share a loop was publishing
   * is at most `region × (count - 1) / count`, and it is replaced by the whole `region` in the
   * same step.
   *
   * Spends each node's `requestedFull` here too, so no place can count a node as behind the run
   * and leave its full-run request standing — `owesFullRun` would then never come back false.
   */
  private countSettled(pass: RunPass, ids: Iterable<string>): void {
    let nodes = 0
    for (const id of ids) {
      this.requestedFull.delete(id)
      nodes += 1
    }
    const steps = pass.steps
    if (!steps) return
    steps.settled += nodes
    steps.loop = 0
    steps.running = 0
    this.publishProgress(pass, true)
  }

  /**
   * The share of a loop's region that its passes have covered.
   *
   * The whole reason a loop is not simply counted at its trigger: a four-hundred-element loop
   * over a ten-node region is most of the run, and a bar that sits still for all of it is a bar
   * that reads as a hung app. The For Each card's own bar says which element; this says what
   * that is worth against the rest of the graph.
   *
   * **Publishes without announcing**, because the pass it belongs to announces a couple of
   * statements later — `runLoop` sets the begin node's own `progress` and calls the host right
   * after this. Announcing here as well doubled a four-hundred-element loop's notifications for
   * a number that moves by `region / count` a pass.
   *
   * Only the *outermost* loop writes a share. A nested one runs inside a pass that is already
   * being counted, and letting it write would replace a share of the outer region with a share
   * of the inner one — a smaller number, and therefore a bar going backwards.
   */
  private countLoopPass(pass: RunPass, region: number, index: number, count: number): void {
    const steps = pass.steps
    if (!steps) return
    // `count > 0` and `index < count` both hold by construction: the only caller is the pass
    // loop itself, and the empty-collection case returns long before it.
    steps.loop = (region * index) / count
    this.publishProgress(pass, false)
  }

  /**
   * How far the node currently executing says it has got, as a fraction of its own one step.
   *
   * Without it the bar moves only as whole nodes settle, so the run that most looks like a hang —
   * one slow fetch — is exactly the one it says nothing about. `ctx.progress` is already reported
   * by every node whose work is worth watching (NBLAST, the centrality sweep, `Match Cell Types`,
   * Topology), and this is the same number the card's own ring draws, weighed against the rest of
   * the graph rather than against the node.
   *
   * **Only the top-level node**, which is what `iteration` says at the call site. A node inside a
   * loop pass is already spoken for by its region's share, and the begin node's own `progress` is
   * that share expressed a second way — folding either would count one thing twice.
   *
   * **Raised, never lowered**, within the node: nothing obliges a node to report monotonically,
   * and one that starts a second phase at 0.2 having reached 0.8 would otherwise walk the bar
   * backwards. Scoped to one node because `countSettled` zeroes it as that node settles, which is
   * also what makes the hand-over safe — the share is at most 1 and it is replaced by exactly 1.
   *
   * Publishes without announcing: `ctx.progress` calls the host itself a statement later, and
   * that notification carries this with it.
   */
  private countRunning(pass: Walk, fraction: number): void {
    const steps = pass.steps
    if (!steps) return
    steps.running = Math.max(steps.running, Math.min(1, Math.max(0, fraction)))
    this.publishProgress(pass, false)
  }

  /**
   * Rebuild the snapshot, and announce it if anything can see the difference.
   *
   * Clamped to `total` rather than trusted: the counters are maintained by two call sites and an
   * overshoot would draw a bar past its own track, which is a worse way to find out.
   *
   * Unchanged means untouched — the same reference is kept and nothing is announced. Every loop
   * begins with a `countLoopPass(…, 0, count)` that sets the share back to the zero the
   * preceding `countSettled` left, and a snapshot published for that is a new identity, a store
   * write and a re-render for identical pixels.
   *
   * The announcement is **`onRunProgress`, not `onStateChange`**, and the difference is what it
   * costs the host: `onStateChange` re-walks the graph for observed schemas, which is right once
   * at the end of a run and wrong `scope.size` times during one — on a 120-node graph that is
   * 120 whole-graph walks per auto pass, i.e. per keystroke pause, for a bar that auto passes
   * never even show. A step reveals no schema that the run's own final notification will not.
   */
  private publishProgress(pass: Walk, announce: boolean): void {
    const steps = pass.steps
    if (!steps || pass.generation !== this.generation) return
    const done = Math.min(steps.total, steps.settled + steps.loop + steps.running)
    if (this.progress?.done === done && this.progress.total === steps.total) return
    this.progress = { done, total: steps.total }
    if (announce) this.host.onRunProgress?.()
  }

  /**
   * Whether what this node is holding is a **partial** — published mid-run, or derived from one.
   *
   * The question a card asks about its own inputs: "is what I am drawing all of it yet?" One
   * map lookup, and a boolean, so a selector over it is stable by identity (invariant 7).
   *
   * Told from `info(id).state === 'running'` on purpose, which is a different question and the
   * one that reads wrong through an intermediate node: a `Filter Table` between a streaming node
   * and a card is never itself running, but it does hold a derived partial.
   */
  hasPartial(nodeId: string): boolean {
    return this.previews.has(nodeId)
  }

  /** Cached outputs of a node, if fresh or stale-but-present. Viewers read this. */
  outputs(nodeId: string): Record<string, Value> | undefined {
    return this.previews.get(nodeId) ?? this.cache.get(nodeId)?.outputs
  }

  /**
   * Every set of outputs this Scheduler is keeping alive, by node — for the memory readout.
   *
   * Both halves, where `outputs` answers with one: while a node runs, its preview *and* the result
   * it is about to replace are held, and a readout asked what is in memory has to see both.
   */
  heldOutputs(): Array<[nodeId: string, outputs: Record<string, Value>]> {
    const held: Array<[string, Record<string, Value>]> = []
    for (const [nodeId, outputs] of this.previews) held.push([nodeId, outputs])
    for (const [nodeId, entry] of this.cache) held.push([nodeId, entry.outputs])
    return held
  }

  /** One statement of the preview-before-cache rule, so the two cannot come to disagree. */
  output(nodeId: string, portId: string): Value | undefined {
    return this.outputs(nodeId)?.[portId]
  }

  get busy(): boolean {
    return this.inFlight !== undefined
  }

  /** Whether a full run's work is still owed — which a cheap pass arriving now will finish. */
  get owesFullRun(): boolean {
    return this.requestedFull.size > 0
  }

  /**
   * Recompute state labels from the graph without executing anything. Call after every
   * graph mutation so badges update immediately: fresh nodes stay 'ok', everything whose
   * key moved flips to 'stale' or 'blocked'.
   */
  refreshStates(graph: CodaGraph, inference?: InferenceResult): void {
    const inf = inference ?? inferGraph(graph)
    /*
     * The graph a derive runs against, kept here because this is the one call made after *every*
     * mutation — including the ones made while a run is in flight, which is precisely when a
     * derive has something to do. See `latest`.
     */
    this.latest = { graph, inference: inf }
    const { order, cyclic } = topoSort(graph)
    const nodes = nodesById(graph)
    const inbound = inboundIndex(graph)
    // Before the keys, which a lapse moves.
    this.lapse(nodes)
    /*
     * Skipped outright on an empty cache, which is every boot and every refresh after
     * `invalidateAll`. The keys have exactly one reader — the freshness test below, against a
     * `cached` that cannot exist — so with nothing cached every one of them is computed and
     * discarded unread. That is a `normalizeParams` and an FNV hash per node on the path to the
     * first paint, and the case it matters in is not the average one: a stored Explore selection
     * near `SELECT_ALL_WARN` serialises to a few hundred kB, whose `serialised` WeakMap is cold
     * at boot, so one node can cost milliseconds before anything is on screen. Deferred rather
     * than avoided — the first edit's `afterGraphChange` pays it, by which time it answers
     * something.
     *
     * The indexes are handed over rather than rebuilt, which is what the parameter is for; the
     * loop path already does this.
     */
    const keys =
      this.cache.size === 0 && this.evaluations.size === 0
        ? new Map<string, string>()
        : this.desiredKeys(graph, inf, order, { nodes, inbound })
    this.retireMoved(keys, nodes, inf)
    const fresh = new Set<string>()
    /*
     * Still being computed, for the key the graph still asks for. Its `running` badge is left
     * alone — overwriting it with `stale` is what made dragging a card look like it had stopped
     * the run — and what reads it counts as about to be supplied rather than missing.
     */
    const coming = new Set<string>()

    for (const nodeId of order) {
      const node = nodes.get(nodeId)!
      /*
       * An annotation is not in the dataflow, so it gets no state at all — not even 'idle'.
       * Labelling one would be the whole problem: with no cache entry it can never be fresh,
       * so it would sit permanently 'stale', counted by the toolbar badge and re-offered by
       * every Run, for a card holding a paragraph of prose.
       */
      if (getNodeDef(node.type)?.annotation) continue
      if (node.disabled) {
        this.setState(nodeId, { state: 'disabled' })
        continue
      }
      if (hasErrors(inf, nodeId)) {
        const first = inf.nodes[nodeId]?.issues.find((i) => i.severity === 'error')
        this.setState(nodeId, { state: 'error', error: first?.message ?? 'Invalid node' })
        continue
      }
      if (this.live(nodeId)) {
        coming.add(nodeId)
        continue
      }
      const cached = this.cache.get(nodeId)
      const isFresh = cached !== undefined && cached.key === keys.get(nodeId)
      if (isFresh) {
        fresh.add(nodeId)
        const prev = this.states.get(nodeId)
        this.setState(nodeId, {
          state: 'ok',
          ...(prev?.durationMs !== undefined ? { durationMs: prev.durationMs } : {}),
        })
        continue
      }
      // Not fresh. Blocked if any required input cannot be supplied.
      const def = getNodeDef(node.type)
      const upstreamReady = (def ? inputPorts(def, node.params) : []).every((port) => {
        if (port.required === false) return true
        const edge = inbound.get(portKey(nodeId, port.id))
        return edge ? fresh.has(edge.source) || coming.has(edge.source) : false
      })
      this.setState(nodeId, { state: upstreamReady ? 'stale' : 'blocked' })
    }

    for (const nodeId of cyclic) {
      this.setState(nodeId, {
        state: 'error',
        error: 'This node is part of a cycle. Remove a wire to break the loop.',
      })
    }

    this.pruneCache(graph)
    this.host.onStateChange?.()
    // Not `partialsDropped`: the derive it would ask for is asked below, for every edit.
    if (this.dropUnawaited()) this.host.onPreview?.()
    /*
     * The edit may have been downstream of a partial — a reader clicking a row in a card while
     * the node above it is still fetching — so what was derived from it is now an answer to the
     * wrong question. Last, after the states and the prune, so the derive sees the graph this
     * call has finished settling.
     */
    if (this.previews.size > 0) this.askDerive()
  }

  /**
   * Take every result whose data has outlived its node's cache lifetime: re-key the node (see
   * `lapses`) and ask its next execution to read the server rather than the store. Then set the
   * alarm for the soonest result still to lapse — one walk for both.
   *
   * Never a node still computing — moving its key would retire the run that is about to replace
   * the lapsed data, whose own entry arms the alarm when it lands — and never twice for one entry.
   * The policy is read first, so on a graph that set none this is a map lookup per held result.
   */
  private lapse(nodes: Map<string, GraphNode>): void {
    const now = Date.now()
    let soonest = Infinity
    for (const [nodeId, entry] of this.cache) {
      const due = lapsesAt(entry.fetchedAt, nodes.get(nodeId)?.cache)
      if (due === undefined || this.lapsed.has(entry)) continue
      if (now <= due) {
        soonest = Math.min(soonest, due)
        continue
      }
      if (this.live(nodeId)) continue
      this.lapsed.add(entry)
      this.lapses.set(nodeId, (this.lapses.get(nodeId) ?? 0) + 1)
      this.forceRefresh.add(nodeId)
    }
    this.setLapseAlarm(soonest)
  }

  /**
   * Point the lapse timer at `due` — `Infinity` for none. Left alone when it already is, so an
   * ordinary edit does not tear a timer down and build the same one again.
   */
  private setLapseAlarm(due: number): void {
    if (due === (this.lapseAlarm?.due ?? Infinity)) return
    clearTimeout(this.lapseAlarm?.timer)
    this.lapseAlarm = undefined
    if (due === Infinity) return
    // A beat past `due`, so the host's re-derive finds the entry strictly older than its lifetime.
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, due - Date.now() + 50))
    const timer = setTimeout(() => {
      this.lapseAlarm = undefined
      this.host.onLapseDue?.()
    }, delay)
    this.lapseAlarm = { due, timer }
  }

  /** Drop cached results, e.g. after switching datasets or on user request. */
  invalidateAll(): void {
    // An evaluation still in flight would put its result straight back under a key that, after a
    // dataset switch, nothing may trust any more.
    for (const [nodeId, evaluation] of this.evaluations) this.retire(nodeId, evaluation)
    // A retired run keeps its partial (`previews`); after this, nothing is to be trusted.
    this.dropAllPartials()
    this.cache.clear()
    this.states.clear()
    this.forceRefresh.clear()
    this.lapses.clear()
    this.setLapseAlarm(Infinity)
    this.loopIndex.clear()
    this.loopDone.clear()
    this.host.onStateChange?.()
  }

  /**
   * Start from another Scheduler's results — what a duplicated workflow is handed.
   *
   * Sound only because a copy keeps its original's node ids: a cache entry is keyed by node id and
   * holds the provenance key it answered, so the copy's `refreshStates` finds every entry fresh
   * for exactly the nodes whose key still matches, and a later edit in either document moves only
   * that document's keys. The loop state rides along because it takes part in the key.
   *
   * New maps over the same values, so the copy costs no memory for the tables themselves while one
   * document's run still cannot evict the other's result. Previews and `forceRefresh` are left
   * behind — a half-finished value and a request made against the original are both facts about
   * the other document.
   */
  adoptResults(from: Scheduler): void {
    this.cache = new HeldMap(from.cache)
    this.states = new Map(from.states)
    this.loopIndex = new Map(from.loopIndex)
    this.loopDone = new Set(from.loopDone)
    // It takes part in the key, so it rides along for `loopIndex`'s reason.
    this.lapses = new Map(from.lapses)
  }

  invalidateNode(graph: CodaGraph, nodeId: string): void {
    this.cache.delete(nodeId)
    for (const id of descendantsOf(graph, nodeId)) this.cache.delete(id)
    this.refreshStates(graph)
  }

  /**
   * Ask a node to ignore its persistent data cache the next time it runs, and drop the results
   * that came from it.
   *
   * Two layers, and only the first is `invalidateNode`'s. Dropping the *result* makes the node
   * run again; it does not make the run reach the network, because `evaluate` fetches through
   * `loadCachedTable`, whose IndexedDB entry is keyed by what was fetched rather than by the
   * graph and is kept for a month. So "Invalidate" cleared the card and the re-run came back
   * instantly with the same bytes — a control that looked like it had worked.
   *
   * The flag is held here rather than in the document because it is a fact about *this session*:
   * it must not be saved, must not travel to whoever you send the file to, and must not take part
   * in the provenance key. It survives until the node actually executes, so asking for it on an
   * expensive node and then running the cheap pass does not quietly spend it.
   */
  clearNodeCache(graph: CodaGraph, nodeId: string): void {
    this.forceRefresh.add(nodeId)
    this.invalidateNode(graph, nodeId)
  }

  /**
   * `clearNodeCache`, with the node's key moved as a lapse moves it (`lapses`) — for a node asked
   * to decide afresh what its key cannot see: the ⟳ emptying a run record (`ParamBase.runRecord`),
   * which is out of the key by design.
   *
   * Without the move, a run of this node already in flight keeps its key, so the next walk
   * **adopts** it, and its answer — decided on what the record held before — lands as the
   * result. Moved, `refreshStates` retires it (`retireMoved`), and everything below the node is
   * keyed afresh. Session state, like the lapse it borrows: after a reload there is nothing in
   * flight and no result to tell apart.
   */
  renewNode(graph: CodaGraph, nodeId: string): void {
    this.lapses.set(nodeId, (this.lapses.get(nodeId) ?? 0) + 1)
    this.clearNodeCache(graph, nodeId)
  }

  /** Stop the walk *and* everything it set evaluating — the one gesture that means "all of it". */
  cancel(): void {
    this.requestedFull.clear()
    this.abort?.abort()
    for (const evaluation of this.evaluations.values()) evaluation.controller.abort()
    // Nothing comes after a Cancel, and a node ignoring its signal never unwinds at all.
    this.dropAllPartials()
  }

  /**
   * Drop a node's partial and everything derived from it; whether there was one. The caller
   * says so once for however many it drops (`partialsDropped`).
   */
  private dropPartial(nodeId: string): boolean {
    if (!this.previews.delete(nodeId)) return false
    this.dropDerived()
    return true
  }

  /**
   * Announce dropped partials. `dropDerived` drops every derived entry, not only the dropped
   * node's, so where another node's partial still stands — a retired run's, kept — its chain is
   * derived again.
   */
  private partialsDropped(): void {
    if (this.previews.size > 0) this.askDerive()
    this.host.onPreview?.()
  }

  /** Drop every partial, own and derived, and the derive in flight; announced. */
  private dropAllPartials(): void {
    const had = this.previews.size > 0
    this.dropDerived()
    this.previews.clear()
    if (had) this.host.onPreview?.()
  }

  /**
   * Drop the partials of nodes nobody is working on and no run is awaited for: no live
   * evaluation, and no longer `stale` — fresh from the cache again, switched off, refused, or
   * waiting on an upstream that cannot run (`blocked`). See `previews`.
   */
  private dropUnawaited(): boolean {
    // The nodes' own, taken first: the first drop empties `derived`.
    const own = [...this.previews.keys()].filter((nodeId) => !this.derived.has(nodeId))
    let dropped = false
    for (const nodeId of own) {
      if (this.live(nodeId) || this.info(nodeId).state === 'stale') continue
      if (this.dropPartial(nodeId)) dropped = true
    }
    return dropped
  }

  /**
   * When the data behind a node's current result was read from a server, if it said.
   *
   * A primitive, so a selector over it is stable by identity (invariant 7). `undefined` means the
   * node did not report — it has no data cache, or it has not run — which is the same absence to
   * every caller and prints as nothing.
   */
  fetchedAt(nodeId: string): number | undefined {
    return this.cache.get(nodeId)?.fetchedAt
  }

  /**
   * What this node said through `ctx.warn` about the result it is holding, as one string — one
   * warning a line, which the card and the inspector draw as lines (`.issue__text`).
   *
   * Joined rather than handed over as the array, so the snapshot is a primitive and a selector
   * over it is stable by value (invariant 7) — the same trick `error` gets for free by being a
   * string already. Joined with spaces until 2026-11-18, when six warnings on a Find Merge Candidates
   * card read as one paragraph nobody could take apart (user).
   */
  warning(nodeId: string): string | undefined {
    const held = this.warnings(nodeId)
    return held.length > 0 ? held.join('\n') : undefined
  }

  /**
   * The same warnings, one entry each — for a caller that passes them on, which must not split a
   * joined string back up. The live map wins over the entry: while a node runs, what it has just
   * said is newer than whatever its last result came with.
   */
  warnings(nodeId: string): readonly string[] {
    return this.liveWarnings.get(nodeId) ?? this.cache.get(nodeId)?.warnings ?? []
  }

  // -------------------------------------------------------------------------
  // Execution
  // -------------------------------------------------------------------------

  /**
   * Single-flight: a new run aborts the one in progress and waits for it to unwind
   * before starting, so node states never interleave between two passes.
   */
  async run(graph: CodaGraph, options: RunOptions): Promise<RunSummary> {
    // A loop, not an `if`: two runs asked for while a third unwinds would otherwise both await
    // it and then walk side by side.
    while (this.inFlight) {
      // The walk only. Its evaluations keep going for as long as their keys hold — see
      // `Evaluation` — and the run below adopts them.
      this.abort?.abort()
      try {
        await this.inFlight
      } catch {
        /* superseded run's failure is not ours to report */
      }
    }
    const promise = this.execute(graph, options)
    this.inFlight = promise
    try {
      return await promise
    } finally {
      if (this.inFlight === promise) this.inFlight = undefined
      // The walk sets states `refreshStates` never sees — a refusal, a cache hit — and a partial
      // whose node one of them settled is waiting for nothing any more.
      if (this.dropUnawaited()) this.partialsDropped()
    }
  }

  /**
   * `NodeDefinition.settle`, for every node an in-scope reader references and inference found
   * unnamed — exactly the wires `unresolvedReference` would refuse, asked of the same inference,
   * so no node repeats its own resolution rule to decide whether to wait. Not on an auto pass,
   * whose reference readers (`expensive`, every one) are deferred before they could be refused.
   * Abandoned at the run's abort or after `SETTLE_CEILING_MS`, when the run goes on and the
   * refusal applies. Says whether it waited, since only then is inference worth redoing.
   */
  private async settle(
    pass: Pick<RunPass, 'graph' | 'nodes' | 'scope' | 'inference'>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { graph, nodes, scope, inference } = pass
    const references = referenceEdgeIds(graph)
    if (references.size === 0) return false
    const unnamed = new Set(
      graph.edges
        .filter(
          (e) =>
            references.has(e.id) &&
            scope.has(e.target) &&
            !nodes.get(e.target)?.disabled &&
            // A source read through `asReference` has no listing to wait for: it is its params.
            !referenceOf(
              nodes.get(e.source),
              e.sourceHandle,
              inference.nodes[e.target]?.inputs[e.targetHandle],
            ).named,
        )
        .map((e) => e.source),
    )
    const waits = [...unnamed].flatMap((id) => {
      const node = nodes.get(id)
      const wait = node && getNodeDef(node.type)?.settle?.({ params: node.params })
      return wait ? [wait] : []
    })
    if (waits.length === 0) return false
    let ceiling: ReturnType<typeof setTimeout> | undefined
    let stop = () => {}
    await Promise.race([
      Promise.allSettled(waits),
      new Promise<void>((done) => {
        ceiling = setTimeout(done, SETTLE_CEILING_MS)
        stop = () => done()
        signal.addEventListener('abort', stop, { once: true })
      }),
    ])
    clearTimeout(ceiling)
    signal.removeEventListener('abort', stop)
    return true
  }

  /**
   * Everything one run carries, so the node-level step can be shared by the ordinary walk and
   * by the loop driver without either re-deriving it.
   *
   * `keys` and `available` are **mutable**, and that is the whole reason this is an object
   * rather than a closure. A loop advances its index between passes, which re-keys every node
   * in its region (invariant 4), so both have to be recomputed inside the run rather than
   * settled before it.
   */
  private async execute(graph: CodaGraph, options: RunOptions): Promise<RunSummary> {
    const started = performance.now()
    const generation = ++this.generation
    const controller = new AbortController()
    this.abort = controller

    const { order } = topoSort(graph)
    const nodes = nodesById(graph)
    const inbound = inboundIndex(graph)
    const scope = this.resolveScope(
      graph,
      order,
      options.targets && [
        ...options.targets,
        ...[...this.requestedFull].filter((id) => nodes.has(id)),
      ],
    )
    if (options.mode === 'full') for (const id of scope) this.requestedFull.add(id)
    let inference = inferGraph(graph)
    if (
      options.mode === 'full' &&
      (await this.settle({ graph, nodes, scope, inference }, controller.signal))
    )
      inference = inferGraph(graph)

    /*
     * A derive runs against this too, so a host that never calls `refreshStates` — a script, a
     * test — still gets one. A later edit replaces it from `refreshStates`, which is newer than
     * this by definition and is the graph a reader just clicked on.
     */
    this.latest = { graph, inference }

    const summary = emptySummary()

    const loops = loopsIn(graph).filter((l) => scope.has(l.beginId))

    // A lapse moves keys, so it is taken before they are computed — a Run is when somebody asks
    // for fresh data.
    this.lapse(nodes)
    const pass: RunPass = {
      graph,
      inference,
      nodes,
      inbound,
      scope,
      summary,
      controller,
      generation,
      mode: options.mode,
      automatic: options.automatic === true,
      keys: this.desiredKeys(graph, inference, order),
      /*
       * The step count opens with the scope, because the scope is the whole of what makes the
       * number mean anything — see `RunProgress`. Every node in it is counted exactly once: the
       * walk either executes a node or hands its whole loop region to `runLoop`, and the two
       * together come to `scope.size`.
       */
      steps:
        scope.size > 0 ? { total: scope.size, settled: 0, loop: 0, running: 0 } : undefined,
      available: new Set<string>(),
      accumulations: new Map<string, Record<string, Value>>(),
    }
    this.progress = pass.steps ? { done: 0, total: pass.steps.total } : undefined
    this.markAvailable(pass, order)
    // Before the walk, so it can neither adopt work the graph has since moved past nor hand a
    // still-current evaluation's node a fresh start.
    this.retireMoved(pass.keys, nodes, inference)

    for (const id of loops.flatMap((l) => [...l.region])) {
      if (scope.has(id) && !summary.loopNodes.includes(id)) summary.loopNodes.push(id)
    }

    const verdict = await this.runNodes(pass, scope, order, loops)
    if (verdict === 'aborted') summary.cancelled = true

    // Anything in scope we never reached is blocked by an upstream failure.
    for (const nodeId of scope) {
      if (pass.available.has(nodeId)) continue
      const state = this.info(nodeId).state
      // Unless it is still evaluating — then its badge is true, and the next run adopts it.
      if (state === 'running' && !this.live(nodeId)) this.setState(nodeId, { state: 'stale' })
    }

    summary.durationMs = performance.now() - started
    if (this.abort === controller) this.abort = undefined
    /*
     * Guarded, for `this.abort`'s reason one line up: a superseded run keeps unwinding after the
     * newer one has already published its own count, and clearing it here would blank a bar that
     * belongs to a run still going. Only the *published* snapshot needs saying — the counters
     * went out of scope with the pass that owned them.
     */
    if (this.generation === generation) this.progress = undefined
    this.host.onStateChange?.()
    return summary
  }

  /**
   * Run these nodes in order, giving a loop its whole region when its turn comes.
   *
   * Shared by the top-level walk and by **each pass of a loop**, which is the only way a loop
   * inside a loop can work: `runLoop` dispatched its region through `executeNode`, which never
   * re-enters here, so an inner `For Each` ran exactly once per outer pass and read the outer
   * loop's index as its own. Nesting was documented as falling out of the ordering rule; it did
   * not, because there was only one place that knew the rule.
   *
   * **A loop is executed at the position of the last node of its region**, not at its begin
   * node. Every ancestor of every region node precedes that position in the topological order,
   * so by the time the loop runs, everything it reads from outside itself is in hand. Triggering
   * at the begin node instead runs a region node before a second, unrelated branch feeding it
   * has been reached — a real ordering bug, and one that only shows up on graphs where the loop
   * body takes an input from beside the loop rather than through it.
   */
  private async runNodes(
    pass: RunPass,
    ids: Set<string>,
    order: readonly string[],
    loops: ReadonlyArray<{ beginId: string; region: Set<string> }>,
    iteration?: LoopIteration,
  ): Promise<NodeVerdict> {
    const claimed = new Set<string>()
    const triggers = new Map<string, { beginId: string; region: Set<string> }>()
    for (const loop of loops) {
      if (!ids.has(loop.beginId)) continue
      // Outermost first (`loopsIn` sorts by size), so an inner loop's begin node is already
      // spoken for here and its region runs inside the outer loop's passes rather than beside
      // them — where this same function will plan it again, one level down.
      if (claimed.has(loop.beginId)) continue
      const owned = new Set([...loop.region].filter((id) => ids.has(id) && !claimed.has(id)))
      for (const id of owned) claimed.add(id)
      let last: string | undefined
      for (const id of order) if (owned.has(id)) last = id
      if (last !== undefined) triggers.set(last, { beginId: loop.beginId, region: owned })
    }

    /*
     * Reported back rather than read off `pass.summary.failed`, which dedups by node id — so a
     * body failing on pass 1 and again on pass 2 would move that array's length once and the
     * loop would count one failed element instead of two.
     */
    let failed = false
    for (const nodeId of order) {
      if (pass.controller.signal.aborted) return 'aborted'
      if (!ids.has(nodeId)) continue

      const trigger = triggers.get(nodeId)
      if (trigger) {
        const verdict = await this.runLoop(
          pass,
          trigger.beginId,
          trigger.region,
          order,
          loops,
          // Outermost exactly when this walk is not itself a pass — see `countLoopPass`.
          iteration === undefined,
        )
        if (verdict === 'aborted') return 'aborted'
        if (verdict === 'failed') failed = true
        // The whole region, in one step: its passes were reported as a fraction of this.
        if (!iteration) this.countSettled(pass, trigger.region)
        continue
      }
      // Claimed by a loop whose turn has not come yet — it runs inside that loop's passes.
      if (claimed.has(nodeId)) continue

      const verdict = await this.executeNode(pass, nodeId, iteration)
      if (verdict === 'aborted') return 'aborted'
      if (verdict === 'failed') failed = true
      /*
       * Counted after the node has settled however it settled — ran, skipped, failed, blocked.
       * A run's progress is how much of it is *behind* you, and a node that failed is as behind
       * you as one that succeeded; counting only successes would leave the bar short of its own
       * end on exactly the runs somebody is watching most closely.
       */
      if (!iteration) this.countSettled(pass, [nodeId])
    }
    return failed ? 'failed' : 'ran'
  }

  /**
   * Run one loop: its begin node and its region, once per element.
   *
   * Nothing here re-implements execution. Each pass advances `loopIndex`, recomputes the keys
   * for the whole graph and re-derives which region results are still usable — and then the
   * ordinary `executeNode` runs the region, because from a region node's point of view a new
   * pass is indistinguishable from an upstream param having changed. That is invariant 4 doing
   * the work: the index is in the begin node's key, so every descendant's key moves with it.
   *
   * **A failing element does not end the loop.** Four hundred neurons with one unreadable
   * skeleton is three hundred and ninety-nine files worth having, and abandoning them is the
   * refusal `docs/limits.md` argues against. The failures are counted and said out loud on the
   * card afterwards, which is the difference between continuing and hiding.
   */
  private async runLoop(
    pass: RunPass,
    beginId: string,
    region: Set<string>,
    order: readonly string[],
    loops: ReadonlyArray<{ beginId: string; region: Set<string> }>,
    /** Whether this loop is the run's own, rather than one nested inside a pass of another. */
    outermost: boolean,
  ): Promise<NodeVerdict> {
    const node = this.nodeOf(pass, beginId)
    const def = getNodeDef(node.type)
    if (!def?.loopPlan) return this.executeNode(pass, beginId)

    /*
     * **A loop that has already run is not re-run**, and that is `out.download`'s contract
     * rather than a new one: "a run in which nothing upstream changed does not re-execute this
     * node, so pressing Run twice writes one file". The index is left where the last loop
     * finished precisely so this question can be asked — every region result still answers its
     * current key, so there is nothing to do.
     *
     * The alternative, resetting to element 0 on every run, was tried and is worse in a way that
     * only shows up in use: the badge reads `ok` while Run still does four hundred queries, and
     * with auto-run on, *any* edit anywhere in the graph re-runs the whole loop and re-writes
     * every file. Re-running a settled loop is what Invalidate Results and the card's own button
     * are for — a deliberate gesture, as it has to be when the effect is four hundred files.
     *
     * **`loopDone` is half the question and it has to be**: freshness describes a *pass*, and a
     * loop cancelled at element two leaves a region whose every entry answers its current key.
     * Without it, the next Run settles that loop and elements three and four are never run.
     */
    const runnable = [...region].filter((id) => {
      const member = this.nodeOf(pass, id)
      // Neither of these ever becomes `available`, so counting them would mean a loop with a
      // disabled node in it could never settle — and would therefore re-run on every single Run.
      return !member.disabled && !getNodeDef(member.type)?.annotation
    })
    if (
      this.loopDone.has(beginId) &&
      runnable.length > 0 &&
      runnable.every((id) => pass.available.has(id))
    ) {
      for (const id of runnable) {
        this.setState(id, { state: 'ok', ...pick(this.states.get(id), 'durationMs') })
      }
      return 'skipped'
    }

    /*
     * **A loop iterates only when somebody asked it to**, and this is where that is decided.
     *
     * Two doors, and for a long time only one was watched. `For Each` is `expensive` so the
     * 180ms cheap pass after every keystroke defers it — and deferring has to mean deferring the
     * *loop*, since iterating four hundred times to defer each pass's expensive nodes one by one
     * is four hundred passes of pure overhead, and any cheap node in the region would really run
     * four hundred times per keystroke.
     *
     * The other door is **auto-run**, which schedules `runFull` — `mode: 'full'` — so the cost
     * check above it never fired. Any upstream edit re-iterated the whole loop 700ms later,
     * which is precisely the scenario the `expensive` marking is documented to prevent. Hence
     * `automatic`: it says who started the run, which is the question actually being asked.
     */
    if (pass.automatic || (pass.mode === 'auto' && def.cost === 'expensive')) {
      for (const id of region) {
        if (this.info(id).state === 'ok' && pass.available.has(id)) continue
        this.setState(id, { state: id === beginId ? 'stale' : 'blocked' })
      }
      pass.summary.deferred.push(beginId)
      return 'skipped'
    }

    if (node.disabled) {
      for (const id of region)
        this.setState(id, { state: id === beginId ? 'disabled' : 'blocked' })
      return 'skipped'
    }

    // The plan is asked once, from the begin node's own inputs, before anything iterates. It
    // must not throw — a collection that cannot be counted is a validation problem, and one
    // that counts zero is a real answer meaning "the region does not run".
    const gathered = this.gatherInputs(pass, beginId, def)
    if (gathered.blocked) {
      this.setState(beginId, { state: 'blocked' })
      return 'blocked'
    }
    let plan: LoopPlan
    try {
      plan = def.loopPlan(
        this.makeEvalContext({ pass, nodeId: beginId, def, gathered, refresh: false }),
      )
    } catch (err) {
      this.cache.delete(beginId)
      pass.summary.failed.push(beginId)
      this.setState(beginId, { state: 'error', error: errorMessage(err) })
      return 'failed'
    }

    const count = Math.max(0, Math.floor(plan.count))
    const inner = new Set(order.filter((id) => region.has(id) && id !== beginId))
    // Anything nested inside this region, so a pass plans its own loops one level down.
    const nested = loops.filter((l) => l.beginId !== beginId && inner.has(l.beginId))
    // Something moved, so this is a fresh loop and it starts at the first element. Left where
    // the last one finished, a re-run after an upstream edit would resume mid-collection.
    this.loopIndex.delete(beginId)
    // Not finished until it is. Cleared here rather than on the way out, so a loop abandoned by
    // an abort — which returns from inside the pass loop — cannot leave the flag from last time.
    this.loopDone.delete(beginId)
    // A second loop in the same run must not fold onto the first one's accumulator.
    pass.accumulations.clear()
    const failures: string[] = []

    this.setState(beginId, {
      state: 'running',
      progress: 0,
      note: count === 0 ? 'nothing to iterate' : `0 / ${formatCount(count)}`,
    })
    this.host.onStateChange?.()

    /*
     * **A collection with nothing in it still runs the region once, on nothing.**
     *
     * Zero is a real answer — an upstream filter that matched nothing — and the tempting reading,
     * "no passes, so nothing to do", is what left every node in the region holding the *previous*
     * run's results with an `ok` badge over them. `output(loop, 'item')` went on returning last
     * time's neuron, and a 3D viewer went on drawing it, with nothing anywhere saying the
     * collection was now empty.
     *
     * So the region executes exactly once with an out-of-range index, which makes the begin node
     * emit `emptyElement` and every node below it compute honestly on nothing. What does *not*
     * happen is `onIteration`: no element was iterated, so no file is written and no picture is
     * captured. That is the whole distinction between "ran on an empty collection" and "ran once".
     */
    if (count === 0) {
      const empty: LoopIteration = { index: 0, count: 0, label: '', size: 0 }
      const begun = await this.executeNode(pass, beginId, empty)
      if (begun === 'aborted') return 'aborted'
      if ((await this.runNodes(pass, inner, order, nested, empty)) === 'aborted')
        return 'aborted'
      if (this.cache.has(beginId)) {
        this.setState(beginId, { state: 'ok' })
        this.loopDone.add(beginId)
      }
      pass.accumulations.clear()
      this.host.onStateChange?.()
      return this.cache.has(beginId) ? 'ran' : 'failed'
    }

    for (let index = 0; index < count; index++) {
      if (this.abandoned(pass, beginId)) return 'aborted'

      // `index` passes are behind us, which is what the share is worth against the whole run.
      if (outermost) this.countLoopPass(pass, region.size, index, count)

      const iteration: LoopIteration = {
        index,
        count,
        label: plan.label(index),
        size: plan.size(index),
      }
      this.loopIndex.set(beginId, index)
      pass.keys = this.desiredKeys(pass.graph, pass.inference, order, pass)
      // Only the region's freshness can have moved; everything else keeps the verdict the top
      // of the run gave it, which is what stops a loop re-running the graph around it.
      this.markAvailable(pass, region)

      const begun = await this.executeNode(pass, beginId, iteration)
      if (begun === 'aborted') return 'aborted'
      this.setState(beginId, {
        state: 'running',
        progress: index / count,
        note: `${formatCount(index + 1)} / ${formatCount(count)}${iteration.label ? ` · ${iteration.label}` : ''}`,
      })
      this.host.onStateChange?.()
      if (begun !== 'ran' && begun !== 'skipped') {
        failures.push(iteration.label || `element ${index + 1}`)
        continue
      }

      const body = await this.runNodes(pass, inner, order, nested, iteration)
      if (body === 'aborted') return 'aborted'
      if (body === 'failed') failures.push(iteration.label || `element ${index + 1}`)

      /*
       * The side effects of one pass happen here, awaited, and that is the point of the hook.
       * `RunSummary.executed` is a set of node ids, so a Download that ran four hundred times
       * appears in it once and would write one file; and a PNG is read off a live canvas, which
       * needs React to have committed this element's geometry before anything captures it.
       * Neither is expressible after the run, so the host is given the moment instead.
       */
      pass.summary.iterations++
      try {
        await this.host.onIteration?.({ ...iteration, nodeId: beginId, region: [...inner] })
      } catch (err) {
        failures.push(errorMessage(err))
      }
    }

    if (this.abandoned(pass, beginId)) return 'aborted'

    /*
     * Written onto the entry rather than raised through `ctx.warn`, because the begin node's
     * entry was already sealed at the last pass and the thing worth reporting is a property of
     * the *loop* rather than of any one element. Same channel the card reads either way.
     */
    if (failures.length > 0) {
      const said = `${formatCount(failures.length)} of ${formatCount(count)} failed: ${failures.slice(0, 3).join(', ')}${failures.length > 3 ? ' …' : ''}`
      const entry = this.cache.get(beginId)
      if (entry) {
        this.cache.set(beginId, { ...entry, warnings: [...(entry.warnings ?? []), said] })
      } else {
        /*
         * No entry to hang it on, because the begin node itself threw on the last pass and its
         * entry was dropped. Guarding on the entry alone discarded the whole report, so a loop
         * where every element failed read as clean beside one error message about the last.
         *
         * `liveWarnings` is the other half of the channel `warning()` already reads, and nothing
         * clears it until this node next executes — which is exactly the lifetime wanted.
         */
        this.liveWarnings.set(beginId, [said])
      }
    }

    /*
     * The begin node settles as an ordinary `ok`, and its cache entry is the *last* element —
     * which is honest and is exactly `Select One`'s answer to the same question. What the loop
     * produced is in the files it wrote and in whatever a Collect accumulated, not on this port.
     */
    /*
     * `ok` only if the begin node actually holds a result. It can fail on the last pass — a
     * source that went away mid-loop — and its `error` state was being overwritten here, leaving
     * a green card with no cached output behind it and the error nowhere on screen.
     */
    if (this.cache.has(beginId)) {
      this.setState(beginId, { state: 'ok' })
      this.loopDone.add(beginId)
    }
    pass.accumulations.clear()
    this.host.onStateChange?.()
    return this.cache.has(beginId) ? 'ran' : 'failed'
  }

  /**
   * Whether this run has been superseded or cancelled, recording it if so.
   *
   * One spelling, because the loop asks twice — before each pass and after the last — and the
   * two were written out verbatim. Two copies is how the cancel semantics come to differ between
   * "gave up part way" and "finished and then was cancelled", which are the same thing here.
   */
  private abandoned(pass: RunPass, beginId: string): boolean {
    if (!pass.controller.signal.aborted) return false
    pass.summary.cancelled = true
    this.setState(beginId, { state: 'stale' })
    return true
  }

  /**
   * Ask for the cheap nodes below a partial to be recomputed from it, coalescing the asks.
   *
   * Called from `ctx.publish` and from `refreshStates`, which between them are every moment a
   * derived answer could have moved: the value above changed, or the graph did. Coalesced
   * because a publish is up to four a second and a derive walks the whole graph's keys — and
   * because the second ask of a pair wants the state the first one is still producing, so
   * running them concurrently would mean two walks writing the same entries.
   */
  private askDerive(): void {
    if (this.deriving) {
      this.deriveAgain = true
      return
    }
    this.deriving = this.derivePreviews()
      .catch(() => {
        // A derive is speculative from end to end: nothing it produces is anyone's result, so
        // there is no surface a failure belongs on. `derivePreviews` already drops the node it
        // failed on and stops descending, which is the whole of the handling.
      })
      .finally(() => {
        this.deriving = undefined
        if (!this.deriveAgain) return
        this.deriveAgain = false
        this.askDerive()
      })
  }

  /**
   * Run the `cheap` nodes below a published partial against it, and keep their answers as
   * previews of their own.
   *
   * ## Why a partial has to cross a node boundary at all
   *
   * `ctx.publish` was built for a viewer drawing its own *inputs*: the 3D scene is the value on
   * the upstream wire, so growing that value is the whole mechanism and nothing downstream has
   * to run. Proofread Merges broke that premise. Its card draws the arriving queue, but the
   * viewer a reader actually judges a merge in is a **Neuroglancer node downstream of it**, fed
   * from `Current` and `Layers` — outputs only this node's `evaluate` can produce. So the queue
   * filled while the picture beside it stayed on the previous run, and clicking a row did
   * nothing until the whole search settled, which on a neuron of several hundred ends is the
   * opposite of reviewing while the inference is in flight.
   *
   * ## What keeps it honest
   *
   * **Nothing derived is ever cached.** A cache entry is the answer for a provenance key
   * (invariant 4), and an answer computed from half an input is not the answer for anything —
   * cached, it would be a complete-looking result that no later run would be scheduled to fix.
   * It goes in `previews` with everything else that is "worth drawing and not an answer", and
   * `output` already prefers that to the cache.
   *
   * **`cheap` is the gate, and it is a gate that already exists.** `cheap` means the node
   * re-runs on every edit (invariant 6), so a node that may not be run four times a second has
   * already said so by being `expensive`. Nothing else needs a flag, which also means a chain
   * keeps working when somebody drops a `Filter Table` into the middle of it — the failure a
   * hand-kept list of participating node types would have.
   *
   * **A node that has already answered is left alone.** `ok` means its cached result answers
   * its current key, so its output is final and a partial cannot improve it; the walk stops
   * there rather than replacing a whole answer with a lesser one.
   *
   * **Loops are excluded**, as they are from every other speculative pass. A region's nodes are
   * re-keyed per element and fold into an accumulator, so running one outside a pass would
   * either fold twice or fold into nothing.
   *
   * **It reports nothing.** No badge, no progress, no warning, no `fetchedAt` — see the
   * overrides in the walk. A derived run is not the node running, and every one of those
   * channels says that it is.
   */
  private async derivePreviews(): Promise<void> {
    const latest = this.latest
    if (!latest) return
    // The partials that are somebody's own publish. Deriving from a derived value would walk
    // one node further per pass and never settle.
    const live = new Set<string>()
    for (const id of this.previews.keys()) if (!this.derived.has(id)) live.add(id)
    /*
     * **Nothing is publishing any more, so every derived entry is an answer about a value that
     * has stopped existing** — and this is the sweep that has to run, not an early exit. It is
     * reached whenever the last publisher settles between one ask and the next, and left as a
     * bare `return` it was the one state nothing could clean up: no publisher means no further
     * publish, so no further derive, so the stale entries stood for the rest of the session
     * shadowing the real results underneath them.
     */
    if (live.size === 0) {
      if (this.dropDerived()) this.host.onPreview?.()
      return
    }

    const { graph, inference } = latest
    const { order } = topoSort(graph)
    const nodes = nodesById(graph)
    const inbound = inboundIndex(graph)
    const inLoop = new Set<string>()
    for (const loop of loopsIn(graph)) for (const id of loop.region) inLoop.add(id)

    /*
     * **Who could be derived at all, before a single key is computed.** The scan below is a
     * registry lookup and a state lookup per node; `desiredKeys` under it is a `normalizeParams`
     * and a hash per node, paid up to four times a second while a mesh stream runs. On a graph
     * whose streaming node has nothing cheap under it — one node and a viewer, the common
     * shape — that is the whole derive, and it costs a walk rather than a rekey.
     */
    const open = order.filter((nodeId) => {
      if (live.has(nodeId)) return false
      const node = nodes.get(nodeId)
      const def = node && getNodeDef(node.type)
      if (!node || !def || def.annotation || node.disabled) return false
      if (def.cost !== 'cheap' || def.loop !== undefined || inLoop.has(nodeId)) return false
      /*
       * **Never a node that is running, or has an evaluation of its own in flight.** Two things
       * would then race for one `previews` entry, and the loser would be marked `derived` — so
       * a node's own published partial could stop seeding derives and be swept by the next
       * `dropDerived`.
       *
       * A guard rather than a fix for anything seen: the walk runs one node at a time, so the
       * only running node is the publisher, which `live` already excludes. It is here because
       * that premise is held elsewhere in this file (`PUBLISH_INTERVAL_MS` is per fetch for the
       * same reason) and nothing in *this* method would notice if it moved.
       */
      if (this.info(nodeId).state === 'running' || this.evaluations.has(nodeId)) return false
      // Final for its key already: a partial below it would be a worse answer, not a newer one.
      return this.info(nodeId).state !== 'ok'
    })
    /*
     * Nothing to compute, but possibly something to sweep: a wire pulled out or a node switched
     * off leaves entries derived by an earlier ask with nothing to recompute them.
     */
    if (open.length === 0) {
      if (this.sweepDerived(new Set<string>())) this.host.onPreview?.()
      return
    }

    /*
     * A pass of its own, so `gatherInputs` and `makeEvalContext` are the ones the run uses
     * rather than a second spelling of the reference rule and the context — which is the reason
     * `gatherInputs` was lifted out of `execute` in the first place. Its `available` is filled
     * in as the walk goes: a node is reachable here when what feeds it is either cached or
     * derived, which is exactly `held` below.
     */
    const controller = new AbortController()
    this.deriveAbort = controller
    const pass: RunPass = {
      graph,
      inference,
      nodes,
      inbound,
      scope: new Set<string>(),
      summary: emptySummary(),
      controller,
      generation: this.generation,
      mode: 'auto',
      automatic: true,
      keys: this.desiredKeys(graph, inference, order, { nodes, inbound }),
      steps: undefined,
      available: new Set<string>(),
      accumulations: new Map<string, Record<string, Value>>(),
    }
    this.markAvailable(pass, order)

    const derived = new Set<string>()
    let moved = false
    for (const nodeId of open) {
      /*
       * Asked before each node as well as after each `evaluate`, because what invalidates a
       * derive — the partial's node settling, a Cancel — happens on the walk's clock, not on
       * this one. `dropDerived` has already cleared what this walk wrote, so there is nothing
       * to undo on the way out.
       */
      if (controller.signal.aborted) return
      const node = nodes.get(nodeId)!
      const def = getNodeDef(node.type)!
      /*
       * Fed by something that moved — a partial, or a node this walk has just derived. Asked of
       * the *edges* rather than of a descendant set computed up front, because that is the same
       * question one port at a time and it is the question `gatherInputs` is about to ask.
       */
      let feeds = false
      for (const port of inputPorts(def, node.params)) {
        if (port.reference) continue
        const edge = inbound.get(portKey(nodeId, port.id))
        if (edge && (live.has(edge.source) || derived.has(edge.source))) feeds = true
      }
      if (!feeds) continue

      // Everything held counts as available here, preview or cache — that is the whole change.
      for (const id of [...live, ...derived]) pass.available.add(id)
      const gathered = this.gatherInputs(pass, nodeId, def, { held: true })
      if (gathered.blocked || gathered.refusal) continue

      const base = this.makeEvalContext({ pass, nodeId, def, gathered, refresh: false })
      /*
       * **The four channels a derived run must not touch.** `progress` sets a `running` badge,
       * `warn` is kept and copied onto the node's eventual cache entry, `reportFetched` dates
       * data this run did not fetch, and `publish` would file a partial of a partial under a
       * node that published nothing. Each of them says "this node ran", and it did not: a value
       * was recomputed on its behalf from an input that is still arriving.
       */
      const ctx: EvalContext = {
        ...base,
        progress: () => {},
        warn: () => {},
        reportFetched: () => {},
        publish: () => {},
      }
      try {
        const outputs = await def.evaluate(ctx)
        if (controller.signal.aborted) return
        this.previews.set(nodeId, outputs)
        this.derived.add(nodeId)
        derived.add(nodeId)
        moved = true
      } catch {
        /*
         * **Dropped and not descended past.** A node that cannot answer a half-filled input is
         * the ordinary case rather than a fault — Proofread Merges refuses an unwired
         * `Candidates`, and a partial can be one table ahead of the other — and it will answer
         * when the real run reaches it. What must not happen is the stale entry staying on
         * screen beside a queue that has moved, so whatever this node had derived goes.
         */
        if (this.previews.delete(nodeId)) moved = true
        this.derived.delete(nodeId)
      }
    }
    if (controller.signal.aborted) return
    if (this.sweepDerived(derived)) moved = true
    if (this.deriveAbort === controller) this.deriveAbort = undefined
    if (moved) this.host.onPreview?.()
  }

  /**
   * Drop anything an earlier ask derived that this one did not reach — a wire pulled out, a node
   * switched off, an input that stopped answering.
   *
   * Left in place such an entry is a drawing of a graph that no longer exists, and because
   * `outputs()` prefers a preview to the cache it hides the node's real result while it stands.
   */
  private sweepDerived(kept: ReadonlySet<string>): boolean {
    let dropped = false
    for (const id of [...this.derived]) {
      if (kept.has(id)) continue
      this.derived.delete(id)
      if (this.previews.delete(id)) dropped = true
    }
    return dropped
  }

  /**
   * Drop every derived preview, the partial they were all computed from having gone.
   *
   * **The in-flight derive is stopped first, not just forgotten.** It is parked on an `evaluate`
   * somewhere, and a result written after this call would be a value nothing can reach to drop:
   * `outputs()` prefers a preview to the cache, so it would shadow the node's real answer for
   * the rest of the session.
   */
  private dropDerived(): boolean {
    this.deriveAbort?.abort()
    let dropped = false
    for (const id of this.derived) if (this.previews.delete(id)) dropped = true
    this.derived.clear()
    return dropped
  }

  /** Which of these nodes' cached results still answer their current key. */
  private markAvailable(pass: RunPass, ids: Iterable<string>): void {
    for (const nodeId of ids) {
      const cached = this.cache.get(nodeId)
      if (cached && cached.key === pass.keys.get(nodeId)) pass.available.add(nodeId)
      else pass.available.delete(nodeId)
    }
  }

  private nodeOf(pass: RunPass, nodeId: string): GraphNode {
    return pass.nodes.get(nodeId)!
  }

  /**
   * Collect the values and provenance on a node's input ports.
   *
   * Lifted out of `execute` unchanged so the loop driver can ask the same question a pass
   * later without a second spelling of the reference rule — which is exactly the sort of
   * duplication `upstreamKey`'s own note was written about.
   */
  private gatherInputs(
    pass: RunPass,
    nodeId: string,
    def: NodeDefinition,
    /**
     * Read what is **held** on each upstream port — a published partial where there is one, the
     * cache otherwise — instead of the cache alone.
     *
     * A parameter rather than a second gather, because the reference rule, the blocked rule and
     * the refusal sentence are the part worth not writing twice (see this method's own note).
     * Only `derivePreviews` passes it, and only because what it produces is never cached: read
     * into a cache entry, a partial would be the answer for a key it does not answer.
     */
    options: { held?: boolean } = {},
  ): GatheredInputs {
    const inputs: Record<string, Value | undefined> = {}
    const inputKeys: Record<string, string> = {}
    let blocked = false
    let refusal: string | undefined
    for (const port of inputPorts(def, this.nodeOf(pass, nodeId).params)) {
      const edge = pass.inbound.get(portKey(nodeId, port.id))
      if (!edge) {
        if (port.required !== false) blocked = true
        continue
      }
      /*
       * A reference names a node; it does not consume its output. So it never blocks — the
       * source may be *downstream* of this node and quite unable to run first, which is the
       * arrangement references exist to allow — and the value handed over is built from the
       * inferred type rather than read from a run that may never have happened.
       */
      if (port.reference) {
        const type = pass.inference.nodes[nodeId]?.inputs[port.id]
        const read = referenceOf(pass.nodes.get(edge.source), edge.sourceHandle, type)
        /*
         * A wire that resolved to nothing. The node is refused *here*, with a sentence naming
         * the node it references and that node's own reason, rather than left to refuse with
         * whatever it says when the port is unwired — see `GatheredInputs.refusal`.
         *
         * First one wins, and nothing overwrites it: a node with two dead references has one
         * story, and it is the first port's.
         *
         * Only where it was a dataset that failed to name itself. A source read through
         * `asReference` that has nothing to say has said so, and its reader is handed `undefined`
         * as for an unwired port.
         */
        if (!read.named) refusal ??= this.unresolvedReference(pass, port, edge)
        inputs[port.id] = read.value
        inputKeys[port.id] = read.key
        continue
      }
      if (!pass.available.has(edge.source)) {
        blocked = true
        continue
      }
      inputs[port.id] = options.held
        ? this.outputs(edge.source)?.[edge.sourceHandle]
        : this.cache.get(edge.source)?.outputs[edge.sourceHandle]
      inputKeys[port.id] = upstreamKey(pass.keys, edge.source, edge.sourceHandle)
    }
    return { inputs, inputKeys, blocked, ...(refusal ? { refusal } : {}) }
  }

  /**
   * "The Dataset wired here has not resolved which dataset it is" — the sentence, and why it is
   * the scheduler's to write.
   *
   * A reference reader is handed `datasetIdentity(type)`, which is `undefined` both when nothing
   * is wired and when the wire's node cannot yet say which dataset it names. The node sees one
   * value for two states, so every one of them refused with a sentence about the wiring: a
   * FlyWire chain whose datastack listing had not arrived — or whose materialization service was
   * answering 503 — put `Wire a CAVE Dataset, so the ids can be looked up somewhere` on a card
   * with a Dataset wired to it, and `Name a datastack and a table, or wire a Dataset` on the one
   * beside it. Both nodes run *before* the dataset node in an annotation chain, so the dataset
   * node's own diagnosis — which is accurate, and names the 503 — was never reached.
   *
   * So the reason is taken from the referenced node's inference issues, which is where that
   * diagnosis already lives (`DataSource.whyDatasetMissing` reaches a dataset node's `validate`).
   * `aboutColumns` issues are skipped: a column picker on the dataset node has nothing to do with
   * whether it resolved an id, and `RULES` excuses them elsewhere for the same reason.
   *
   * With no reason at all the listing has not arrived. A full run waits for it first (`settle`), so
   * this is a listing that failed quietly or outlasted the wait — still not an error the dataset
   * node reports, so the sentence says what to do about it rather than implying breakage.
   */
  private unresolvedReference(pass: RunPass, port: PortDef, edge: GraphEdge): string {
    const source = pass.nodes.get(edge.source)
    const label = (source && getNodeDef(source.type)?.label) ?? source?.type ?? edge.source
    /*
     * Not a dataset at all: a reference port wired from a node that neither names a dataset nor
     * declares `asReference`. "Its version list has not loaded, run again" would be a remedy for
     * a thing that is not wrong — the wire can never deliver, however often it is run.
     */
    const inferred = pass.inference.nodes[edge.target]?.inputs[port.id]
    // Only where the wire is *known* to be something else. A placeholder for a node this build
    // lacks, or an output declared `any`, may well stand for a dataset still naming itself.
    const kind = wireKind(source, edge.sourceHandle, inferred)
    if (kind !== undefined && kind !== 'dataset' && kind !== 'any') {
      return (
        `Input "${port.label ?? port.id}" is wired to ${label}, which cannot be read this way: ` +
        'this input reads a node without waiting for it to run, and that node has nothing to ' +
        'say before it has.'
      )
    }
    const why = pass.inference.nodes[edge.source]?.issues.find((i) => !i.aboutColumns)?.message
    // `Input "…"` is `inferGraph`'s wording for the same thing, one state along: that one says a
    // port is not connected, this one that what it is connected to cannot answer yet.
    const name = `Input "${port.label ?? port.id}"`
    return why
      ? `${name} is wired to ${label}, which has not resolved a dataset: ${why}`
      : `${name} is wired to ${label}, which has not resolved a dataset yet because its ` +
          `version list has not loaded. Run again once it has.`
  }

  /**
   * One node, once. The whole of what a run does, per node — and therefore the whole of what a
   * loop does per element, since a new pass is indistinguishable from an upstream edit.
   */
  private async executeNode(
    pass: RunPass,
    nodeId: string,
    iteration?: LoopIteration,
  ): Promise<NodeVerdict> {
    const node = this.nodeOf(pass, nodeId)
    const def = getNodeDef(node.type)
    if (!def) {
      this.setState(nodeId, { state: 'error', error: `Unknown node type "${node.type}"` })
      pass.summary.failed.push(nodeId)
      return 'failed'
    }
    // Never evaluated, so it is neither executed nor deferred — it is simply not work.
    if (def.annotation) return 'skipped'
    if (node.disabled) {
      this.setState(nodeId, { state: 'disabled' })
      return 'skipped'
    }
    if (hasErrors(pass.inference, nodeId)) {
      const first = pass.inference.nodes[nodeId]?.issues.find((i) => i.severity === 'error')
      this.setState(nodeId, { state: 'error', error: first?.message ?? 'Invalid node' })
      pass.summary.failed.push(nodeId)
      return 'failed'
    }
    /*
     * A cache hit answers for the key, and for a **loop exit mid-pass it must not** — the fold's
     * other input is the previous pass's result, which is not in the key and cannot be. A
     * `Collect` whose entry happens to match this pass's key would be skipped, `pass.accumulations`
     * would never be fed, and the next pass would start the total again from scratch: the loop
     * finishes holding the tail of its own elements, with every node reading `ok`.
     *
     * It happens whenever a loop is re-run over ground it has covered — cancel at element two,
     * press Run, and pass two hits the entry pass two left behind.
     */
    const foldingHere = iteration !== undefined && def.loop === 'end'
    if (pass.available.has(nodeId) && !foldingHere) {
      this.setState(nodeId, { state: 'ok', ...pick(this.states.get(nodeId), 'durationMs') })
      // The cache answers the node's key, so a retired run's partial is answering an older one:
      // gone now, not when the walk ends, or every reader is shown it over the answer.
      if (this.dropPartial(nodeId)) this.partialsDropped()
      return 'skipped'
    }

    /*
     * Already being computed for this very key — started by a run this one superseded. Waiting
     * for it is the whole point of `Evaluation`; starting it again is what an edit three wires
     * downstream used to cost. Ahead of the deferral below, so a cheap pass adopts an expensive
     * node already in flight rather than stopping above it. One under another key was retired
     * by `retireMoved` before the walk began.
     */
    const live = iteration === undefined ? this.live(nodeId, pass.keys.get(nodeId)) : undefined
    if (live) return this.adopt(pass, nodeId, live)

    const gathered = this.gatherInputs(pass, nodeId, def)
    if (gathered.blocked) {
      this.setState(nodeId, { state: 'blocked' })
      return 'blocked'
    }
    // The hybrid rule: defer expensive work unless this is a full run — or the part of one still
    // unfinished (`requestedFull`).
    if (pass.mode === 'auto' && def.cost === 'expensive' && !this.requestedFull.has(nodeId)) {
      this.setState(nodeId, { state: 'stale' })
      pass.summary.deferred.push(nodeId)
      return 'skipped'
    }
    /*
     * Both positions here are deliberate. **After `blocked`**, because a node still waiting on an
     * ordinary input cannot run for a reason of its own and a second error on top of that is
     * noise. **After the deferral**, because this refusal replaces one the node used to throw from
     * `evaluate`, and a node that never reaches `evaluate` on an auto pass must not start reporting
     * an error on every keystroke — both CAVE readers this exists for are `expensive`. And before
     * `evaluate`, which is the point: the node must not refuse in its own words. See
     * `GatheredInputs.refusal`.
     */
    if (gathered.refusal) {
      this.setState(nodeId, { state: 'error', error: gathered.refusal })
      return this.record(pass, nodeId, 'failed')
    }

    this.setState(nodeId, { state: 'running', progress: 0 })
    if (iteration) {
      return this.record(
        pass,
        nodeId,
        await this.evaluate(pass, nodeId, def, gathered, iteration),
      )
    }
    return this.adopt(pass, nodeId, this.start(pass, nodeId, def, gathered))
  }

  /**
   * Wait for an evaluation that may outlive this walk, and record how it came out.
   *
   * Raced against the walk's own signal: a superseded walk has to unwind *now*, so the run that
   * replaced it can start and adopt the same evaluation, rather than holding everything behind
   * the very node the edit was meant not to disturb.
   */
  private async adopt(
    pass: RunPass,
    nodeId: string,
    evaluation: Evaluation,
  ): Promise<NodeVerdict> {
    evaluation.walk = walkOf(pass)
    let outcome: Outcome
    try {
      outcome = await untilAborted(evaluation.done, pass.controller.signal)
    } catch {
      outcome = 'aborted'
    }
    return this.record(pass, nodeId, outcome)
  }

  /** One spelling of what an outcome means to the walk, for the inline and the detached path. */
  private record(pass: RunPass, nodeId: string, outcome: Outcome): NodeVerdict {
    switch (outcome) {
      case 'ran':
        pass.available.add(nodeId)
        if (!pass.summary.executed.includes(nodeId)) pass.summary.executed.push(nodeId)
        return 'ran'
      case 'failed':
        if (!pass.summary.failed.includes(nodeId)) pass.summary.failed.push(nodeId)
        return 'failed'
      case 'aborted':
        pass.summary.cancelled = true
        return 'aborted'
      case 'retired':
        // The graph moved past this key while the walk waited. Not available, so everything
        // reading it is blocked — the same as any node the walk has not got to yet.
        return 'skipped'
    }
  }

  /**
   * The evaluation in flight for this node, unless it has been stopped and is only unwinding.
   *
   * A stopped one stays registered until it returns, and must not be adopted: an undo straight
   * after the edit that retired it brings the same key back, and adopting would wait on work that
   * is going to answer `retired`.
   */
  private live(nodeId: string, key?: string): Evaluation | undefined {
    const evaluation = this.evaluations.get(nodeId)
    if (!evaluation || evaluation.controller.signal.aborted) return undefined
    return key === undefined || evaluation.key === key ? evaluation : undefined
  }

  /** Abort an evaluation because the graph no longer asks for its key. */
  private retire(nodeId: string, evaluation: Evaluation): void {
    this.requestedFull.delete(nodeId)
    evaluation.controller.abort(RETIRED)
  }

  /**
   * Retire every evaluation whose node is gone, muted, now invalid, or keyed differently.
   *
   * Asked by `refreshStates` — every edit's hook, so a parameter change on the node being
   * computed stops it at once rather than at the next run — and at the top of every run.
   */
  private retireMoved(
    keys: Map<string, string>,
    nodes: Map<string, GraphNode>,
    inference: InferenceResult,
  ): void {
    for (const [nodeId, evaluation] of this.evaluations) {
      if (evaluation.controller.signal.aborted) continue
      const node = nodes.get(nodeId)
      if (
        !node ||
        node.disabled ||
        keys.get(nodeId) !== evaluation.key ||
        hasErrors(inference, nodeId)
      )
        this.retire(nodeId, evaluation)
    }
  }

  /**
   * Start a top-level evaluation as an `Evaluation` — its own controller, registered by node,
   * writing its own cache entry whoever is waiting for it — for the caller to `adopt`.
   */
  private start(
    pass: RunPass,
    nodeId: string,
    def: NodeDefinition,
    gathered: GatheredInputs,
  ): Evaluation {
    const owner: Owner = { controller: new AbortController(), walk: walkOf(pass) }
    const done: Promise<Outcome> = this.evaluate(
      pass,
      nodeId,
      def,
      gathered,
      undefined,
      owner,
    ).finally(() => {
      if (this.evaluations.get(nodeId)?.done === done) this.evaluations.delete(nodeId)
      // Nothing is walking towards this node any more — a cancel, or a retirement after its
      // walk unwound — so no step of a run will announce how it ended.
      if (owner.walk.controller.signal.aborted) this.host.onStateChange?.()
    })
    const evaluation: Evaluation = Object.assign(owner, { key: pass.keys.get(nodeId)!, done })
    this.evaluations.set(nodeId, evaluation)
    return evaluation
  }

  /**
   * Call `evaluate` and keep what it returns under the key it was asked for.
   *
   * Inside a loop's pass the owner is the run itself, as it was for every evaluation once; at the
   * top level it is an `Evaluation` (see `start`).
   *
   * **Two halves, and `pass` never reaches the second.** A suspended async frame keeps every one
   * of its parameters whether or not they are read again — measured, reading them before the
   * await frees nothing — and a top-level evaluation can wait minutes after the walk that started
   * it was superseded. So this half reads what it needs from the pass and `finish` awaits.
   */
  private evaluate(
    pass: RunPass,
    nodeId: string,
    def: NodeDefinition,
    gathered: GatheredInputs,
    iteration: LoopIteration | undefined,
    owner?: Owner,
  ): Promise<Outcome> {
    // Spent here rather than at the top of the run: a node that was deferred by the cheap
    // pass has not had its chance to honour the request yet. Inside a loop that means the
    // first pass, which is the one that would reach the network anyway.
    //
    // **Don't cache** is a refresh on every execution, so it needs no flag of its own.
    const policy = this.nodeOf(pass, nodeId).cache
    const refresh = this.forceRefresh.delete(nodeId) || policy?.maxAgeMs === 0
    // Collected per execution rather than on the context object, so a node cannot read back
    // what it reported and nothing survives into the next run.
    const fetched: { at?: number } = {}
    /*
     * The exception to that: warnings are visible while the node runs, which is the whole
     * point of raising them before the expensive part, so they live in a map the UI reads.
     *
     * Cleared here as well as in the `finally`, which is not redundant: `warn` is handed to
     * fetches that keep unwinding after a run is superseded, so a late call can repopulate
     * the map *after* the finally has run. Without this, that stray would shadow the cache
     * entry — the newer, real answer — for as long as the node existed.
     */
    this.liveWarnings.delete(nodeId)
    const ctx = this.makeEvalContext({
      pass,
      nodeId,
      def,
      gathered,
      refresh,
      // A chosen lifetime, for a node with a cache of its own — `EvalContext.maxAgeMs`.
      maxAgeMs: policy && policy.maxAgeMs > 0 ? policy.maxAgeMs : undefined,
      iteration,
      owner,
      // No `def.loop === 'end'` guard: the only writer of this map already gates on it, so a
      // second test here would imply the map can hold a node that it never does.
      accumulated: pass.accumulations.get(nodeId),
      onFetched: (at) => {
        // Oldest wins: a node making several fetches is only as fresh as its stalest one.
        fetched.at = fetched.at === undefined ? at : Math.min(fetched.at, at)
      },
    })
    return this.finish(nodeId, def, ctx, {
      key: pass.keys.get(nodeId)!,
      inLoop: iteration !== undefined,
      // A loop exit folds into what its last pass returned — see `RunPass.accumulations`.
      accumulations: def.loop === 'end' && iteration ? pass.accumulations : undefined,
      fetched,
      policy,
    })
  }

  /** `evaluate`'s awaiting half, handed only what it keeps — see there for why. */
  private async finish(
    nodeId: string,
    def: NodeDefinition,
    ctx: EvalContext,
    run: {
      key: string
      /** A pass of a loop region, whose next run starts again at the first element. */
      inLoop: boolean
      accumulations: Map<string, Readonly<Record<string, Value>>> | undefined
      fetched: { at?: number }
      policy: CachePolicy | undefined
    },
  ): Promise<Outcome> {
    const { key, fetched, policy } = run
    const signal = ctx.signal
    const nodeStarted = performance.now()
    // The wall clock too: the lifetime below is asked of the moment the node began.
    const startedAt = Date.now()
    try {
      let outputs = await def.evaluate(ctx)
      signal.throwIfAborted()
      /*
       * The lifetime's backstop. A lapse is taken against a *held* result, so it cannot see the
       * case where an edit re-ran the node and the store answered with a copy older than the
       * node's lifetime — the store keeps a table a month whatever this node asked. The node said
       * how old its data is, so ask again, reading the server this time. Once: a node whose
       * refresh still reports the old age has no fresher copy to give.
       *
       * **Asked of when the node started, not of now.** The question is whether the copy was
       * too old to *read*, and a node cannot be made to pay twice for having taken long: one
       * whose run crosses the lifetime's edge would otherwise be run again, whole, for data
       * that was inside its lifetime when it was read. (`EvalContext.maxAgeMs` is the other
       * half: with it a node leaves out what is already too old, and reports nothing this
       * would act on.) A result that ages past its lifetime afterwards is a lapse's to find.
       */
      if (!ctx.refresh && cacheExpired(fetched.at, policy, startedAt)) {
        delete fetched.at
        // Released first, so a large stale result is not held beside the one replacing it.
        outputs = {}
        outputs = await def.evaluate({ ...ctx, refresh: true })
        signal.throwIfAborted()
      }

      const warnings = this.liveWarnings.get(nodeId)
      this.cache.set(nodeId, {
        key,
        outputs,
        ...(fetched.at === undefined ? {} : { fetchedAt: fetched.at }),
        ...(warnings && warnings.length > 0 ? { warnings } : {}),
      })
      // Brought forward only: the alarm is for the soonest result, and this may not be it.
      const due = lapsesAt(fetched.at, policy) ?? Infinity
      if (due < (this.lapseAlarm?.due ?? Infinity)) this.setLapseAlarm(due)
      /*
       * A loop exit is a fold, so what it just returned is the accumulator the next pass folds
       * into. Held here rather than in the cache because it is not an answer to a key — it is
       * a half-finished total, and storing one under a provenance key is the mistake
       * `previews` exists to avoid.
       */
      run.accumulations?.set(nodeId, outputs)
      this.setState(nodeId, {
        state: 'ok',
        durationMs: performance.now() - nodeStarted,
      })
      return 'ran'
    } catch (err) {
      if (signal.aborted) {
        // A retired node's badge was already set by whatever retired it, from the graph it
        // retired it against; this one knows only the graph it started from.
        if (signal.reason === RETIRED) return 'retired'
        this.setState(nodeId, { state: 'stale' })
        return 'aborted'
      }
      this.cache.delete(nodeId)
      const fix = errorFix(err)
      this.setState(nodeId, {
        state: 'error',
        error: errorMessage(err),
        ...(fix ? { fix } : {}),
      })
      return 'failed'
    } finally {
      /*
       * Ended on its own, ok or error: this run is the newest work on the node — a stopped one
       * cannot get past its `throwIfAborted` — so whatever partial the node holds goes, whoever
       * published it. A stopped run drops nothing (`previews`), except a loop's pass: the run
       * replacing it starts again at the first element, so its next publish answers another.
       */
      if ((!signal.aborted || run.inLoop) && this.dropPartial(nodeId)) this.partialsDropped()
      // The entry above took a copy on success; on a failure or a cancel there is nothing to
      // caveat, and the error is the only thing worth reading.
      this.liveWarnings.delete(nodeId)
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Provenance key per node, in topological order. Params are normalised through the
   * node's own param resolution so that a column param falling back to "first column"
   * produces the same key as explicitly selecting that column — otherwise the cache
   * would miss every time the UI auto-filled a picker.
   *
   * The inference and the order are passed in rather than recomputed. Both callers already
   * hold them, and the pass this used to run for itself was taken *without* `observedSchemas`
   * — so it could disagree with the one taken a microsecond earlier, and silently key a node
   * off a type the rest of the app had already improved on.
   */
  private desiredKeys(
    graph: CodaGraph,
    inference: InferenceResult,
    order: readonly string[],
    /*
     * The two indexes, when the caller already holds them. A loop recomputes the keys once per
     * pass, and rebuilding a node map and an edge map per pass allocates `O(N+E)` entries four
     * hundred times over for two structures the run has had in hand since it started.
     */
    indexes?: { nodes: Map<string, GraphNode>; inbound: Map<string, GraphEdge> },
  ): Map<string, string> {
    const keys = new Map<string, string>()
    const nodes = indexes?.nodes ?? nodesById(graph)
    const inbound = indexes?.inbound ?? inboundIndex(graph)

    for (const nodeId of order) {
      const node = nodes.get(nodeId)!
      const def = getNodeDef(node.type)
      const inputTypes = inference.nodes[nodeId]?.inputs ?? {}
      const upstream: Array<[string, string | null]> = []
      for (const port of def ? inputPorts(def, node.params) : []) {
        const edge = inbound.get(portKey(nodeId, port.id))
        /*
         * A reference contributes the *type* it resolved to rather than the upstream node's key,
         * and it has to: that node is excluded from the order, so its key may not be computed
         * yet — `keys.get` would answer `'unresolved'` and this node would re-run forever.
         *
         * It is also the more honest key. A dataset's identity is what a reference reads, so
         * changing its version re-keys this node and changing its *annotations* does not — which
         * is right, because this node never sees them.
         */
        if (edge && port.reference) {
          const answer = referenceOf(
            nodes.get(edge.source),
            edge.sourceHandle,
            inputTypes[port.id],
          )
          /*
           * A node that answers nothing (`asReference` gives `undefined`, or it is muted) is keyed
           * as no wire at all: wiring it, while it has nothing to say, must not re-key — and so
           * re-run — the reader. Review Orphans' `Rejected` with nothing rejected is the case.
           */
          upstream.push([
            port.id,
            answer.named && answer.value === undefined ? null : answer.key,
          ])
          continue
        }
        upstream.push([
          port.id,
          edge ? upstreamKey(keys, edge.source, edge.sourceHandle) : null,
        ])
      }
      keys.set(
        nodeId,
        hashValue({
          type: node.type,
          params: def ? normalizeParams(def, node.params, inputTypes) : node.params,
          disabled: !!node.disabled,
          upstream,
          /*
           * The loop's element, for a `For Each` and for nothing else. It is the one thing in
           * this hash that is not read from the document, and it is here rather than in the
           * params for the reason `loopIndex` records: a pass is not an edit. Absent on every
           * other node, so no graph without a loop hashes anything extra.
           */
          ...(this.loopIndex.has(nodeId) ? { iteration: this.loopIndex.get(nodeId) } : {}),
          // How often its data has lapsed (`lapses`). Absent until the first lapse, likewise.
          ...(this.lapses.has(nodeId) ? { lapse: this.lapses.get(nodeId) } : {}),
        }),
      )
    }
    // Cyclic nodes never execute; give them an unmatchable key.
    for (const node of graph.nodes) if (!keys.has(node.id)) keys.set(node.id, 'cyclic')
    return keys
  }

  private resolveScope(
    graph: CodaGraph,
    order: readonly string[],
    targets: readonly string[] | undefined,
  ): Set<string> {
    if (!targets) return new Set(order)
    const scope = new Set<string>()
    for (const id of targets) {
      scope.add(id)
      for (const dep of ancestors(graph, id)) scope.add(dep)
    }
    /*
     * A loop's region is **downstream** of it, so "run this node" on a `For Each` would otherwise
     * scope to the loop and its ancestors and iterate over a region that is not in scope — a
     * progress bar counting to four hundred with nothing behind it. Pulled in whole, along with
     * each region node's own ancestors, since a body reading a second branch needs that branch.
     *
     * Asked only when the graph could hold a loop at all, so the ordinary "run this node" pays
     * a `Set` lookup per node and nothing else.
     */
    if (mayHaveLoops(graph.nodes)) {
      const nodes = nodesById(graph)
      for (const id of [...scope]) {
        if (getNodeDef(nodes.get(id)?.type ?? '')?.loop !== 'begin') continue
        for (const member of loopRegion(graph, id)) {
          scope.add(member)
          for (const dep of ancestors(graph, member)) scope.add(dep)
        }
      }
    }
    return scope
  }

  /**
   * Build the context one `evaluate` sees.
   *
   * Takes an options object rather than a positional list: it had grown to eleven arguments,
   * five of which were callbacks of the same shape, and the loop added two more. A transposed
   * pair of `(nodeId, refresh)` there is a bug nothing type-checks.
   */
  private makeEvalContext(opts: {
    pass: RunPass
    nodeId: string
    def: NodeDefinition
    gathered: GatheredInputs
    refresh: boolean
    maxAgeMs?: number | undefined
    iteration?: LoopIteration | undefined
    accumulated?: Readonly<Record<string, Value>> | undefined
    onFetched?: (at: number) => void
    /** Whose signal it carries and whose bar its progress moves; the run's own when absent. */
    owner?: Owner
  }): EvalContext {
    /*
     * No closure below names `opts` or `pass`. They outlive the walk that built them whenever an
     * `Evaluation` is adopted, and V8 gives every closure made in one scope the same context — so
     * one mention would keep the superseded walk's whole graph alive until the node returned.
     */
    const { nodeId, def, gathered, refresh, maxAgeMs, iteration, accumulated, onFetched } = opts
    let params = withDefaults(def, this.nodeOf(opts.pass, nodeId).params)
    const types = (opts.pass.inference.nodes[nodeId]?.inputs ?? {}) as Record<string, never>
    const owner = opts.owner ?? { controller: opts.pass.controller, walk: walkOf(opts.pass) }
    const signal = owner.controller.signal
    // Called here, not closed over: see `rerunnerFor` for why the closure is made elsewhere.
    // `registerNode` has already refused the flag on anything but an `expensive` node.
    const rerunInput = def.rerunsInputs
      ? rerunnerFor(this.host, opts.pass.graph, opts.pass.inference, nodeId, signal)
      : undefined
    return {
      /*
       * A getter, so what this evaluation records it reads back (`record` below). The lifetime
       * backstop runs `evaluate` a second time on a spread of this context, and a second pass
       * reading the record as it was before the first would decide afresh what the first had
       * just decided — a new moment for every neuron Find Merge Candidates met, and its work wasted.
       */
      get params() {
        return params
      },
      rerunInput,
      refresh,
      maxAgeMs,
      iteration,
      accumulated,
      reportFetched: (at) => onFetched?.(at),
      record: (paramId, value) => {
        if (!findParam(def, paramId)?.runRecord) {
          throw new Error(`${def.type} records \`${paramId}\`, which is not a run record.`)
        }
        if (signal.aborted) return
        params = { ...params, [paramId]: value }
        this.host.onRecord?.(nodeId, paramId, value)
      },
      warn: (message) => {
        const said = this.liveWarnings.get(nodeId) ?? []
        // Deduped, so a warning raised inside a per-item loop says its piece once.
        if (said.includes(message)) return
        said.push(message)
        this.liveWarnings.set(nodeId, said)
        this.host.onStateChange?.()
      },
      publish: (partial) => {
        /*
         * Checked here rather than left to the caller: `publish` is handed to a fetch that
         * is still unwinding after the evaluation was cancelled or retired, and the last few
         * bodies in flight land after that. Dropping them silently is the whole point — a
         * partial for work nobody is waiting on is a picture of nothing. (A run that merely
         * supersedes this one adopts it, so its previews keep landing.)
         */
        if (signal.aborted) return
        this.previews.set(nodeId, partial)
        this.host.onPreview?.()
        // The cheap nodes below this one answer about the value that just moved — see
        // `derivePreviews`. Asked for, not awaited: a publish is on the fetch's path.
        this.askDerive()
      },
      input: (portId) => gathered.inputs[portId],
      inputKey: (portId) => gathered.inputKeys[portId],
      inputPorts: () => inputPorts(def, params),
      outputPorts: () => outputPorts(def, params),
      column: (paramId) => {
        const p = findParam(def, paramId)
        return p && p.kind === 'column' ? resolveColumn(p, params, types) : undefined
      },
      columns: (paramId) => {
        const p = findParam(def, paramId)
        return p && p.kind === 'columns' ? resolveColumns(p, params, types) : []
      },
      resolveSource: (sourceId) => this.host.resolveSource(sourceId),
      signal,
      progress: (fraction, note) => {
        // A late report from an evaluation already stopped would put back a `running` badge.
        if (signal.aborted) return
        this.setState(nodeId, {
          state: 'running',
          progress: Math.max(0, Math.min(1, fraction)),
          ...(note ? { note } : {}),
        })
        /*
         * The same number, weighed against the whole run — see `countRunning`. Gated on
         * `iteration` being absent, which is precisely "this node is the top-level walk's
         * current one": inside a pass its region's share already counts it, and the begin node's
         * own `progress` *is* that share. Ahead of the notification below, which carries it.
         */
        if (!iteration) this.countRunning(owner.walk, fraction)
        this.host.onStateChange?.()
      },
    }
  }

  private setState(nodeId: string, info: NodeRunInfo): void {
    this.states.set(nodeId, info)
  }

  private pruneCache(graph: CodaGraph): void {
    const alive = new Set(graph.nodes.map((n) => n.id))
    for (const held of [this.cache, this.previews, this.states, this.liveWarnings]) {
      for (const id of [...held.keys()]) if (!alive.has(id)) held.delete(id)
    }
    for (const id of [...this.derived]) if (!alive.has(id)) this.derived.delete(id)
    // A deleted node's pending request would otherwise be spent by whatever reused its id.
    for (const id of [...this.forceRefresh]) if (!alive.has(id)) this.forceRefresh.delete(id)
    for (const id of [...this.requestedFull]) if (!alive.has(id)) this.requestedFull.delete(id)
    // Same reason, and it matters more: a stranded index would still be folded into whatever
    // node took the id, keying it off a loop that no longer exists.
    for (const id of [...this.loopIndex.keys()]) if (!alive.has(id)) this.loopIndex.delete(id)
    for (const id of [...this.loopDone]) if (!alive.has(id)) this.loopDone.delete(id)
    for (const id of [...this.lapses.keys()]) if (!alive.has(id)) this.lapses.delete(id)
  }
}

/** A run's tally before it has run anything. One spelling, for the run and for a derive. */
function emptySummary(): RunSummary {
  return {
    executed: [],
    failed: [],
    deferred: [],
    loopNodes: [],
    iterations: 0,
    cancelled: false,
    durationMs: 0,
  }
}

/**
 * How one port's upstream is named in a provenance key.
 *
 * One spelling, because two consumers depend on it meaning the same thing: `desiredKeys` folds
 * it into the hash that decides whether a node re-runs, and `ctx.inputKey` hands it to a node
 * that publishes it as the identity of what arrived. If those parted company, a value would
 * claim an identity the scheduler had never keyed anything by — and nothing would say so.
 */
function upstreamKey(keys: Map<string, string>, source: string, handle: string): string {
  return `${keys.get(source) ?? 'unresolved'}:${handle}`
}

/**
 * What a `reference` port is handed, and the key it is known by — **the pair, from one place.**
 *
 * Two kinds of source, told apart by the source and never by the reader:
 *
 * - a node declaring `asReference` hands over what that returns from its params, keyed on the
 *   answer itself. So the reader re-runs when the answer moves and at no other edit of the
 *   source — which matters, because the first such source is a card whose other params change on
 *   every click;
 * - anything else is a dataset, read off its inferred *type* (`datasetIdentity`) and keyed on
 *   that type. It has to be the type and not the source node's key: the referenced node is
 *   excluded from the order, so its key may not be computed when this is read. It is also the
 *   better key, since a dataset's identity is all such a reference reads.
 *
 * `named` says whether there is something to hand over **or the source is the kind that may
 * honestly have nothing**: only a dataset that has not named itself is a wire to wait for
 * (`settle`) or to refuse (`unresolvedReference`).
 *
 * One function, for `upstreamKey`'s reason: `desiredKeys` folds the key into the hash that
 * decides whether a node re-runs, `gatherInputs` decides what the node is given and what
 * `ctx.inputKey` says. Written out twice they drift into a node keyed on one answer and handed
 * another — or one that re-runs forever, or never — with nothing type-checking the pair.
 */
function referenceOf(
  source: GraphNode | undefined,
  output: string,
  type: CodaType | undefined,
): { value: Value | undefined; key: string; named: boolean } {
  const def = source && getNodeDef(source.type)
  // A dataset on the wire is read as one whatever else its node can say: the hook answers for
  // the outputs it means to, and a node may carry a dataset output beside them.
  if (source && def?.asReference && wireKind(source, output, type) !== 'dataset') {
    // A muted node says nothing — and is keyed on that, so editing it while muted re-runs no one.
    return source.disabled ? SILENT : answerOf(def, source.params, output)
  }
  const value = datasetIdentity(type)
  return { value, key: `ref:${hashValue(type ?? null)}`, named: value !== undefined }
}

type ReferenceAnswer = ReturnType<typeof referenceOf>

const SILENT: ReferenceAnswer = { value: undefined, key: `ref:${hashValue(null)}`, named: true }

/**
 * What kind of value a reference wire stands for: the type inference resolved, else the source
 * output's own declaration — which is there exactly when inference has nothing, the state the
 * refusal below is written for. One reading for `referenceOf` and `unresolvedReference`, so a
 * wire is not a dataset to one of them and something else to the other.
 */
function wireKind(
  source: GraphNode | undefined,
  output: string,
  type: CodaType | undefined,
): CodaType['kind'] | undefined {
  if (type) return type.kind
  const def = source && getNodeDef(source.type)
  return def && outputPorts(def, source.params).find((port) => port.id === output)?.type.kind
}

/**
 * `asReference`'s answers, by the params record they were read from.
 *
 * An edit replaces the record of the node it edits and no other (`updateNode`), so this is asked
 * once per edit *of the source* — where unmemoised it was the hook and a hash of its whole
 * answer per reference wire on every graph mutation, and again per execution. It also makes
 * "the pair, from one place" literal: the key a node was scheduled on and the value it is handed
 * are the same object's two fields. Weak, so a record goes with its graph.
 */
const answers = new WeakMap<object, Map<string, ReferenceAnswer>>()

function answerOf(def: NodeDefinition, params: ParamValues, output: string): ReferenceAnswer {
  let held = answers.get(params)
  if (!held) answers.set(params, (held = new Map()))
  let answer = held.get(output)
  if (!answer) {
    let value: Value | undefined
    try {
      value = def.asReference!(withDefaults(def, params), output)
    } catch {
      // "Must not throw" is the hook's rule; a key derivation is no place to find out it did.
      value = undefined
    }
    answer = { value, key: `ref:${hashValue(value ?? null)}`, named: true }
    held.set(output, answer)
  }
  return answer
}

/**
 * `EvalContext.rerunInput`, bound to one evaluation: the chain above one of the node's inputs,
 * run for another neuron on a `Scheduler` of its own.
 *
 * **A module-level factory, and that is the point.** The closure it returns outlives the walk
 * that built it whenever its evaluation is adopted, and V8 gives every closure made in one scope
 * the same context — so made inside `makeEvalContext` it would keep that walk's whole pass alive
 * (`makeEvalContext`'s own note). Made here it holds the five things it reads. Two of them are
 * the graph and its inference, which is the cost `NodeDefinition.rerunsInputs` exists to confine
 * to the nodes that ask for it.
 *
 * **A scheduler of its own, so nothing on the canvas moves**: a node holds one cache entry and
 * one state, and a pass taken on the reader's scheduler would overwrite both with another
 * neuron's. The private one is dropped when the value is in hand, and what it held goes with it
 * — the geometry cache, below the `DataSource` seam, is what makes a neuron met twice cheap.
 *
 * **A full run, by somebody**: `mode: 'full'` and no `automatic`, since the node calling this is
 * itself `expensive` and running because a person asked.
 */
function rerunnerFor(
  host: Pick<SchedulerHost, 'resolveSource'>,
  graph: CodaGraph,
  inference: InferenceResult,
  nodeId: string,
  signal: AbortSignal,
): NonNullable<EvalContext['rerunInput']> {
  return async (portId, neurons, { report, settings } = {}): Promise<RerunResult> => {
    throwIfAborted(signal)
    const variant = variantGraph(graph, inference, nodeId, portId, neurons, settings)
    const byId = nodesById(variant.graph)
    const inner: Scheduler = new Scheduler({
      resolveSource: (id) => host.resolveSource(id),
      // Which inner node is at work, and what it says — the caller's progress note.
      onStateChange:
        report &&
        (() => {
          for (const [id, node] of byId) {
            const info = inner.info(id)
            if (info.state !== 'running') continue
            report(info.note ? `${nodeLabel(node)}: ${info.note}` : nodeLabel(node))
            return
          }
        }),
    })
    const stop = () => inner.cancel()
    signal.addEventListener('abort', stop, { once: true })
    try {
      const { nodeId: target, handle } = variant.source
      const summary = await inner.run(variant.graph, { mode: 'full', targets: [target] })
      throwIfAborted(signal)
      if (inner.info(target).state !== 'ok') {
        /*
         * The node that actually failed, not the one left blocked beneath it. A node that could
         * not start is in `failed` too — an input the swap left unwired, a reference that did not
         * resolve — so the target itself is only the fallback for a run that ended some other way.
         *
         * **Of the chain only.** A node the chain merely names is in the copy with nothing wired
         * into it, and may well fail there for that reason; it is a bystander, and naming it
         * would blame a card that has nothing to do with why the chain stopped.
         */
        const failed = summary.failed.find((id) => variant.chain.has(id)) ?? target
        const why = inner.info(failed).error ?? `it ended ${inner.info(failed).state}`
        throw new Error(`${nodeLabel(byId.get(failed))} could not be run again: ${why}`)
      }
      const warnings: string[] = []
      // One entry per warning, so the caller can pass each on, or leave one out, by itself.
      for (const [id, node] of byId) {
        for (const said of inner.warnings(id)) warnings.push(`${nodeLabel(node)}: ${said}`)
      }
      return { value: inner.output(target, handle), warnings }
    } finally {
      signal.removeEventListener('abort', stop)
      // Drops what it held and clears its lapse timer, which would otherwise outlive it.
      inner.invalidateAll()
    }
  }
}

/**
 * Reduce params to the ones that can change a node's *output*, resolved to their effective
 * values. Two exclusions, both deliberate:
 *
 *  - hidden params (`visibleIf` false) — a stale value behind a switched-off branch must
 *    not keep a node dirty;
 *  - presentational params — colour scales and page sizes would otherwise invalidate the
 *    node and its whole downstream chain on every fiddle.
 *
 * Column params are resolved so that "unset" and "explicitly set to the column the
 * resolver would have picked" produce the same key.
 */
function normalizeParams(
  def: NodeDefinition,
  stored: ParamValues,
  inputTypes: Readonly<Record<string, unknown>>,
): ParamValues {
  // The view `evaluate` reads, so `visibleIf` decides over the same values the node will see.
  const params = withDefaults(def, stored)
  const types = inputTypes as Record<string, never>
  const out: ParamValues = {}
  for (const p of visibleParams(def, params)) {
    if (p.presentational) continue
    if (p.kind === 'column') out[p.id] = resolveColumn(p, params, types) ?? ''
    else if (p.kind === 'columns') out[p.id] = resolveColumns(p, params, types)
    else out[p.id] = params[p.id]!
  }
  return out
}

function descendantsOf(graph: CodaGraph, nodeId: string): Set<string> {
  const out = new Set<string>()
  const stack = [nodeId]
  while (stack.length) {
    const id = stack.pop()!
    for (const e of graph.edges) {
      if (e.source !== id || out.has(e.target)) continue
      out.add(e.target)
      stack.push(e.target)
    }
  }
  return out
}

/**
 * A count, grouped, for a progress line and a warning that both read as prose.
 *
 * Local rather than `style/format.ts`'s `formatNumber`: `src/style` reads `nodes/lib`, which
 * `src/core` sits beneath, and what is wanted here is the one rule (group thousands) rather than that
 * module's whole ladder of unit- and dtype-aware cases.
 */
function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

function pick<T extends object, K extends keyof T>(obj: T | undefined, key: K): Partial<T> {
  return obj && obj[key] !== undefined ? ({ [key]: obj[key] } as Partial<T>) : {}
}
