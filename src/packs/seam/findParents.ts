/**
 * Find Parent Neurons: from each orphan fragment, the best chains of pieces to the neuron it
 * belongs to (`docs/seam-deorphan-plan.md`, phase 2).
 *
 * For each orphan the chain walk (`chains.ts`) asks for one search at a time. A search is the
 * last piece of a partial chain: its open ends found (`PieceEnds`: Find Open Ends' own work, on
 * the piece's mesh after Clean Meshes' own passes), then searched and scored with the whole chain
 * read as one object (`searchPiece`: Find Merge Candidates' own searcher). What each end lists is
 * handed back to the walk, which says what to search next.
 *
 * ## Read once, called twice
 *
 * Nothing here finds an end, scores a candidate, keys a remembered end or opens a model itself:
 * those are the functions Find Open Ends and Find Merge Candidates run (`openEnds.ts`,
 * `endSearch.ts`, `searchShared.ts`, `endMemory.ts`), so a piece's ends and candidates are the
 * ones those nodes would give and an end searched by either is remembered for both. What is this
 * node's is the walk, the parent rule's nucleus lookup, and the tables.
 *
 * ## The order of work
 *
 * **Every orphan's best chain first, the alternatives after** (user, 2026-12-02): a walk is paused
 * once its best chain is taken (`ChainWalk.next(1)`) and `Chains` lists it; when every orphan has
 * started that turn, the paused walks are resumed, as they paused, for the chains a reader pages to. The
 * chains are the ones one unbroken walk gives; what changes is when the reader can begin. How
 * much sooner is not timed yet: an orphan with no chain to take spends its whole budget in the
 * first turn (`docs/seam-deorphan-plan.md`, "Speed").
 *
 * **Up to `WALKS_AT_ONCE` orphans at once**, each at its own moment (`Searched at`) on a view of
 * one search volume (`SearchVolume.at`: its own root lookups and plan, the chunk cache shared),
 * feeding the one per-step queue Find Merge Candidates keeps full; **a piece's ends four at once**,
 * as that node searches them. One walk alone left the queue starved: a best-first walk knows its
 * next piece only once the last is scored.
 *
 * **The nucleus table is read whole, once per moment** (`nucleusReader`): its answer for each
 * candidate is then local, where a query per piece was a third of the work. Where it was measured,
 * and what is left, is in `docs/seam-deorphan-plan.md`, "Speed".
 */

import { packNode } from '../../core/registry'
import type { EvalContext, ParamValues } from '../../core/node'
import { T } from '../../core/types'
import { LruMap } from '../../core/lruMap'
import { errorMessage } from '../../core/errors'
import { throwIfAborted, yieldToBrowser } from '../../core/slice'
import { boundsOf, isTableValue } from '../../core/values'
import { distinctStrings } from '../../core/collections'
import type { DatasetValue, MeshesValue, TableValue } from '../../core/values'
import { hashValue } from '../../core/hash'
import { stackTables } from '../../nodes/lib/tableOps'
import { plural } from '../../style/format'
import {
  CAVE_DATASET_INPUT,
  caveDatastackIssues,
  caveDatastackParam,
  caveTableParam,
  caveTargetOfValue,
} from '../../nodes/lib/caveParams'
import type { CaveTarget } from '../../nodes/lib/caveParams'
import { datasetRequest, requireDataset } from '../../nodes/lib/datasetParam'
import { neuronIdsFrom } from '../../nodes/lib/limitParams'
import { MESH_CLEAN_DEFAULTS } from '../../nodes/lib/cleanOps'
import type { MeshCleanParams } from '../../nodes/lib/cleanOps'
import { cleanMeshesPass } from '../../nodes/lib/meshCleanRun'
import { readyAssessorPatches } from '../../pyodide/assessorPatches'
import { fetchMeshesFor } from '../../data/source'
import type { DataSource } from '../../data/source'
import type { CaveRequestOptions } from '../../data/cave/client'
import type { GrapheneSource } from '../../data/cave/graphene'
import { l2ChunkCounts } from '../../data/cave/rootIds'
import { PUBLISH_INTERVAL_MS } from '../../data/geometryCache'
import { nearestNode } from '../../data/soma'
import type {
  ChainLimits,
  LinkCandidate,
  OrphanChains,
  ParentFacts,
  PartialChain,
} from './chains'
import { CHAIN_LIMITS, ChainWalk, isParent } from './chains'
import type { RunClock, TimingReport } from './runClock'
import { runClock, sayTiming } from './runClock'
import type { EndSearcher } from './endSearch'
import { assessorOpener, endSearcher, halfWidthNmOf, readAssessorManifest } from './endSearch'
import { heldFor, neuronKeys, pastLifetime, pieceKeys } from './endMemory'
import type { RunIdentity } from './endMemory'
import { CURRENT_ASSESSOR, MERGE_ASSESSOR_MODELS, OPEN_END_MODELS } from './models'
import { DOWNLOAD_PARAM } from './openWindowModel'
import type { OpenEndModel } from './openEnds'
import {
  meshOpenEnds,
  openOpenEndModel,
  nucleusReadFailure,
  readNuclei,
  tipRuleOf,
} from './openEnds'
import { nucleiHeldAt, nucleusTableAt } from '../../data/cave/nuclei'
import { caveServerFor } from '../../data/cave/datastack'
import type { LinkContact, OrphanState, Searching } from './parentTables'
import {
  CHAIN_FIELDS,
  LINK_FIELDS,
  chainsTable,
  linkCandidates,
  linksTable,
  listedChains,
} from './parentTables'
import { aliasOf, junctionOf, pathKey } from './pieces'
import { REJECTED_PORT, rejectedByOrphan } from './orphanReview'
import { afterShare } from './progress'
import { openTreeRanker, readRankerManifest } from './rankerConfig'
import type { RankerConfig } from './rankerConfig'
import type { PublishedEnd, TipRow } from './searchTips'
import { candidateFields, candidatesTable, runSource } from './searchTips'
import { schemaOf } from './suggestionTables'
import { boxFits, openSearchVolume } from './searchVolume'
import type { SearchVolume } from './searchVolume'
import {
  assessTopOf,
  assessTopParam,
  chosenAssessor,
  chosenRanker,
  chunkBytesOf,
  chunkCacheIssue,
  chunkCacheParam,
  momentsOf,
  outsideVolume,
  rankerParam,
  runIdentity,
  searchedAtParam,
} from './searchShared'
import type { TipRule } from './tips'
import { SEAM_TIP_RULE } from './tips'

const NEEDS_ASSESSOR = 'Find Parent Neurons needs an assessor: pick one in `Assessor`.'

/** How much of the bar the models take before the first search; the forest gets a fifth of it. */
const MODEL_SHARE = 0.05
const RANKER_SHARE = MODEL_SHARE / 5

/** One open end of a piece, as the recipe found it: a `TipRow` before it knows its root. */
type EndFound = Pick<TipRow, 'endUid' | 'nm' | 'eTip'> & {
  /** The one end at a tiny fragment's middle (`centreEnd`), not a skeleton tip. */
  readonly centre?: true
}

