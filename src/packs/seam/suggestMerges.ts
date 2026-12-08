/**
 * Find Merge Candidates: run SEAM's search over a neuron's open ends and publish the ranked candidates.
 *
 * ## It computes a set; it does not read one
 *
 * `seam:loadMergeCandidates` reads the lists SEAM's pipeline produced on a cluster. This does stages 4
 * and 5 — the 6 µm box, the eleven geometric features, the forest, the cut, the own-tip rule —
 * in the browser, for the ends on the wire — and stages 6 to 9 too, where an `Assessor` is
 * picked. Everything it publishes was measured here, from the
 * segmentation as it stood at each neuron's moment in `Searched at` (`momentsOf`).
 *
 * **The pipeline is Coda's, not a published run's.** The box size, the pool radius, the cut, the
 * own-tip radius and the forest's feature order are one decision — every number was fixed when
 * the forest was fitted — so they ride in the model manifest beside the weights and are picked
 * together by `Ranker` (`rankerConfig.ts`). The node used to read them out of whichever
 * suggestion set it was pointed at, which made Coda's pipeline a property of somebody else's run.
 *
 * ## It streams, because a reader starts before the run ends
 *
 * Each end is measured, ranked, ruled and **published** on its own, so the review card fills as
 * the search sweeps the arbour rather than after it. What makes that honest is that a published
 * end of the neuron is final: the own-tip rule reads the tip *positions*, which are known before
 * any box is read, so a later end cannot change an earlier one. A piece extended early is the
 * exception, a draft put right once the neuron's ends are in (`settle`, below). `searchRun.ts` yields them one at a time and
 * says what that cost.
 *
 * ## Two answers, and `Assessor` is which one
 *
 * With **no assessor**, the search says where a candidate is and how the forest ranks it:
 * `geo_rank`, `rank`, `vol_um3`, `min_dist_um` and the contact point. It says nothing about how
 * *likely* the merge is to be right, and the columns that would — `p_cand`, `conf`, `q`, `shown`
 * — are **absent rather than null** (`searchTips.ts` says why). A queue fed from there is
 * ordered by geometry with no cutoff applied: a real answer, since the forest is fitted to rank
 * and its first candidate is the piece most likely to be the continuation, but not a probability.
 *
 * With one **picked**, each candidate's 4 µm patch of segmentation goes through the checkpoint
 * and the stages after it run from the fits the checkpoint's own manifest carries — so the list
 * comes back in SEAM's order (`rank` by `logit`, `geo_rank` still the forest's), every candidate
 * carries `p_cand` and `conf`, and the tip carries `p_tip`, `q`, `r` and shown-or-withheld
 * against the cutoff this configuration was fitted with. `singleSeed.test.ts` holds all of it to
 * SEAM's own published numbers.
 *
 * **What it costs on top of the search is a share of an end, and that is browser-dependent.**
 * 60 ends measured through the node on one laptop (2026-11-21): 13 to 16 ms a patch in Chrome
 * and 19 in Firefox, 1.2-1.3 s an end against 1.4-1.5 — the search sets the pace in both now.
 * Firefox was 98 ms a patch and 6.2 s an end until the patches were kept in flight — every wait
 * for the GPU costs it ~100 ms, and the network had waited once a patch — and 30 ms over the same 60
 * ends until stage 0 skipped its background and the kernels took the forms Firefox is quick with;
 * `docs/seam-assessor-speed.md` has the story. The card once told Firefox
 * readers to try Chrome; at 1.2x an end that would overstate it, so it no longer does. The
 * checkpoint is a 133 MB download. The network is Coda's own WGSL implementation rather than
 * ONNX Runtime — 14 ms a patch against 134 — so most of an assessed end is the two boxes it
 * reads.
 *
 * `Assess top` caps the patches per end; what the cap costs in answers is measured on SEAM's own
 * set, in `assessEnds.ts`' header, and the part worth knowing is that it does not only lose
 * suggestions, it invents a few. Since the runtime changed it also buys much less than it used
 * to.
 *
 * ## It does not cut the **ends**, and that is the lesson from the dropped Model A node
 *
 * A whole neuron is hundreds of open ends and each is a ~19 MB cutout, so something has to
 * narrow them. It is not this node. Model A's node (`findMerges.ts`, dropped) had a `Score cutoff` inside an
 * expensive node, and the cost was that every nudge re-ran the whole thing and a discarded
 * answer looked like a verdict the model had given. Narrowing here is a `Filter Table` on `e_tip`
 * above this node, where the cut is a thing somebody did. It used to price the wait and warn
 * before a long run; it no longer does (user, 2026-11-26), since the ends stream in as they
 * finish and the estimate was calibrated on one laptop. The timing report after a run stays.
 *
 * **Narrowing the ends also narrows the own-tip rule, and that is not a bug to fix here.** The
 * rule drops a candidate whose contact is nearer some *other* tip of the neuron, and the only
 * tips it can measure against are the rows it was given. Filter to twenty ends and a candidate
 * that belonged to one of the other four hundred is now kept, and published as one of the twenty's
 * first. Ends this node drops itself — a box outside the volume — stay competitors for exactly
 * this reason; rows a `Filter Table` removed are not here to keep. So a filtered run is a
 * slightly more generous answer than SEAM's, never a different ranking of the same list, and a
 * reader comparing against a published set should search the whole neuron.
 *
 * ## Read-only
 *
 * Boxes out of a public bucket, roots and chunk counts out of the chunkedgraph, and nothing
 * written anywhere. The merge is the proofreader's own, with their own token — SEAM's invariant
 * 7 — made by `seam:proofreadMerges`'s Submit, which this module does not import (`importGraph.test.ts`).
 */

import { distinctStrings, groupBy } from '../../core/collections'
import type { EvalContext } from '../../core/node'
import { sayTiming } from './runClock'
import { packNode } from '../../core/registry'
import { T } from '../../core/types'
import { errorMessage } from '../../core/errors'
import { LruMap } from '../../core/lruMap'
import type { TableValue } from '../../core/values'
import { isTableValue } from '../../core/values'
import { agree, plural } from '../../style/format'
import {
  CAVE_DATASET_INPUT,
  caveDatastackIssues,
  caveDatastackParam,
  caveTargetOfValue,
} from '../../nodes/lib/caveParams'
import {
  chosenAssessor,
  chosenRanker,
  chunkCacheIssue,
  chunkCacheParam,
  assessTopOf,
  assessTopParam,
  chunkBytesOf,
  momentsOf,
  outsideVolume,
  rankerParam,
  runIdentity,
  searchAtParam,
  searchedAtParam,
} from './searchShared'

import { readyAssessorPatches } from '../../pyodide/assessorPatches'
import type { TreeRanker } from './treeRanker'

import { CURRENT_ASSESSOR, MERGE_ASSESSOR_MODELS, NO_ASSESSOR } from './models'
import { DOWNLOAD_PARAM } from './openWindowModel'
import { afterShare } from './progress'
import type { RunIdentity } from './endMemory'
import type { RecalledEnd, Remembered } from './endMemory'
import { heldFor, neuronKeys, pastLifetime, pieceKeys } from './endMemory'
import { PUBLISH_INTERVAL_MS } from '../../data/geometryCache'
import { throwIfAborted, yieldToBrowser } from '../../core/slice'
import type { Piece } from './pieces'
import { runBook } from './runBook'
import type { Assembled } from './runBook'
import type { ExtendPlan } from './pieces'
import {
  aliasOf,
  autoTakenAt,
  EXTENDED_PORT,
  extendPlanOf,
  growAuto,
  junctionOf,
  pathKey,
  piecesOf,
} from './pieces'
import { openTreeRanker, readRankerManifest } from './rankerConfig'
import type { RankerConfig } from './rankerConfig'
import { reportOnRun } from './scoreEnds'
import { assessorOpener, endSearcher, readAssessorManifest } from './endSearch'
import type { OpenAssessor } from './endSearch'
import type { PublishedEnd, TipRow } from './searchTips'
import {
  candidateFields,
  candidatesTable,
  runSource,
  searchCell,
  tipsByNeuron,
  tipsFromTable,
  tipsSchema,
  tipsWithFirsts,
} from './searchTips'
import { schemaOf } from './suggestionTables'
import { boxFits, openSearchVolume } from './searchVolume'
import { openEndsNode } from './openEnds'
import { forgetRoots } from './rootedBox'
import type { SearchVolume } from './searchVolume'
import type { CaveRequestOptions } from '../../data/cave/client'

