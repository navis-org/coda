/**
 * What Find Merge Candidates and Find Parent Neurons share about a search run that is not the
 * search itself (`endSearch.ts`): which models, which params, when each neuron is read, and
 * what names a run in the memory of finished ends. Moved out of `suggestMerges.ts` so the second
 * node calls the first's rather than keeping a copy that could drift (`docs/seam-deorphan-plan.md`).
 */

import type { EvalContext, ParamDef, ParamValues } from '../../core/node'
import { errorMessage } from '../../core/errors'
import { distinctStrings } from '../../core/collections'
import { namedFew } from '../../core/prose'
import { formatBytes } from '../../core/limits'
import { throwIfAborted } from '../../core/slice'
import { agree, plural } from '../../style/format'
import type { LoadedManifest } from '../../ml/manifest'
import type { CaveTarget } from '../../nodes/lib/caveParams'
import type { CaveRequestOptions } from '../../data/cave/client'
import { grapheneFor, instantOf, rootLives } from '../../data/cave/rootIds'
import { DEFAULT_CHUNK_BUDGET } from '../../data/precomputed/chunkCache'
import type { RunIdentity } from './endMemory'
import type { AffinityModel } from './models'
import {
  MERGE_RANKER_MODELS,
  NO_ASSESSOR,
  mergeAssessorModel,
  mergeRankerModel,
} from './models'
import {
  noLongerCurrent,
  momentsFrom,
  notRoots,
  readSearchedAt,
  writeSearchedAt,
} from './rootMoment'
import { modelVersion } from './searchTips'
import { unlistedMaterialization } from './searchVolume'

/**
 * How far behind this browser's clock a new neuron's moment is taken. A browser clock ahead of
 * the chunkedgraph's would otherwise name a moment a current root has not reached, and the run
 * would be capped at the server's now while the record said otherwise. A clock kept by NTP is
 * well within a second of a server's; five is a margin, not a measurement.
 */
const FILL_BEHIND_MS = 5_000

/**
 * The `Chunk cache` param's default, in the megabytes a reader sets it in.
 *
 * Derived from `DEFAULT_CHUNK_BUDGET` rather than typed out beside it: the measurement and the
 * reasoning behind the number live in `chunkCache.ts`, and a second literal here is how a
 * default comes to disagree with the documentation of itself.
 */
export const DEFAULT_CHUNK_MB = DEFAULT_CHUNK_BUDGET / (1024 * 1024)

/**
 * Where `Chunk cache` stops being an ordinary number and starts being a decision about a
 * machine, in the megabytes the param is set in.
 *
 * Twice the default, and the threshold is a round number rather than a measured one on purpose:
 * what it guards is how much memory *this* computer has free, which nothing here can read. The
 * measurement that does exist says the other side — a neuron's whole working set was 2.8 GB, and
 * a cache that holds it reads a tenth of what no cache does — so the warning is written to be
 * acted on in either direction.
 */
export const BIG_CHUNK_CACHE_MB = 1024

/**
 * Which assessor a run is to use, from the param — the **one** derivation of it.
 *
 * `undefined` for none, and a sentence for an id this build does not carry; a saved graph keeps
 * a param it no longer has a row for (`core/persistence`), so falling back to the first row
 * would score with a different checkpoint under a different set of fits and say nothing. The
 * three readers — `inferOutputs`, `validate` and `evaluate` — ask this rather than each
 * re-deriving it, which is also where the arm B row will arrive.
 *
 * It reads `params.assessor` **plainly**, with no `?? NO_ASSESSOR`: `withDefaults` has already
 * put the declared default in, and invariant 4 names that exact spelling as the one that drifts
 * from the declaration it is copying.
 */
export function chosenAssessor(params: ParamValues): { model?: AffinityModel; issue?: string } {
  const id = String(params.assessor)
  if (id === NO_ASSESSOR) return {}
  const model = mergeAssessorModel(id)
  return model ? { model } : { issue: unknownModel('an assessor', id, 'Assessor') }
}

/**
 * The same question about the forest, and it has the same readers.
 *
 * It was written out twice before this — once in `validate`, once in `evaluate` — and the two
 * sentences had already drifted: only one of them said which control to fix. That is exactly
 * the drift `chosenAssessor` above exists to prevent, so the node's other model param gets it
 * too rather than the helper being applied to one of the two.
 */
