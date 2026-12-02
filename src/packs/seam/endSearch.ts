/**
 * One root's open ends searched and scored — the search's steps, the assessor and the stream
 * that runs them, bound to one run (`endSearcher`).
 *
 * Out of `suggestMerges.ts` so that a second node can search with it rather than a copy:
 * `seam:findParents` searches every piece of a chain this way, with the chain's path read as one
 * object, exactly as Find Merge Candidates searches an accepted piece. Moved, not changed — what
 * each part does, and why, is said where it is.
 *
 * A module-level factory, so the closures it returns hold what they read and nothing of the
 * caller's scope (CLAUDE.md, on a long-lived closure).
 */

import type { CandidatePoolRequest, PoolSizesRequest } from '../../pyodide/cutoutSummary'
import { runCandidatePool, runPoolSizes } from '../../pyodide/cutoutSummary'
import { useAssessorBox } from '../../pyodide/assessorPatches'
import { l2ChunkCounts } from '../../data/cave/rootIds'
import type { CaveRequestOptions } from '../../data/cave/client'
import type { Triple, VolumeScale } from '../../data/precomputed/volume'
import { NM_PER_UM } from '../../data/units'
import type { GraphRunner, RunRequest } from '../../ml/session'
import { throwIfAborted } from '../../core/slice'
import { assessEnd, startPatchBox } from './assessEnds'
import type { AssessSteps } from './assessEnds'
import { ASSESSOR_RUNTIME, parseAssessorConfig } from './assessorModel'
import type { AssessorConfig } from './assessorModel'
import type { AffinityModel } from './models'
import { MERGE_ASSESSOR_TASK } from './models'
import { scoreCandidates } from './assessorRun'
import { loadSeamManifest, openSeamModel } from './openWindowModel'
import type { OpenedSeamModel, SeamManifest } from './openWindowModel'
import { patchBoxFor, patchScaleFrom, widestPatchReach } from './patchBox'
import type { RankerConfig } from './rankerConfig'
import { labelledBox } from './rootedBox'
import { runClock } from './runClock'
import type { RunClock } from './runClock'
import { contactsOf, publishedEnd } from './scoreEnds'
import type { EndToSearch, SearchedEnd } from './searchRun'
import { oneAhead, searchEnds } from './searchRun'
import type { PublishedEnd, TipRow } from './searchTips'
import { searchOnly, tipPositions } from './searchTips'
import type { SearchVolume } from './searchVolume'
import { endToSearch } from './searchVolume'
import type { RecalledEnd, Remembered } from './endMemory'
import { recalled, sessionEnds } from './endMemory'
import type { TreeRanker } from './treeRanker'

/**
 * How many ends are searched at once (`SearchOptions.depth`), ahead of the one being scored.
 *
 * The search was the run's pace — box, pool and counts in a row, ~3.1 s an end against ~1.8 s
 * of scoring, the GPU idle ~1.5 s an end (`pnpm probe:suggest-merges`, 2026-11-19). Replaying
 * that run's own step times through a search this deep put an end at ~2.0 s at 3 and ~1.9 at
 * 4, against a floor of 1.79 for scoring alone, so 3 holds one box less for a tenth of a
 * second. It rests on the chunkedgraph keeping up, which was measured: three or four ends'
 * lookups and counts at once took 0.4-0.7 s of its time an end against 1.0-1.7 one at a time,
 * inside the tab's budget at that server (`rootIds.ts`' `CHUNKEDGRAPH_BUDGET`).
 *
 * That was before the network got quicker. At ~13 ms a patch Chrome's GPU waited on the search
 * again, and 60 ends run live took 91 s at 3 and 69 s at 4, twice each, with no more at 5 or 6;
 * Firefox, at ~18 ms a patch, took 92-105 s at every depth (2026-11-21). The answer was the
 * same at all of them.
 *
 * The cost is memory: each end under way holds its box (~19 MB) until it is measured.
 */
const SEARCH_DEPTH = 4