/** How much of the progress bar the ranker gets before the search starts. It is 1.3 MB. */
const MODEL_SHARE = 0.02

/**
 * And the assessor's share, where one is picked. It is 133 MB.
 *
 * Bigger than the ranker's by a lot more than the ratio of the two downloads, and deliberately:
 * the forest is text off a lab host and this is 133 MB that has to be fetched and verified,
 * which on a cold cache is the longest single wait in the run — roughly ten seconds on a
 * 100 Mbit link, against 4 s for the end that follows it. **Opening** it is not the wait:
 * 330–440 ms, shorter than one end. Once the weights are in the browser's cache the bar crosses
 * this in a blink, which is the right way round — a reader watching a stalled bar wants to know
 * it is the download.
 */
const ASSESSOR_SHARE = 0.1

export const suggestMergesNode = packNode({
  type: 'seam:findMergeCandidates',
  formerTypes: ['seam:suggestMerges'],
  label: 'Find Merge Candidates',
  category: 'analysis',
  description:
    'Searches around each open end for the piece of segmentation most likely to be its continuation, and ranks them with SEAM’s forest.',
  guide:
    'Takes a table of open ends and, around each, finds and ranks the pieces of segmentation ' +
    'that could continue the neuron. Usually wired from Find Open Ends into Proofread Merges, ' +
    'which fills while the search runs. Pick an Assessor for calibrated probabilities, and wire ' +
    'the review card’s `Extended` output back into `Review` to search accepted pieces too.',
  cost: 'expensive',
  /*
   * The node's own memory of finished ends (`endMemory.ts`). Clear Cache forgets the ends of
   * this run before any is measured (`ctx.refresh`), and the card's age is that of the oldest
   * end behind the answer — the contract every `dataCache` node keeps.
   */
  dataCache: true,
  /*
   * For extending a neuron piece by piece (`pieces.ts`, `docs/seam-extend-plan.md`): an accepted
   * piece's open ends come from running the chain above `Tips` again for that piece alone.
   */
  rerunsInputs: true,

  inputs: [
    { id: 'tips', label: 'Tips', type: T.table() },
    CAVE_DATASET_INPUT,
    /*
     * **A reference, drawn backwards**: Proofread Merges sits below this node and says which
     * accepted pieces to extend. It is read from that card's params alone
     * (`NodeDefinition.asReference`), so this node waits for nothing below it, and re-runs when
     * that list moves and at no other click on the card.
     */
    {
      id: 'review',
      label: 'Review',
      type: T.table(),
      required: false,
      reference: true,
      producedBy: { type: 'seam:proofreadMerges', port: EXTENDED_PORT },
    },
  ],
  outputs: [
    { id: 'tips', label: 'Tips', type: T.table() },
    { id: 'candidates', label: 'Candidates', type: T.table() },
  ],
  params: [
    rankerParam(),
    {
      id: 'assessor',
      kind: 'enum',
      label: 'Assessor',
      /*
       * The current model, not None (user, 2026-11-26): the assessor is what gives a queue its
       * cutoff and its probabilities. A card saved without the param predates assessors, so it
       * stays on None and its answers stay what they were.
       */
      default: CURRENT_ASSESSOR,
      absentMeans: NO_ASSESSOR,
      options: [
        { value: NO_ASSESSOR, label: 'None — rank by geometry' },
        ...MERGE_ASSESSOR_MODELS.map((model) => ({
          value: model.id,
          label: model.label,
          ...(model.retired === undefined ? {} : { retired: model.retired }),
        })),
      ],
      help: 'The network that judges whether each candidate continues the neuron. With “None — rank by geometry” you get the forest’s ranking only, with no probabilities and no cutoff. With an assessor, each candidate gets `p_cand` and `conf`, and each tip gets `q`, `r` and `shown`. It adds about 15–25 ms of GPU time per candidate.',
    },
    {
      id: DOWNLOAD_PARAM,
      kind: 'boolean',
      label: 'Allow model download',
      default: false,
      visibleIf: (params) => params.assessor !== NO_ASSESSOR,
      help: 'The assessor is a 133 MB download, kept in this browser after the first time. Tick this to allow it.',
    },
    assessTopParam((params) => params.assessor !== NO_ASSESSOR),
    chunkCacheParam(),
    caveDatastackParam(
      'The datastack to search, as `datastack:materialization`. Only the datastack is used: when each neuron is searched is set by `Searched at`, not by the materialization.',
    ),
    searchAtParam(),
    searchedAtParam(),
  ],

  /*
   * The full published shape, before anything runs — invariant 2's reason. A column picker on a
   * downstream Filter Table is the first thing a reader reaches for, and it cannot wait for a
   * neuron's worth of boxes. The tips half keeps the incoming table's own columns beside the
   * published ones, because a tip carries whatever Find Open Ends gave it.
   */
  inferOutputs: (ctx) => {
    // Read from the param, not from a run: `Assessor` decides eleven columns, and a picker on a
    // Filter Table below has to be offered them before anything has been measured. It is one
    // string comparison — invariant 2's bar is "never throws, never fetches", not "is trivial".
    const assessed = String(ctx.params.assessor) !== NO_ASSESSOR
    return {
      tips: T.table(tipsSchema(ctx.schema('tips'), assessed)),
      candidates: T.table(schemaOf(candidateFields(assessed))),
    }
  },

  validate: (ctx) => {
    const issues: string[] = []
    for (const chosen of [chosenRanker(ctx.params), chosenAssessor(ctx.params)]) {
      if (chosen.issue) issues.push(chosen.issue)
    }
    issues.push(...caveDatastackIssues(ctx.inputs.dataset, ctx.params))
    const cache = chunkCacheIssue(ctx.params)
    if (cache) issues.push(cache)
    return issues
  },

  evaluate: async (ctx) => {
    const table = ctx.input('tips')
    if (!isTableValue(table)) throw new Error('Tips input is missing')
    const target = caveTargetOfValue(ctx.input('dataset'), ctx.params)
    if (!target) {
      throw new Error(
        'No datastack. Wire a Dataset, or type one as `datastack:materialization` in `Datastack`.',
      )
    }

    /*
     * **The assessor is chosen before the table is read, and the table before a byte is
     * fetched.** Choosing costs nothing — `chosenAssessor` is a lookup in a list — and it
     * decides which columns the run needs, so `tipsFromTable` can refuse by name for the whole
     * run rather than the node remembering a second check afterwards.
     *
     * The order matters because the thing a reader is most likely to have done is wire this to
     * the wrong node, and paying three round trips and 133 MB before saying "wire this to Find
     * Open Ends" is the one wait that buys nothing.
     */
    const { model: assessorModel, issue } = chosenAssessor(ctx.params)
    if (issue) throw new Error(issue)
    const assessing = assessorModel !== undefined

    const parsed = tipsFromTable(table, assessing)
    if (parsed.dropped > 0) {
      ctx.warn(
        `${plural(parsed.dropped, 'row')} of \`Tips\` could not be searched (no position, no ` +
          '`end_uid`, or a neuron that is not a chunkedgraph id) and ' +
          `${agree(parsed.dropped, 'is', 'are')} passed through unsearched.`,
      )
    }
    const top = assessing ? assessTopOf(ctx.params) : 0

    /*
     * Through `tipsWithFirsts` rather than handing back `table`, so the empty answer is the shape
     * `inferOutputs` promised: one schema function, one value writer, and no path that publishes
     * a table a column picker below has not been offered. Nothing attempted, so every row of the
     * incoming table is a row this run will not search — which the warnings say in prose.
     */
    const nothing = () => ({
      tips: tipsWithFirsts(table, [], [], assessing, new Set<number>()),
      candidates: candidatesTable([], [], assessing),
    })
    if (parsed.rows.length === 0) return nothing()
    const { model, issue: rankerIssue } = chosenRanker(ctx.params)
    if (!model) throw new Error(rankerIssue)
    const options = { deployment: target.deployment, signal: ctx.signal }

    /*
     * **Both manifests, read once and first** — two files of a few kilobytes. First, because a
     * manifest this build cannot read is the cheapest refusal there is. Once, because the version
     * read is the version everything is named by: the memory of finished ends is keyed on it
     * (`identityOf` below), `source` says it on every searched tip, and both models are opened
     * from this same read rather than a second one that could find a republished file.
     */
    ctx.progress(0, 'reading the models')
    const rankerManifest = await readRankerManifest(model, ctx.signal)
    const assessorManifest =
      assessorModel && (await readAssessorManifest(assessorModel, ctx.signal))

    /*
     * **When each neuron is read** — its own moment, not the Dataset's materialization
     * (`momentsOf`, `docs/seam-live-plan.md`). Asked before anything is opened, since the moment
     * is in every end's key. A neuron the chunkedgraph never made is passed through unsearched,
     * as a row with no position is.
     */
    // The pieces extended by hand, first: each is read at its neuron's moment, which must be one
    // it is still itself at. What Auto-extend takes is not known before their ends are.
    const extendPlan = extendPlanOf(ctx.input('review'))
    const allPieces = piecesOf(
      extendPlan.pairs,
      distinctStrings(parsed.rows.map((tip) => tip.neuronId)),
    )
    const moments = await momentsOf(
      ctx,
      target,
      parsed.rows.map((tip) => tip.neuronId),
      options,
      'Tips',
      new Map(
        [...groupBy(allPieces, (piece) => piece.seed)].map(([seed, of]) => [
          seed,
          of.map((piece) => piece.id),
        ]),
      ),
    )
    const rows = parsed.rows.filter((tip) => moments.has(tip.neuronId))
    if (rows.length === 0) return nothing()
    /*
     * **What this run is, for the memory of finished ends** — everything an end's answer depends
     * on that every end of a neuron shares (`endMemory.ts`), the moment included, so one per
     * neuron. Built before anything is opened, because it also decides whether the assessor is
     * opened up front: an end already answered needs none.
     */
    const identityOf = (neuron: string): RunIdentity =>
      runIdentity(
        rankerManifest.loaded,
        assessorManifest?.loaded,
        top,
        target,
        moments.get(neuron)!,
      )
    const neurons = neuronsOf(rows, identityOf)
    const keys = neurons.flatMap((neuron) => neuron.keys)
    const held = heldFor(ctx, keys)
    /*
     * **And the pieces, as far as they can be seen from here** (`foreseePieces`): the ones whose
     * tips an earlier run found have ends that are remembered or not, and the rest have a chain
     * to run before anything about them is known. Before anything is opened, for the two things
     * decided here — and because a Clear Cache has to reach every piece now, while its flag is
     * still in hand, not as the loop comes to each.
     */
    // As placed among the neurons searched, as before: a neuron with no moment places none.
    const pieces = piecesOf(
      extendPlan.pairs,
      neurons.map((one) => one.neuron),
    )
    const foreseen = foreseePieces(ctx, identityOf, neurons, pieces, assessing)
    /*
     * Whether anything is left to measure, which decides whether the assessor is opened up front.
     * A count of **tips**, where the run searches only those whose box fits the volume; a tip
     * outside it is never remembered, so it is counted and never searched — which errs towards
     * opening an assessor a run of remembered ends did not need.
     *
     * **No wait is priced or announced** (user, 2026-11-26): the ends stream into the review card
     * as they finish, and a figure calibrated on one laptop and one network misled more readers
     * than it helped. The timing report at the end of a run says what this machine actually spent.
     */
    const toMeasure = keys.length - held.size + foreseen.unremembered

    /*
     * **One moment per neuron.** Every box of a neuron is turned into roots at the same moment,
     * so the supervoxels two neighbouring ends share are asked about once — which is what
     * `SearchVolume.roots` then makes free — and the reader is moved to each neuron's moment
     * where it forgets the last one's roots (`forgetRoots`), before its first box. So the moment
     * it is opened at only has to be one CAVE can resolve; any neuron's will do. The moment is
     * in the document (`Searched at`), which also makes the answer the same on a re-run.
     */
    const openedAt = moments.get(rows[0]!.neuronId)!

    /*
     * **Opened in turn, not together, and the order is the whole of the reason.**
     *
     * This comment used to claim the forest and the volume were fetched concurrently. They never
     * were, and they should not be: every refusal worth having happens before the next step's
     * first request. The ranker first, because a manifest this build cannot read or a config
     * missing a number costs one small file. Then the assessor, where this run can already see
     * an end to score (below). The volume last. (The neurons' moments came before all three —
     * three small chunkedgraph requests — because the moment is in every key the memory is
     * asked with.)
     *
     * It costs a second or so of serialisation on a warm cache. Overlapping them would buy that
     * back and give up the property above, which is the wrong trade on a node whose next step
     * is a 19 MB read per end.
     */
    const plan = rankerManifest.config
    const ranker = await openTreeRanker(model, rankerManifest, {
      signal: ctx.signal,
      progress: (fraction, note) => ctx.progress(fraction * MODEL_SHARE, note),
    })

    /*
     * **The assessor is opened before the volume**, and the order is the cheap-refusal rule
     * again: a browser with no usable GPU, a config this build cannot read, a 133 MB download
     * nobody ticked — all three are answered by `openSeamModel` before it fetches a byte, and
     * all three would otherwise come after three CAVE round trips.
     *
     * **But only where this run can see something to measure.** The session is a GPU worker and,
     * the first time, a 133 MB download behind a tick box; a run answered from memory needs none
     * of it, and would otherwise fail on "no usable GPU" with every answer already in hand. So it
     * is opened here where a neuron's own end is unremembered, and otherwise on the first end
     * that needs it — which, with pieces to extend, cannot be known until each piece's tips are.
     *
     * **The session is open from the first call**, so everything that can throw is inside the
     * `finally` below. A session left open holds a worker and a GPU device.
     */
    let upFront = true
    const assessor =
      assessorModel &&
      assessorOpener({
        model: assessorModel,
        ...(assessorManifest ? { manifest: assessorManifest } : {}),
        download: ctx.params.download === true,
        downloadShare: ASSESSOR_SHARE,
        signal: ctx.signal,
        // Opened later, the bar is already past where a download would put it: the caller
        // says what is happening and leaves the bar where it is.
        progress: (fraction, note, says) => {
          if (upFront) ctx.progress(MODEL_SHARE + fraction, note)
          else says?.(note)
        },
      })
    const openAssessor = assessor?.open
    try {
      // A piece nothing is known of yet has ends to score too, as far as anyone can tell.
      if (openAssessor && toMeasure + foreseen.unknown > 0) {
        /*
         * The cutter's worker boots under the model's download rather than before the first
         * end's patches. Not awaited: a failure here is met again, and said, at the first cut.
         *
         * **Never aborted**: an abort tears down the whole lane, and the lane is the tab's — one
         * run's declined model would take another run's held box with it. So it is asked only
         * where the download is allowed, which is where a model is meant to open; a model that
         * then fails leaves a booted worker the memory readout can stop.
         */
        if (ctx.params.download === true) void readyAssessorPatches().catch(() => {})
        await openAssessor()
      }
      upFront = false
      const head = MODEL_SHARE + (assessor?.isOpen() ? ASSESSOR_SHARE : 0)
      ctx.progress(head, 'opening the segmentation')
      return await searchAndScore(ctx, {
        table,
        rows,
        neurons,
        held,
        identityOf,
        pieces,
        extendPlan,
        foreseen: foreseen.held,
        head,
        ranker,
        plan,
        assessor: openAssessor,
        source: runSource(rankerManifest.loaded, assessorManifest?.loaded),
        top,
        volume: await openSearchVolume(target.datastack, plan.xyNm, openedAt, options, {
          // Megabytes at the param, bytes inside: a reader thinks in the first and a budget is
          // spent in the second.
          chunkBytes: chunkBytesOf(ctx.params),
        }),
        options,
      })
    } finally {
      // Without the signal and swallowing its own failure, `useAssessorBox`' reasoning: the
      // commonest way to get here is a Cancel, and a close that refuses leaves the worker and
      // its GPU device held for the rest of the session.
      await assessor?.close()
    }
  },
})