/**
 * Pieces' open ends, kept for the session: finding them is a mesh, two clean-ups and a model, and
 * the walk meets the same piece from every chain through it and on every run. Keyed by where the
 * mesh comes from, the piece, the recipe and the search box (`pieceEnds`), aged as every
 * `dataCache` node's memory is: Clear Cache and the card's lifetime.
 *
 * Twenty thousand entries: one is a handful of numbers, and a run of a few hundred orphans meets
 * thousands of pieces — a smaller cap would evict a run's first pieces before a re-run met them.
 */
const endsMemo = new LruMap<
  string,
  { readonly ends: readonly EndFound[]; readonly at: number }
>(20_000)

/**
 * The lists of orphans this session has searched, by datastack and list (`listAtOnce`), with what
 * the last run that finished answered for each orphan: the first run of a list lists every orphan
 * as waiting at once; a later one — a reject on the review card starts one — **starts each orphan
 * from its last answer** (`startOf`), so nothing on the card blanks out while the memory answers
 * them again; a rejected chain stays on the card's row throughout (`keepRejected`).
 */
const listedBefore = new LruMap<string, ReadonlyMap<string, OrphanState>>(20)

/**
 * Where a re-run starts an orphan: its last answer, as still to be redone (`more`, so the card
 * counts it as being searched, and the walk's progress is drawn over it) — or waiting, where the
 * last run gave it no chains to keep. The last answer's chains are sorted again by `rejected` as
 * it now stands, so a chain just rejected is published as one (no `rank`) from the first moment.
 */
export function startOf(
  orphan: string,
  before: ReadonlyMap<string, OrphanState> | undefined,
  rejected: ReadonlySet<string> = new Set(),
): OrphanState {
  const last = before?.get(orphan)
  if (!last || !('result' in last)) return { orphan, waiting: true }
  const all = listedChains(last.result).map(({ chain }) => chain)
  const chains = all.filter((chain) => !rejected.has(pathKey(chain)))
  const out = all.filter((chain) => rejected.has(pathKey(chain)))
  const result: OrphanChains<LinkContact> = {
    orphan,
    chains,
    searches: last.result.searches,
    ...(chains.length === 0 ? { reason: last.result.reason ?? 'rejected' } : {}),
    ...(out.length > 0 ? { rejected: out } : {}),
  }
  return { orphan, result, more: true }
}

/**
 * A paused walk's `result` with the rejected chains `last` listed that it has not found again yet,
 * so one reached only in the second turn stays on Review Orphans' row between the two
 * (`docs/seam-deorphan-plan.md`, 2026-12-05). A done walk keeps only what it found.
 */
export function keepRejected(
  result: OrphanChains<LinkContact>,
  last: OrphanState | undefined,
  rejected: ReadonlySet<string> | undefined,
): OrphanChains<LinkContact> {
  if (!rejected?.size || !last || !('result' in last)) return result
  // The walk's own chains never hold a rejected one: only `rejected` can have found it again.
  const found = new Set((result.rejected ?? []).map(pathKey))
  const kept = [...last.result.chains, ...(last.result.rejected ?? [])].filter((chain) => {
    const key = pathKey(chain)
    return rejected.has(key) && !found.has(key)
  })
  return kept.length === 0
    ? result
    : { ...result, rejected: [...(result.rejected ?? []), ...kept] }
}

/**
 * When Clear Cache was last pressed on this node for a datastack, epoch ms. Anything this node
 * kept from before it — a piece's ends, a searched end — is not read again, **whether or not the
 * run that cleared it reached it**: a Clear Cache run cancelled at the third orphan would
 * otherwise leave the rest answering from before it on the next run, which carries no refresh
 * flag (`forgetStale`'s own header). Find Merge Candidates forgets up front, knowing its pieces;
 * this walk does not know its pieces until it reaches them.
 */
const clearedAt = new Map<string, number>()

/** What a piece's ends depend on, read once from the params. */
interface Recipe {
  readonly model: string
  /** Clean Meshes' passes, in order: a decimation, then dropping internal membrane. */
  readonly passes: readonly MeshCleanParams[]
  readonly rule: TipRule
}

function recipeOf(params: ParamValues): Recipe {
  const decimate = Number(params.decimate)
  const passes: MeshCleanParams[] = []
  // As the Aedes workflow does it (`seam/workflows.ts`): decimate first, so dropping internals
  // after it has fewer faces to fire rays from.
  if (decimate < 1) passes.push({ ...MESH_CLEAN_DEFAULTS, ratio: decimate })
  if (params.dropInternals === true)
    passes.push({ ...MESH_CLEAN_DEFAULTS, dropInternals: true })
  return {
    model: String(params.endModel),
    passes,
    // No soma mask: a piece below the parent size has no soma to mask.
    rule: tipRuleOf({ pruneUm: Number(params.prune), healUm: Number(params.heal), somaUm: 0 }),
  }
}

/**
 * How many orphans walk at once, through the one queue (`walkOne`): measured on six Aedes
 * orphans with the pool measure on two Python workers (docs/seam-deorphan-plan.md, "Speed") —
 * two 46 s an orphan, three 40, four 40 for a peak 0.6 GB higher.
 */
const WALKS_AT_ONCE = 3

/**
 * How often, at most, `Chains` is published for progress alone (`saySearching`), counted from the
 * last publish of either kind: each publish
 * redraws the review card, and a second is as fine as a reader follows a count of ends.
 */
const PROGRESS_INTERVAL_MS = 1000

/**
 * How much of an orphan's share of the bar its first turn takes, to its best chain. A guess, and
 * only the bar reads it: on six timed orphans the best chain was *complete* after 30% of the wall
 * time, but the turn ends when it is *taken*, which is later and has not been timed.
 */
const FIRST_TURN_SHARE = 0.3

/** One orphan's walk between its two turns (`walkOne`): the walk, and what its searches found. */
interface Walking {
  readonly walk: ChainWalk<LinkContact>
  /** Each piece's tips as searched, for the own-tip rule of the pieces beyond it. */
  readonly tipsOf: Map<string, readonly TipRow[]>
  /** The orphan's searched ends, for its `Candidates` rows. */
  readonly searched: { end: PublishedEnd; tip: TipRow }[]
}

/** The walk's limits, from the params. */
export function limitsOf(params: ParamValues): ChainLimits {
  return {
    maxChains: Math.floor(Number(params.maxChains)),
    maxLinks: Math.floor(Number(params.maxLinks)),
    maxSearches: Math.floor(Number(params.maxSearches)),
    minScore: Number(params.minScore),
    stopScore: Number(params.stopScore),
    parentChunks: Number(params.parentChunks),
  }
}

