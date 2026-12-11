/**
 * DataSource: the seam between nodes and whatever holds the connectome.
 *
 * Nodes never talk to neuPrint (or CAVE, or a file) directly — they take a DatasetValue,
 * resolve it to a DataSource, and call these methods. Adding a backend means implementing
 * this interface, not touching node code.
 *
 * Two design points worth defending:
 *
 * 1. `schemas` is static and synchronous. Column schemas must be known at *edit* time so
 *    the type system can propagate them and column pickers can populate before anything
 *    runs. A source that only learns its columns after a query cannot participate in
 *    schema inference, which is most of what makes the editor pleasant.
 *
 * 2. `peekDataset` is a synchronous cache read that may return undefined. It's how
 *    edit-time code (ROI enums, dataset labels) gets dataset metadata without an await.
 *    Honest about the fact that the answer may not have arrived yet.
 */

import type { ColumnSchema, DType, PopulationFilter, TableSchema } from '../core/types'
import { column, tableSchema } from '../core/types'
import type {
  CellValue,
  ColumnData,
  DatasetAnnotations,
  DatasetEdges,
  AdjacencyMatrix,
  MeshesValue,
  PointsValue,
  SkeletonGeometry,
  SkeletonProvenance,
  SkeletonsValue,
  TableValue,
} from '../core/values'
import type { SkeletonRouteId } from './skeletonRoutes'
import type { SynapseUnitId, SynapseUnits } from './synapseUnits'
import type { NgScene } from './neuroglancer/scene'
import type { NeuronIndexRequest } from './neuronIndex'
import type { FilterRow } from './filterRows'

export type { NeuronIndexRequest } from './neuronIndex'

import { boundsOf, makeTable, meshTriangleCount } from '../core/values'
import type { NeuronId } from '../core/ids'
import { ID_COLUMN_NAME } from '../core/ids'
import { achievedDownsample, applyReduction, reductionFor } from './meshDecimate'
import { DEFAULT_TRIANGLE_BUDGET } from './precomputed'

/**
 * One property a dataset's connections carry beside their `weight`.
 *
 * `perRegion` says whether the per-region breakdown (`roiInfo` on neuPrint) carries it too, which
 * is what decides whether it can be split and restricted by region the way the weight can. It is
 * learned from a sample, so `false` means *not seen* rather than *proved absent* — and the query
 * is written so that a property with no breakdown comes back empty, never as the whole
 * connection's value repeated on every region's row.
 */
export interface EdgeProperty {
  name: string
  dtype: DType
  perRegion: boolean
}

export interface DatasetInfo {
  id: string
  label: string
  description?: string
  species?: string
  /**
   * Which neuroglancer deployment this dataset is meant to be opened in.
   *
   * A fact about the *dataset*, not a preference: CAVE's segmentation is behind its auth and
   * only a spelunker-flavoured viewer authenticates through `graphene://middleauth+…`, so the
   * built-in default renders such a scene with no segmentation and nothing saying why. Absent
   * where the source has no opinion, which is every neuPrint dataset — those states open
   * anywhere.
   */
  viewerSite?: string
  /** ROI names available for per-ROI queries, in a sensible display order. */
  rois: string[]
  /**
   * The dataset's region shells exist but have no names, so a region is asked for by its
   * **segment id** — `RoiMeshRequest.rois` then carries ids, and `rois` above stays empty.
   *
   * A neuroglancer precomputed directory with meshes and no segment-properties sidecar: FlyWire's
   * neuropil bucket is one. Stated rather than inferred from an empty `rois`, which is also what
   * a sidecar that has not landed yet looks like — and a picker that turned into a text field for
   * the first second of every session would take a half-typed entry with it.
   */
  regionsById?: true
  /**
   * The non-overlapping subset of `rois`, when the source knows it.
   *
   * Per-ROI synapse counts nest — a synapse in `LO(R)` is also counted in its parent `OL(R)`
   * — so anything that *sums* ROI counts has to restrict itself to a set that tiles the
   * volume, or it silently double counts and reports totals larger than the neuron has
   * synapses. Undefined means "not known yet", which is a different answer from "empty" and
   * callers are expected to say so rather than sum anyway.
   */
  primaryRois?: string[]
  /**
   * Which group each primary region sits in, where the source publishes a hierarchy.
   *
   * The level *above* the primary set — `EB`, `FB`, `NO` and `PB` are all `CX` — which is what
   * lets a map of a hundred and forty-four regions be read a system at a time instead of hunted
   * across. Keyed by region rather than listed by group because both surfaces need it that way:
   * a filter asks "what is this one in", and the group list is the unique values.
   *
   * A region absent from this has no group, which is a real answer: hemibrain lists `AL(L)` and
   * `GNG` directly under the dataset root. Undefined altogether means the source published no
   * hierarchy, and the control that would filter by it is simply not offered.
   */
  roiSuper?: Record<string, string>
  /** Neuron statuses present in this dataset, for status filters. */
  statuses: string[]
  /**
   * What a connection carries beyond `weight`, where the source has looked.
   *
   * Undefined means *not known* — a source with no such thing, or one that has not finished
   * finding out — which is a different answer from an empty list, and a picker offering nothing
   * for the first must not tell anybody the dataset has none. Gated by
   * `capabilities.edgeProperties`; neuPrint learns it in discovery.
   */
  edgeProperties?: readonly EdgeProperty[]
  neuronCount?: number
  /** e.g. "v1.2.1" — surfaced so results are attributable to a dataset version. */
  version?: string
}

export type ConnectionDirection = 'outputs' | 'inputs'

/**
 * Accept only neurons whose `field` carries one of `values`.
 *
 * Separate from `typePattern`/`instancePattern` rather than folded into them, for two reasons
 * that pull the same way. It names the **property**, so it reaches whatever schema discovery
 * found — `class`, `hemilineage`, `superclass` — where those two are hardcoded to the only two
 * fields anyone had needed. And in its default (literal) form it compiles to an `IN` list,
 * which neuPrint has indexed; the equivalent regex alternation expresses the same set and
 * forces a scan of every `:Neuron` in the dataset.
 *
 * An empty `values` matches **nothing**, not everything. This is the opposite of the pattern
 * fields above and is deliberate: a pattern is a filter that narrows a population, so empty
 * means "do not narrow", while this is a lookup of a named set, so empty means there is
 * nothing to look up. A source implementing this must not silently return the whole dataset.
 */
export interface LabelMatch {
  /** Neuron property to test. Any column of the dataset's neuron schema. */
  field: string
  /** Labels to accept. Empty matches nothing. */
  values: readonly string[]
  /**
   * Treat each value as a regex rather than as a literal.
   *
   * Literal is the default because a label is text somebody copied out of a result — `SMP001(a)`
   * and `5-HT` carry regex metacharacters, and reading those as syntax turns a lookup into a
   * different question with no error to say so. Under `regex`, each value is matched with the
   * same anchored, whole-string semantics `typePattern` has, so the two agree.
   */
  regex?: boolean
  ignoreCase?: boolean
}

export interface FindNeuronsRequest {
  datasetId: string
  /**
   * Labels *replacing* the dataset's own, when a source is wired to the Dataset node.
   *
   * A source that has its own annotation (neuPrint's are properties on the neuron) ignores this;
   * one that reads them from a table uses it instead of the table its spec names. Threaded here
   * rather than resolved from the dataset id, because a source has no view of the graph and the
   * chain is a fact about the wiring rather than about the dataset.
   */
  annotations?: DatasetAnnotations
  /**
   * The query itself: a list of `{field, operator, value}` rows, ANDed.
   *
   * Replaces `typePattern`, `instancePattern`, `statuses` and `minSize`, which were neuPrint's
   * own fields spelled as an interface. Every other backend paid for that: a **Min size** box on
   * a card whose datastack publishes no size, a `status` default of `Traced` filtering on a
   * column CAVE does not have, an **In ROI** dropdown of eighty real neuropils that narrowed
   * nothing. All three answered with a wrong count rather than an error.
   *
   * A row names a field of the dataset's **own** neuron schema, so what can be asked is what the
   * backend publishes — see `filterRows.ts` for the model and for the two lowerings every source
   * is expected to use rather than reimplement.
   *
   * Empty or absent means no narrowing at all, which is a real answer and a costly one: it is an
   * unbounded `MATCH (n:Neuron)`. The node above decides whether to warn about that; a source
   * honours it.
   */
  rows?: readonly FilterRow[]
  /** Exact (or regex) match of one property against a set of labels. */
  labels?: LabelMatch
  /**
   * Exactly these neurons, by id.
   *
   * Not expressible through `labels`, which compiles to a list of *string* literals — against
   * an integer property that matches nothing, silently. An empty array present means **no
   * neurons**, never "no filter": an unconfigured node firing an unbounded `MATCH (n:Neuron)`
   * at a shared production Neo4j is a hazard, not a default.
   */
  neuronIds?: readonly NeuronId[]
  /**
   * ROI the neuron must innervate.
   *
   * **Not a row, and it cannot be one.** In neuPrint a region is not a column: a neuron carries
   * one boolean property per ROI it innervates, so the test is `n.\`LO(R)\` IS NOT NULL` and the
   * name appears in no neuron schema. A field list driven by the schema therefore cannot offer
   * it, which is why this stays a named axis of its own — gated, on the card, by whether the
   * source can actually answer it rather than by whether `DatasetInfo.rois` is non-empty. Those
   * two came apart on CATMAID, whose volume list fills the picker while `findNeurons` could not
   * read it.
   */
  roi?: string
  /**
   * Which neurons the dataset means — the checkboxes on the dataset node, **OR-ed**.
   *
   * **Not rows, and the reason is only partly `roi`'s.** A region cannot be a row because it is
   * not a column; these could all be spelled as rows by whoever builds the request. Two things
   * stop them. The question is asked at the *dataset* rather than at the query — a few
   * checkboxes standing for every query below them — and lowering them to rows at each of those
   * call sites is the same clause written several times, which is how two of them come to
   * disagree. And `rows` are **ANDed**, where these are ORed among themselves: `traced` plus
   * `typed` means proofread *or* named, which no list of ANDed rows can say.
   *
   * A filter naming a column the dataset does not publish is dropped rather than compiled — see
   * `resolvePopulation`. That errs towards too many rows rather than none, which is the
   * direction somebody can see, and the dataset node warns about it at edit time.
   *
   * An explicit `status` row **removes the `traced` disjunct** — see `findNeuronsCypher`. The row
   * is the more specific statement of the two, and a dataset-level default that could contradict
   * it into zero rows is the failure that got the old `Traced` default removed from this
   * interface in the first place.
   */
  population?: readonly PopulationFilter[]
  limit?: number
  signal?: AbortSignal
}

/**
 * What every request naming a dataset carries.
 *
 * `datasetRequest` in `nodes/lib/datasetParam.ts` is the one projection of a `DatasetValue` onto
 * this, so a call site cannot supply the id and forget the labels that go with it.
 */
export interface DatasetRequest {
  datasetId: string
  /**
   * Labels replacing the dataset's own.
   *
   * Absent means the dataset uses whatever its backend publishes. A source is expected to honour
   * this: `CaveSource` reads it at every query that names a neuron.
   */
  annotations?: DatasetAnnotations
}

/**
 * A dataset request a user-supplied edge set can answer instead of the backend.
 *
 * `edges` is read by the funnel in `data/queries.ts` and by **no source**, which is the whole
 * difference from `annotations`: a chain changes what a backend's own query *returns*, where
 * this replaces the query. So it sits on its own interface rather than on `DatasetRequest` — a
 * backend implementing `findNeurons` or `fetchSkeletons` has no business being handed a field
 * nothing in it can honour, and `connectivityRequest` is correspondingly the only projection
 * that supplies one.
 */
export interface EdgeAnswerableRequest extends DatasetRequest {
  edges?: DatasetEdges
  /**
   * Where an attached edge list says what it had to leave out — rows with a blank id or a weight
   * that is not a number. Honoured by the funnel in `data/queries.ts`, never by a source.
   */
  onWarn?: (message: string) => void
}