/** Everything one run was opened with, so the loop below takes one argument rather than ten. */
interface RunPlan {
  /** The incoming tips; the run adds each extended piece's beneath them as it reaches it. */
  readonly table: TableValue
  readonly rows: readonly TipRow[]
  /** The run's neurons, each with its key in the memory of finished ends. */
  readonly neurons: readonly RunNeuron[]
  /** The finished ends the memory held when the run started (`heldEnds`). */
  readonly held: ReadonlyMap<string, Remembered>
  /**
   * What every end of a neuron shares, for the keys of its pieces' ends — made as each is
   * reached. Its `moment` is also what the reader moves to for that neuron (`forgetRoots`).
   */
  readonly identityOf: (neuron: string) => RunIdentity
  /** The accepted pieces to extend, in the order the run takes them (`piecesOf`). */
  readonly pieces: readonly Piece[]
  /** What Review asked for, Auto-extend's presses and refusals among it. */
  readonly extendPlan: ExtendPlan
  /** What the memory held of each piece whose tips were known when the run started. */
  readonly foreseen: ReadonlyMap<string, ReadonlyMap<string, Remembered>>
  /** How much of the progress bar the models took before the first end. */
  readonly head: number
  readonly ranker: TreeRanker
  /** The pipeline the forest was fitted with — the box, the pool, the cut, the own-tip radius. */
  readonly plan: RankerConfig
  /**
   * The assessor's session, **opened by the call** if it is not already — or `undefined` where
   * none is picked, which is also what decides the tables' columns.
   */
  readonly assessor: OpenAssessor | undefined
  readonly top: number
  readonly volume: SearchVolume
  readonly options: CaveRequestOptions
  /** What this run's numbers come from, for the tips it searches (`runSource`). */
  readonly source: string
}