export const findParentsNode = packNode({
  type: 'seam:findParents',
  label: 'Find Parent Neurons',
  category: 'analysis',
  description:
    'From each orphan fragment, searches piece by piece for the chain of merges that joins it to its neuron.',
  guide:
    'Takes a set of orphan fragments and, for each, finds its open ends, searches them for the ' +
    'piece that continues it, and repeats from the best pieces until a chain reaches a parent: a ' +
    'piece with a nucleus, or a large one. `Chains` lists the best chains per orphan, and ' +
    '`Links` each merge in them. Needs an assessor, whose `conf` scores every link.',
  cost: 'expensive',
  dataCache: true,

  inputs: [
    { id: 'neurons', label: 'Neurons', type: T.neurons() },
    CAVE_DATASET_INPUT,
    /*
     * **A reference, drawn backwards**: Review Orphans sits below this node and says which chains
     * the reader rejected. Read from that card's params alone (`asReference`), so this node waits
     * for nothing below it, and re-runs when a chain is rejected — the walk then passes over it
     * and goes on to the next best — and at no other click on the card.
     */
    {
      id: 'review',
      label: 'Review',
      type: T.table(),
      required: false,
      reference: true,
      producedBy: { type: 'seam:reviewOrphans', port: REJECTED_PORT },
    },
  ],
  outputs: [
    { id: 'chains', label: 'Chains', type: T.table() },
    { id: 'links', label: 'Links', type: T.table() },
    { id: 'candidates', label: 'Candidates', type: T.table() },
  ],
  params: [
    {
      id: 'parentChunks',
      kind: 'int',
      label: 'Parent from (chunks)',
      default: CHAIN_LIMITS.parentChunks,
      min: 1,
      step: 50,
      help: 'A piece of at least this many level-2 chunks is a parent, where it has no nucleus: the chain ends there. Set it above your largest orphan, or an orphan would count as a parent itself. A first guess; tune it on your data.',
    },
    {
      id: 'maxChains',
      kind: 'int',
      label: 'Chains per orphan',
      default: CHAIN_LIMITS.maxChains,
      min: 1,
      max: 10,
      help: 'How many chains to keep per orphan, each to a different parent, best first. The review card pages through them.',
    },
    {
      id: 'maxLinks',
      kind: 'int',
      label: 'Most links',
      default: CHAIN_LIMITS.maxLinks,
      min: 1,
      max: 20,
      help: 'The most merges a chain may have, the one into the parent included.',
    },
    {
      id: 'maxSearches',
      kind: 'int',
      label: 'Pieces searched per orphan',
      default: CHAIN_LIMITS.maxSearches,
      min: 1,
      step: 5,
      help: 'The most pieces whose ends are searched for one orphan, the orphan itself included. A piece takes a few seconds; a larger one longer.',
    },
    {
      id: 'minScore',
      kind: 'number',
      label: 'Least chain score',
      default: CHAIN_LIMITS.minScore,
      min: 0,
      max: 1,
      step: 0.001,
      help: 'A chain scores the product of its links’ `conf`. Chains below this are not kept or followed. On 62 proofread Aedes orphans no right chain scored below 0.08. Lower it to follow weaker chains, which takes longer.',
    },
    {
      // No `absentMeans`, though absent used to mean "never stop" (1): the node has not left its
      // branch, so the only graphs saved without it are ours, and they should get the faster walk.
      id: 'stopScore',
      kind: 'number',
      label: 'Stop at score',
      default: CHAIN_LIMITS.stopScore,
      min: 0,
      max: 1,
      step: 0.05,
      help: 'An orphan whose best chain scores at least this is not searched further. Its other chains are then the ones found on the way, not searched for. On 62 proofread Aedes orphans a best chain of 0.5 or more was right 22 times in 26, and none of those orphans had a right alternative. At 1 the alternatives are always searched for.',
    },
    caveTableParam({
      id: 'nucleusTable',
      label: 'Nucleus table',
      placeholder: 'nuclei_v1_aedes',
      help: 'A CAVE table of nuclei. A piece with a nucleus in it is a parent whatever its size. Empty, only size decides.',
    }),
    {
      id: 'nucleusMinChunks',
      kind: 'int',
      label: 'Nucleus lookup from (chunks)',
      default: 10,
      min: 0,
      advanced: true,
      help: 'Ask the nucleus table only about pieces of at least this many level-2 chunks. A smaller piece is unlikely to hold a nucleus. A first guess, not measured.',
    },
    {
      id: DOWNLOAD_PARAM,
      kind: 'boolean',
      label: 'Allow model download',
      default: false,
      help: 'The assessor (133 MB) and the open-end model (tens of MB) are downloaded once and kept in this browser. Tick this to allow it.',
    },
    { ...rankerParam(), advanced: true },
    {
      id: 'assessor',
      kind: 'enum',
      label: 'Assessor',
      default: CURRENT_ASSESSOR,
      options: MERGE_ASSESSOR_MODELS.map((model) => ({
        value: model.id,
        label: model.label,
        ...(model.retired === undefined ? {} : { retired: model.retired }),
      })),
      advanced: true,
      help: 'The network that scores each candidate’s `conf`, which every link of a chain is scored by. There is no “None”: a chain needs a score.',
    },
    { ...assessTopParam(), advanced: true },
    {
      id: 'endModel',
      kind: 'enum',
      label: 'Open-end model',
      default: OPEN_END_MODELS[0]!.id,
      options: OPEN_END_MODELS.map((model) => ({ value: model.id, label: model.label })),
      advanced: true,
      help: 'The model that scores each piece’s tips, as in Find Open Ends.',
    },
    {
      id: 'decimate',
      kind: 'number',
      label: 'Decimate to',
      // The Aedes workflow's (`seam/workflows.ts`), as the recipe's other defaults are.
      default: 0.2,
      min: 0.01,
      max: 1,
      step: 0.05,
      advanced: true,
      help: 'Each piece’s mesh is decimated to this share of its faces before its ends are found, so the clean-up after it is quicker. 1 keeps every face.',
    },
    {
      id: 'dropInternals',
      kind: 'boolean',
      label: 'Drop internal membrane',
      default: true,
      advanced: true,
      help: 'Remove the membrane folded inside each piece before its ends are found, as Clean Meshes does. It gives a cleaner skeleton, and so fewer false ends.',
    },
    {
      id: 'prune',
      kind: 'number',
      label: 'Prune twigs (µm)',
      default: 2,
      min: 0,
      step: 0.5,
      advanced: true,
      help: 'Twigs shorter than this go before a piece’s tips are taken, as in Find Open Ends.',
    },
    {
      id: 'heal',
      kind: 'number',
      label: 'Heal fragments (µm)',
      default: SEAM_TIP_RULE.healUm,
      min: 0,
      step: 0.5,
      advanced: true,
      help: 'Join a piece’s skeleton fragments whose loose ends are this close before its tips are taken, as in Find Open Ends.',
    },
    chunkCacheParam(),
    caveDatastackParam(
      'The datastack to search, as `datastack:materialization`. Only the datastack is used: when each orphan is searched is set by `Searched at`.',
    ),
    searchedAtParam(),
  ],

  inferOutputs: () => ({
    chains: T.table(schemaOf(CHAIN_FIELDS)),
    links: T.table(schemaOf(LINK_FIELDS)),
    candidates: T.table(schemaOf(candidateFields(true))),
  }),

  validate: (ctx) => {
    const issues: string[] = []
    for (const chosen of [chosenRanker(ctx.params), chosenAssessor(ctx.params)]) {
      if (chosen.issue) issues.push(chosen.issue)
    }
    const assessed = chosenAssessor(ctx.params)
    if (!assessed.model && !assessed.issue) issues.push(NEEDS_ASSESSOR)
    issues.push(...caveDatastackIssues(ctx.inputs.dataset, ctx.params))
    const cache = chunkCacheIssue(ctx.params)
    if (cache) issues.push(cache)
    return issues
  },

  evaluate: async (ctx) => {
    const target = caveTargetOfValue(ctx.input('dataset'), ctx.params)
    if (!target) throw new Error('No datastack. Wire the CAVE Dataset the orphans come from.')
    const dataset = requireDataset(ctx.input('dataset'))
    const source = ctx.resolveSource(dataset.sourceId)
    const neurons = ctx.input('neurons')
    // An empty table is an answer (nothing to search), not the error `neuronIdsFrom` makes of it.
    // Each orphan once: a repeat would be walked, and its candidates published, twice.
    const orphans =
      isTableValue(neurons) && neurons.length === 0
        ? []
        : distinctStrings(
            neuronIdsFrom(
              ctx,
              neurons,
              Number.POSITIVE_INFINITY,
              'Each orphan is a search of up to `Pieces searched per orphan` pieces.',
            ),
          )
    const ranked = chosenRanker(ctx.params)
    if (!ranked.model) throw new Error(ranked.issue)
    const assessed = chosenAssessor(ctx.params)
    if (assessed.issue) throw new Error(assessed.issue)
    if (!assessed.model) {
      throw new Error(NEEDS_ASSESSOR)
    }
    const options: CaveRequestOptions = { deployment: target.deployment, signal: ctx.signal }
    const where = `${target.deployment}|${target.datastack}`
    if (ctx.refresh) clearedAt.set(where, Date.now())
    /**
     * The card's lifetime, shortened to the last Clear Cache: what `heldFor` and the piece memo
     * age by, so this run and every later one forget what came before it.
     *
     * **Read at each question, not once**: an age limit fixed at the run's start, held against
     * the clock later in the run, forgets whatever was stored less far into the run that cleared
     * than this one has got — its own ends, a minute in. Read when asked, the limit is always
     * "stored since the press".
     */
    const cleared = clearedAt.get(where)
    const aging: Pick<EvalContext, 'refresh' | 'maxAgeMs'> = {
      refresh: false,
      get maxAgeMs() {
        return cleared === undefined
          ? ctx.maxAgeMs
          : Math.min(ctx.maxAgeMs ?? Infinity, Date.now() - cleared)
      },
    }
    const top = assessTopOf(ctx.params)
    const limits = limitsOf(ctx.params)
    /** The chains the reader rejected on Review Orphans, by orphan: each walk passes over them. */
    const rejected = rejectedByOrphan(ctx.input('review'))
    const download = ctx.params.download === true

    /** Where each orphan stands, in input order: what `Chains` lists. */
    const states = new Map<string, OrphanState>()
    /**
     * `Candidates`, one table per finished orphan, built once and assembled in input order
     * (`answer`): walks finish in any order. **Published as an orphan's turn ends, never
     * between**: `Chains` and `Links` change only then, so a publish per piece would repaint
     * every card with nothing new, and stack every finished orphan's candidates each time — a
     * large run's publishes would grow with the square of the run. An orphan paused at its best
     * chain has no candidates listed yet: its table is built once, when it is done, rather than
     * twice with its ends held in both.
     */
    const doneCandidates = new Map<string, TableValue>()
    /**
     * `Links` and `Candidates` as last built, dropped where a turn's end changes them
     * (`walkOne`): a publish that only moves an orphan's progress (`saySearching`) changes
     * `Chains` alone, and must not rebuild the other two — or hand everything downstream of them
     * a new table once a second. `Links` reads results only (`linksTable`), so a state set to
     * waiting or never changes nothing in it.
     */
    let links: TableValue | undefined
    let candidates: TableValue | undefined
    const answer = () => {
      const list = [...states.values()]
      links ??= linksTable(list)
      if (!candidates) {
        const done = orphans.flatMap((orphan) => doneCandidates.get(orphan) ?? [])
        candidates =
          done.length === 0
            ? candidatesTable([], [], true)
            : done.length === 1
              ? done[0]!
              : stackTables(done)
      }
      return { chains: chainsTable(list), links, candidates }
    }
    if (orphans.length === 0) return answer()
    /*
     * **The whole list at once, every orphan waiting** (user, 2026-12-05): before the models are
     * read or a moment is asked for, so Review Orphans lists what is coming rather than nothing
     * until the first orphan is done.
     *
     * **Only the first time this list is searched** (`listedBefore`): a later run is a re-run —
     * a reject on the review card, or one taken back, starts one — and an all-waiting list would
     * take every chain off the card, and the chain in view out of the Neuroglancer card, for the
     * seconds until the memory has answered them again. A re-run starts every orphan from its last
     * answer instead (`startOf`), and says nothing until a turn has
     * ended (`somethingSaid`); each orphan's row changes only when its own walk has a new answer.
     */
    const listKey = hashValue({ where, orphans })
    // Marked only by a run that ends with an answer: one that failed or was cancelled had its
    // partial dropped, and the run after it must list the orphans afresh. So must a Clear Cache.
    const before = ctx.refresh === true ? undefined : listedBefore.get(listKey)
    const listAtOnce = before === undefined
    for (const orphan of orphans)
      states.set(orphan, startOf(orphan, before, rejected.get(orphan)))
    if (listAtOnce) ctx.publish(answer())

    ctx.progress(0, 'reading the models')
    const rankerManifest = await readRankerManifest(ranked.model, ctx.signal)
    const assessorManifest = await readAssessorManifest(assessed.model, ctx.signal)
    // What the links' numbers come from, for a verdict on them (`LinkContact.source`).
    const runFrom = runSource(rankerManifest.loaded, assessorManifest.loaded)
    const moments = await momentsOf(ctx, target, orphans, options, 'Neurons')
    for (const orphan of orphans) {
      states.set(
        orphan,
        moments.has(orphan)
          ? startOf(orphan, before, rejected.get(orphan))
          : { orphan, never: 'not a root at any moment' },
      )
    }
    if (listAtOnce && moments.size < orphans.length) ctx.publish(answer())
    const live = orphans.filter((id) => moments.has(id))
    if (live.length === 0) {
      listedBefore.set(listKey, new Map(states))
      return answer()
    }
    const identityOf = (orphan: string): RunIdentity =>
      runIdentity(
        rankerManifest.loaded,
        assessorManifest.loaded,
        top,
        target,
        moments.get(orphan)!,
      )

    const plan = rankerManifest.config
    const ranker = await openTreeRanker(ranked.model, rankerManifest, {
      signal: ctx.signal,
      progress: (fraction, note) => ctx.progress(fraction * RANKER_SHARE, note),
    })

    /** Where the bar is, so a model opened late can say what it is doing without moving it. */
    let bar = MODEL_SHARE
    const late = (_fraction: number, note?: string) => ctx.progress(bar, note)
    // Both GPU models open on first need: a run the memory answers whole needs neither.
    const assessor = assessorOpener({
      model: assessed.model,
      manifest: assessorManifest,
      download,
      downloadShare: MODEL_SHARE,
      signal: ctx.signal,
      progress: late,
    })
    const recipe = recipeOf(ctx.params)
    let endModel: Promise<OpenEndModel> | undefined
    /** Why the open-end model would not open: a refusal about the run, as the assessor's is. */
    let endModelRefused = false
    const openEndModel = () =>
      (endModel ??= openOpenEndModel(recipe.model, {
        download,
        downloadShare: MODEL_SHARE,
        signal: ctx.signal,
        progress: late,
      }).catch((error: unknown) => {
        endModelRefused = true
        throw error
      }))

    /** Stops the tables read ahead where the run ends by throwing (`NucleusReader.close`). */
    let closeNuclei = () => {}
    let failedPieces = 0
    let outside = 0
    /** Ends this run searched itself, and the patches the assessor scored for them (the report's). */
    let measured = 0
    let patches = 0
    /** Orphans that were searched at all: the report's divisor. */
    let walked = 0
    let timing: TimingReport | undefined
    let publishedAt = performance.now()
    /** Whether this run has published anything: a re-run says no progress before a turn's end. */
    let somethingSaid = listAtOnce
    /** A publish held back by its interval, to be made when the interval ends, and when that is. */
    let held:
      { readonly timer: ReturnType<typeof setTimeout>; readonly due: number } | undefined
    const publishNow = () => {
      clearTimeout(held?.timer)
      held = undefined
      somethingSaid = true
      ctx.publish(answer())
      publishedAt = performance.now()
    }
    /**
     * Publish no sooner than `interval` after the last publish: now where that has passed, else
     * when it has. **Held back, never dropped**: the walks say nothing for seconds while a large
     * piece's ends are found, and a finished orphan's chain, or an orphan just begun, would wait
     * unsaid for the next of them to speak.
     */
    const publishWithin = (interval: number) => {
      const now = performance.now()
      const due = publishedAt + interval
      if (due <= now) return publishNow()
      if (held && held.due <= due) return
      clearTimeout(held?.timer)
      held = { timer: setTimeout(publishNow, due - now), due }
    }
    try {
      if (download) void readyAssessorPatches().catch(() => {})
      ctx.progress(MODEL_SHARE, 'opening the segmentation')
      const volume = await openSearchVolume(
        target.datastack,
        plan.xyNm,
        moments.get(live[0]!)!,
        options,
        { chunkBytes: chunkBytesOf(ctx.params) },
      )
      /*
       * **Several orphans walk at once, through one queue** (user, 2026-12-01): Find Merge
       * Candidates keeps its network, Python workers and GPU busy with a queue per step fed by
       * hundreds of ends, but one best-first walk knows its next piece only once the last is
       * scored — ~3.5 ends at a time, and the Python workers were 50% and 27% busy. Each walk is
       * the walk it was, so the chains are too. They share the chunk cache, the models and the
       * clock; each reads roots at its own orphan's moment, on a view of the volume of its own
       * (`SearchVolume.at`: its own root lookups and chunk plan, the cache shared).
       */
      /** Stops every walk's search at once, where one met a refusal about the run (`stopped`). */
      const halt = new AbortController()
      const walking = AbortSignal.any([ctx.signal, halt.signal])
      const clock = runClock()
      const searcherAt = (view: SearchVolume) =>
        endSearcher({
          volume: view,
          plan,
          ranker,
          top,
          options,
          // The walks' own stop: a refusal in one walk ends the others' pieces too.
          signal: walking,
          assessor: assessor.open,
          says: (note) => late(0, note),
          clock,
        })
      const halfWidthNm = halfWidthNmOf(plan)
      const nuclei = nucleusReader(ctx, target, options, limits)
      closeNuclei = nuclei.close
      const factsOf = await orphanFacts(ctx, volume.graphene, options, live, limits, nuclei)
      const endsOf = pieceEnds({
        ctx,
        aging,
        source,
        dataset,
        target,
        recipe,
        model: openEndModel,
        halfWidthNm,
        clock,
        signal: walking,
      })
      const markNuclei = clock.around('looking up nuclei', nuclei.mark)
      /** Why the run stops, where a walk met a refusal about the run: the others stop with it. */
      let stopped: { error: unknown } | undefined

      /**
       * Where the walk on `orphan` has got, said on `Chains` so the review card can tell an
       * orphan being searched from one queued, and show a large piece moving (user, 2026-12-05).
       * Published at most once a `PROGRESS_INTERVAL_MS`, whoever's progress it is.
       */
      const saySearching = (orphan: string, searching: Searching) => {
        const state = states.get(orphan)
        if (!state || 'never' in state) return
        states.set(orphan, { ...state, searching })
        // One clock with the turns' publishes, so a result just published delays this too.
        if (somethingSaid) publishWithin(PROGRESS_INTERVAL_MS)
      }

      /** Orphans whose first turn is over; those wholly done are `doneCandidates`'. */
      let bestFound = 0

      /**
       * One turn of an orphan's walk: the first to its best chain, the second (`parked`, the walk
       * the first handed back) through its alternatives. Hands back the walk where it is paused
       * with more to search, and nothing where the orphan is done.
       */
      const walkOne = async (
        orphan: string,
        parked: Walking | undefined,
      ): Promise<Walking | undefined> => {
        const moment = moments.get(orphan)!
        const view = volume.at(moment)
        // Closed however the turn ends: its plan must stop holding chunks for nobody.
        try {
          const searcher = searcherAt(view)
          // One already a parent asks the table nothing (`ChainWalk` lists it unsearched). The
          // table is asked for on the second turn too: it may have been dropped since the first.
          if (!isParent(factsOf(orphan), limits.parentChunks)) nuclei.prepare(moment)
          const own: Walking = parked ?? {
            walk: new ChainWalk<LinkContact>(
              orphan,
              factsOf(orphan),
              limits,
              rejected.get(orphan),
            ),
            tipsOf: new Map(),
            searched: [],
          }
          const { walk } = own
          // The first turn pauses at the best chain; the second runs the walk out.
          const upTo = parked ? undefined : 1
          /**
           * Why the orphan's own search failed, where it did: then it has no chains to give. Only
           * ever in the first turn, and such a walk is done there, having nothing to take.
           */
          let orphanFailed: string | undefined
          for (let chain = walk.next(upTo); chain && !stopped; chain = walk.next(upTo)) {
            throwIfAborted(ctx.signal)
            const finished = doneCandidates.size
            bar = afterShare(
              MODEL_SHARE,
              (FIRST_TURN_SHARE * bestFound + (1 - FIRST_TURN_SHARE) * finished) / live.length,
            )
            const at =
              chain.links.length === 0 ? 'its own ends' : `piece ${chain.links.length} out`
            ctx.progress(
              bar,
              parked
                ? `${finished} of ${plural(live.length, 'orphan')} done; ${orphan}: other chains, ${at}`
                : `${bestFound} of ${plural(live.length, 'orphan')} searched to a best chain; ${orphan}: ${at}`,
            )
            let found: LinkCandidate<LinkContact>[] = []
            // The pieces asked for so far, this one included (1 the orphan itself).
            const nth = walk.soFar().searches
            saySearching(orphan, { piece: nth, endsDone: 0, endsTotal: undefined })
            try {
              const piece = await searchPiece({
                onEnd: (endsDone, endsTotal) =>
                  saySearching(orphan, { piece: nth, endsDone, endsTotal }),
                ctx,
                aging,
                chain,
                identity: identityOf(orphan),
                tipsOf: own.tipsOf,
                ends: await endsOf(chain.path.at(-1)!),
                volume: view,
                searcher,
                signal: walking,
                plan,
              })
              own.searched.push(...piece.ends)
              outside += piece.outside
              measured += piece.measured
              patches += piece.patches
              found = await markNuclei(
                piece.ends.flatMap(({ end, tip }) => linkCandidates(end, tip, runFrom)),
                moment,
              )
            } catch (error) {
              throwIfAborted(ctx.signal)
              // Stopped by another walk's refusal: not this piece's failure, and not said.
              if (stopped) return undefined
              // A refusal about the run (no GPU, no download) ends it; one piece's failure does not.
              if (searcher.unscorable() !== undefined || endModelRefused || nuclei.refused()) {
                throw error
              }
              failedPieces += 1
              if (chain.links.length === 0) orphanFailed = errorMessage(error)
              ctx.warn(
                `Piece ${chain.path.at(-1)} of orphan ${orphan} could not be searched: ` +
                  errorMessage(error),
              )
            }
            walk.offer(chain, found)
          }
          if (stopped) return undefined
          const done = walk.done
          const result = done
            ? walk.result()
            : keepRejected(walk.soFar(), states.get(orphan), rejected.get(orphan))
          if (!parked) bestFound += 1
          if (done) {
            // One already a parent was listed, not searched.
            if (result.searches > 0) walked += 1
            doneCandidates.set(
              orphan,
              candidatesTable(
                own.searched.map(({ end }, at) => ({ ...end, end: { ...end.end, tip: at } })),
                own.searched.map(({ tip }) => tip),
                true,
              ),
            )
            candidates = undefined
          }
          // An orphan whose own ends could not be searched has not answered "no candidates".
          states.set(
            orphan,
            orphanFailed !== undefined
              ? { orphan, never: `could not be searched: ${orphanFailed}` }
              : { orphan, result, ...(done ? {} : { more: true as const }) },
          )
          links = undefined
          /*
           * At most every `PUBLISH_INTERVAL_MS`, and the browser let in each time: a re-run the
           * memory answers finishes orphans in a tick each. By hand rather than `sliced`, as Find
           * Merge Candidates' loop is: the walk awaits a search per piece, and `sliced` is for a
           * synchronous loop of known length.
           */
          // And once every orphan has had its first turn, whatever the interval: the next turn to
          // end is a second one, and the last best chains must not wait for it unsaid.
          const lastFirst = !parked && bestFound === live.length
          if (lastFirst) publishNow()
          else publishWithin(PUBLISH_INTERVAL_MS)
          await yieldToBrowser()
          return done ? undefined : own
        } finally {
          view.close()
        }
      }

      /*
       * **One list of turns, up to `WALKS_AT_ONCE` at once**: every orphan's first turn, in input
       * order, and each paused walk's second turn added behind them as its first ends. So every
       * first turn starts before any second one, and no walker idles while the last first turns
       * run — two list passes left a lone walk at the end of the first, and a lone walk starves
       * the queue (`WALKS_AT_ONCE`).
       *
       * By hand rather than `inFlight` (`data/concurrency.ts`): a refusal about the run must stop
       * the other walks at their next piece and still wait for them, before the models are closed
       * below — `inFlight` rejects at the first failure without waiting — and the list grows.
       */
      const turns: ((() => Promise<void>) | undefined)[] = []
      let next = 0
      const walkers: Promise<void>[] = []
      let atWork = 0
      const walker = async () => {
        while (!stopped && next < turns.length) {
          // Taken out of the list: once a turn ends, nothing holds its walk or its searched ends.
          const turn = turns[next]!
          turns[next++] = undefined
          try {
            // Inside: a Cancel stops the other walks too, and is waited for like any other stop.
            throwIfAborted(ctx.signal)
            await turn()
          } catch (error) {
            stopped ??= { error }
            halt.abort()
          }
        }
        atWork -= 1
      }
      /** A turn added, and a walker started for it where fewer than may are at work. */
      const add = (turn: () => Promise<void>) => {
        turns.push(turn)
        if (atWork < WALKS_AT_ONCE) {
          atWork += 1
          walkers.push(walker())
        }
      }
      live.forEach((orphan, at) =>
        add(async () => {
          // The next one's nucleus table, read while this one is searched.
          const ahead = live
            .slice(at + 1)
            .find((one) => !isParent(factsOf(one), limits.parentChunks))
          if (ahead !== undefined) nuclei.prepare(moments.get(ahead)!)
          const paused = await walkOne(orphan, undefined)
          if (paused) add(() => walkOne(orphan, paused).then(() => {}))
        }),
      )
      // By index: a turn may start a walker while these are awaited.
      for (let at = 0; at < walkers.length; at++) await walkers[at]
      if (stopped) throw stopped.error
      timing = clock.report({
        ends: measured,
        patches,
        reads: volume.chunks,
        // The orphans walked: one already a parent is listed, not searched, and costs nothing.
        per: { noun: 'orphan', count: walked },
        // The cache only where something was read through it.
        levers:
          measured > 0
            ? 'raise `Chunk cache`, or lower `Pieces searched per orphan`.'
            : 'lower `Pieces searched per orphan`.',
      })
    } finally {
      // A publish still waiting must not land after the run has ended.
      clearTimeout(held?.timer)
      closeNuclei()
      await assessor.close()
      await (await endModel?.catch(() => undefined))?.close()
    }
    if (outside > 0) ctx.warn(outsideVolume(outside))
    sayTiming(ctx, 'Find Parent Neurons', timing)
    if (failedPieces > 0) {
      ctx.warn(
        `${plural(failedPieces, 'piece')} could not be searched; the chains go on without them.`,
      )
    }
    listedBefore.set(listKey, new Map(states))
    return answer()
  },
})