export function chosenRanker(params: ParamValues): { model?: AffinityModel; issue?: string } {
  const id = String(params.model)
  const model = mergeRankerModel(id)
  return model ? { model } : { issue: unknownModel('a ranker', id, 'Ranker') }
}

/**
 * One sentence for "a saved graph names a model this build no longer carries".
 *
 * An ordinary thing rather than an error — a graph keeps the param it was saved with
 * (`core/persistence`) — and the only useful answer names **which** model and **which** control.
 * The alternative a node could take is to fall back to the first row of its list and rank, or
 * score, with a different pipeline under the same heading.
 */
export function unknownModel(what: string, id: string, param: string): string {
  return `This build does not have ${what} called \`${id}\`. Pick one in \`${param}\`.`
}

/** The chunk cache's guard rail, said in `validate`; `undefined` below it. */
export function chunkCacheIssue(params: ParamValues): string | undefined {
  /*
   * **A guard rail warns; it does not refuse** (`docs/limits.md`), and it says its number in
   * the units of the thing it protects. A chunk cache is held outside the JavaScript heap,
   * where neither `CRASH_FLOOR_BYTES` nor the browser itself refuses it, so the first sign of
   * a budget past what the machine has is the tab going down and taking several hundred ends
   * of work with it. Which number is too large is a fact about a machine this node cannot
   * read, so the sentence says what it costs rather than naming a ceiling.
   */
  if (Number(params.chunkCacheMb) <= BIG_CHUNK_CACHE_MB) return undefined
  return (
    `\`Chunk cache\` is ${formatBytes(Number(params.chunkCacheMb) * 1024 * 1024)}, ` +
    'held for the whole run and outside the memory the browser will refuse. It is worth ' +
    'it on a machine with the room to spare — a cache the size of a neuron’s working ' +
    'set makes the search read about a tenth of what it otherwise would — but a tab that ' +
    'runs out of memory loses the run rather than slowing it.'
  )
}

/** `Ranker`: the forest that ranks each end's candidates. */
export function rankerParam(): ParamDef {
  return {
    id: 'model',
    kind: 'enum',
    label: 'Ranker',
    default: MERGE_RANKER_MODELS[0]!.id,
    options: MERGE_RANKER_MODELS.map((model) => ({ value: model.id, label: model.label })),
    help: 'The forest that ranks each end’s candidates. It comes with the box size, pool radius and cutoff it was fitted with, so changing the ranker changes those too.',
  }
}

/** `Assess top`, shown where `visibleIf` says. */
export function assessTopParam(visibleIf?: (params: ParamValues) => boolean): ParamDef {
  return {
    id: 'assessTop',
    kind: 'number',
    label: 'Assess top',
    default: 0,
    min: 0,
    step: 5,
    absentMeans: 0,
    ...(visibleIf ? { visibleIf } : {}),
    help: 'How many of each end’s top-ranked candidates to assess. 0 assesses all of them, as SEAM does. A cap rarely saves much time and it changes some answers: on SEAM’s 2,708 tips, a cap of 25 changes the verdict on 5 and a cap of 10 on 21. To make a run shorter, filter the ends above this node instead.',
  }
}

/** `Chunk cache (MB)`. */
export function chunkCacheParam(): ParamDef {
  return {
    id: 'chunkCacheMb',
    kind: 'int',
    label: 'Chunk cache (MB)',
    default: DEFAULT_CHUNK_MB,
    min: 0,
    step: 128,
    advanced: true,
    absentMeans: DEFAULT_CHUNK_MB,
    /*
     * **Presentational, and that is not a slip.** Invariant 4's rule is that a param is
     * presentational only where it cannot change what `evaluate` returns, and this one cannot:
     * the same chunks are read either way, and a cache decides whether they arrive over the
     * wire or out of a map. Keyed, every change to it would invalidate a run that would come
     * back byte-for-byte identical, which on a node of this cost is the expensive kind of
     * wrong.
     */
    presentational: true,
    help: 'Memory for segmentation this run has already fetched. Neighbouring ends share most of their chunks, so a bigger cache means less downloading: on one neuron, an end read 72 MB with no cache, 13 MB at the default and 7 MB at 1.5 GB. Running out of memory ends the run, so leave room to spare. 0 turns the cache off. It never changes the results.',
  }
}