export interface ConnectivityRequest extends EdgeAnswerableRequest {
  neuronIds: NeuronId[]
  direction: ConnectionDirection
  minWeight?: number
  /**
   * Restrict every weight to these regions, and drop a connection left with nothing.
   *
   * Absent means the whole neuron, which is what every caller before this asked for. Present,
   * a row's `weight` is the number of synapses **inside** the named regions rather than the
   * connection's total — measured on male-cns body 10005, whose edges touching `LAL(L)` carry
   * 13,071 synapses of which 9,344 are actually in it, so the two readings differ by a third
   * and only one of them can be called "connectivity in LAL(L)".
   *
   * Gated by `capabilities.connectivityRois`. A source that cannot answer it must not silently
   * return whole-neuron weights: that is a wrong number wearing the right column name.
   */
  rois?: readonly string[]
  /**
   * One row per (pair, region) instead of one row per pair, with a `roi` column naming it.
   *
   * Meant as a **decomposition** — the rows are the connection taken apart, not new rows added
   * beside it — and `minWeight` is applied to the connection *before* the split for that reason
   * (see `connectivityCypher`), so turning this on never changes which partners are found.
   *
   * **How exact that is depends on the dataset, and it was measured rather than assumed.** Over
   * 20,000 sampled connections per dataset, summing the primary-region parts against the
   * connection's own weight:
   *
   *   male-cns:v1.0      256,276 synapses, 0 outside every primary region
   *   manc:v1.2.1        385,947 synapses, 7
   *   hemibrain:v1.2.1   274,844 synapses, 1,104   (0.4%, on 2.2% of connections)
   *   optic-lobe:v1.1    317,276 synapses, 2,746   (0.9%, on 4.7% of connections)
   *
   * So the primary set tiles male-CNS and MANC and very nearly tiles the other two: a small
   * number of synapses sit in no primary region at all and are **dropped** by a split over that
   * set. neuprint-python meets the same gap and buckets it under a synthetic `"NotPrimary"`
   * name; nothing here invents a region, so the shortfall is a documented loss rather than a row
   * claiming to be somewhere. Below a percent, and in the other direction from the failure that
   * matters — regions that *nest*, which double count, and which is what `rois` carrying a
   * non-overlapping set is for.
   */
  splitByRoi?: boolean
  /**
   * Properties of the connection to return beside `weight`, by name — one column each, after
   * `weight` and before `roi`, named as the dataset names them.
   *
   * Gated by `capabilities.edgeProperties`, for `rois`' reason: a source without them would
   * ignore the field and hand back a table missing columns the node had advertised. Under the
   * region options a property is read out of each region's own breakdown, never repeated from
   * the connection — see `EdgeProperty.perRegion` — and a connection with no breakdown of it
   * answers null.
   */
  edgeProperties?: readonly string[]
  signal?: AbortSignal
}

/**
 * How many synapses a neuron has in total, for turning a connection weight into a fraction.
 *
 * **The denominator is the whole question here, and the two available answers differ by more
 * than a factor of two.** On male-cns body 10005 (AOTU019, Traced) the outgoing weights sum to
 * 23,423 over every partner and to 9,324 over partners neuPrint labels `:Neuron` — the rest
 * goes to unnamed fragments below the segmentation threshold. Both are correct answers to
 * different questions, so the basis rides on the request and the node says which it used.
 *
 * Gated by `capabilities.synapseTotals`, and one `side` per request rather than both at once
 * because a normalisation only ever needs one: dividing by the postsynaptic neuron's input
 * total never asks what its outputs were.
 */
export interface SynapseTotalsRequest extends EdgeAnswerableRequest {
  neuronIds: NeuronId[]
  /** `inputs` totals incoming synapses, `outputs` outgoing. The same word `direction` uses. */
  side: ConnectionDirection
  basis: SynapseTotalsBasis
  signal?: AbortSignal
}

/**
 * Which synapses the denominator counts.
 *
 * `all` is every synapse the neuron makes, whether or not the thing on the other end was ever
 * reconstructed. `connected` counts only synapses onto partners the dataset considers real
 * neurons, which is the denominator used to compare edge weights **across** connectomes with
 * different proofreading rates — the whole reason this is a choice rather than a constant.
 */
export type SynapseTotalsBasis = 'all' | 'connected'

/**
 * The same totals, asked about **group keys** rather than about neurons.
 *
 * `PathStepRequest`'s question one query along, and it exists for that request's reason. A path
 * traversal runs on the collapsed graph, so the denominator that turns one of its weights into a
 * fraction belongs to a whole population: `LC4 -> PLP1` divided by everything every PLP1 neuron
 * receives. The frontier carries the type *name*, not its members, so a per-neuron total cannot
 * answer it without first shipping every member id back out — on male-CNS a type of three
 * thousand neurons to get one number.
 *
 * **A separate method rather than a widened `fetchSynapseTotals`**, because the key column would
 * otherwise have to mean two things. That one answers in the source's own id dtype and is read
 * through `idText` (invariant 8); this one answers in the traversal's vocabulary, where a key is
 * a type name *or* an id-as-text and the two are already one union — `PathNode.key`. Same
 * capability flag: a source that publishes per-neuron totals can group them, and
 * `canTotalGroups` is what says whether it has.
 *
 * Both lists in one request for `PathStepRequest`'s reason — a collapsed frontier is a mix of
 * type names and the ids of neurons that have no type, and they arrive together.
 */
export interface GroupTotalsRequest extends EdgeAnswerableRequest {
  /** Cell types. Every neuron carrying one is summed into that type's total. */
  types?: string[]
  /** Neuron ids, each its own group. Keyed in the answer by the id as text. */
  neuronIds?: NeuronId[]
  /** `inputs` totals incoming synapses, `outputs` outgoing. `SynapseTotalsRequest`'s word. */
  side: ConnectionDirection
  basis: SynapseTotalsBasis
  signal?: AbortSignal
}

/**
 * One hop of a path traversal, over neurons or over cell types.
 *
 * Separate from `ConnectivityRequest` because the two answer different shapes and the
 * difference is the whole point of the node that uses this. Connectivity answers
 * *query-relative* per-neuron rows; a path step answers **already-aggregated edges between
 * group keys**, which is what lets the traversal run on the type graph.
 *
 * That aggregation has to happen in the backend rather than here. A type-level hop on
 * male-CNS touches every neuron of every frontier type — hundreds of thousands of synapse
 * groups — and collapses to a few hundred type→type rows. Doing it client-side would mean
 * downloading the former to compute the latter, per hop.
 *
 * The frontier arrives as two lists because a group key is a type *or* a neuron id: a neuron
 * with no type cannot be collapsed into one, so it stands as its own node. Passing the two
 * separately keeps both halves of the `WHERE` index-backed, where a
 * `coalesce(n.type, toString(n.bodyId)) IN [...]` would force a label scan.
 */
export interface PathStepRequest extends EdgeAnswerableRequest {
  /** Frontier cell types. Empty (or absent) when the traversal is at neuron level. */
  types?: string[]
  /** Frontier neuron ids — every neuron when not collapsing, the untyped ones when collapsing. */
  neuronIds?: NeuronId[]
  direction: ConnectionDirection
  /** Group by cell type before aggregating. False keeps one node per neuron. */
  collapseTypes: boolean
  /**
   * Discard edges whose *aggregated* weight is below this.
   *
   * Applied after the grouping, deliberately: at type level the threshold is a statement about
   * how much traffic runs between two populations, and applying it per synapse group first
   * would drop the many weak connections that add up to a strong pathway.
   */
  minWeight?: number
  signal?: AbortSignal
}

export interface AdjacencyRequest extends EdgeAnswerableRequest {
  sourceIds: NeuronId[]
  targetIds: NeuronId[]
  /** Aggregate per-neuron weights up to type level before building the matrix. */
  groupByType?: boolean
  /**
   * The edge property that fills a cell, summed like the weight — `weightAxonDendrite` for an
   * axon→dendrite matrix. Absent or `weight` is the connection's own weight. Gated by
   * `capabilities.edgeProperties`; see `ConnectivityRequest.edgeProperties`.
   */
  weight?: string
  signal?: AbortSignal
}

export interface RoiCountsRequest {
  datasetId: string
  neuronIds: NeuronId[]
  rois?: string[]
  signal?: AbortSignal
}

/** Which neurons' somata. */
/** What `DataSource.planSkeletons` is told: the neurons about to be fetched one at a time. */
export interface SkeletonPlanRequest {
  datasetId: string
  neuronIds: readonly NeuronId[]
  signal?: AbortSignal
}

export interface SomaRequest extends DatasetRequest {
  neuronIds: readonly NeuronId[]
  signal?: AbortSignal
}

export interface GeometryRequest {
  datasetId: string
  /**
   * Labels replacing the dataset's own — see `FindNeuronsRequest.annotations`.
   *
   * Geometry carries an attribute row per item, and that row is what every 3D colour encoding
   * reads. Without this a Meshes node would advertise the chain's columns and hand back the
   * datastack's, which is invariant 3 across the seam.
   */
  annotations?: DatasetAnnotations
  neuronIds: NeuronId[]
  /**
   * Target triangle count for the whole set, for sources with levels of detail. The source
   * picks the finest level that fits; **a source with one level ignores it**.
   *
   * That last clause is the whole of why `downsample` exists beside it. This knob can only ever
   * choose among what a publisher already built, so on graphene — which publishes supervoxel
   * fragments at one resolution and nothing coarser — it had no levels to choose between, and
   * the CAVE source honoured it by quietly clustering vertices instead. One control meaning
   * "pick a level" on one dataset and "recompute the geometry" on the next is the kind of thing
   * a reader can only discover by measuring, which is how it was in fact discovered.
   */
  triangleBudget?: number
  /**
   * How much geometry to keep: a factor, `'auto'`, or nothing.
   *
   * `'auto'` is what the Meshes node sends by default and means *as much detail as a 3D view can
   * draw* — each mesh reduced only as far as the scene's triangle ceiling requires, and not at
   * all where it already fits. A **number above 1** is somebody overriding that with a ratio:
   * roughly `1 / n` of each mesh's triangles. **Absent** is full resolution, which is what a
   * caller not drawing a scene wants and what the node sends for an explicit `1`.
   *
   * Automatic is not a factor because no factor is right for two datasets at once — `Reduction`
   * carries the measurement.
   *
   * Unlike `triangleBudget` this is not a hint a source may decline; `fetchMeshesFor` is the seam
   * that makes that true rather than hoped for. **Per mesh, from its own triangle count**, so a
   * set is not reduced by whichever neuron in it is largest. Clustering is approximate, so what
   * arrives is near what was asked; `MeshDetail.downsample` reports the factor achieved.
   *
   * It rides on the *request* rather than being applied to the result because a graphene mesh is
   * assembled from hundreds of fragments, and reducing them where they already are is what avoids
   * holding a second full-resolution copy of every neuron — see `decimateParts`. The cost of that
   * choice is that it is part of the geometry cache key, so changing it re-fetches.
   */
  downsample?: number | 'auto'
  /**
   * Called as work lands, with a 0..1 fraction and an optional phase note.
   *
   * Geometry fetches are the only things in Coda slow enough for a progress indicator to be
   * worth anything, and they are slow *per body* — so the source has to report, because the
   * node calling it only knows that one long await is outstanding.
   */
  onProgress?: (fraction: number, note?: string) => void
  /**
   * Ignore any geometry already held for these ids and read them again.
   *
   * **Clear Cache** on the node, reaching `geometryCache.ts` — the same job `CachedTableSpec`'s
   * flag of this name does for the persistent table store. A fact about *this run*, never about
   * the document: it must not be saved, must not travel to whoever you send the graph to, and
   * must not take part in the provenance key.
   */
  refresh?: boolean
  /**
   * When the geometry being returned was actually read from a server.
   *
   * Wired to `ctx.reportFetched`, so a card fed from the session cache can say `cached 12m ago`
   * rather than passing off a held copy as a fresh read. Same contract and same name as
   * `CachedTableSpec.onFetched`: the stored time for a hit, `Date.now()` for a fresh read.
   */
  onFetched?: (at: number) => void
  /**
   * Say that this request will cost something the caller should know about, without refusing it.
   *
   * Wired to `ctx.warn`, and the reason it crosses the seam at all is that the cost is a fact
   * about the *backend* rather than about the node: a hundred neurons is one query against
   * neuPrint's ready-made skeletons and about fifty thousand requests against graphene meshes.
   * The node cannot know that, and the source cannot reach the card, so the number that used to
   * be a per-source refusal (`MAX_MESH_NEURONS`, `MAX_CATMAID_SKELETONS`) travels back this way
   * instead.
   *
   * Called before the work starts, so the warning is on the card while there is still something
   * to cancel. Repeats collapse at the far end, so a source may say it from inside a loop.
   */
  onWarn?: (message: string) => void
  /**
   * Hand back a partial answer as bodies land, so the scene fills instead of appearing at once.
   *
   * The same shape this call will eventually resolve to, holding a subset of the items **in the
   * order the full answer will use** — the node wires it straight to `ctx.publish`, and the
   * renderer keys items positionally, so an out-of-order partial would tear down and rebuild
   * every `BufferGeometry` after it. `cachedGeometry`'s `onPartial` satisfies that by
   * construction and rate-limits the calls; a source should not be inventing its own.
   *
   * Only the fan-out fetches call it. `fetchSynapses` inherits it through `SynapseRequest` and
   * never will: a synapse cloud is one query for the whole set, so there is no arrival to report
   * until there is an answer.
   */
  onPartial?: (partial: SkeletonsValue | MeshesValue) => void
  /**
   * Which of the dataset's skeleton routes to take, or absent for the source's own preference.
   *
   * One of `SkeletonRouteId`, and the same string `DataSource.skeletonSourcesFor` offered — see
   * `data/skeletonRoutes.ts`. Absent is not a synonym for the preferred one: it says *nobody
   * chose*, which is what lets a source fall back when the route it would rather take turns out
   * to answer for nothing (CAVE's skeleton service against a datastack whose cache is empty).
   *
   * **A route this dataset does not have is an error, never a substitution.** A Skeletons node
   * pinned to `published` and then repointed at a dataset with no published skeletons must say
   * so; quietly answering with the other route is the same failure a column picker makes when it
   * substitutes a column, and here it would silently swap a traced reconstruction for a chunk
   * decomposition in an NBLAST.
   *
   * Only read by `fetchSkeletons`. `fetchMeshes` has the same choice and it is simply **not
   * exposed** — `CaveSource.fetchMeshes` already prefers a flat pyramid over graphene without
   * asking anybody, which is the same decision made silently. One optional field read by one of
   * the two fetches is cheaper than a second request type; the mesh half is a control away.
   */
  skeletonSource?: SkeletonRouteId
  signal?: AbortSignal
}