/**
 * The one end a fragment too small to skeletonize is searched from: the vertex nearest the
 * middle of its bounds, where the whole fragment fits inside one search box (half-width
 * `halfWidthNm` on every side of that vertex). Undefined for a bigger one, or no vertices: its
 * ends are the skeleton's, and a skeleton that found none found none.
 *
 * `e_tip` is unknown here, so `decideTip` takes the fit's floor for it (`TipRow.eTip`).
 */
export function centreEnd(
  positions: Float32Array,
  halfWidthNm: number,
): readonly [number, number, number] | undefined {
  if (positions.length < 3) return undefined
  const { min, max } = boundsOf([positions])
  const mid = [0, 1, 2].map((axis) => (min[axis]! + max[axis]!) / 2)
  const at = nearestNode(positions, mid, Infinity)
  if (at < 0) return undefined
  const end = [0, 1, 2].map((axis) => positions[at * 3 + axis]!) as [number, number, number]
  const fits = [0, 1, 2].every(
    (axis) => end[axis]! - min[axis]! <= halfWidthNm && max[axis]! - end[axis]! <= halfWidthNm,
  )
  return fits ? end : undefined
}

/** What `pieceEnds` finds a piece's ends with. */
interface PieceEndsOptions {
  readonly ctx: EvalContext
  /** How old a kept piece may be (`clearedAt`). */
  readonly aging: Pick<EvalContext, 'maxAgeMs'>
  readonly source: DataSource
  readonly dataset: DatasetValue
  readonly target: CaveTarget
  readonly recipe: Recipe
  /** The open-end model, opened on first call. */
  readonly model: () => Promise<OpenEndModel>
  /** The search box's half-width, which decides whether a tiny fragment's middle covers it. */
  readonly halfWidthNm: number
  /** The run's clock, which the finding of ends is charged to (`runClock.ts`). */
  readonly clock: RunClock
  /** The walks' stop: the run's Cancel, or one walk's refusal (`halt`). */
  readonly signal: AbortSignal
}