/**
 * The run: every neuron's ends searched, scored where an assessor was opened, published as they
 * land.
 *
 * Lifted out of `evaluate` when the assessor arrived, because the session has to be closed
 * however this ends and a `try/finally` wrapped around two hundred lines hides which of them is
 * the one that must not throw. What is here is the loop; what is above it is what the loop needs.
 */
async function searchAndScore(ctx: EvalContext, run: RunPlan) {
  const { rows, neurons, held, identityOf, pieces, head, ranker, plan, top, volume, options } =
    run
  const assessing = run.assessor !== undefined
  const { foreseen, extendPlan } = run

  /*
   * The end searcher (`endSearch.ts`): the search's steps, timed on the run's clock, the assessor
   * opened on the first end that is to be scored, and one root's missing ends searched and scored.
   * Shared with `seam:findParents`. Said on the bar while a late assessor downloads.
   */
  const searcher = endSearcher({
    volume,
    plan,
    ranker,
    top,
    options,
    signal: ctx.signal,
    assessor: run.assessor,
    says: (note) => ctx.progress(afterShare(head, shown), note),
  })
  const { clock, halfWidthNm } = searcher

  /*
   * **Which ends can be searched, not which tips exist.** A box that clamps to nothing throws,
   * and one such end would abort a run of several hundred after the expensive ones had been
   * paid for — so it is answered here, once, and counted.
   *
   * The distinction matters below: an end that cannot be searched is still a **tip**, and the
   * own-tip rule measures a candidate against every one of its neuron's tips. Dropping it from
   * that set would keep a candidate that is nearer the unsearchable end and publish it as
   * another end's first — which is a plausible suggestion in the wrong place.
   */
  /*
   * The rows this run will attempt, by their index in the published table. It is what the
   * `searched` column reads — every row outside it is one the run has warned about, or the end
   * a piece joins by — and `seam:proofreadMerges` counts the rows still waiting from the difference. A
   * neuron's own are known here; a piece's are its record's, added when its tips are found
   * (`runBook.ts`). Together they are the progress bar's whole.
   */
  const seedAttempting = new Set(
    rows.filter((tip) => boxFits(volume, tip, halfWidthNm)).map((tip) => tip.row),
  )
  if (seedAttempting.size < rows.length) {
    const outside = rows.length - seedAttempting.size
    ctx.warn(outsideVolume(outside))
  }
  /**
   * What the run has found so far, a record per root, from which the tables are put together in
   * the order a plain run takes everything — whatever order the work is done in (`runBook.ts`).
   */
  const book = runBook({
    table: run.table,
    rows,
    neurons: neurons.map((one) => ({ id: one.neuron, at: one.at })),
    attempting: seedAttempting,
    order: pieces,
  })
  /** The bar only ever moves forward, though its whole grows as pieces' tips are added. */
  let shown = 0
  /*
   * The tables, and the bar from the very same reading: a bar that moved ahead of what is
   * listed, or stayed behind it, describes another moment.
   */
  /** The ends behind the last tables built, for the report at the end. */
  let listed: readonly PublishedEnd[] = []
  const publish = () => {
    const now = book.assemble()
    listed = now.ends
    shown = Math.max(shown, now.attempting.size > 0 ? now.ends.length / now.attempting.size : 0)
    return published(now, assessing, run.source)
  }
  // The last thing published *is* the answer, so the final return does not build it again.
  let answer = publish()
  /** Each root's tips as the run searched them: what the own-tip rule measures a piece against. */
  const tipsOf = new Map<string, readonly TipRow[]>()
  /** Ends this run measured itself, and the patches it put through the network for them. */
  let measured = 0
  let patches = 0
  /** Set where something changed without the tables being built again — see `showSoon`. */
  let behind = false
  /**
   * Set while the run takes what the memory answers, before anything else (the order of work,
   * below): nothing is measured (`searchRoot`, `settle`) and so nothing is published
   * (`showSoon`); the owed tables are built once, when it ends.
   */
  let fromMemory = false
  let builtAt = performance.now()
  /** When the browser was last let in by this loop's own yields (`showSoon`, `letIn`). */
  let letInAt = performance.now()
  /** What the bar says of what was last added — shown whenever the tables are. */
  let note = ''
  /*
   * **Published as they land, because a reader starts before the run does.** `ReviewBody`
   * draws its queue from `inputValues`, so every end that arrives here reaches the review card
   * with nothing downstream re-running (`core/node.ts`, `publish`). An end is yielded only
   * once the own-tip rule has run over it, so a row a reader is looking at never changes.
   *
   * **A measured end is published with no throttle, and that is a measurement rather than an
   * oversight.** `publish`'s rule is to throttle because each call repaints every card; an end
   * costs ~560 ms warm and a 19 MB box before that, so the gap between two publishes is already
   * far above the `PUBLISH_INTERVAL_MS` a geometry channel needs. A throttle there would only
   * ever delay the last end of a neuron. **An end answered from memory is the other case** — it
   * costs nothing, so several hundred can arrive in one tick — and is throttled, below.
   */
  const build = () => {
    /*
     * Charged directly rather than through a wrapper: it is the one expensive thing the run
     * does that is not behind an injected step, and it grows with the run — every publish
     * rebuilds both tables from every end so far.
     */
    const at = performance.now()
    answer = publish()
    builtAt = performance.now()
    clock.spend('rebuilding the published tables', builtAt - at)
    behind = false
    // With the tables, never apart from them (`publish` moves the bar): one that stayed on
    // "scoring" through a stretch answered from memory describes another moment.
    ctx.progress(afterShare(head, shown), note)
    ctx.publish(answer)
  }
  /**
   * Show what changed **without anything having been measured**: at most a few times a second,
   * and then let the browser in.
   *
   * Every publish rebuilds both tables from every end so far — 20–40 ms at a neuron's 505 ends
   * — which hides behind the seconds a measured end takes and behind nothing when several
   * hundred ends, or two hundred pieces, are answered from memory in one tick. And nothing in
   * such a stretch awaits anything real, so without the yield it is one task: no repaint of what
   * was just published, and no Cancel.
   *
   * **By hand, where the rule is `sliced`** (`core/slice.ts`): that loop's body is synchronous
   * and its count known, and this is an async stream whose next item may take a tick or eleven
   * seconds. What is shared with it is the part that matters — the browser is let in on a
   * clock, and Cancel is read each time round.
   *
   * While the run takes what the memory answers (`fromMemory`) nothing is shown, `now` or not;
   * the browser is still let in on the clock.
   */
  const showSoon = async (now = false) => {
    throwIfAborted(ctx.signal)
    if (fromMemory) {
      behind = true
      await letIn()
      return
    }
    if (!now && performance.now() - builtAt < PUBLISH_INTERVAL_MS) {
      behind = true
      return
    }
    build()
    await yieldToBrowser()
    letInAt = performance.now()
  }

  /**
   * Take one root's ends as they come — remembered or measured — into the run's answer.
   *
   * One body for a neuron's ends and an accepted piece's, because what happens to a finished end
   * is the same for both; what differs is what was searched, which is the stream's.
   */
  const take = async (
    stream: AsyncIterable<RecalledEnd>,
    says: string,
    put: (end: PublishedEnd) => void,
  ) => {
    for await (const got of stream) {
      put(got.end)
      // The oldest wins, so the card says how long ago the stalest end behind it was measured.
      ctx.reportFetched(got.at)
      if (!got.fresh) {
        note = `${says}: already searched`
        // An owed publish is made before an end that has to be measured, not after its seconds.
        await showSoon(got.thenWaits)
        continue
      }
      note = `${assessing ? 'scoring' : 'searching'} ${says}`
      measured += 1
      /*
       * `''` in `filled` is a candidate that really was scored — the vocabulary the run's own
       * tally counts in. Counted for measured ends only, since the rate it becomes is this
       * run's: a remembered end's patches were another run's work.
       */
      for (const why of got.end.scores?.filled ?? []) if (why === '') patches += 1
      /*
       * **Published only once the end is wholly finished**, assessor and all, which is what
       * keeps the streaming honest now that there is a second stage: a reader must never see
       * a row ranked by geometry that the assessor is about to reorder underneath them. The
       * cost is that an assessed end takes about two seconds longer to appear, which is the
       * right trade — a draft that moves is worse than a wait.
       */
      build()
    }
  }

  /** One root whose open ends are to be searched: a neuron, or a piece it is being extended by. */
  interface Root {
    /** The neuron it is, or is part of — the boxes of two of these do not overlap. */
    readonly seed: string
    /** The neuron's id, or the piece's: its name in the run's book, and what the bar calls it. */
    readonly id: string
    /** Its own tips; an end is numbered by its tip's place here. */
    readonly mine: readonly TipRow[]
    /** Every tip the own-tip rule measures against, `mine` first. */
    readonly competing: readonly TipRow[]
    /** Each of `mine`'s key in the memory of finished ends, and what the memory answers of them. */
    readonly keys: readonly string[]
    readonly held: ReadonlyMap<string, Remembered>
    /** A piece's path, read as the seed's in every box; `undefined` for a neuron's own ends. */
    readonly alias: ReadonlyMap<bigint, bigint> | undefined
    /** Stops this root's search alone — a piece's, so that one failing does not end the run. */
    readonly signal: AbortSignal
  }
  let lastSeed: string | undefined
  /**
   * Search one root's ends: the ones the run attempts, remembered or measured, in their order.
   *
   * The same for a neuron and for a piece. A neuron is the plain case — it competes with its own
   * tips only, and nothing is read as it but itself.
   *
   * Only what is still wanted: a root can be searched more than once, and an end it already has
   * is not asked for again. While the run takes what the memory answers (`fromMemory`), just the
   * ends the memory holds — so nothing is measured, and `take` never builds the tables.
   */
  const searchRoot = async (root: Root) => {
    // A tip outside the volume, or the end a piece joins by, is a competitor and never an end —
    // and an end the book already has is not asked for again.
    const toSearch = searcher.ends(
      root.mine,
      book.wanted(root.id).filter((i) => !fromMemory || root.held.has(root.keys[i]!)),
      root.alias,
      root.signal,
    )
    if (toSearch.length === 0) return
    // One neuron's ends overlap, and so do its pieces'; two neurons' do not, and may be read at
    // different moments. See `forgetRoots`, which moves the reader to this neuron's.
    if (lastSeed !== root.seed) forgetRoots(volume, identityOf(root.seed).moment)
    lastSeed = root.seed
    // `thenWaits` looks ahead within a root; this is the same look across the boundary.
    if (behind && !root.held.has(root.keys[toSearch[0]!.tip]!)) build()
    await take(searcher.recall(toSearch, root, root.signal), root.id, (end) =>
      book.put(root.id, end),
    )
  }

  let said = ''
  /**
   * Let the browser in, on a clock, where a stretch of work awaits nothing real — so a repaint
   * and a Cancel are not held up by it. `showSoon`'s yield, without anything to show.
   */
  const letIn = async () => {
    if (performance.now() - letInAt < PUBLISH_INTERVAL_MS) return
    await yieldToBrowser()
    letInAt = performance.now()
    throwIfAborted(ctx.signal)
  }
  /**
   * Pieces whose chain could not be run, said once. Not tried again in this run: the memo would
   * answer with the same failure in other words, and one failure would read as two.
   */
  const gaveUp = new Set<string>()
  /** Whether a neuron has an end to try that the memory does not answer. */
  const seedWaits = (neuron: string, keys: readonly string[]) =>
    book.wanted(neuron).some((tip) => !held.has(keys[tip]!))
  /**
   * Take one piece the reader asked to have extended: find its open ends, tell the joining one
   * from the rest, search what is still to be searched.
   *
   * **It can be called more than once for a piece, and the second time does only what
   * changed.** The piece's record (`runBook.ts`) holds its tips and the ends found so far; this
   * works out the joining end again from what its parent's ends say *now*, and searches the
   * ends the record does not have. That is what lets a piece go ahead of the ends its neuron
   * still has left — joined by what there is so far — and be put right once they are all in.
   *
   * **A piece that cannot be extended is said and passed over**, never the end of the run: its
   * mesh may not load, its chain may not be one that can be run again, and the ends already on
   * the table are worth having either way (`docs/limits.md`). It is said as a warning on this
   * card and nowhere else: a table of what became of each piece was built and taken out again
   * (user, 2026-11-16) — few pieces are expected to fail, and it was a third wire into the
   * review card. A Cancel is the one thing that does stop here.
   *
   * `ahead` is a piece offered a turn before its neuron's remaining ends. It takes it only
   * where an end already found lists it; otherwise its turn comes with the rest. While the run
   * takes what the memory answers (`fromMemory`), a piece whose tips no earlier run kept is
   * left for later too: finding them means running its chain.
   */
  const settle = async (piece: Piece, ahead = false) => {
    throwIfAborted(ctx.signal)
    // A piece with nothing to do awaits nothing real, and there can be hundreds in a row.
    await letIn()
    // Where it joins what it was accepted on, and so which of its ends is not an open one.
    const contact = book.contactOf(piece)
    if ((ahead && !contact) || gaveUp.has(piece.id)) return
    let record = book.piece(piece.id)
    const first = record === undefined
    let ran = false
    if (!record) {
      try {
        const got = await pieceTips(
          ctx,
          piece,
          (says) => {
            // The inner chain reports on every state change, mostly the same words.
            if (says === said) return
            said = says
            ctx.progress(afterShare(head, shown), says)
          },
          fromMemory,
        )
        // Taking what the memory answers, and its tips are not kept: its chain runs later.
        if (!got) return
        ran = got.ran
        // Numbered within the piece: where its rows sit in the table is the book's to say.
        const mine = ownTips(got.tips, piece, assessing)
        /*
         * Rows, and none of them this piece's tip: the chain answered about another id, or with
         * rows that have no position. Said, because the state it leaves — nothing to search —
         * is the one a piece with no open ends has, and a reader would take the piece for
         * finished.
         */
        if (got.tips.length > 0 && mine.length === 0) {
          ctx.warn(
            `${piece.id}: the chain above \`Tips\` found no open end of this piece to search ` +
              `(${plural(got.tips.length, 'row')} came back).`,
          )
        }
        record = book.addPiece(
          piece,
          got.tips,
          mine,
          mine.map((tip) => boxFits(volume, tip, halfWidthNm)),
        )
        tipsOf.set(piece.id, mine)
      } catch (error) {
        throwIfAborted(ctx.signal)
        gaveUp.add(piece.id)
        ctx.warn(`${piece.id} could not be extended. ${errorMessage(error)}`)
        return
      }
    }
    const { mine } = record
    /*
     * No `contact` — the piece is not among its parent's candidates — leaves no end to call the
     * join, so every end of it is searched. Not said (user, 2026-11-26): it read as a fault, and
     * the one extra end searched shows in the review card anyway.
     */
    // Which end is the join, by what the parent's ends say now. An end found earlier at a tip
    // that turns out to be the join is dropped by the book; one that is no longer it is wanted.
    const moved = book.join(piece.id, junctionOf(mine, contact, plan.ownUm))
    // Its search failed earlier in this run: joined where it belongs, said once, tried no more.
    // (Asked again: a record is a reading, and the join has just been said.)
    if (book.piece(piece.id)?.failed) {
      behind ||= moved
      return
    }
    const wanted = book.wanted(piece.id)
    // Taken before, and nothing about it has changed.
    if (!first && !moved && wanted.length === 0) return

    const { competing, keys } = pieceKeys(identityOf(piece.seed), piece, mine, tipsOf)
    /*
     * What the memory held of this piece when the run started, where its tips were known then —
     * the reading the assessor was decided on (`foreseePieces`). A piece
     * whose chain has only just run is read now: nothing could have been foreseen of it. Taken
     * again, it is asked of the ends now wanted alone — an old joining tip, never measured in
     * this run — so Clear Cache and the card's lifetime reach those too, and nothing this run
     * has just measured is forgotten.
     */
    const heldHere = first
      ? ((ran ? undefined : foreseen.get(piece.id)) ?? heldFor(ctx, keys))
      : heldFor(
          ctx,
          wanted.map((tip) => keys[tip]!),
        )

    note = `${piece.id}: ${plural(wanted.length, 'open end')} to search`
    /*
     * Shown before any of it is searched, so a reader sees the piece's tips, waiting — at once
     * where that is news (its chain just ran, its join moved, or an end is about to take
     * seconds), and on the clock where the whole piece is remembered, which on a neuron with two
     * hundred pieces already extended is every piece but the one just asked for.
     */
    const waits = wanted.some((tip) => !heldHere.has(keys[tip]!))
    await showSoon(ran || waits || (moved && !first))
    if (wanted.length === 0) return

    // Its own, so that a failure stops what this piece still has in flight and nothing else.
    const own = new AbortController()
    try {
      await searchRoot({
        seed: piece.seed,
        id: piece.id,
        mine,
        competing,
        keys,
        held: heldHere,
        alias: aliasOf(piece),
        signal: AbortSignal.any([ctx.signal, own.signal]),
      })
    } catch (error) {
      throwIfAborted(ctx.signal)
      // Not this piece's failure but the run's: nothing after it could be scored either.
      const unscorable = searcher.unscorable()
      if (unscorable !== undefined) throw unscorable
      /*
       * The same promise as for its tips: this piece is said and passed over, and the rest go
       * on. What it had read ahead is stopped, and the ends it never reached are taken off what
       * the run attempts (`fail`) — left there they would read "not yet" on a finished run, and
       * the review card would go on counting them as waiting.
       */
      own.abort()
      book.fail(piece.id)
      ctx.warn(`${piece.id} could not be searched. ${errorMessage(error)}`)
    }
    behind = true
  }

  /*
   * **First, everything the memory answers, published once** (user, 2026-11-18): every neuron's
   * remembered ends, then every piece whose tips an earlier run kept, with the ends of it the
   * memory holds (`fromMemory`). Extend moves this node's key, so each press starts the run from
   * an empty book, and a reader is left the answer they had only until the first publish — which
   * now holds every row the memory could answer, so a press adds rows and takes none away
   * (`docs/seam-extend-plan.md` has what it did before). It costs nothing: none of it reads the
   * network, and the book's order is not the work's.
   *
   * **Then, where the run still has ends to measure, a neuron's pieces before those** (user,
   * 2026-11-16). A reader extends a piece while the search is still running; the press restarts
   * this run, and left in the plain order the piece would wait behind every end the run has
   * left, a minute or more for a search of seconds. So, a neuron at a time: every piece that can
   * be joined by what its ends so far found, breadth first, so a piece of such a piece goes too;
   * then the rest of the neuron's ends. **Asked of the run, not of the neuron**: a reader extends
   * a piece of the first neuron, which is finished, while the second is still being searched,
   * and that piece must not wait for the second neuron's ends either.
   *
   * **What goes early is a draft, and is put right afterwards.** Taken early, a piece is joined
   * by the ends its parent has *so far*; an end not yet measured may list it at a smaller gap,
   * and then another of its ends is the one it joins by. So once every neuron's ends are in,
   * every piece is taken again, in order (`settle`): for nearly all of them nothing has changed
   * and nothing is done. The tables a run ends on do not depend on when Extend was pressed —
   * they are put together from the records in the plain order every time (`runBook.ts`).
   */
  const runWaits = neurons.some((one) => seedWaits(one.neuron, one.keys))
  const seeds = neurons.map((one) => one.neuron)
  const roots: Root[] = []
  for (const { neuron, mine, keys } of neurons) {
    tipsOf.set(neuron, mine)
    roots.push({
      seed: neuron,
      id: neuron,
      mine,
      competing: mine,
      keys,
      held,
      alias: undefined,
      signal: ctx.signal,
    })
  }

  /**
   * The candidates Auto-extend takes at a piece's ends — `autoTakenAt` over the ends the book has,
   * as the card applies it to the published rows (`autoFirsts`), so both grow one tree.
   */
  const firstsOf = (piece: Piece) =>
    book.endsOf(piece.id).flatMap(({ end, order, scores }) => {
      const at = order[0]
      if (at === undefined) return []
      // A candidate's cells as the tables publish them (`searchCell`), by its row in the list.
      const cellsOf = (row: number) => {
        const organelle = searchCell(end.columns, 'organelle', row)
        const l2Chunks = searchCell(end.columns, 'n_l2', row)
        return {
          id: String(end.candRoot[row]),
          organelle: typeof organelle === 'boolean' ? organelle : null,
          l2Chunks: typeof l2Chunks === 'number' ? l2Chunks : null,
        }
      }
      const first = { ...cellsOf(at), shown: scores?.tip.shown, q: scores?.tip.q }
      // `scores.columns` are in the list's order, which is what `order` indexes.
      const conf = scores?.columns['conf']
      const lower = () =>
        Array.from(order.subarray(1), (row) => ({ ...cellsOf(row), conf: conf?.[row] }))
      // The reader's rule, as the card applies it (`autoFirsts`): one tree on both sides.
      return autoTakenAt(first, lower, scores?.tip.conf_cutoff, extendPlan)
    })
  /** The pieces the run takes, in the plain order — the book's too. */
  let order = pieces
  /**
   * Take the pieces — one neuron's, or every one — and, where an Auto-extend was pressed, the
   * pieces it takes from their ends, round after round until it takes no more
   * (`docs/seam-auto-extend-plan.md`). Without one, a single pass in `piecesOf`'s order.
   *
   * **The tree is grown afresh from the book every round** (`growAuto`), never added to: taken
   * early, a piece's ends are a draft, and what Auto-extend took from them may not stand once
   * they are all in. So the last call, made once every end is, grows the tree a plain run grows.
   */
  const grow = async (ahead: boolean, seed?: string) => {
    const settleAll = async () => {
      for (const piece of order) {
        if (seed === undefined || piece.seed === seed) await settle(piece, ahead)
      }
    }
    if (extendPlan.roots.size === 0) return settleAll()
    for (let round = 0; round < MAX_GROW_ROUNDS; round++) {
      const next = growAuto(extendPlan, seeds, firstsOf).searched
      const same =
        next.length === order.length &&
        next.every((piece, at) => pathKey(piece) === pathKey(order[at]!))
      if (same && round > 0) return
      if (!same) {
        book.reorder(next)
        order = next
      }
      await settleAll()
    }
    ctx.warn(
      `Auto-extend stopped after ${MAX_GROW_ROUNDS} rounds without settling. ` +
        'The pieces taken so far are listed.',
    )
  }

  fromMemory = true
  for (const root of roots) {
    await searchRoot(root)
    await grow(true, root.seed)
  }
  fromMemory = false
  // Shown before anything that takes seconds — a piece's chain, an end to measure. The bar's
  // words are the pass's, not those the last piece taken in it left behind.
  if (behind) {
    note = 'already searched'
    await showSoon(true)
  }
  for (const root of roots) {
    if (runWaits) await grow(true, root.seed)
    try {
      await searchRoot(root)
    } catch (error) {
      throwIfAborted(ctx.signal)
      /*
       * A neuron's own end is the run's, unlike a piece's (above): its list would be missing from
       * what the run publishes. But the failure is most often a passing one — a 5xx or a `429`
       * from the chunkedgraph partway through — and the ends finished so far are kept
       * (`endMemory`), so a second run costs only what is left. The sentence says so.
       */
      throw new Error(
        `${errorMessage(error)} Run again: the ends finished so far are remembered, so only ` +
          'the rest are measured.',
        { cause: error },
      )
    }
  }

  // Every neuron's ends are in now. Where a piece joins is asked of the book again, which knows
  // whether its parent's ends have moved since. A neuron's pieces together, in `piecesOf`'s
  // order within it: each change of neuron moves the reader to another moment and starts its
  // supervoxel memo afresh (`forgetRoots`). The tables are the book's order whatever this is.
  await grow(false)

  const piecesOutside = book.piecesOutside()
  if (piecesOutside > 0) {
    ctx.warn(outsideVolume(piecesOutside, 'of extended pieces'))
  }

  // The answer has to hold the last ends recalled, shown yet or not.
  if (behind) build()

  reportOnRun(ctx, listed)
  // The rate is the one number in the report that compares against another machine — and both
  // halves of it are this run's own work, so a run answered from memory says nothing about time.
  const timing = clock.report({ ends: measured, patches, reads: volume.chunks })
  sayTiming(ctx, 'Find Merge Candidates', timing)
  return answer
}