/**
 * One neuron set's synapses, with the partner on the far side of each named.
 *
 * `SynapseRequest` minus `unit`, which has no meaning here: a row is a connection by
 * construction, so there is nothing for the caller to choose. Deliberately not a subtype of it
 * either — an optional `unit` that was ignored would be a field a reader could reasonably set
 * and then be wrong about.
 */
export interface SynapseLinksRequest extends GeometryRequest {
  /** Restrict to synapses of this polarity on the *queried* neuron. Undefined returns both. */
  polarity?: 'pre' | 'post'
  /** Drop synapses below this per-synapse confidence — `SynapseRequest.minConfidence`'s scale. */
  minConfidence?: number
}

/**
 * Which end of a connection a synapse point is drawn at: the presynaptic site or the
 * postsynaptic one. Two coordinates a few tens of nanometres apart on neuPrint and CAVE; one
 * connector node on CATMAID, which answers both with it.
 */
export type SynapseLocation = 'pre' | 'post'

/**
 * What a synapses-between request asks to be drawn: one end, or `'both'` — the point at the
 * presynaptic site and the postsynaptic one beside it in `PARTNER_POSITION_COLUMNS`.
 *
 * `'both'` exists for a question about *each* end, which compartment of which neuron it sits on.
 * One coordinate for two arbours is right most of the time and wrong exactly where an axon and a
 * dendrite interdigitate, which is the case such a question is about. **A source with one
 * position per synapse answers it with that one and no partner columns** (CATMAID's connector,
 * a Custom table), so the caller reads the columns' absence rather than a capability: which ends
 * arrived is a fact about the value.
 */
export type SynapseDraw = SynapseLocation | 'both'

/** The end a point is drawn at for a request — `'both'` draws the presynaptic one. */
export function drawnEnd(location: SynapseDraw): SynapseLocation {
  return location === 'post' ? 'post' : 'pre'
}

/**
 * Every synapse from one neuron set onto another — neuprint-python's `fetch_synapse_connections`.
 *
 * **Directed, and bound at whichever ends are given.** `sourceIds` are presynaptic and `targetIds`
 * postsynaptic, and a source narrows the query at the server on every bound end rather than
 * fetching one side's whole cloud and filtering: with both bound, on neuPrint that is the
 * difference between walking the SynapseSets of one pair and resolving every partner of a large
 * cell (57,034 rows on male-CNS body 10003), and on CAVE it is one query that stays under the row
 * cap where the one-sided read may not. An absent end is "any partner" (see the fields).
 *
 * A row is **one connection between two synapses** by construction, which is why there is no
 * `unit` here: a T-bar onto three densities of the same target is three rows, and grouping rows by
 * `(neuronId, partnerId)` reproduces the connection weight. `SynapseLinksRequest`'s reasoning.
 *
 * A list that is present but **empty** answers an empty cloud rather than "every partner" — asking
 * nothing answers nothing, the rule `Find Neurons` follows. Neither end bound is refused outright;
 * see `asksForNoSynapses`.
 */
export interface SynapsesBetweenRequest extends DatasetRequest {
  /**
   * Presynaptic neurons, or **absent for any** — every synapse onto `targetIds`, which is
   * `fetch_synapse_connections(None, targets)`. Absent and empty are different answers: an empty
   * list binds the end to nothing and the cloud is empty.
   */
  sourceIds?: NeuronId[]
  /** Postsynaptic neurons, or absent for any — every synapse `sourceIds` make. */
  targetIds?: NeuronId[]
  /** Which end's coordinate each point takes. Required: it decides what is drawn. */
  location: SynapseDraw
  /**
   * Drop a connection when **either** synapse scores below this — `SynapseRequest.minConfidence`'s
   * scale, and both ends because that is what `fetch_synapse_connections` does (its
   * `SynapseCriteria` is applied to `ns` and to `ms`). A source that cannot honour it says so
   * through `onWarn`.
   */
  minConfidence?: number
  onProgress?: (fraction: number, note?: string) => void
  onWarn?: (message: string) => void
  signal?: AbortSignal
}

/**
 * Whether a synapses-between request has nothing to ask — an end bound to an empty list — and a
 * refusal for one bound at neither end.
 *
 * Both ends open is the whole connectome's synapse table, which no source should be asked for by
 * accident; neuprint-python refuses it too (`fetch_synapse_connections` asserts one criteria). One
 * function so the four sources cannot disagree about which of the three cases is which.
 */
export function asksForNoSynapses(
  req: Pick<SynapsesBetweenRequest, 'sourceIds' | 'targetIds'>,
): boolean {
  if (req.sourceIds === undefined && req.targetIds === undefined) {
    throw new Error('Synapses between two sets needs sources, targets or both.')
  }
  return req.sourceIds?.length === 0 || req.targetIds?.length === 0
}

export interface SynapseRequest extends GeometryRequest {
  /** Restrict to synapses of this polarity. Undefined returns both. */
  polarity?: 'pre' | 'post'
  /**
   * Drop synapses whose per-synapse confidence is below this, or absent for all of them.
   *
   * **Not a weight**, which is what this field was called until the two came apart in the open:
   * every backend read it as its own confidence column, and the node offered it as an integer
   * defaulting to 1 — so on neuPrint the default compiled to `s.confidence >= 1` against a score
   * in 0..1, which on `male-cns:v1.0` body 10001 returned 13,617 of 19,597 synapses and not one
   * presynaptic site, and on hemibrain returned about a thousandth of the cloud.
   *
   * The scale is the backend's own and there is no normalising it: neuPrint's `confidence` is a
   * predictor score in 0..1, CAVE's is whatever its table's score column holds (FlyWire's
   * `cleft_score` runs to a few hundred and is conventionally cut at 50), CATMAID's is a tracer's
   * 1..5. So the node says which scale is in front of you rather than pretending one exists.
   *
   * **A source that cannot honour it must say so through `onWarn`**, not drop it quietly. Two do:
   * a CAVE datastack whose synapse table declares no score column (every one but FlyWire — Aedes
   * has `size`, which is not a confidence), and the mock, which has none at all.
   */
  minConfidence?: number
  /**
   * What one returned row must count — see `data/synapseUnits.ts`, which holds the measurements.
   *
   * **Required, where `skeletonSource` one field up is optional, and the difference is where the
   * choice can be made.** A skeleton route is a live question about a bucket, so a source is the
   * only thing that can settle it and absent means "you decide". A synapse unit varies with
   * nothing: `DataSource.synapseUnits` is a static list, so the caller can resolve it before
   * asking, and `resolveSynapseUnit` at that one door is what refuses a unit the source cannot
   * serve. Making the field required is what keeps the door the only way in — a source is handed
   * a decision rather than re-deriving one, which is what three of the four were doing while
   * discarding the answer.
   */
  unit: SynapseUnitId
}

export interface RawQueryRequest {
  datasetId: string
  query: string
  signal?: AbortSignal
}

export interface ViewerSceneRequest {
  datasetId: string
  signal?: AbortSignal
}

export interface PlaceSegmentsRequest extends ViewerSceneRequest {
  segments: readonly string[]
}

/** Where a published scene puts one neuron, and the colour it publishes for it. */
export interface SegmentPlacement {
  /** The name of the scene's layer holding it; absent for the dataset's own segmentation layer. */
  readonly layer?: string
  /** `#rrggbb`. */
  readonly color?: string
}

/**
 * How much geometry to spend on one body.
 *
 * One definition, no second spelling — invariant 8's rule for the id vocabulary, applied to a
 * seam that grew three spellings on the day it was introduced (here, `fetchCoarseMesh`'s
 * parameter, and a local union in the component). A third level added here would have typechecked
 * in both of the others while neither handled it.
 */
export type GeometryDetail = 'coarsest' | 'fine'

export interface CoarseGeometryRequest {
  datasetId: string
  neuronId: NeuronId
  /**
   * How much geometry to spend on this one body. `'coarsest'` — the default, and what a list of
   * rows asks for — is the cheapest level the source has. `'fine'` is one deliberate look at one
   * neuron: Explore's hover preview, which draws it four times the size of a row's tile.
   *
   * **Only a source with a pyramid can honour it, and the rest are not failing to.** A published
   * multi-resolution mesh has levels to trade against, so `'fine'` raises the triangle budget
   * `chooseLod` reads and a genuinely finer body comes back. CAVE's `graphene://` route answers
   * a level-2 chunk skeleton, whose resolution is a property of the chunk graph, and CATMAID
   * already returns the whole traced arbor — for those two there is nothing finer to ask for and
   * the enlargement is the raster alone. So this is a *budget*, not a promise, and a source that
   * ignores it is answering correctly rather than degrading.
   */
  detail?: GeometryDetail
  signal?: AbortSignal
}

/**
 * The cheapest drawable form of one neuron, in nanometres, in whichever shape the source has.
 *
 * A union rather than one shape, because the two backends that can answer this at all cannot
 * answer it in the same currency. A published mesh pyramid has a coarsest level; a `graphene://`
 * segmentation has no levels at all — one neuron is several hundred supervoxel fragments at full
 * resolution — but its level-2 chunk graph is two small requests, so for those datastacks a
 * skeleton is the only cheap representation in existence. Making a source fake the other one
 * means either meshing a skeleton or decimating a mesh into a tree, both of which are work done
 * to satisfy a type rather than to draw a picture.
 *
 * `kind` is required on both arms rather than inferred from which field is present: a source
 * that forgot it would otherwise be a silent fall-through to the mesh branch and an empty tile.
 */
export type CoarseGeometry =
  | {
      kind: 'mesh'
      /** xyz interleaved. */
      positions: Float32Array
      indices: Uint32Array
    }
  /**
   * `SkeletonGeometry` exactly, so the L2 reader's and CATMAID's decoder both hand their output
   * straight over — see `CaveSource.fetchCoarseGeometry`. `radii` is what the thumbnail strokes
   * its widths by; `id` rides along unused, which is still cheaper than a second shape for the
   * same thing. The mesh arm above is *not* `MeshGeometry` for the mirror-image reason:
   * `MeshResult` keys on `neuronId` and `MeshGeometry` on `id`, so reusing either would mean
   * renaming a field at the seam rather than passing a value through it.
   */
  | ({ kind: 'skeleton' } & SkeletonGeometry)

/**
 * The source has a picture of this neuron and declined to fetch it.
 *
 * Distinct from `undefined`, which is every other way there is nothing to draw — the dataset
 * publishes nothing cheap, the id is not in the store, a request failed. The difference is not
 * academic on a flat mesh store: `thumbnailCeiling` is what keeps a 107 MB body out of a list of
 * rows, and on a dataset whose ordinary bodies are megabytes it is the *common* reason a tile is
 * blank rather than a rare one. Folded into `undefined` a blank tile can only draw the same glyph
 * as an unmeshed neuron and say nothing; kept apart it can say which.
 *
 * `kind` for the same reason the geometry arms carry one: the three travel as one union, so a
 * caller that forgets this case is a compile error rather than a fall-through to the mesh branch.
 *
 * It deliberately carries **no byte figure**. Which ceiling applied is a fact about the source's
 * format, the number is a constant this layer would have to restate, and no reader of a
 * thumbnail wants a megabyte count — what they want to know is that asking again will not help.
 */