/**
 * Pieces' open ends: from the session's memo, or the recipe run on the piece's mesh now — Clean
 * Meshes' passes (`cleanMeshesPass`), then Find Open Ends' work (`meshOpenEnds`), and a tiny
 * fragment's one end at its middle (`centreEnd`).
 *
 * **Read by root id, at no moment**, as the meshes are: a root id names one set of supervoxels
 * for ever, so its mesh — and its ends — never change. That is why the moment an orphan is
 * searched at is not in the key, while where the mesh comes from is: one root id can be met in
 * two datastacks.
 *
 * A piece that fails is tried once per run: every chain through it would otherwise fetch and
 * clean its mesh again. A failure is not kept past the run.
 */
function pieceEnds(o: PieceEndsOptions): (piece: string) => Promise<readonly EndFound[]> {
  const { ctx } = o
  const where = hashValue({
    deployment: o.target.deployment,
    datastack: o.target.datastack,
    source: o.dataset.sourceId,
    recipe: o.recipe,
    halfWidthNm: o.halfWidthNm,
  })
  const failed = new Map<string, unknown>()
  const { clock } = o
  const fetchMeshes = clock.around('fetching meshes', fetchMeshesFor)
  const clean = clock.around('cleaning meshes', cleanMeshesPass)
  const openModel = clock.around('opening the open-end model', o.model)
  const findEnds = clock.around('finding open ends', meshOpenEnds)
  /** A piece's ends, and whether its mesh arrived whole — only then are they kept. */
  const find = async (piece: string): Promise<{ ends: EndFound[]; whole: boolean }> => {
    let meshes: MeshesValue = await fetchMeshes(o.source, {
      ...datasetRequest(o.dataset),
      neuronIds: [piece],
      onWarn: ctx.warn,
      onFetched: ctx.reportFetched,
      ...(ctx.refresh ? { refresh: true } : {}),
      signal: o.signal,
    })
    const fetched = meshes.items[0]
    /*
     * A mesh missing fragments, or none at all, is not an answer to keep: a transient failure
     * would be the piece's ends for the session, with the warning said only the first time.
     */
    const whole = fetched !== undefined && (meshes.detail?.fragments?.missing ?? 0) === 0
    if (!fetched?.indices.length) return { ends: [], whole: false }
    for (const params of o.recipe.passes) {
      // No internals-size guard rail: its remedy names Clean Meshes' controls, which this node
      // does not have, and a piece below the parent size is small by construction.
      meshes = (await clean(meshes, params, { signal: o.signal })).meshes
    }
    const item = meshes.items[0]
    // A clean-up can empty a small or inside-out mesh; then its middle is all there is to go on.
    if (item?.indices.length) {
      const model = await openModel()
      const { ends } = await findEnds({
        meshes,
        rule: o.recipe.rule,
        kinks: false,
        firstUid: 0,
        session: model.session,
        config: model.config,
        reduceUm: model.reduceUm,
        signal: o.signal,
      })
      if (ends.length > 0) {
        return {
          whole,
          ends: ends.map((end) => ({
            endUid: end.endUid,
            nm: [end.x, end.y, end.z],
            eTip: end.eTip ?? undefined,
          })),
        }
      }
    }
    // Too small to skeletonize: one end at its middle, where the box covers it all. From the
    // mesh as fetched: decimation can consume a fragment this small entirely.
    const at = centreEnd(fetched.positions, o.halfWidthNm)
    return { whole, ends: at ? [{ endUid: 0, nm: at, eTip: undefined, centre: true }] : [] }
  }
  /**
   * A piece's ends being found, shared: two walks reaching one piece (orphans cut from one neuron
   * share its pieces) find them once, the second waiting for the first's.
   */
  const finding = new Map<string, Promise<readonly EndFound[]>>()
  return async (piece) => {
    const key = `${where}|${piece}`
    if (failed.has(key)) throw failed.get(key)
    const kept = endsMemo.get(key)
    if (kept && !pastLifetime(o.aging, kept.at)) {
      // The age of a piece's ends counts towards the card's, as a remembered end's does.
      ctx.reportFetched(kept.at)
      return kept.ends
    }
    const under = finding.get(key)
    if (under) return under
    const found = (async () => {
      try {
        const { ends, whole } = await find(piece)
        if (whole) endsMemo.set(key, { ends, at: Date.now() })
        return ends
      } catch (error) {
        throwIfAborted(o.signal)
        failed.set(key, error)
        throw error
      } finally {
        finding.delete(key)
      }
    })()
    finding.set(key, found)
    return found
  }
}