/**
 * The assessor's session, **opened by the call** if it is not already. `says` is told what is
 * happening while a late one downloads.
 */
export type OpenAssessor = (
  says?: (note?: string) => void,
) => Promise<OpenedSeamModel<AssessorConfig>>

/** What one run's searcher is made with. */
export interface EndSearcherOptions {
  readonly volume: SearchVolume
  /** The pipeline the forest was fitted with — the box, the pool, the cut, the own-tip radius. */
  readonly plan: RankerConfig
  readonly ranker: TreeRanker
  /** How many candidates an end has scored (`Assess top`); 0 is all. */
  readonly top: number
  readonly options: CaveRequestOptions
  readonly signal: AbortSignal
  /** `undefined` where no assessor is picked: every end is then published as the search left it. */
  readonly assessor: OpenAssessor | undefined
  /** Said while an assessor opened late downloads. */
  readonly says: (note?: string) => void
  /**
   * The run's clock, where several searchers share one run (Find Parent Neurons' walks, one per
   * orphan under way); a searcher of its own makes its own.
   */
  readonly clock?: RunClock
}

export interface EndSearcher {
  /** The run's clock, which every step is charged to — for the timing report. */
  readonly clock: RunClock
  /** Half the search box's width, in nanometres. */
  readonly halfWidthNm: number
  /**
   * Why nothing can be scored in this run, once that is known — no usable GPU, a download
   * nobody ticked, a volume with no scale to cut a patch at. A refusal about the run, however
   * late it is found; `undefined` until then.
   */
  unscorable(): unknown
  /**
   * One root's ends that the memory does not hold, searched and scored, each yielded once wholly
   * finished, in the order given. `competing` is every tip the own-tip rule measures against,
   * the root's own first; `alias` the roots read as the seed in every box.
   */
  measure(
    competing: readonly TipRow[],
    missing: readonly EndToSearch[],
    alias: ReadonlyMap<bigint, bigint> | undefined,
    signal: AbortSignal,
  ): AsyncGenerator<PublishedEnd>
  /**
   * One root's ends to search: `endToSearch` for each of `mine` at `at`, each box timed on the
   * run's clock. An end is numbered by its tip's place in `mine`.
   */
  ends(
    mine: readonly TipRow[],
    at: Iterable<number>,
    alias: ReadonlyMap<bigint, bigint> | undefined,
    signal: AbortSignal,
  ): EndToSearch[]
  /**
   * Those ends as a root meets them — answered from the session's memory of finished ends where
   * it holds them, measured otherwise (`recalled`) — each in the order given.
   */
  recall(
    ends: readonly EndToSearch[],
    root: RecallRoot,
    signal: AbortSignal,
  ): AsyncGenerator<RecalledEnd>
}

/** What `EndSearcher.recall` needs of the root whose ends it answers. */
export interface RecallRoot {
  /** Each of the root's tips' key in the memory, by the tip's place (`pieceKeys`, `neuronKey`). */
  readonly keys: readonly string[]
  /** What the memory held of those keys when the run took it (`heldFor`). */
  readonly held: ReadonlyMap<string, Remembered>
  /** Every tip the own-tip rule measures against, the root's own first. */
  readonly competing: readonly TipRow[]
  readonly alias: ReadonlyMap<bigint, bigint> | undefined
}

/** The search box's half-width, in nanometres: what the search reads around an end. */
export const halfWidthNmOf = (plan: Pick<RankerConfig, 'halfWidthUm'>): number =>
  plan.halfWidthUm * NM_PER_UM