/** `Searched at`: the run record of each neuron's moment that `momentsOf` keeps. */
export function searchedAtParam(): ParamDef {
  return {
    id: 'at',
    kind: 'string',
    label: 'Searched at',
    placeholder: 'kept by the node as it runs',
    default: '',
    absentMeans: '',
    /*
     * **A record the run keeps, not a setting** (`ParamBase.runRecord`): the moment each
     * neuron was first searched at, as `root=moment` entries (`readSearchedAt`). The search
     * reads the live segmentation and the review card below saves verdicts naming what it
     * found; searched again at a new "now" after a reload, those could name nothing. A neuron
     * is only known once the run is under way, so the run writes the record (`ctx.record`),
     * and it is out of the key so that writing it re-runs nothing — the same key means the
     * same neurons, and an entry is what the run that wrote it used. Internal, so the card does
     * not offer it for editing; unrecorded, so undo does not take it back
     * (`docs/seam-live-plan.md`); advanced, so it is drawn in the inspector only — a list of
     * eighteen-digit roots and timestamps has no place on the card (user, 2026-11-26).
     */
    runRecord: true,
    advanced: true,
    presentational: true,
    unrecorded: true,
    internal: true,
    help: 'When each neuron was searched, as `root=moment` entries (UTC). The node fills this in: the first run searches a neuron at the present, and later runs use the same moment, so you get the same suggestions after a reload. The card’s ⟳ clears it, and the next run searches at the present.',
  }
}

/**
 * What names a run in the memory of finished ends, for one neuron (`RunIdentity`): the models'
 * versions, `Assess top`, where, and the neuron's moment. One spelling, so two nodes that search
 * the same end share its answer, and a field added here reaches both.
 */
export function runIdentity(
  ranker: LoadedManifest,
  assessor: LoadedManifest | undefined,
  top: number,
  target: CaveTarget,
  moment: number,
): RunIdentity {
  return {
    ranker: modelVersion(ranker),
    assessor: assessor ? modelVersion(assessor) : NO_ASSESSOR,
    top,
    deployment: target.deployment,
    datastack: target.datastack,
    moment,
  }
}

/**
 * The moment each neuron of the run is read at, by its root id — or no entry for a root the
 * chunkedgraph never made, which is said and not searched.
 *
 * **Each neuron's own moment, kept in `Searched at`** (`ParamBase.runRecord`): the moment the
 * first run that met it searched it at. A neuron with no entry is searched at the present —
 * `FILL_BEHIND_MS` behind this browser's clock — and its moment is written back at once, before
 * anything is measured, so a run cancelled half way and run again searches it at the same moment
 * and the memory of finished ends answers what was done. A run outside the store writes nothing
 * (`EvalContext.record`), and meets the neuron as new each time.
 *
 * **The moment moved into the root's life** (`momentWithin`): where the root was edited before
 * its moment, as it last stood; where the record names a moment before the root was made (only
 * by hand), from when it was made. Both are said, and so is a root edited *after* its moment:
 * the answer is the recorded one, but the neuron has moved on since.
 *
 * **The record is enough without the chunkedgraph.** An entry the node wrote is already inside
 * the root's life, and stays there: a root's life only grows until it is replaced, and an entry
 * is written at or before the moment it was asked. So where the chunkedgraph cannot be asked and
 * every neuron has an entry — a run the memory may answer whole, after a reload too — the run
 * goes on at the record's moments, and says so. A neuron with no entry has no moment to go on at.
 *
 * Without a chunkedgraph root ids never move, and the materialization's moment is as good as any.
 */