export interface CoarseRefusal {
  kind: 'refused'
  reason: 'too-large'
}

/**
 * The schema of a source with nothing to say about a kind of table but its ids — a bucket of
 * geometry, a scene. One spelling, for invariant 8's reason.
 */
export const ID_ONLY: TableSchema = tableSchema(column(ID_COLUMN_NAME, 'str'))

/**
 * Nothing at all, the base a source that answers a few questions spreads its own over — so a key
 * `SourceCapabilities` gains later starts refused there rather than missing.
 */
export const NO_CAPABILITIES: SourceCapabilities = {
  rawQuery: false,
  skeletons: false,
  meshes: false,
  synapses: false,
  neuronIndex: false,
  paths: false,
  viewerScene: false,
  roiSummary: false,
  roiCounts: false,
  roiFilter: false,
  connectivityRois: false,
  edgeProperties: false,
  synapseTotals: false,
  roiMeshes: false,
}

export interface SourceSchemas {
  /** Output of findNeurons. Must include a `neuronId` column. */
  neurons: TableSchema
  /** Output of fetchConnectivity. */
  connectivity: TableSchema
  /** Output of fetchRoiCounts. */
  roiCounts: TableSchema
  /** Per-skeleton and per-mesh attributes — what 3D encodings colour by. */
  morphology: TableSchema
  /** Per-synapse attributes, one row per point. */
  synapses: TableSchema
}

export interface SourceCapabilities {
  rawQuery: boolean
  skeletons: boolean
  meshes: boolean
  synapses: boolean
  /**
   * Whether the whole per-neuron attribute table can be fetched at once, which is what the
   * Explore widget searches. A source without it can still be queried by pattern; it just
   * cannot be browsed.
   */
  neuronIndex: boolean
  /**
   * Whether the source can answer one hop of a path traversal with the aggregation already
   * done — see `PathStepRequest`. A source without it can still be queried for connectivity;
   * the Paths node simply refuses rather than silently falling back to a client-side
   * aggregation whose cost is the thing this exists to avoid.
   */
  paths: boolean
  /**
   * Whether the source publishes a neuroglancer scene for its datasets — the curated state
   * an external viewer can be pointed at. Independent of `meshes`: the mock generates
   * geometry in the browser and has no bucket for anyone else to read.
   */
  viewerScene: boolean
  /**
   * Whether the source can describe a dataset's *regions* without being asked about neurons —
   * per-ROI traced-vs-total synapse counts, and region-to-region connectivity.
   *
   * Separate from `meshes` and from `fetchRoiCounts`, which both need a neuron id list. These
   * are facts about the whole volume, which is why they can answer a dataset node with
   * nothing else wired to it. A source without them makes the two ROI nodes refuse with a
   * message rather than fall back to summing a per-neuron fetch, which would mean downloading
   * the entire connectome to compute a figure the server already publishes.
   */
  roiSummary: boolean
  /**
   * Whether the source can break one neuron's synapses down by region.
   *
   * Separate from `roiSummary`, which is a fact about the whole *volume* and needs no neuron
   * ids. This is the per-neuron one — and it is a capability rather than a required method
   * because CAVE has no answer to it at all: FlyWire's neuropil assignments are a reference
   * table on synapses, so a per-region count means reading a neuron's synapses and grouping
   * them, which is the work its connection roll-up exists to avoid.
   *
   * It was a required method until the second real backend arrived, and the cost of that
   * showed up two levels away: `out.profile` fetches its regions in a `Promise.all` beside two
   * connectivity queries, so one rejection took all three down and every tile on the card
   * reported an error — on a neuron whose connectivity had loaded perfectly well.
   */
  roiCounts: boolean
  /**
   * Whether a neuron query can be narrowed to a **region**.
   *
   * Separate from every other ROI capability, and from `DatasetInfo.rois` above all, because
   * those two came apart and produced a silent wrong answer. CATMAID's `volumeList` fills `rois`
   * with eighty real neuropils so the ROI Viewer can draw them — and answering "which skeletons
   * are in this volume" needs a spatial query it has no bulk endpoint for. Find Neurons' region
   * picker read the *list*, so it offered eighty options that narrowed nothing and returned a
   * result too large to look wrong.
   *
   * A populated list is therefore not the question a card should ask. This is.
   */
  roiFilter: boolean
  /**
   * Whether a connectivity query can be restricted to regions, and split by them.
   *
   * Separate from `roiCounts`, which breaks one *neuron's* synapses down by region. This is the
   * same question asked of a *connection*, and the two come from different places: neuPrint
   * stores the per-region breakdown on the `ConnectsTo` relationship itself (`w.roiInfo`), so a
   * split costs nothing extra, while a source whose regions live on synapses would have to read
   * every synapse to answer. Declining is therefore the honest answer for CAVE and CATMAID, not
   * a gap — and it has to be declined rather than approximated, because returning whole-neuron
   * weights under a `roi` column is a wrong number with the right name on it.
   */
  connectivityRois: boolean
  /**
   * Whether a connection carries properties beyond its `weight` that a query can return.
   *
   * neuPrint's `ConnectsTo` does — `weightHP` and `weightHR` on most datasets, and on fish2 the
   * synapse count broken down by the compartment at each end (`weightAxonDendrite`, …). Which
   * ones is per dataset and is `DatasetInfo.edgeProperties`; this says only whether asking can
   * work at all. CAVE and CATMAID count synapse rows into a connection, so there is nothing on
   * one but the count, and they decline.
   */
  edgeProperties: boolean
  /**
   * Whether the source can report a neuron's total synapse count, for normalising weights.
   *
   * Both bases of `SynapseTotalsBasis` or neither: a source that can only answer one of them
   * would make `Normalize by` a control whose options silently mean different things per
   * dataset. neuPrint answers both from properties it already publishes and from one aggregate
   * over the relationships it already has.
   */
  synapseTotals: boolean
  /**
   * Whether the source publishes a *mesh* per region — the neuropil shells themselves.
   *
   * Separate from `roiSummary`, which is the numbers, because the two are published in
   * different places and a source can plausibly have one without the other: neuPrint serves
   * the summaries from a cached endpoint and the geometry from another, and mushroombody
   * answers the first with zero rows. Separate from `meshes` for the reason `roiSummary` is
   * separate from `fetchRoiCounts` — that one needs a neuron id list, and this is a fact about
   * the volume, which is what lets it answer a dataset node with nothing else wired.
   */
  roiMeshes: boolean
}

export interface DataSource {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly capabilities: SourceCapabilities
  /** Default schemas, used before a dataset is chosen and by sources with one shape. */
  readonly schemas: SourceSchemas
  /**
   * Schemas for one dataset, when they differ.
   *
   * neuPrint datasets do not share a neuron schema — hemibrain has `cellBodyFiber`, manc
   * has `hemilineage` — so a single static shape would either lie or under-report. Must
   * stay synchronous for the same reason `schemas` is: inference runs on every graph
   * mutation and cannot await. A source that is still learning should return its default
   * and start discovery in the background rather than block.
   *
   * **Still learning means returning `this.schemas` itself**, not a copy of it. That object
   * identity is the only signal a caller has that the answer is a fallback rather than this
   * dataset's own shape, and `discoveredNeuronSchema` reads it: the contents are legitimately
   * identical for a dataset publishing only the canonical columns, so nothing else can tell the
   * two apart. A source returning a fresh equivalent object would make every such caller believe
   * discovery had landed — silently, and forever.
   */
  schemasFor?(datasetId: string): SourceSchemas

  listDatasets(signal?: AbortSignal): Promise<DatasetInfo[]>
  /** Cached, synchronous. Undefined until `listDatasets` has resolved at least once. */
  peekDatasets(): DatasetInfo[] | undefined
  peekDataset(datasetId: string): DatasetInfo | undefined
  /**
   * Why a dataset that ought to be in the listing is not — where the listing found out.
   *
   * **A listing that drops what it could not read knows something no caller can reconstruct.**
   * `CaveSource` asks every specced datastack for its materializations and tolerates a refusal,
   * which is right: one datastack an account cannot read must not empty the picker. But the node
   * pointed at *that* datastack then failed with `no dataset "(none)" on CAVE. Available: …` and
   * a list of somebody else's datasets — a message that describes the symptom, names nothing that
   * could be acted on, and reads as a bug in Coda. The reason was three frames away and thrown
   * out: a `403` naming the dataset, the terms of service that gate it and the form that lifts
   * them.
   *
   * Takes a dataset id **or** the family key it would be built from (`minnie65_public`), because
   * the case that needs this most is the one where the id could not be resolved at all — no
   * materialization is known, so there is no `datastack:version` to ask about. Each source splits
   * the ref at its own edge, `ids.ts`' rule one level up.
   *
   * Synchronous and network-free: `validate` reads it on every graph mutation. `undefined` is the
   * ordinary answer and means *nothing is known*, which is not the same as "it is fine" — a
   * listing that has not run yet answers it too.
   */
  whyDatasetMissing?(ref: string): string | undefined

  /**
   * The credential this source's requests are made under now, or undefined where it holds none.
   * Absent on a source that needs none. What a replayed failure is keyed on (`ReplayedFailures`):
   * a refusal is a fact about a token, and signing in should ask again at once.
   */
  credential?(): string | undefined

  findNeurons(req: FindNeuronsRequest): Promise<TableValue>
  /**
   * Every neuron in a dataset with every scalar property, cached.
   *
   * Separate from `findNeurons` despite overlapping with `findNeurons({})` because the two
   * have opposite economics: a find is a fresh query the user asked for, while this is a
   * once-per-dataset bulk download whose whole point is to be reused. Implementations are
   * expected to cache it and to deduplicate concurrent callers.
   */
  neuronIndex?(req: NeuronIndexRequest): Promise<TableValue>
  fetchConnectivity(req: ConnectivityRequest): Promise<TableValue>
  /**
   * Per-neuron synapse totals, to `SYNAPSE_TOTALS_SCHEMA`.
   *
   * Optional and gated by `capabilities.synapseTotals`. Asked about the ids that appear in a
   * connectivity result rather than about the ones that were queried, so an id here may be
   * something the source does not consider a neuron at all — a fragment on the far end of an
   * edge. Such an id gets a **null** total rather than a zero: zero is a neuron with no
   * synapses, and dividing by it would silently produce an infinity where the honest answer is
   * "this denominator is not known".
   */
  fetchSynapseTotals?(req: SynapseTotalsRequest): Promise<TableValue>
  /**
   * The same totals summed per group key, to `GROUP_TOTALS_SCHEMA`.
   *
   * Optional and gated by `capabilities.synapseTotals` **and** by the method's own presence —
   * `canTotalGroups`, for the reason `canTracePaths` gives about `fetchPathStep`. A source can
   * publish per-neuron totals and not have implemented the grouped form; refusing there is what
   * keeps the Paths node's card and its run agreeing.
   *
   * A group with no answer contributes **no row**, `fetchSynapseTotals`' rule and for its
   * reason: absent means "not known", where a zero divides into an infinity.
   */
  fetchGroupTotals?(req: GroupTotalsRequest): Promise<TableValue>
  /**
   * One hop of a path traversal, aggregated to `PATH_STEP_SCHEMA`.
   *
   * Optional, and gated by `capabilities.paths`. The result is an edge list between *group
   * keys*, not between neurons — see `PathStepRequest` for why the grouping belongs on this
   * side of the seam.
   */
  fetchPathStep?(req: PathStepRequest): Promise<TableValue>
  /** Every line says what it is (`AdjacencyMatrix`): Links reads the lines, never a label. */
  fetchAdjacency(req: AdjacencyRequest): Promise<AdjacencyMatrix>
  /**
   * Per-neuron, per-region synapse counts.
   *
   * Optional and gated by `capabilities.roiCounts`. A source without it makes the ROI Counts
   * node decline at edit time, and Profile draw every tile but the regions one.
   */
  fetchRoiCounts?(req: RoiCountsRequest): Promise<TableValue>