/** What `searchPiece` is given. */
interface PieceSearchRequest {
  readonly ctx: EvalContext
  /** The walks' stop: the run's Cancel, or one walk's refusal. */
  readonly signal: AbortSignal
  /** How old a remembered end may be (`clearedAt`). */
  readonly aging: Pick<EvalContext, 'refresh' | 'maxAgeMs'>
  /** The partial chain whose last piece is searched. */
  readonly chain: PartialChain<LinkContact>
  readonly identity: RunIdentity
  /** Each piece's tips as searched so far in this orphan; the piece's own are added. */
  readonly tipsOf: Map<string, readonly TipRow[]>
  readonly ends: readonly EndFound[]
  readonly volume: SearchVolume
  readonly searcher: EndSearcher
  readonly plan: RankerConfig
  /** Told how many of the piece's ends to search are done, of how many: at the start, then per end. */
  readonly onEnd?: (done: number, total: number) => void
}

/**
 * One piece's ends searched, with the chain's path read as one object — Find Merge Candidates'
 * keys, memory and searcher, as it searches an accepted piece. The end the piece joins the chain
 * by is not searched: its contact is where the piece was found.
 */
async function searchPiece(request: PieceSearchRequest): Promise<{
  ends: { end: PublishedEnd; tip: TipRow }[]
  outside: number
  /** Ends searched now rather than remembered, and the patches scored for them. */
  measured: number
  patches: number
}> {
  const { ctx, chain, tipsOf, volume, searcher } = request
  const orphan = chain.orphan
  const id = chain.path.at(-1)!
  const extending = chain.links.length > 0
  const mine: TipRow[] = request.ends.map((end) => ({
    neuronId: id,
    endUid: end.endUid,
    nm: end.nm,
    eTip: end.eTip,
    row: end.endUid,
    ...(extending ? { seed: orphan } : {}),
  }))
  tipsOf.set(id, mine)
  // The orphan's own ends keyed as a neuron's (no path), exactly as Find Merge Candidates keys
  // one, so an end either node searched answers for both; a piece's as an accepted piece's.
  const { competing, keys } = extending
    ? pieceKeys(request.identity, { id, path: chain.path }, mine, tipsOf)
    : neuronKeys(request.identity, id, mine)
  const alias = extending ? aliasOf({ seed: orphan, path: chain.path }) : undefined
  /*
   * The end the piece joins the chain by is not searched — unless it is a tiny fragment's one
   * end at its middle, which is near every contact and is the only way on from the piece.
   */
  const joining = chain.links.at(-1)?.refs[0]?.contactNm ?? undefined
  const centreOnly = request.ends.length === 1 && request.ends[0]!.centre === true
  const junction = centreOnly ? undefined : junctionOf(mine, joining, request.plan.ownUm)
  const at: number[] = []
  let outside = 0
  mine.forEach((tip, i) => {
    if (i === junction) return
    if (boxFits(volume, tip, searcher.halfWidthNm)) at.push(i)
    else outside += 1
  })
  const toSearch = searcher.ends(mine, at, alias, request.signal)
  const root = { keys, held: heldFor(request.aging, keys), competing, alias }
  const ends: { end: PublishedEnd; tip: TipRow }[] = []
  let measured = 0
  let patches = 0
  // A piece with no end to search (its one end is where it joins) has no count to show.
  if (toSearch.length > 0) request.onEnd?.(0, toSearch.length)
  for await (const got of searcher.recall(toSearch, root, request.signal)) {
    request.onEnd?.(ends.length + 1, toSearch.length)
    ctx.reportFetched(got.at)
    const tip = competing[got.end.end.tip]!
    ends.push({ end: got.end, tip })
    if (!got.fresh) continue
    measured += 1
    // `''` is a candidate really scored, as Find Merge Candidates counts them.
    for (const why of got.end.scores?.filled ?? []) if (why === '') patches += 1
  }
  return { ends, outside, measured, patches }
}