/** One run's end searcher. */
export function endSearcher(o: EndSearcherOptions): EndSearcher {
  const { volume, plan, ranker, top, options, signal, assessor, says } = o
  /*
   * **Timed at the seam the sequences already have.** Every expensive step is injected — which
   * is what makes `searchRun.ts` and `assessEnds.ts` drivable without a token or a GPU — so
   * wrapping each one here charges the stage it belongs to and nothing inside those files knows
   * a clock exists. `runClock.ts` says why a run of this cost has to be able to answer "where
   * did the time go" on the reader's machine rather than on the one the headers were measured
   * on.
   */
  const clock = o.clock ?? runClock()
  const steps = {
    measure: clock.around(
      'measuring the pool',
      (request: CandidatePoolRequest, onPool?: (candRoot: BigUint64Array) => void) =>
        runCandidatePool(request, { signal, onPool }),
    ),
    sizes: clock.around('pool sizes', (request: PoolSizesRequest) =>
      runPoolSizes(request, { signal }),
    ),
    counts: clock.around('chunk counts', (roots: readonly string[]) =>
      l2ChunkCounts(volume.graphene, roots, options),
    ),
  }
  const halfWidthNm = halfWidthNmOf(plan)

  /*
   * **Asked once**, which is what makes a dataset with no 32 nm scale one sentence rather than
   * a refusal on every end of every neuron — and only where an assessor runs, since a
   * geometry-only search reads no patch box and must not be refused for the want of a scale it
   * never reads. Why the two steps are built per run rather than per end is on
   * `patchSteps` itself.
   */
  type Assess = {
    scale: VolumeScale
    floor: number
    fits: AssessorConfig['fits']
    steps: AssessSteps
  }
  let assess: Assess | undefined
  /**
   * What scoring an end needs, made on the first end that is to be scored and kept.
   *
   * **One record, not an `assess` and an `assessSteps` beside it.** Built apart they were two
   * optionals that are always both set or both unset, which the type system cannot know.
   * `patchSteps` is handed the clock and charges its own stages from inside; `box` is the one
   * it cannot, being the caller's to name.
   *
   * On first need rather than before the loop, because a run answered from memory scores
   * nothing and must not open a GPU session to find that out (`evaluate` says when it is
   * already open). The patch scale is still asked once, and before that end reads a box.
   */
  const assessFor = async (): Promise<Assess | undefined> => {
    if (!assessor || assess) return assess
    try {
      const opened = await assessor(says)
      const scale = patchScaleFrom(volume.info)
      const made = patchSteps(opened, scale, volume, options, signal, clock)
      assess = {
        scale,
        floor: opened.config.missingPatchScore,
        fits: opened.config.fits,
        steps: { ...made, box: clock.around('reading the patch box', made.box) },
      }
    } catch (error) {
      unscorable = error
      throw error
    }
    return assess
  }
  /**
   * Why nothing can be scored in this run, once that is known: no usable GPU, a download nobody
   * ticked, a volume with no scale to cut a patch at.
   *
   * A refusal about the **run**, however late it is found. Met on the first end of a piece, it
   * would otherwise be that piece's failure — said, passed over, and met again at the next,
   * fifty times, under a node that ends green. The piece loop reads this and stops.
   */
  let unscorable: unknown

  /**
   * One neuron's ends that the memory does not hold, searched and scored — each yielded once it
   * is wholly finished, in the order given, which is `recalled`'s contract.
   *
   * **One list, because two would put the plan's order in a comment.** The chunk plan and the
   * search are both built from `missing`, so the cache cannot evict confidently against a
   * future the search is not going to have. Remembered ends are in neither: they read nothing.
   *
   * An end leaves here numbered within its root, as `searchEnds` numbers it, and is kept under
   * that number; where it sits in the published table is the run book's to say.
   *
   * `competing` is every tip the own-tip rule measures against, the ends to search first: a
   * neuron's own tips, or an accepted piece's followed by those of its path (`pieces.ts`).
   */
  const measure = async function* (
    competing: readonly TipRow[],
    missing: readonly EndToSearch[],
    alias: ReadonlyMap<bigint, bigint> | undefined,
    signal: AbortSignal,
  ) {
    const assess = await assessFor()
    /*
     * **What this neuron is about to read, before it reads any of it.** Both of an end's boxes
     * are functions of its tip position, so the whole sequence is knowable — and with it the
     * cache evicts what is wanted furthest away rather than what was read longest ago, which
     * on one neuron at the default budget is 9.3 MB a tip against 13.7. `chunkPlan.ts` holds
     * the measurement and why the patch box is bounded rather than predicted.
     */
    volume.planEnds(
      missing.map((end) => [...competing[end.tip]!.nm] as Triple),
      {
        halfWidthNm,
        // No assessor, no patch box — so the plan is the search boxes alone.
        ...(assess
          ? {
              patchScale: assess.scale,
              patchReachNm: widestPatchReach(plan.ownUm),
            }
          : {}),
      },
    )
    /*
     * **Several ends are under way while this one is scored**: `searchEnds` keeps
     * `SEARCH_DEPTH` searching, `oneAhead` asks for the next before the body scores this one, and
     * `arriving` starts that next end's patch box as it comes. `searchRun.ts` holds the reasoning;
     * what it rests on is settled there and in `rootedBox.ts` — a yielded end is final, and boxes
     * read together share their supervoxel lookups (`shareInFlight`).
     *
     * **The eviction plan stays sound, with one caveat that is this file's to record.**
     * `chunkPlanFor` gives both boxes of one end *one* position and `endSearched` runs below,
     * after the assessor — so the plan sits at *p* while the reads belong to *p* (this end's
     * scoring), *p+1* (the patch box read ahead) and up to *p+3* (the searches). None scores
     * `Infinity`, so nothing still being read is dropped in preference to dead bytes. But
     * `nextUse` answers the nearest end at or after the cursor, so a chunk only the furthest
     * end wants scores highest of the finite ones: at a budget too small for every end in
     * flight, the cache can evict what a read has just fetched, and it is fetched again —
     * wasted bytes, never a wrong box. At the default budget the ends in flight want ~70 chunks
     * against 170 held; a reader who sets `Chunk cache` low meets it sooner, which is one more
     * reason the timing report gives the cache's hit rate.
     *
     * What it costs is boxes alive: up to three search boxes and two patch boxes at once — not
     * yet measured as a peak.
     */
    /*
     * **Each end's patch box starts as the end arrives from the search**, and `oneAhead` asks for
     * the next end before the body scores this one — so the next box is read while the GPU
     * scores, rather than between two scorings with the GPU idle. Only the read runs ahead: the
     * cutter still holds one box at a time (`useAssessorBox`), and each end is scored, finished
     * and yielded in order.
     */
    /*
     * **The search's own stop, aborted the moment this loop ends** — scoring failed, or the
     * consumer stopped. Closing the generators is not enough: `oneAhead`'s `return()` waits
     * behind the `next()` it has pending, so the ends `searchEnds` has under way would go on to
     * measure, and `arriving` read one more patch box, before the close arrived.
     */
    const stop = new AbortController()
    const searching = AbortSignal.any([signal, stop.signal])
    const arriving = async function* (stream: AsyncGenerator<SearchedEnd>) {
      for await (const end of stream) {
        // Thrown, not returned: a stream that just ended would read as one that came up short.
        throwIfAborted(searching)
        const tip = competing[end.tip]!
        // A piece's ends are asked about as the neuron's: its path is read as one with it.
        const toAssess = assess && {
          queryRoot: BigInt(tip.seed ?? tip.neuronId),
          candRoot: end.candRoot,
          contactsNm: contactsOf(end),
          alias,
        }
        const box = assess && toAssess && startPatchBox(toAssess, assess.steps, { signal, top })
        yield { end, tip, toAssess, box }
      }
    }
    try {
      for await (const { end, tip, toAssess, box } of oneAhead(
        arriving(
          searchEnds(
            tipPositions(competing),
            missing,
            { ranker, topK: plan.topK, ownUm: plan.ownUm },
            steps,
            { signal: searching, depth: SEARCH_DEPTH },
          ),
        ),
      )) {
        let finished: PublishedEnd
        if (assess && toAssess) {
          const scored = await assessEnd(
            toAssess,
            assess.floor,
            assess.steps,
            { signal, top },
            box,
          )
          finished = publishedEnd(end, scored, tip.eTip, assess.fits)
        } else {
          finished = searchOnly(end)
        }
        // One end off the plan, so the chunks only it wanted stop being worth keeping.
        volume.endSearched()
        yield finished
      }
    } finally {
      stop.abort()
    }
  }

  const ends: EndSearcher['ends'] = (mine, at, alias, endSignal) =>
    [...at].map((i) => {
      const end = endToSearch(
        volume,
        mine[i]!,
        i,
        halfWidthNm,
        { ...options, signal: endSignal },
        alias,
      )
      return { ...end, box: clock.around('reading the search box', end.box) }
    })
  const recall: EndSearcher['recall'] = (toSearch, root, rootSignal) =>
    recalled(toSearch, {
      memory: sessionEnds,
      held: root.held,
      keyOf: (end) => root.keys[end.tip]!,
      // Numbered within the root, as `searchEnds` numbers them.
      rowOf: (end) => end.tip,
      measure: (missing) => measure(root.competing, missing, root.alias, rootSignal),
    })
  return { clock, halfWidthNm, unscorable: () => unscorable, measure, ends, recall }
}