  /**
   * Per-ROI traced-vs-total synapse counts, to `ROI_COMPLETENESS_SCHEMA`.
   *
   * Optional and gated by `capabilities.roiSummary`. Asks nothing about neurons, so it
   * answers a dataset node on its own.
   */
  fetchRoiCompleteness?(req: RoiSummaryRequest): Promise<TableValue>
  /**
   * Region-to-region connectivity, to `ROI_CONNECTIVITY_SCHEMA`.
   *
   * Long form — one row per ordered ROI pair — rather than a matrix, for the same reason
   * `fetchRoiCounts` is long: the reshape needs a *measure* chosen, and which measure to draw
   * is the node's question rather than the source's. Same call `roiCounts` makes.
   */
  fetchRoiConnectivity?(req: RoiSummaryRequest): Promise<TableValue>

  /**
   * One mesh per region, as an ordinary `MeshesValue`.
   *
   * Optional and gated by `capabilities.roiMeshes`. A `MeshesValue` rather than a new kind
   * because that type already pairs geometry with one attribute row per item, which is exactly
   * one row per region — so the region's name, whether it is primary, and anything else known
   * about it ride in the attribute table, where every colour encoding already knows how to
   * find them.
   *
   * **Geometry is nanometres, like everything else here.** A source whose meshes arrive in
   * voxels has to scale them, or the shells sit a whole factor away from the neurons anyone
   * draws beside them — with nothing failing, because both sets are internally consistent.
   */
  fetchRoiMeshes?(req: RoiMeshRequest): Promise<MeshesValue>

  /**
   * Cheapest geometry for a single neuron, for a thumbnail.
   *
   * Resolves `undefined` when the dataset has no *cheap* representation, and that refusal is
   * the load-bearing part: a browsable list wants ~10 kB per row, and a dataset publishing
   * only full-resolution meshes would hand back several megabytes each. Returning undefined
   * says "draw a placeholder" rather than quietly downloading 25 neurons at full detail to
   * fill one page of a list.
   *
   * `CoarseRefusal` is the same placeholder with a reason attached — see its own note. A source
   * that has no ceiling of its own never returns one, and a caller may treat it as `undefined`.
   */
  fetchCoarseGeometry?(
    req: CoarseGeometryRequest,
  ): Promise<CoarseGeometry | CoarseRefusal | undefined>

  /**
   * The neuroglancer scene a dataset publishes, verbatim.
   *
   * Returned unedited on purpose — `neuroglancer/scene.ts` decides what to change, and it is
   * the same decision for every backend. Resolves `undefined` when the dataset publishes
   * none, which is a legitimate answer rather than an error: the mock has no bucket at all.
   * Implementations are expected to cache the result, including the undefined, since this is
   * called from a `cheap` node that re-runs on every restyle.
   */
  fetchViewerScene?(req: ViewerSceneRequest): Promise<NgScene | undefined>

  /**
   * Which of the published scene's layers each of these neurons belongs in, and its colour — for a
   * scene of **several** segmentations, where `segmentationLayerIndex`'s one target would put a
   * neuron in a volume that does not have it (a BigClust project spanning two connectomes). A
   * segment missing from the answer goes to the target layer, as it would without this method.
   * The answer is read by lookup and may hold more segments than were asked about.
   */
  placeSegments?(req: PlaceSegmentsRequest): Promise<ReadonlyMap<string, SegmentPlacement>>

  /**
   * Where each neuron's soma is, in nanometres — for anything that places a cell by its body
   * rather than its arbour: cortical depth and layer first (the Cortex gallery). A neuron with no
   * single soma (none recorded, or a merge holding two) is simply absent from the map. Optional:
   * only a source that publishes somata answers, and CAVE only for a datastack declaring a nucleus
   * table.
   */
  somaPositions?(req: SomaRequest): Promise<Map<NeuronId, readonly [number, number, number]>>

  /** Morphology. Optional: a source may expose connectivity without geometry. */
  fetchSkeletons?(req: GeometryRequest): Promise<SkeletonsValue>
  /**
   * Say which neurons are about to be asked for one at a time, before asking.
   *
   * For a caller that fetches a neuron per request so each draws as it lands — the Cortex
   * gallery's wall. Where choosing a route means a per-neuron lookup, a source answers it here for
   * the whole set in one go, and the single-neuron fetches that follow ask nothing: CAVE's skeleton
   * service checks `exists` per call otherwise, and that endpoint is rate-limited. Optional, and
   * only ever an optimisation — a caller that skips it, or whose plan fails, gets the same skeletons.
   */
  planSkeletons?(req: SkeletonPlanRequest): Promise<void>
  /**
   * The skeleton routes *this dataset* has, best first.
   *
   * **Synchronous, and `undefined` means "not known yet"** — `capabilitiesFor`'s contract, and
   * for the same reason: this is read from `inferOutputs`/`validate` on every graph mutation, so
   * an implementation may start a probe but must never await one (invariant 2). It must fire
   * `reportSourceLearned` when the probe lands, or a dropdown offering one route keeps offering
   * one route for the life of the session.
   *
   * An empty array is a different answer again: this dataset has no skeletons at all, which
   * `capabilitiesFor` already says and which a caller here should not have to re-derive.
   *
   * **Order is the preference `fetchSkeletons` will apply with no `skeletonSource` set**, so the
   * dropdown's "Automatic" can name what it will actually get. A source that keeps the two in
   * different files is one edit away from a control that lies.
   *
   * Optional, and absent means "one route, unnamed" rather than "none" — every source that
   * answers `fetchSkeletons` at all has at least one. Implementing it is what buys the node its
   * dropdown; not implementing it costs only that.
   */
  skeletonSourcesFor?(datasetId: string): readonly SkeletonProvenance[] | undefined

  /**
   * Whether this dataset's meshes come in levels of detail, from whatever peeks have landed.
   *
   * `undefined` means nobody has looked yet, which is most of a fresh session — the same three
   * states `skeletonSourcesFor` has and for the same reason: this reads memoised probe results
   * and may not await one (invariant 2). It is what the Meshes node's `Detail` control asks, so
   * that a budget with no levels to spend it on is drawn as the dead control it is rather than
   * as a knob that silently does something else.
   */
  meshLevelsFor?(datasetId: string): boolean | undefined
  /**
   * What *this dataset* can do, where it differs from the source.
   *
   * **Synchronous, and `undefined` means "same as the source"** — `schemasFor`'s contract, and
   * it is read from `validate` on every graph mutation, so an implementation may start a fetch
   * but must never await one.
   *
   * It exists because `capabilities` is per **source** and one source can serve datasets that
   * genuinely differ. CAVE is the case: a datastack's skeletons depend on whether its
   * chunkedgraph has an L2 cache, which six of thirteen do — so a flat `skeletons: false` told
   * every FlyWire-production user a falsehood, and a flat `true` would tell every Aedes user the
   * opposite one. Only the keys that differ need be returned.
   */
  capabilitiesFor?(datasetId: string): Partial<SourceCapabilities> | undefined
  /**
   * What **some** dataset of this source can do — the ceiling, read by `capabilityAnywhere`.
   *
   * A different question from the two above, and that is the whole reason it is a third member
   * rather than a tweak to either. `capabilities` and `capabilitiesFor` answer *"can this dataset
   * do X"*, which is live, per-dataset, and allowed to be unknown. This answers *"is X worth
   * offering for this source at all"* — asked by a surface choosing what to put in front of
   * somebody, so it has to be answerable with no dataset id and no probe. Static for that reason:
   * a property rather than a method, because there is nothing it could vary with.
   *
   * **Declare only the keys where some dataset can do more than `capabilities` claims**, and
   * never a key no dataset can serve — that is the one way to get this wrong, and it makes a
   * surface offer something that will never work. Absent means the source does not vary this way,
   * which is true of every source but CAVE; see `CAVE_CEILING` for the case it was written for.
   */
  readonly capabilitiesAnywhere?: Partial<SourceCapabilities>
  fetchMeshes?(req: GeometryRequest): Promise<MeshesValue>
  /**
   * What one row of this source's synapse clouds counts, best first.
   *
   * `skeletonSourcesFor`'s arrangement, minus the dataset — the unit is a property of the
   * backend's *transport* rather than of a bucket somebody published, so there is nothing for it
   * to vary with. **Order is the preference `fetchSynapses` applies with no `unit` set**, and it
   * is what the node's dropdown prints as "Automatic", so a source ordering its list one way and
   * branching the other would have a control that lies. `resolveSynapseUnit` reads both halves,
   * which is what keeps them from parting company.
   *
   * Required of any source implementing `fetchSynapses`, because "it returns synapses" is not an
   * answer to what a row of them is — see `data/synapseUnits.ts` for the three measurements that
   * make that the wrong question to leave unasked. Optional here for the reason
   * `skeletonSourcesFor` is: most sources answer no synapses at all, and a required field would
   * make every one of them declare something meaningless. Non-**empty** where it is declared,
   * though (`SynapseUnits`), so `[0]` always has an answer and there is no third state for two
   * readers to disagree about.
   */
  readonly synapseUnits?: SynapseUnits
  fetchSynapses?(req: SynapseRequest): Promise<PointsValue>
  /**
   * The same synapses, each one naming the partner across the cleft.
   *
   * **A second method rather than a widened `fetchSynapses`**, which is `fetchGroupTotals`'
   * arrangement and for the same two reasons. The unit differs — a row here is a *connection*,
   * where `fetchSynapses` under `sites` is a de-duplicated point — so one call cannot answer
   * both without the caller having to know which it got. And it is separately optional: most
   * sources need no implementation at all, because their `fetchSynapses` already carries
   * `partnerId`/`partnerType` from `CANONICAL_SCHEMAS`. Only neuPrint drops them (see
   * `neuprint/schema.ts`), and only neuPrint therefore implements this.
   *
   * The returned attributes are the **canonical** synapse schema — `neuronId`, `type`,
   * `partnerId`, `partnerType`, `polarity`, `weight` — so a consumer reads one shape whichever
   * route answered.
   *
   * Note what it costs, because it is not free and the caller should defer it: a presynaptic
   * site appears once per partner it drives, which on `male-cns:v1.0` body 10001 is 4,491 rows
   * against 1,015 sites. That is the *point* here — each row is a connection — but it means this
   * is the wrong cloud to measure a neuron with.
   */
  fetchSynapseLinks?(req: SynapseLinksRequest): Promise<PointsValue>
  /**
   * Every synapse from `sourceIds` onto `targetIds`, one row per synapse connection.
   *
   * **A third method, not `fetchSynapseLinks` with a partner list**, because it is answered by
   * different sources for different reasons. `fetchSynapseLinks` exists only because neuPrint
   * drops the partner columns, so only neuPrint implements it and the Topology viewer reads its
   * absence elsewhere as "the site cloud already names partners". This one narrows at the server
   * on both ends, which every source with synapses can do and each does its own way — a widened
   * `fetchSynapseLinks` implemented on CAVE would have told that viewer something false.
   *
   * The attributes are always `SYNAPSES_BETWEEN_SCHEMA`, whichever source answered, and are
   * **oriented rather than query-relative**: `neuronId` is the source and `partnerId` the target
   * whatever `location` says, with `polarity` naming the end the point is drawn at.
   */
  fetchSynapsesBetween?(req: SynapsesBetweenRequest): Promise<PointsValue>

  rawQuery?(req: RawQueryRequest): Promise<TableValue>
}

// ---------------------------------------------------------------------------
// Canonical schemas
// ---------------------------------------------------------------------------

/**
 * Coda's canonical column names. Sources are expected to map onto these where the
 * concept exists, and may add extra columns — nodes address columns by name, so a
 * source with richer columns just gives you more to pick from.
 */
/**
 * What one hop of a path traversal returns, whatever the source.
 *
 * Fixed rather than per-dataset, unlike the schemas above: this table is consumed by the
 * traversal, never by a column picker, and every column is something the traversal needs to
 * take its next step. A source with richer per-neuron columns has nowhere to put them here,
 * because a row may stand for hundreds of neurons.
 *
 * `sourceId`/`targetId` are null exactly when the key names a *type*, which is what tells the
 * caller whether to feed the key back as a type or as a neuron id. `pairs` is how many
 * neuron→neuron connections were merged into the row — the honest denominator for a
 * type-level weight, and 1 at neuron level.
 *
 * `sourceNeurons`/`targetNeurons` are how many *distinct* neurons stood behind each end of the
 * row, which is a different number from `pairs` the moment a population is not fully connected:
 * 60 LC4s onto 8 PLP1s is 60, 8 and up to 480 pairs. Both are 1 at neuron level. They are here
 * rather than derived because the aggregation that could count them has already happened by the
 * time the row arrives — `PathStepRequest`'s whole reason — and a client with only the row
 * cannot recover a distinct count from a sum.
 *
 * **They are exact per row and a lower bound per group key.** A group's neurons are counted
 * within one connection, and distinct counts from two connections cannot be unioned, so a
 * caller wanting "neurons behind this node" takes the maximum over the node's rows and knows it
 * may be under. Exactness there would mean a second grouping per hop, or shipping the member
 * ids this seam exists to avoid shipping.
 *
 * One constant, not a builder taking an id dtype. It *was* a builder, on the reasoning that the
 * dtype is a fact about the source: neuPrint's ids are exact as doubles where a CAVE root id is
 * not, so each named its own. That is no longer a thing a source varies — every id column here
 * is `str` — and the parameter had to go rather than default, because a builder still offering
 * `'i64'` is a way for the next source to reintroduce the rounding one call at a time.
 */