/** The parent rule's nucleus lookup, made once per run (`nucleusReader`). */
export interface NucleusReader {
  /** Which of these pieces hold a nucleus, asking only of those worth asking about. */
  holding(
    pieces: readonly { id: string; l2Chunks: number | null | undefined }[],
  ): Promise<ReadonlySet<string>>
  /**
   * Start reading the whole table at `at`, an orphan's moment, so it is in hand by the time that
   * orphan's candidates are asked about (`nucleusTableAt`). Nothing to await.
   */
  prepare(at: number): void
  /** Stop the tables `prepare` started: the run is over, however it ended. */
  close(): void
  /**
   * The candidates, with `nucleus` set on those worth asking about: true or false as the table
   * stood at `at`, the moment the search read them (`nucleiHeldAt`).
   */
  mark(found: LinkCandidate<LinkContact>[], at: number): Promise<LinkCandidate<LinkContact>[]>
  /**
   * Whether the table could not be read: a refusal about the run (a mistyped table, a server
   * error), since every piece after would fail the same way, its search thrown away.
   */
  refused(): boolean
}

/**
 * Which roots hold a nucleus in `Nucleus table`, asked only of pieces of at least `Nucleus
 * lookup from (chunks)` and below the parent size (a bigger one is a parent already), and each
 * root once per run: the pieces of one orphan list the same neighbours again and again.
 */