/**
 * An accepted piece's tips, by the chain that made them and the piece — for the session.
 *
 * The chain above `Tips` is a mesh fetched, cleaned and scanned: a second and a half for a small
 * fragment, twenty for a piece of five hundred level-2 chunks (phase 0). The node's key moves on
 * every Extend, so every piece already extended would otherwise be run through it again each
 * time. Keyed on `ctx.inputKey('tips')`, which is the provenance of that chain: change a setting
 * in it and these are asked for afresh, as the neuron's own tips are.
 */
/** A piece's tips as the chain answered, and when — epoch ms. */
interface KeptTips {
  readonly tips: TableValue
  readonly at: number
}

type Kept =
  | KeptTips
  /** The chain failed for this piece, and when — so it is not run again on every Extend. */
  | { readonly failed: string; readonly at: number }

const pieceTipsMemo = new LruMap<string, Kept>(512)

/**
 * How many rounds Auto-extend may take before it is stopped. Each round is a layer or less, and
 * `AUTO_DEPTH` layers is ten; a nested press adds its own. Far above any tree that settles, so
 * reaching it means one that does not — said, never silent.
 */
const MAX_GROW_ROUNDS = 100

/**
 * How long a piece whose chain failed is left alone.
 *
 * Every Extend moves the node's key and runs it again, and a piece that failed was found out by
 * running its chain — up to twenty seconds for a mesh that will not load. Unremembered, each
 * failing piece is paid for again on every press, on a run the memory otherwise answers in a
 * fraction of a second. Remembered for good, a moment's network trouble would be the piece's
 * answer for the session. Five minutes is neither; Clear Cache tries at once.
 */