export const PATH_STEP_SCHEMA: TableSchema = tableSchema(
  column('source', 'str'),
  column('sourceType', 'str'),
  column('sourceId', 'str'),
  column('target', 'str'),
  column('targetType', 'str'),
  column('targetId', 'str'),
  column('weight', 'f64', 'synapses'),
  column('pairs', 'i64'),
  // Appended, not inserted: `tableFromCypher` maps by index, so the position of every column a
  // decoder already addresses has to survive — the rule stated above `CONNECTIVITY_ROI_COLUMN`.
  column('sourceNeurons', 'i64'),
  column('targetNeurons', 'i64'),
)

/**
 * The region column a split connectivity result carries, and the one spelling of its name.
 *
 * Shared rather than written at each end: the source builds the table and
 * `connectivityOutputSchema` advertises it, and a node that advertised `roi` while a source
 * filled `ROI` would leave every column picker downstream pointing at nothing — the failure
 * invariant 3 exists to prevent, one layer further out.
 */
export const CONNECTIVITY_ROI_COLUMN = 'roi'

/**
 * A connectivity schema with the region column appended.
 *
 * Appended rather than inserted so the columns a caller already addresses keep their positions;
 * nothing here is positional, but a decoder somewhere else is (`tableFromCypher` maps by index),
 * and a column that moves is the kind of change that type-checks.
 */
export function connectivitySchemaWithRoi(schema: TableSchema): TableSchema {
  if (schema.columns.some((c) => c.name === CONNECTIVITY_ROI_COLUMN)) return schema
  return tableSchema(...schema.columns, column(CONNECTIVITY_ROI_COLUMN, 'str'))
}

/** The property every connection has, and what every "which weight" control defaults to. */
export const WEIGHT_PROPERTY = 'weight'

/**
 * The edge property a "which weight" request names, or undefined for the connection's own.
 *
 * One spelling of "is this the default", which the funnel, the builder, the mock, the Adjacency
 * node and the Profile card all ask — an absent or blank weight and `weight` itself are the same.
 */
export function edgePropertyWeight(weight: string | undefined): string | undefined {
  return weight && weight !== WEIGHT_PROPERTY ? weight : undefined
}

/**
 * Columns for edge properties chosen by name, typed from what discovery learned.
 *
 * A name discovery has not seen — not yet, or not on this dataset — is typed `i64`, which is what
 * every edge property on every neuPrint dataset measured is. Shared by the sources that build the
 * table and the node that advertises it, so the two halves of invariant 3 take a dtype from one
 * place rather than each guessing.
 */
export function edgePropertyColumns(
  known: readonly EdgeProperty[] | undefined,
  names: readonly string[],
): ColumnSchema[] {
  return names.map((name) => column(name, known?.find((p) => p.name === name)?.dtype ?? 'i64'))
}

/**
 * A connectivity schema with the chosen edge properties appended, typed from what discovery
 * learned (`edgePropertyColumns`).
 *
 * Call it before `connectivitySchemaWithRoi`: that is the query's own order — properties after the
 * weight, the region last — and `tableFromCypher` maps by position. Hands the schema back by
 * identity when nothing was chosen, so the plain query's schema is untouched.
 */
export function connectivitySchemaWithEdgeProperties(
  schema: TableSchema,
  known: readonly EdgeProperty[] | undefined,
  names: readonly string[],
): TableSchema {
  const columns = edgePropertyColumns(known, names)
  return columns.length ? tableSchema(...schema.columns, ...columns) : schema
}

/**
 * Whether this dataset's connections can be asked for properties beyond their weight.
 *
 * `canSplitConnectivityByRoi`'s rule, and for its reason: an attached set *replaces* the query,
 * and a file of `pre, post, weight` carries nothing else — so the set removes the capability,
 * whatever the backend behind it publishes.
 */
export function canFetchEdgeProperties(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
): boolean {
  return edgeSetRemoves(source, datasetId, hasEdgeSet, 'edgeProperties')
}

/**
 * The rule behind both capabilities an attached edge set removes — `canTotal`'s arrangement for
 * the two totals predicates: two exported names, one sentence. An edge set refuses; an unresolved
 * source refuses nothing (`capabilityOf`'s rule, applied before the flag for `canTracePaths`'
 * reason: a cold Dataset socket is invariant 2's ordinary state, not a no); then the flag.
 */
function edgeSetRemoves(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
  capability: 'connectivityRois' | 'edgeProperties',
): boolean {
  if (hasEdgeSet) return false
  if (!source) return true
  return capabilityOf(source, datasetId, capability)
}

/** The refusal, one sentence for the card and the run. */
export function edgePropertiesRefusal(label: string): string {
  return `${label} publishes nothing on a connection beyond its weight`
}

/**
 * Why an attached edge set has no edge properties — one sentence for the card and both funnels,
 * `groupTotalsRefusal`'s arrangement. The card knows only that a set is attached; a funnel has
 * its name.
 */
export function edgeSetPropertiesRefusal(name?: string): string {
  return (
    `This dataset's connectivity comes from ` +
    `${name ? `the edge set "${name}"` : 'an attached edge set'}, which only records pre, ` +
    `post and weight. Use the plain weight here, or detach the edge set under ` +
    `\`Edge data\`.`
  )
}

/**
 * What `fetchSynapseTotals` returns: one row per neuron asked about, or none.
 *
 * A row per neuron **that has an answer**, and a caller is expected to read it as a lookup
 * rather than positionally — an id the source has never heard of is simply absent, which is how
 * "not known" is said without a sentinel that arithmetic would happily consume.
 *
 * The id column is `str`, `PATH_STEP_SCHEMA`'s rule and invariant 8's reason, and a constant
 * rather than a builder for that entry's reason.
 */
export const SYNAPSE_TOTALS_SCHEMA: TableSchema = tableSchema(
  column(ID_COLUMN_NAME, 'str'),
  column('total', 'i64', 'synapses'),
)

/**
 * What `fetchGroupTotals` returns: one row per group that has an answer.
 *
 * A group key is a type name or an id *as text* — `PathNode.key`'s union, which the traversal
 * already lives in — so the key column is `str` because half of what it holds was never a
 * number. That used to distinguish this from the two schemas above, which took an id dtype;
 * they are constants now too, and every id here is text. Read as a lookup, never positionally.
 */
export const GROUP_TOTALS_SCHEMA: TableSchema = tableSchema(
  column('key', 'str'),
  column('total', 'i64', 'synapses'),
)

/**
 * What either ROI summary needs: a dataset, and nothing else.
 *
 * Deliberately not carrying a `rois` filter, unlike `RoiCountsRequest`. Which regions are
 * summable is decided *from the answer* — see `primary` below — and a filter applied before
 * the rows exist would leave a caller unable to tell a region that was excluded from one the
 * dataset never had.
 */
export interface RoiSummaryRequest {
  datasetId: string
  signal?: AbortSignal
}

/**
 * The neuropil shells of a dataset.
 *
 * `rois` omitted means the dataset's primary set — the one that tiles the volume — rather than
 * every region it publishes. That default is the whole point: hemibrain lists 229 regions of
 * which 63 tile, and male-CNS 5,619 of which 144, so asking for "the regions" without
 * qualification and getting all of them would be thousands of requests for a picture in which
 * every shell is drawn inside another one.
 *
 * `onProgress` is here for the same reason `GeometryRequest` has it: this is slow *per region*,
 * and only the source knows how many have landed.
 */
export interface RoiMeshRequest {
  datasetId: string
  /** Which regions. Omitted means the dataset's primary set. */
  rois?: string[]
  onProgress?: (fraction: number, note?: string) => void
  signal?: AbortSignal
}

/**
 * Per-ROI synapse counts: how many belong to reconstructed neurons, against how many are
 * there at all.
 *
 * Fixed rather than per-dataset, like `PATH_STEP_SCHEMA`: every source that can answer this
 * answers it in exactly these terms, and there is nowhere for a richer one to put extra.
 *
 * Two columns carry the traps.
 *
 * **`primary` is the licence to sum.** A dataset's ROI list *nests* — hemibrain publishes
 * `AL(R)` and `AL-DA1(R)` as separate rows, and male-CNS publishes 5,412 rows that are mostly
 * medulla columns inside `ME(R)` — so adding the whole column up counts the same synapse
 * several times. Summing hemibrain's raw rows gives 21.0M presynaptic sites against a true
 * 9,428,400 over the 63 primary rows — a 2.2x overcount, and only the filtered figure agrees
 * with `Meta.totalPreCount` (9,496,606). Only `Meta.primaryRois` names a set that tiles the
 * volume, so the flag is set from
 * it and everything that totals anything filters on it first. Exactly the trap `roiInfo` sets
 * for the Profile widget's region bars, one level up.
 *
 * **The two fractions are null rather than zero where there is nothing to divide.** A region
 * with no synapses at all has *undefined* completeness, and `0` there would draw a confident
 * empty bar for a region nobody has looked at — the same reason `numeric()` exists in
 * `style/encoding.ts`.
 */
export const ROI_COMPLETENESS_SCHEMA: TableSchema = tableSchema(
  column('roi', 'str'),
  column('pre', 'i64', 'synapses'),
  column('post', 'i64', 'synapses'),
  column('totalPre', 'i64', 'synapses'),
  column('totalPost', 'i64', 'synapses'),
  column('preCompleteness', 'f64'),
  column('postCompleteness', 'f64'),
  column('primary', 'bool'),
)

/**
 * Region-to-region connectivity, one row per ordered pair.
 *
 * `count` and `weight` are both published and they are **not** the same measure in different
 * units: on hemibrain `AB(L)→BU(L)` reports `count: 13, weight: 3.11`, so weight is scaled or
 * normalised rather than additive. Both are carried because both are what the server said;
 * what a viewer should *label* the weight is a separate question, and until it is settled the
 * node that draws a matrix from this defaults to `count`, which is unambiguous.
 */
export const ROI_CONNECTIVITY_SCHEMA: TableSchema = tableSchema(
  column('source', 'str'),
  column('target', 'str'),
  column('count', 'i64'),
  column('weight', 'f64'),
)

/**
 * What a source says about each region mesh it hands back, one row per item.
 *
 * Deliberately small. `roi` is the identity, and `MeshGeometry.id` carries the same string —
 * and `primary` is the one qualifier a caller cannot work out for itself. Everything else the
 * ROIs widget shows is either derived from the geometry (volume, surface area) or lives in the
 * completeness table, and joining those in here would make one endpoint's answer depend on
 * another's having landed.
 *
 * A source with more to say may add columns; nodes address columns by name.
 */
export const ROI_MESH_SCHEMA: TableSchema = tableSchema(
  column('roi', 'str'),
  column('primary', 'bool'),
)

export const CANONICAL_SCHEMAS: SourceSchemas = {
  neurons: tableSchema(
    column('neuronId', 'str'),
    column('type', 'str'),
    column('instance', 'str'),
    column('status', 'str'),
    column('size', 'i64', 'voxels'),
    column('pre', 'i64', 'synapses'),
    column('post', 'i64', 'synapses'),
  ),
  connectivity: tableSchema(
    column('neuronId', 'str'),
    column('neuronType', 'str'),
    column('partnerId', 'str'),
    column('partnerType', 'str'),
    column('weight', 'i64', 'synapses'),
  ),
  roiCounts: tableSchema(
    column('neuronId', 'str'),
    column('type', 'str'),
    column('roi', 'str'),
    column('pre', 'i64', 'synapses'),
    column('post', 'i64', 'synapses'),
  ),
  morphology: tableSchema(
    column('neuronId', 'str'),
    column('type', 'str'),
    column('instance', 'str'),
    column('status', 'str'),
    column('size', 'i64', 'voxels'),
    column('points', 'i64'),
    // Nanometres, not voxels: geometry is normalised to physical units so meshes and
    // skeletons share a scene. See `data/units.ts`.
    column('cableLength', 'f64', 'nm'),
  ),
  synapses: tableSchema(
    column('neuronId', 'str'),
    column('type', 'str'),
    column('partnerId', 'str'),
    column('partnerType', 'str'),
    column('polarity', 'str'),
    column('weight', 'i64', 'synapses'),
  ),
}