export async function momentsOf(
  ctx: EvalContext,
  target: CaveTarget,
  neuronIds: readonly string[],
  options: CaveRequestOptions,
  /** The input whose neurons these are, for the one remedy a warning names. */
  input: string,
): Promise<Map<string, number>> {
  // Plainly: `withDefaults` has put `absentMeans` in (invariant 4).
  const { moments: record, unread } = readSearchedAt(String(ctx.params.at))
  if (unread.length > 0) {
    ctx.warn(
      `Ignored ${namedFew(unread.map((entry) => `“${entry}”`))} in \`Searched at\`: not ` +
        `${agree(unread.length, 'a `root=moment` entry', '`root=moment` entries')}. ` +
        'The node rewrites the field without ' +
        `${agree(unread.length, 'it', 'them')}.`,
    )
  }
  // On the paths that write nothing else, so a set-aside entry is not said again every run.
  const healed = () => {
    if (unread.length > 0) ctx.record?.('at', writeSearchedAt(record))
  }
  const neurons = distinctStrings(neuronIds)
  const graphene = await grapheneFor(target.datastack, options)
  if (!graphene) {
    const frozen = await instantOf(target.datastack, { version: target.version }, options)
    if (frozen === undefined) {
      throw new Error(unlistedMaterialization(target.datastack, target.version))
    }
    healed()
    return new Map(neurons.map((neuron) => [neuron, frozen]))
  }

  const now = Date.now() - FILL_BEHIND_MS
  const wantedOf = (root: string) => record.get(root) ?? now
  let asked: Awaited<ReturnType<typeof rootLives>>
  try {
    asked = await rootLives(graphene, neurons, options)
  } catch (error) {
    throwIfAborted(ctx.signal)
    if (neurons.some((root) => !record.has(root))) throw error
    ctx.warn(
      `Could not check whether ${agree(neurons.length, 'this neuron was', 'these neurons were')} ` +
        `edited (${errorMessage(error)}), so the moments in \`Searched at\` were used.`,
    )
    healed()
    return new Map(neurons.map((root) => [root, record.get(root)!]))
  }
  const { lives, unknown } = asked
  if (unknown.length > 0) {
    ctx.warn(
      `${notRoots(unknown, target.datastack)}, so ${agree(unknown.length, 'its', 'their')} ` +
        'ends were not searched.',
    )
  }
  const { moments, edited, later } = momentsFrom(lives, wantedOf)
  /*
   * The moment each neuron is searched at, kept — written before anything is measured. Written
   * back where an entry is new, or names a moment outside its root's life (typed by hand: the
   * node writes only moments inside one), so the record always holds the moment used and the
   * run that cannot ask the chunkedgraph goes on at the same one. Or where one was set aside.
   */
  const fresh = [...moments].filter(([root, moment]) => record.get(root) !== moment)
  if (fresh.length > 0 || unread.length > 0) {
    ctx.record?.('at', writeSearchedAt(new Map([...record, ...fresh])))
  }

  /*
   * **One sentence, and Update Root IDs its only remedy** (user, 2026-11-18). Whether the root was
   * replaced before its moment or after it, the suggestions predate the neuron as it is now. The
   * ⟳ is not a remedy: a replaced root is read at its last moment at best, the same answer again.
   */
  if (edited.size > 0) {
    ctx.warn(
      `${noLongerCurrent(edited, {
        one: 'its suggestions are from before that edit',
        many: 'their suggestions are from before those edits',
      })} To search the neuron as it is now, run Update Root IDs above \`${input}\`.`,
    )
  }
  /*
   * Only a neuron the record held a moment for. A new one's moment is the present a few seconds
   * back (`FILL_BEHIND_MS`), and a root made in those seconds — the neuron just merged and its
   * new root brought in by Update Root IDs — is not one to tell about, and the ⟳ the warning
   * names would answer the same.
   */
  const madeLater = later.filter((root) => record.has(root))
  if (madeLater.length > 0) {
    ctx.warn(
      `${namedFew(madeLater)} ${agree(madeLater.length, 'was', 'were')} made after ` +
        `${agree(madeLater.length, 'its', 'their')} moment in \`Searched at\`, so ` +
        `${agree(madeLater.length, 'it was', 'each was')} searched as first made. ` +
        'The card’s ⟳ searches at the present.',
    )
  }
  return moments
}

/** The warning for open ends whose search box lies outside the segmentation volume. */
export function outsideVolume(count: number, whose?: string): string {
  return (
    `${plural(count, 'open end')}${whose ? ` ${whose}` : ''} ` +
    `${agree(count, 'lies', 'lie')} outside the segmentation volume and could not be searched.`
  )
}

/** `Assess top` as a count: 0 is every candidate. One reading, since it is in `runIdentity`. */
export function assessTopOf(params: ParamValues): number {
  // `absentMeans` fills an absent one; the `|| 0` is for a hand-edited value that is not a number.
  return Math.max(0, Math.floor(Number(params.assessTop))) || 0
}

/** `Chunk cache` in the bytes a budget is spent in; the param is in the megabytes a reader sets. */
export function chunkBytesOf(params: ParamValues): number {
  return Math.max(0, Number(params.chunkCacheMb)) * 1024 * 1024
}