/**
 * The assessor's two expensive steps, bound to one run.
 *
 * A module-level factory, so the two closures hold the four things they read and not whatever
 * scope the loop happened to be in — CLAUDE.md's rule for a closure kept past its build, and the
 * same arrangement `endToSearch` makes one file along for the same reason.
 *
 * They are handed to `assessEnd` rather than reached for inside it, which is `searchRun.ts`'
 * arrangement: one needs a volume and a credential, the other a GPU session, and neither is a
 * thing a test — or a probe — can give.
 */
function patchSteps(
  assessor: OpenedSeamModel<AssessorConfig>,
  /**
   * The scale a patch is cut at, resolved by the caller.
   *
   * **Handed over rather than asked for here**, because the run needs the same answer one step
   * earlier: it tells the chunk cache which boxes are coming, and a patch box is at this scale.
   * Two `patchScaleFrom` calls would be two chances for a run to plan one scale and read
   * another, which is the quiet kind of wrong — the plan would simply never match a key.
   */
  scale: VolumeScale,
  volume: SearchVolume,
  options: CaveRequestOptions,
  signal: AbortSignal | undefined,
  clock: RunClock,
): AssessSteps {
  /*
   * The session with its one expensive call timed. A wrapper rather than a timer inside
   * `scoreCandidates`, which takes a `GraphRunner` precisely so it can be driven by something
   * that is not a GPU — `assessorRun.test.ts` hands it a fake, and a clock in there would be a
   * second thing that fake has to satisfy.
   */
  const timed: GraphRunner = {
    loaded: assessor.session.loaded,
    run: clock.aroundQueue('running the network', (request: RunRequest) =>
      assessor.session.run(request),
    ),
  }
  return {
    box: async (cut) => {
      const box = patchBoxFor(scale, cut.centresNm)
      const read = await labelledBox(volume, scale, box, options, cut.alias)
      return {
        ...read,
        queryRoot: cut.queryRoot,
        candRoots: cut.candRoots,
        // Flat and freshly built, because `callPython` transfers whatever it is given.
        centresNm: Float64Array.from(cut.centresNm.flat()),
      }
    },
    /*
     * `useAssessorBox` rather than the three calls: the bridge holds **one** labelled box, and
     * an end that throws or is cancelled with its box still open leaves 11 MB held in a heap
     * that never shrinks — and the next end's `open` would replace its labels, so a late close
     * would drop the wrong tip's.
     *
     * **Timed as three stages**, because that is how many different things it is and how many
     * different controls they answer to — see `STAGES`. The open is the time before the
     * callback's first line, since that is what `useAssessorBox` does in between; the network
     * is a queue-timed wrapper on `session.run`; and the cutting is a wrapper on the box's
     * `cut`, each call the Pyodide work for one group.
     */
    score: async (request) => {
      const askedAt = performance.now()
      return useAssessorBox(
        request,
        async (open) => {
          clock.spend('handing the patch box to Python', performance.now() - askedAt)
          // The cut timed as its own calls: with runs in flight the network's queue is busy
          // while the loop waits for a cut, so "the loop minus the network" would hide it.
          const timedOpen = { ...open, cut: clock.around('cutting patches', open.cut) }
          return scoreCandidates(timed, assessor.config, timedOpen, {
            signal,
            inFlight: assessor.inFlight,
          })
        },
        { signal },
      )
    },
  }
}