/**
 * The attributes of a `fetchSynapsesBetween` cloud — one constant, every source.
 *
 * Canonical names so a 3D colour-by, Stack Neurons and Attach Attributes read it as they read a
 * Synapses cloud, but **oriented**: `neuronId`/`type` are always the presynaptic source and
 * `partnerId`/`partnerType` the postsynaptic target. `polarity` is the end the point was drawn at,
 * which is the one thing the `Location` control changes — so flipping it never re-points a column
 * downstream. `confidence` is that same end's score, null where the source has none.
 *
 * Constant rather than per source (`SourceSchemas`) because inference has to name it before a
 * source answers, and every source can fill all six: a CAVE type comes from the neuron index and
 * a CATMAID one from the label index, null for an unlabelled body.
 */
export const SYNAPSES_BETWEEN_SCHEMA: TableSchema = tableSchema(
  column('neuronId', 'str'),
  column('type', 'str'),
  column('partnerId', 'str'),
  column('partnerType', 'str'),
  column('polarity', 'str'),
  column('confidence', 'f64'),
)

/**
 * The postsynaptic site of a `location: 'both'` row, in the cloud's own nanometres — `partner`
 * because `partnerId` is the postsynaptic neuron on this schema. Last, so every column of
 * `SYNAPSES_BETWEEN_SCHEMA` keeps its position.
 */
export const PARTNER_POSITION_COLUMNS = ['partnerX', 'partnerY', 'partnerZ'] as const

const SYNAPSES_BETWEEN_BOTH_SCHEMA: TableSchema = tableSchema(
  ...SYNAPSES_BETWEEN_SCHEMA.columns,
  ...PARTNER_POSITION_COLUMNS.map((name) => column(name, 'f64', 'nm')),
)

/** The partner end's x, y and z, one entry per row, in `PARTNER_POSITION_COLUMNS` order. */
export type PartnerPositions = readonly [CellValue[], CellValue[], CellValue[]]

/** Three columns of `length` to fill row by row. */
export function partnerPositions(length: number): PartnerPositions {
  return [new Array(length), new Array(length), new Array(length)]
}

/**
 * A synapses-between attribute table: the six columns, plus the partner end's position when one is
 * handed over. The schema follows from what was handed over rather than from the request, so a
 * source cannot pick `'both'`'s schema and leave the columns out, or the reverse.
 */
export function synapsesBetweenTable(
  columns: Record<string, ColumnData>,
  partner?: PartnerPositions,
): TableValue {
  if (!partner) return makeTable(SYNAPSES_BETWEEN_SCHEMA, columns)
  const [partnerX, partnerY, partnerZ] = partner
  return makeTable(SYNAPSES_BETWEEN_BOTH_SCHEMA, { ...columns, partnerX, partnerY, partnerZ })
}

/** A cell read off the wire as a number, keeping an absent one absent rather than 0. */
export function numberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}

/**
 * The schema a source answers `location` with **when it has both ends** — one with a single
 * position answers `'both'` with `SYNAPSES_BETWEEN_SCHEMA` (see `SynapseDraw`).
 */
export function synapsesBetweenSchema(location: SynapseDraw): TableSchema {
  return location === 'both' ? SYNAPSES_BETWEEN_BOTH_SCHEMA : SYNAPSES_BETWEEN_SCHEMA
}

// ---------------------------------------------------------------------------
// Source registry
// ---------------------------------------------------------------------------

/**
 * Which of a dataset's two region lists `Primary regions only` names.
 *
 * One selector because the rule was written three times — the ROI picker's options, the ROI
 * Viewer's download, and the reason for it copied alongside each. `roiOptions`' own docstring
 * already recorded that shape happening once ("Written per node, both carried their own copy of
 * the rule *and* of the reason for it, which is the shape a third one would have inherited");
 * the third was duly inherited. It lives beside `DatasetInfo` because that is what owns both
 * lists, and `primaryRois`' declaration above is where the load-bearing half is already stated.
 *
 * **Absent stays empty rather than falling back to `rois`**, which is that declaration read
 * literally: a source that has not said which of its regions tile the volume has not said these
 * ones do. The two differ by a lot — male-CNS lists 5,619 regions against 144 that tile — so
 * this is a choice of vocabulary, never a filter over a list of roughly the same size.
 */
export function regionList(
  info: DatasetInfo | undefined,
  primaryOnly: boolean,
): readonly string[] {
  if (!info) return []
  return primaryOnly ? (info.primaryRois ?? []) : info.rois
}

/**
 * The backend behind a source id — a key of `BACKENDS`.
 *
 * The part before the colon, since a non-default deployment registers under a keyed id:
 * `neuprint:https://…` (see `sourceIdForServer`) and `catmaid:https://…` are still
 * neuPrint and CATMAID as far as which API answers them, which is the whole of what a reader of
 * this wants to know. `cave` and `mock` register once each and come back unchanged.
 *
 * Here, beside the registry that mints these ids, because the readers are in three layers that
 * cannot all see each other: a node's `validate` gates a refusal on it, the notebook exporter
 * gates an emitter on it, and `data/transforms/spaces.ts` decides a dataset's template space
 * with it. It began private to the exporter and moved once already; each move happened because
 * the alternative was a second spelling of the colon rule — which is the drift `backendName`'s
 * own comment records happening to the table it reads.
 */
export function backendOf(sourceId: string): string {
  const at = sourceId.indexOf(':')
  return at === -1 ? sourceId : sourceId.slice(0, at)
}

const sources = new Map<string, DataSource>()

export function registerSource(source: DataSource): DataSource {
  sources.set(source.id, source)
  return source
}

// ---------------------------------------------------------------------------
// "A source learned something" — the signal that inference is now out of date
// ---------------------------------------------------------------------------

const learnedListeners = new Set<(sourceId: string) => void>()

/**
 * Announce that a source has filled in something `inferOutputs` reads *synchronously* — a
 * dataset listing, a discovered schema.
 *
 * This exists because those two facts arrive asynchronously and inference must not await
 * (invariant 2). So inference runs against whatever is cached, degrades, and is never asked
 * again: nothing recomputes it when the answer finally lands. What that looked like was a
 * dataset node whose `version` is "Latest" — the id comes from `peekDatasets()`, which is empty
 * on a fresh session — inferring a Dataset type with *no dataset id*, so the Explore widget
 * downstream said "Connect a Dataset to browse its neurons" beside a pipeline that had just run
 * to completion. It recovered on any graph edit at all, which is the signature of stale
 * inference rather than of a broken widget.
 *
 * A separate channel rather than a return value, for the same reason `reportAuthFailure` is
 * one: the fact is learned deep inside a fetch that several unrelated callers may have started,
 * and `src/data` cannot import the store to push it anywhere.
 *
 * Fire it only for things inference reads. It is not a data-changed event — nothing here
 * invalidates a cached result.
 */
/**
 * What a source can do **for one dataset**, which is the only way capabilities should be read.
 *
 * `capabilities` is per source and `capabilitiesFor` is the per-dataset override; reading the
 * first directly skips the second. That matters because the two halves of a gate are usually in
 * different layers — `validate` refuses at edit time and `evaluate` at run time — so a reader
 * that bypasses the override makes them disagree, with nothing type-checking the pair. Six
 * readers did exactly that when the override was introduced.
 */
export function capabilityOf(
  source: DataSource | undefined,
  datasetId: string | undefined,
  capability: keyof SourceCapabilities,
): boolean {
  if (!source) return true
  const forDataset = datasetId ? source.capabilitiesFor?.(datasetId) : undefined
  return forDataset?.[capability] ?? source.capabilities[capability]
}

/**
 * Whether **any** dataset of this source can do something — `capabilitiesAnywhere`'s reader.
 *
 * The question a surface asks when it is choosing what to *offer* rather than what to run, and
 * it is deliberately a separate function from `capabilityOf` rather than a third argument to it.
 * `capabilityOf` has about fifteen callers in `validate` and `evaluate`, every one of which wants
 * the per-dataset answer: a node that refuses is right to refuse on the dataset in front of it.
 * Passing a flag would put the wrong answer one typo away from all of them, where a name says
 * which question was asked.
 *
 * **A maximum, not an override**, which is why this is `||` and not `??`. `capabilitiesAnywhere`
 * is documented as naming only keys some dataset can do *more* of, and written as `??` that stayed
 * a convention nothing enforced: an entry saying `false` would have silently un-offered something
 * the source can serve, under a name promising the opposite. As a max it cannot, whatever anyone
 * declares.
 *
 * The fallback is `capabilities`, which is each source's **default** answer rather than a floor in
 * general: CAVE narrows it down to the safe answer and raises it per dataset, where precomputed
 * starts optimistic and narrows down (`PrecomputedSource`). Either way it is the right thing to
 * fall through to, since a source that declares no ceiling does not vary.
 *
 * Same rule as `capabilityOf` for an unresolved source: refuse nothing.
 */
export function capabilityAnywhere(
  source: DataSource | undefined,
  capability: keyof SourceCapabilities,
): boolean {
  if (!source) return true
  return Boolean(source.capabilitiesAnywhere?.[capability]) || source.capabilities[capability]
}

/**
 * The skeleton routes a dataset has, read the way `capabilityOf` reads a capability.
 *
 * It merges nothing — unlike `capabilityOf`, which has a per-dataset override to fold in — so
 * what it buys is the *seam*: `src/nodes` asks here rather than reaching into
 * `source.skeletonSourcesFor`, which is the same rule capabilities follow and for the same
 * reason, that a fact with three meanings should have one reader.
 *
 * Three answers and they are all different: `undefined` (a probe has not landed, or the source
 * names no routes — offer nothing and say nothing), `[]` (this dataset has no skeletons —
 * `capabilityOf(…, 'skeletons')` is the question to ask instead), and a list, best first.
 */
export function skeletonRoutesOf(
  source: DataSource | undefined,
  datasetId: string | undefined,
): readonly SkeletonProvenance[] | undefined {
  if (!source || !datasetId) return undefined
  return source.skeletonSourcesFor?.(datasetId)
}

/**
 * Whether a dataset's meshes have levels of detail, read the way `skeletonRoutesOf` reads a route
 * list — through the seam, so `src/nodes` never reaches into a source.
 *
 * Three states, and the third is the one that matters at edit time: `undefined` is "no peek has
 * landed", which must not be drawn as "no levels". A control that greys itself out for the first
 * second of every session is a control people learn to distrust.
 */
export function meshLevelsOf(
  source: DataSource | undefined,
  datasetId: string | undefined,
): boolean | undefined {
  if (!source || !datasetId) return undefined
  return source.meshLevelsFor?.(datasetId)
}

/**
 * The synapse units a source can deliver, read the way `skeletonRoutesOf` reads a route list.
 *
 * The seam, and only the seam: `src/nodes` asks here rather than reaching into
 * `source.synapseUnits`, which is the rule capabilities follow and for their reason — a fact with
 * several meanings should have one reader.
 *
 * **Two states, not `skeletonRoutesOf`'s three.** `undefined` means "nothing has said" — a Dataset
 * socket with nothing on it, or a source that serves no synapses — and there is no empty-list
 * state, because `SynapseUnits` is a non-empty tuple. That is deliberate: an `[]` a source could
 * declare would read as "offer nothing, say nothing" here and as a hard refusal in
 * `resolveSynapseUnit`, which is a clean-looking card and a confusing throw. Whether this dataset
 * has synapses at all is `capabilityOf(…, 'synapses')`.
 */
export function synapseUnitsOf(source: DataSource | undefined): SynapseUnits | undefined {
  return source?.synapseUnits
}

/**
 * Refuse a route this source has never heard of, in one sentence written once.
 *
 * **Three of the five sources did not read `skeletonSource` at all**, which is the gap this
 * closes: a Skeletons node pinned to `published` and repointed at a CATMAID project got the
 * tracing, labelled as the tracing, with nothing anywhere saying the choice had been dropped —
 * the exact silent swap `GeometryRequest.skeletonSource` forbids. Written per backend it was
 * three sources' worth of a rule nobody was obliged to implement, and two wordings of it in the
 * two that did.
 *
 * The **vocabulary** half only: whether this backend can ever serve that route. Whether *this
 * dataset* has it stays with the source, because that is a live question about a bucket or a
 * cache — `CaveSource.fetchSkeletons` still refuses a `published` route on a materialization
 * nobody flattened, and says which materialization.
 */