const FAILED_FOR_MS = 5 * 60 * 1000

/** The node `rerunInput` puts where the neuron came in: the piece's id, and nothing wired. */
const PIECE_SOURCE = 'neuron.inputIds'

/**
 * What a piece's chain runs with that the neuron's did not: **the nucleus lookup only for a piece
 * that could hold a nucleus**, by its mesh surface — under the smallest nucleus measured, with a
 * margin (`docs/seam-extend-plan.md`, "Phase 0 — results").
 */
const PIECE_SETTINGS = { [openEndsNode.type]: { nucleusMinAreaUm2: 75 } } as const

/**
 * Where a piece's tips are kept — or `undefined` where the chain above `Tips` has no key, and
 * then nothing is kept at all: a key without the chain in it would hand one chain's tips to
 * another's.
 */
function pieceTipsKey(ctx: EvalContext, piece: Piece): string | undefined {
  const chain = ctx.inputKey('tips')
  return chain === undefined ? undefined : `${chain}|${piece.id}`
}

/**
 * What is kept of a piece that this run may answer from: nothing where a Clear Cache asked for
 * none, nothing older than a lifetime chosen on the card, and a failure only while it is recent.
 *
 * The `dataCache` contract, kept for this memory as for the ends': the node offers Clear Cache
 * and a lifetime, and both mean the tips as well as what was searched from them.
 */