/** What `assessorOpener` opens: SEAM's assessor, its manifest read already where it was. */
export interface AssessorOpenerOptions {
  readonly model: AffinityModel
  readonly manifest?: SeamManifest<AssessorConfig>
  readonly download: boolean
  readonly downloadShare: number
  readonly signal: AbortSignal
  /**
   * Download progress. `says` is the caller's own line when the model is opened late (by
   * `OpenAssessor`'s argument), for a caller whose bar is already past where a download would
   * put it.
   */
  readonly progress: (fraction: number, note?: string, says?: (note?: string) => void) => void
}

/**
 * The assessor, opened **on first need** and kept: a run the memory answers whole must not fail
 * on "no usable GPU" with every answer in hand. The session is a GPU worker and, the first time,
 * a 133 MB download behind a tick box, so whoever opens it closes it in a `finally`.
 *
 * **Coda's own WGSL, not ONNX Runtime.** `ASSESSOR_RUNTIME` hands back the same `ModelSession`,
 * but it is 27 ms a patch against 136, because ORT's WebGPU backend runs 3D `Conv` through a
 * per-element shader (`docs/seam-assessor-speed.md` §14).
 */
export function assessorOpener(o: AssessorOpenerOptions): {
  open: OpenAssessor
  isOpen(): boolean
  close(): Promise<void>
} {
  /*
   * **The opening, not the session, is what is kept** — several searchers share one opener (Find
   * Parent Neurons' walks), and two asking at once would otherwise both open it: twice the weights
   * loaded, and the first session never closed. A failed opening is forgotten. Only the first
   * asker's `says` hears the download, which every searcher of one run passes alike.
   */
  let opening: Promise<OpenedSeamModel<AssessorConfig>> | undefined
  /** The opening's own stop, so a `close` while it still downloads ends it rather than waiting. */
  const stop = new AbortController()
  let session: OpenedSeamModel<AssessorConfig> | undefined
  return {
    open: (says) =>
      (opening ??= openSeamModel({
        model: o.model,
        task: MERGE_ASSESSOR_TASK,
        parse: parseAssessorConfig,
        ...(o.manifest ? { manifest: o.manifest } : {}),
        download: o.download,
        downloadShare: o.downloadShare,
        signal: AbortSignal.any([o.signal, stop.signal]),
        progress: (fraction, note) => o.progress(fraction, note, says),
        runtime: ASSESSOR_RUNTIME,
      }).then(
        (opened) => (session = opened),
        (error: unknown) => {
          opening = undefined
          throw error
        },
      )),
    isOpen: () => session !== undefined,
    // Without the signal and swallowing its own failure: the commonest way to get here is a
    // Cancel, and a close that refuses leaves the worker and its GPU device held.
    close: async () => {
      stop.abort()
      const opened = await opening?.catch(() => undefined)
      await opened?.session.close().catch(() => undefined)
    },
  }
}

/** The assessor's manifest, read once: what names the run (`runIdentity`) and what it is opened from. */
export function readAssessorManifest(
  model: AffinityModel,
  signal: AbortSignal,
): Promise<SeamManifest<AssessorConfig>> {
  return loadSeamManifest({
    model,
    task: MERGE_ASSESSOR_TASK,
    parse: parseAssessorConfig,
    signal,
  })
}