export function nucleusReader(
  ctx: EvalContext,
  target: CaveTarget,
  options: CaveRequestOptions,
  limits: ChainLimits,
): NucleusReader {
  const table = String(ctx.params.nucleusTable).trim()
  const min = Number(ctx.params.nucleusMinChunks)
  const known = new Map<string, boolean>()
  let refused = false
  const worthOf = (pieces: readonly { id: string; l2Chunks: number | null | undefined }[]) =>
    pieces
      .filter(
        (one) =>
          table !== '' &&
          typeof one.l2Chunks === 'number' &&
          one.l2Chunks >= min &&
          one.l2Chunks < limits.parentChunks,
      )
      .map((one) => one.id)
  const holding: NucleusReader['holding'] = async (pieces) => {
    const worth = worthOf(pieces)
    const ask = [...new Set(worth)].filter((root) => !known.has(root))
    if (ask.length > 0) {
      // A root replaced since is read as it last stood, which is what the search read too.
      const somata = await readNuclei(target, table, ask, options).then(
        (read) => read.somata,
        (error: unknown) => {
          refused = true
          throw error
        },
      )
      for (const root of ask) known.set(root, somata.has(root))
    }
    return new Set(worth.filter((root) => known.get(root) === true))
  }
  /** Candidates' answers, by moment and root (`mark`). */
  const markedAt = new Map<string, boolean>()
  /** `Nucleus table`'s server, looked up once a run; a failed lookup is not kept. */
  let server: Promise<string> | undefined
  const serverOf = () =>
    (server ??= caveServerFor(target.datastack, options).catch((error: unknown) => {
      server = undefined
      throw error
    }))
  /** What the tables read ahead wait on: the run's Cancel, or the run ending (`close`). */
  const ahead = new AbortController()
  const stopAhead = () => ahead.abort()
  options.signal?.addEventListener('abort', stopAhead, { once: true })
  return {
    holding,
    prepare: (at) => {
      if (table === '') return
      void serverOf()
        .then((on) =>
          nucleusTableAt(on, target.datastack, table, at, { ...options, signal: ahead.signal }),
        )
        .catch(() => {})
    },
    close: () => {
      options.signal?.removeEventListener('abort', stopAhead)
      ahead.abort()
    },
    refused: () => refused,
    mark: async (found, at) => {
      // By moment too: orphans at different moments may see a nucleus row come or go between them.
      const keyOf = (root: string) => `${at}|${root}`
      const ask = [...new Set(worthOf(found))].filter((root) => !markedAt.has(keyOf(root)))
      if (ask.length > 0) {
        try {
          const held = await nucleiHeldAt(
            await serverOf(),
            target.datastack,
            table,
            ask,
            at,
            options,
          )
          for (const root of ask) markedAt.set(keyOf(root), held.has(root))
        } catch (error) {
          refused = true
          throw await nucleusReadFailure(error, table, target, options)
        }
      }
      // True or false where the table was asked; left out where it was not.
      return found.map((one) => {
        const nucleus = markedAt.get(keyOf(one.id))
        return nucleus === undefined ? one : { ...one, nucleus, ref: { ...one.ref, nucleus } }
      })
    },
  }
}

/**
 * The orphans' facts for the parent rule: each one's size, and a nucleus where the table is set.
 * An orphan that is already a parent is listed, not searched (`ChainWalk`), and said here.
 */
async function orphanFacts(
  ctx: EvalContext,
  graphene: GrapheneSource,
  options: CaveRequestOptions,
  orphans: readonly string[],
  limits: ChainLimits,
  nuclei: NucleusReader,
): Promise<(orphan: string) => ParentFacts> {
  const sizes = await l2ChunkCounts(graphene, orphans, options)
  const held = await nuclei.holding(orphans.map((id) => ({ id, l2Chunks: sizes.get(id) })))
  const factsOf = (orphan: string): ParentFacts => ({
    l2Chunks: sizes.get(orphan),
    nucleus: held.has(orphan),
  })
  const already = orphans.filter((id) => isParent(factsOf(id), limits.parentChunks)).length
  if (already > 0) {
    ctx.warn(
      `${plural(already, 'orphan')} already ${already === 1 ? 'counts' : 'count'} as a parent ` +
        `(a nucleus, or at least ${limits.parentChunks} chunks), so ` +
        `${already === 1 ? 'it was' : 'they were'} not searched.`,
    )
  }
  return factsOf
}