function keptOf(ctx: EvalContext, piece: Piece): Kept | undefined {
  const key = pieceTipsKey(ctx, piece)
  const kept = key === undefined ? undefined : pieceTipsMemo.get(key)
  if (!kept || key === undefined) return undefined
  const age = Date.now() - kept.at
  const stale =
    ctx.refresh || ('failed' in kept ? age >= FAILED_FOR_MS : pastLifetime(ctx, kept.at))
  if (stale) pieceTipsMemo.delete(key)
  return stale ? undefined : kept
}

/**
 * One accepted piece's open ends: the chain above `Tips`, run again for the piece alone.
 *
 * Throws where the chain cannot be run again or a node in it fails; the caller says so and goes
 * on to the next piece.
 */
async function pieceTips(
  ctx: EvalContext,
  piece: Piece,
  report: (says: string) => void,
  /**
   * Answer from the memo or not at all: `undefined` where the chain would have to run, or a
   * failure is kept. One reading of the memo decides, so a lifetime crossed between asking and
   * running cannot start seconds of chain in a stretch that publishes nothing (`fromMemory`).
   */
  keptOnly: boolean,
): Promise<{ tips: TableValue; ran: boolean } | undefined> {
  const key = pieceTipsKey(ctx, piece)
  let kept = keptOf(ctx, piece)
  if (keptOnly && (!kept || 'failed' in kept)) return undefined
  if (kept && 'failed' in kept) {
    throw new Error(`${kept.failed} Not tried again for a few minutes; Clear Cache tries now.`)
  }
  const ran = !kept
  if (!kept) {
    if (!ctx.rerunInput) {
      throw new Error('This run cannot run the chain above `Tips` again for another neuron.')
    }
    report(`${piece.id}: finding its open ends`)
    try {
      const { value } = await ctx.rerunInput(
        'tips',
        { type: PIECE_SOURCE, params: { ids: piece.id }, output: 'neurons' },
        { report: (says) => report(`${piece.id}: ${says}`), settings: PIECE_SETTINGS },
      )
      if (!isTableValue(value)) {
        throw new Error('The chain above `Tips` did not answer with a table of open ends.')
      }
      kept = { tips: value, at: Date.now() }
    } catch (error) {
      // A Cancel is not the piece's failure, and must not be remembered as one.
      throwIfAborted(ctx.signal)
      if (key !== undefined)
        pieceTipsMemo.set(key, { failed: errorMessage(error), at: Date.now() })
      throw error
    }
    if (key !== undefined) pieceTipsMemo.set(key, kept)
  }
  // The age of the tips counts towards the card's, as each end's does.
  ctx.reportFetched(kept.at)
  /*
   * **What the chain warned about is not passed on** (user, 2026-11-26). Said on this card it
   * read as Find Merge Candidates' own trouble, under a piece id the reader had not asked about — the
   * nucleus-table caveat on a small piece, mostly. A chain that fails throws, and that is said.
   */
  return { tips: kept.tips, ran }
}