export function requireSkeletonRoute(
  label: string,
  requested: SkeletonRouteId | undefined,
  served: readonly SkeletonProvenance[],
): void {
  if (!requested || served.some((route) => route.id === requested)) return
  throw new Error(
    `${label} has no "${requested}" skeletons. It offers ` +
      `${served.map((route) => route.label).join(', ')}. Set the Skeletons node's ` +
      `\`Source\` back to "Automatic".`,
  )
}

/**
 * Whether a dataset can answer one hop of a path traversal.
 *
 * One predicate because the question has **three** readers in three layers — the Paths node's
 * `validate` (before a run), its `evaluate` (at the start of one) and `queries.ts` (at the hop
 * itself) — and they had already parted company: two required `paths` and the third only checked
 * that a method existed, so a source with `fetchPathStep` and `paths: false` was refused by the
 * node and accepted by the funnel. Inert only because the node happened to run first.
 *
 * It sits here rather than in `src/nodes` for `capabilityOf`'s own stated reason: a per-dataset
 * fact is useless to a reader that skips the resolver, and the readers are in different layers.
 * An attached edge set is a third input to the same gate — it *adds* the capability, because a
 * local edge list answers a hop that CAVE's API cannot.
 */
export function canTracePaths(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
): boolean {
  if (hasEdgeSet) return true
  /*
   * An unresolved source refuses nothing — `capabilityOf`'s own rule, and it has to be applied
   * *before* the method check rather than delegated to it. A Paths node whose Dataset socket
   * carries the declared `T.dataset()` fallback has no source to ask, which is invariant 2's
   * ordinary cold-session state; short-circuiting on `fetchPathStep` there reported "cannot
   * trace paths" on a node that is perfectly fine.
   */
  if (!source) return true
  return Boolean(source.fetchPathStep) && capabilityOf(source, datasetId, 'paths')
}

/**
 * Whether a connectivity query on this dataset can be restricted to regions and split by them.
 *
 * `canTracePaths`'s shape with the edge-set arm **inverted**, and that is the substance rather
 * than an omission. An attached edge set *replaces* the query — `connectivityFor` answers from
 * it and never asks the backend — and a file of `pre, post, weight` says nothing about where
 * along either neuron those synapses are. So the set does not add the capability the way it
 * adds `paths`; it removes it, whatever the backend behind the dataset could have done.
 *
 * Refusing is the only safe answer there. Falling through to the backend would put the
 * *server's* region breakdown under the *file's* weights, which is two connectomes in one table
 * with nothing on the card to say so — the failure `connectivityFor`'s "it refuses; it never
 * falls back" exists to prevent, arriving through a different door.
 */
export function canSplitConnectivityByRoi(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
): boolean {
  return edgeSetRemoves(source, datasetId, hasEdgeSet, 'connectivityRois')
}

/**
 * Whether this dataset can supply the denominators that turn a weight into a fraction.
 *
 * `canTracePaths`' arms rather than `canSplitConnectivityByRoi`'s: an attached edge set **adds**
 * this, and the inversion is a correction rather than a change of mind. The recorded reason for
 * refusing was that a file's weights over the backend's published totals is one connectome
 * divided by another — which is true, and is an argument about *whose* denominator, not about
 * whether there is one. An edge set totals its own weights perfectly well, and a weight out of
 * the file over a total out of the file is the one pairing that counts the same population twice.
 * Refusing it took normalisation away from Connectivity, Influence and Paths the moment somebody
 * attached a file, with nothing wrong to fix.
 *
 * What the set genuinely cannot answer is `SynapseTotalsBasis` — an edge list has no notion of a
 * partner being reconstructed, so `all` and `connected` are one number. That is said on the
 * control rather than here: `basisOptions` puts it on the two options as an `EnumOption.note`,
 * because a `validate` string is a *warning* at every reader and this graph is correct.
 */
export function canTotalSynapses(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
): boolean {
  return canTotal(source, datasetId, hasEdgeSet, 'fetchSynapseTotals')
}

/**
 * The rule both totals predicates apply, in one place.
 *
 * The two questions stay two exported names — that is what the three-layer funnel needs, and a
 * caller passing a method name would be spelling the seam at every call site — but the rule
 * itself is one sentence: an edge set answers for itself, an unresolved source refuses nothing,
 * and otherwise the capability and the method must both be there.
 */
function canTotal(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
  method: 'fetchSynapseTotals' | 'fetchGroupTotals',
): boolean {
  // `canTracePaths`' arm, and for its reason: the set answers the question itself, so what the
  // backend behind it publishes decides nothing. `synapseTotalsFrom` is the walk.
  if (hasEdgeSet) return true
  // An unresolved source refuses nothing — `capabilityOf`'s rule, applied before the method
  // check for `canTracePaths`' reason: a cold Dataset socket is invariant 2's ordinary state.
  if (!source) return true
  return Boolean(source[method]) && capabilityOf(source, datasetId, 'synapseTotals')
}

/**
 * What to say when a dataset cannot supply a denominator.
 *
 * One sentence, three throwers: the Paths node says it at edit time and again at the start of a
 * run, and `groupTotalsFor` says it if anything reaches the funnel without having asked. Written
 * per site it had already been written three ways, and the point of saying it twice on the node
 * is that the card and the run agree.
 */
export function groupTotalsRefusal(label: string): string {
  return (
    `${label} publishes no synapse totals, which \`Normalize\` needs to divide by. Untick ` +
    `\`Normalize\`, or use a dataset that has them.`
  )
}

/**
 * Whether this dataset can supply a denominator for a *group* — a cell type, or a lone neuron.
 *
 * `canTotalSynapses` with the method swapped — a second *predicate* rather than a second
 * spelling of the rule, which they share. The capability flag is shared too (a source that
 * publishes per-neuron totals can group them), but `fetchGroupTotals` is separately optional, and
 * a source that has the flag and not the method must refuse *before* the run rather than during
 * it. That is `canTracePaths`' recorded incident — a funnel that checked only for the method
 * accepted what the node had refused — with the two halves the other way round.
 */
export function canTotalGroups(
  source: DataSource | undefined,
  datasetId: string | undefined,
  hasEdgeSet: boolean,
): boolean {
  return canTotal(source, datasetId, hasEdgeSet, 'fetchGroupTotals')
}

/**
 * Whether this dataset can name the partner across each synapse.
 *
 * `canTotalGroups`' arrangement — the capability *and* the method, since a source may publish
 * synapses and still not resolve their partners, and neuPrint is the only one that does resolve
 * them. Here rather than in the widget that consumes it, which is the half the first version got
 * wrong: asked as `source.fetchSynapseLinks !== undefined` alone, a neuPrint dataset that
 * publishes no synapses at all reported that highlighting was available, and the click then met
 * an empty query.
 *
 * An unresolved source refuses nothing, `canTotal`'s rule and for its reason: a cold Dataset
 * socket is invariant 2's ordinary state, not an answer.
 */
export function canFetchSynapseLinks(
  source: DataSource | undefined,
  datasetId: string | undefined,
): boolean {
  if (!source) return true
  return Boolean(source.fetchSynapseLinks) && capabilityOf(source, datasetId, 'synapses')
}

/**
 * Whether this dataset can answer the synapses between two neuron sets.
 *
 * `canFetchSynapseLinks`' shape and for its reason — the method and the per-dataset capability
 * are two facts, and a source may publish synapses without implementing this. An unresolved
 * source refuses nothing.
 */
export function canFetchSynapsesBetween(
  source: DataSource | undefined,
  datasetId: string | undefined,
): boolean {
  if (!source) return true
  return Boolean(source.fetchSynapsesBetween) && capabilityOf(source, datasetId, 'synapses')
}

/**
 * `fetchMeshes`, with `downsample` guaranteed rather than hoped for.
 *
 * **`triangleBudget` is the cautionary tale this exists for.** Its contract said a source with one
 * level ignores it; nothing enforced that, and what "ignored" came to mean on graphene was a
 * source honouring it by *recomputing the geometry* — so one dropdown meant two different things
 * and nobody could tell which without measuring. `downsample`'s contract says the opposite, that
 * a source may not decline it, and a contract stated at a seam and honoured at four leaves is the
 * same arrangement that produced the first problem. `MockSource` already declines it silently.
 *
 * So the seam closes it, in the only two ways a seam can:
 *
 *  - **The fallback.** A source that returned meshes without reducing them gets them reduced here.
 *    Slower than doing it at the fetch — a graphene source reduces over the fragments, before the
 *    join, which is the whole reason the factor rides on the request — but *slower* is a different
 *    kind of answer from *ignored*, and only one of them is a bug somebody has to find.
 *  - **The receipt.** `MeshDetail.downsample` is stamped whatever route ran. Without it the case
 *    the control was written for — a flat bucket with one level, too big — reduced the geometry
 *    and put nothing on screen, because all three sources build `detail` only when `lod` is known
 *    and a flat bucket has no `lod`. `core/values.ts` says the field is on the value precisely to
 *    stop that, which made it the silent-thinning failure its own doc comment names.
 *
 * A source opts out of the fallback by reporting `detail.downsample` itself, which is how it says
 * it did the work already.
 */
export async function fetchMeshesFor(
  source: DataSource,
  req: GeometryRequest,
): Promise<MeshesValue> {
  if (!source.fetchMeshes) throw new Error(`${source.label} does not provide meshes`)
  const value = await source.fetchMeshes(req)
  const reduction = reductionFor(req.downsample, req.neuronIds.length, DEFAULT_TRIANGLE_BUDGET)
  if (!reduction || value.detail?.downsample !== undefined) return value

  const before = meshTriangleCount(value)
  const items = value.items.map((item) => {
    const reduced = applyReduction([item], reduction)
    return { ...item, positions: reduced.positions, indices: reduced.indices }
  })
  const triangles = items.reduce((n, item) => n + item.indices.length / 3, 0)
  const achieved = achievedDownsample(before, triangles)
  if (achieved === undefined) return value

  return {
    ...value,
    items,
    bounds: boundsOf(items.map((item) => item.positions)),
    // Spread rather than rebuilt field by field, so a fifth `MeshDetail` field survives this.
    detail: { lod: 0, levels: 1, ...value.detail, triangles, downsample: achieved },
  }
}

/**
 * A dataset that lists no neurons of its own — no table to enumerate them from, and nothing wired
 * to stand in for one. A fact about the dataset, not a failed request: a caller that only wanted
 * rows for ids it already holds (the Neuroglancer card's `Selected`) can keep the bare ids and say
 * nothing, where a retry would only fail the same way.
 */
export class NoNeuronListError extends Error {}

/**
 * Whether this source can hand back a neuron mesh for this dataset.
 *
 * `canFetchSynapseLinks`' sibling, and here for its reason: the method being optional and the
 * capability being per-dataset are two different facts, and a caller that asks only one of them
 * is wrong on some backend. Written in the widget instead, it was the same expression at a layer
 * that has no business knowing how a source declares itself.
 */
export function canFetchMeshes(
  source: DataSource | undefined,
  datasetId: string | undefined,
): boolean {
  if (!source) return false
  return Boolean(source.fetchMeshes) && capabilityOf(source, datasetId, 'meshes')
}

/** The same question for a skeleton, for the same reason. */
export function canFetchSkeletons(
  source: DataSource | undefined,
  datasetId: string | undefined,
): boolean {
  if (!source) return false
  return Boolean(source.fetchSkeletons) && capabilityOf(source, datasetId, 'skeletons')
}

export function reportSourceLearned(sourceId: string): void {
  for (const listener of learnedListeners) listener(sourceId)
}

/** Subscribe to `reportSourceLearned`. Returns an unsubscribe. */
export function subscribeSourceLearned(listener: (sourceId: string) => void): () => void {
  learnedListeners.add(listener)
  return () => learnedListeners.delete(listener)
}

export function getSource(id: string): DataSource | undefined {
  return sources.get(id)
}

export function requireSource(id: string): DataSource {
  const source = sources.get(id)
  if (!source) {
    throw new Error(
      `No data source "${id}" is registered. Available: ${[...sources.keys()].join(', ') || '(none)'}`,
    )
  }
  return source
}

export function allSources(): DataSource[] {
  return [...sources.values()]
}

/** Cooperative abort check for long synchronous loops inside a source. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
}

/** Await a delay that rejects on abort — used to simulate/absorb network latency. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal)
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    if (signal?.aborted) {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