/**
 * A piece's own tips out of its chain's table: on its root, numbered as that table's rows —
 * where they sit in the published table is the run book's to say — and in the neuron the piece
 * is being extended into.
 */
function ownTips(tips: TableValue, piece: Piece, assessing: boolean): TipRow[] {
  return tipsFromTable(tips, assessing)
    .rows.filter((tip) => tip.neuronId === piece.id)
    .map((tip) => ({ ...tip, seed: piece.seed }))
}

/**
 * What can be said of the pieces before the run reaches any of them — and, on a Clear Cache,
 * everything about them forgotten here.
 *
 * A piece whose tips an earlier run found has ends whose keys can be worked out now. What the
 * memory holds of them is **taken here, once**, and handed to the loop (`held`): the assessor is
 * opened, or not, on the very reading the run then answers from —
 * `heldEnds`' reason, which a second look as the loop reached each piece would undo. A piece
 * nothing is kept of has a chain to run first.
 *
 * **Clear Cache is taken to every piece here**, tips and ends both. Its flag is spent when the
 * run starts, so forgotten as the loop reached each piece, a run cancelled at the third would
 * leave the fourth to the fiftieth answering from before it on the next run — `forgetStale`'s
 * own header, one level out.
 */
function foreseePieces(
  ctx: EvalContext,
  identityOf: (neuron: string) => RunIdentity,
  neurons: readonly RunNeuron[],
  pieces: readonly Piece[],
  assessing: boolean,
): { unremembered: number; unknown: number; held: Map<string, Map<string, Remembered>> } {
  const tipsOf = new Map<string, readonly TipRow[]>(
    neurons.map((one) => [one.neuron, one.mine]),
  )
  const held = new Map<string, Map<string, Remembered>>()
  let unremembered = 0
  let unknown = 0
  for (const piece of pieces) {
    const key = pieceTipsKey(ctx, piece)
    // Read past `keptOf`: a Clear Cache has to find the ends of tips it is about to forget.
    const any = key === undefined ? undefined : pieceTipsMemo.get(key)
    const kept = keptOf(ctx, piece)
    let mine: TipRow[] | undefined
    if (any && 'tips' in any) {
      try {
        mine = ownTips(any.tips, piece, assessing)
      } catch {
        // A table this run cannot read (an `e_tip` it now needs): the loop will say so.
      }
    }
    if (!mine) {
      unknown += 1
      continue
    }
    tipsOf.set(piece.id, mine)
    const { keys } = pieceKeys(identityOf(piece.seed), piece, mine, tipsOf)
    // Forgets what a Clear Cache or a lifetime rules out, then takes what is left.
    const snapshot = heldFor(ctx, keys)
    if (!kept) {
      // The tips themselves are to be found again, so nothing about its ends is known yet.
      unknown += 1
      continue
    }
    held.set(piece.id, snapshot)
    /*
     * Less one: the end a piece joins by is never searched, so it is never remembered, and
     * counted it would have every piece already extended look as though it had an end to
     * measure — an assessor opened for a run that has none. Which
     * end that is cannot be told here (the own-tip radius is the ranker's, not yet opened), so
     * it is taken off the count; a piece with no such end and exactly one to measure has its
     * assessor opened on that end instead.
     */
    unremembered += Math.max(0, keys.length - snapshot.size - 1)
  }
  return { unremembered, unknown, held }
}

/** One neuron of a run: its tips, where they sit in the table, and its part of an end's key. */
interface RunNeuron {
  readonly neuron: string
  /** Each tip's index in the run's `rows`. */
  readonly at: readonly number[]
  readonly mine: readonly TipRow[]
  /** Each tip's key in the memory of finished ends, beside `mine`. Made once and carried. */
  readonly keys: readonly string[]
}

/**
 * The run's neurons, each with its key in the memory of finished ends.
 *
 * **One derivation, read three times** — by what a Clear Cache forgets, by what the run takes
 * from the memory before anything is opened, and by the loop. Derived apart, nothing would hold the key the
 * memory was asked with equal to the key the run then asks for.
 */
function neuronsOf(
  rows: readonly TipRow[],
  identityOf: (neuron: string) => RunIdentity,
): RunNeuron[] {
  return [...tipsByNeuron(rows)].map(([neuron, at]) => {
    const mine = at.map((i) => rows[i]!)
    return { neuron, at, mine, keys: neuronKeys(identityOf(neuron), neuron, mine).keys }
  })
}

/**
 * The two tables, from the ends finished so far.
 *
 * One builder for the partial answer and the final one, because `publish`'s whole promise is
 * that what a reader sees mid-run is what they will have at the end — two code paths would be
 * two shapes, and the review card reads them by column name and would say nothing about the
 * difference.
 */
function published(now: Assembled, assessed: boolean, source: string) {
  const { table, ends, tips, attempting, lineage } = now
  return {
    tips: tipsWithFirsts(table, ends, tips, assessed, attempting, lineage, source),
    candidates: candidatesTable(ends, tips, assessed),
  }
}
