/**
 * The everything graph.
 *
 * Shared by every exporter rather than copied per language: this is a *graph*, and a second
 * copy is how two exporters end up being held to two different coverage bars.
 *
 * One fixture wiring up every node type that emits, because the five bundled examples all run
 * on synthetic connectomes and are refused by design — so without this the golden files would
 * cover nothing. Built in code rather than checked in as JSON so it cannot drift from the node
 * definitions: a param renamed in a definition changes the emitted cell here, and the golden
 * file shows it.
 *
 * It is deliberately not a workflow anybody would build. Coverage is the job; the branches
 * exist to reach node types, not to answer a question.
 *
 * **There is a graph per backend.** `everythingGraph` is neuPrint's, `caveGraph` CAVE's,
 * `customGraph` the Custom Dataset's and `catmaidGraph` CATMAID's — each its own document in both
 * languages, so a backend one language could not read (R refused CAVE until it had fafbseg) never
 * left another backend's golden empty.
 */

import type { CodaGraph, GraphEdge, GraphNode } from '../core/graph'
import { addEdge, addNode, emptyGraph } from '../core/graph'
import type { ParamValues } from '../core/node'
import { defaultParams } from '../core/node'
import { requireNodeDef } from '../core/registry'
import { encodeRows } from '../data/filterRows'
import { populationParams } from '../nodes/lib/populationParams'

interface Spec {
  id: string
  type: string
  params?: ParamValues
  /** Column and row on a coarse grid; only the x order reaches the notebook, via the notes. */
  col: number
  row?: number
}

/**
 * A node's params: its declared defaults, as `addNode` writes them — except the population
 * checkboxes (`populationParams`), which carry what a graph saved before they existed carries:
 * their `absentMeans`, off, as the loader writes it in for such a file.
 *
 * That exception is the one respect in which this graph is a saved document, and the unchanged
 * goldens are the proof it was built for: such a graph still exports exactly as it did. It used
 * to be made by writing every node's params verbatim, which worked only while contexts were
 * handed raw params — every other missing key was then filled by the exporters' own spread over
 * `defaultParams`. Contexts read declared defaults now (`withDefaults`), so the exception is
 * stated, and by name: every *other* `absentMeans` on these types would claim "saved before that
 * control too", which this graph never did.
 */
function paramsFor(spec: Spec): ParamValues {
  const def = requireNodeDef(spec.type)
  const declared = new Set((def.params ?? []).map((p) => p.id))
  const savedBefore = Object.fromEntries(
    populationParams()
      .filter((p) => declared.has(p.id))
      .map((p) => [p.id, p.absentMeans]),
  )
  return { ...defaultParams(def), ...savedBefore, ...spec.params }
}

function place(graph: CodaGraph, spec: Spec): CodaGraph {
  const node: GraphNode = {
    id: spec.id,
    type: spec.type,
    position: { x: spec.col * 260, y: (spec.row ?? 0) * 180 },
    params: paramsFor(spec),
  }
  return addNode(graph, node)
}

function wire(
  graph: CodaGraph,
  from: string,
  out: string,
  to: string,
  into: string,
): CodaGraph {
  const edge: Omit<GraphEdge, 'id'> = {
    source: from,
    sourceHandle: out,
    target: to,
    targetHandle: into,
  }
  return addEdge(graph, edge)
}

export function everythingGraph(): CodaGraph {
  let g = emptyGraph('Everything')
  g.meta = { ...g.meta, description: 'Every node type that emits, wired up once.' }

  const nodes: Spec[] = [
    { id: 'ds', type: 'dataset.hemibrain', col: 0, params: { version: 'v1.2.1' } },
    { id: 'desc', type: 'dataset.description', col: 0, row: 2 },
    {
      id: 'custom',
      type: 'dataset.neuprint',
      col: 0,
      row: 3,
      params: { server: 'https://neuprint.janelia.org', dataset: 'manc:v1.2.3' },
    },

    /*
     * The other families, wired to nothing. They share one generated emitter, so this is not
     * six copies of the same assertion: `mushroombody` carries no version in its dataset id at
     * all, and the legacy `neuron.dataset` reads its id from a param rather than from the
     * family table — both are branches of `resolveDatasetId` that `hemibrain` never reaches.
     */
    { id: 'malecns', type: 'dataset.malecns', col: 0, row: 4, params: { version: 'v1.0' } },
    { id: 'manc', type: 'dataset.manc', col: 0, row: 5, params: { version: 'v1.2.3' } },
    { id: 'optic', type: 'dataset.opticlobe', col: 0, row: 6, params: { version: 'v1.1' } },
    { id: 'fib19', type: 'dataset.fib19', col: 0, row: 7, params: { version: 'v1.0' } },
    { id: 'mb', type: 'dataset.mushroombody', col: 0, row: 8 },
    {
      id: 'legacy',
      type: 'neuron.dataset',
      col: 0,
      row: 9,
      params: { dataset: 'hemibrain:v1.1' },
    },

    {
      id: 'find',
      type: 'neuron.findNeurons',
      col: 1,
      /*
       * The rows the four legacy scalars used to fold into, written out. Identical rows, so the
       * golden did not move when they were deleted — which is the assertion that mattered while
       * removing them, and the reason this is spelled here rather than borrowed from
       * `test/findNeurons.ts`: a fixture read by the goldens should say what it asks for.
       */
      params: {
        filters: encodeRows([
          { field: 'type', op: 'matches', values: ['LC.*'] },
          { field: 'status', op: 'is', values: ['Traced'] },
          { field: 'size', op: 'ge', values: ['50000'] },
        ]),
        limit: 200,
      },
    },
    { id: 'ids', type: 'neuron.inputIds', col: 1, row: 1, params: { ids: '1001, 1002, 1003' } },
    {
      id: 'labels',
      type: 'neuron.idsFromLabel',
      col: 1,
      row: 2,
      params: { field: 'type', labels: 'DNp01\nDNp02', match: 'exact', status: 'Traced' },
    },
    {
      id: 'explore',
      type: 'neuron.explore',
      col: 1,
      row: 3,
      params: { query: 'status!=Traced pre>100', limit: 500, selection: ['1001', '1005'] },
    },
    {
      id: 'cypher',
      type: 'neuron.rawCypher',
      col: 1,
      row: 4,
      params: { query: 'MATCH (n:Neuron)\nWHERE n.pre > 1000\nRETURN n.bodyId, n.type' },
    },

    {
      id: 'conn',
      type: 'neuron.connectivity',
      col: 2,
      params: { direction: 'outputs', hops: 1, minWeight: 5 },
    },
    {
      id: 'conn2',
      type: 'neuron.connectivity',
      col: 2,
      row: 1,
      params: { direction: 'both', hops: 3, minWeight: 10 },
    },
    { id: 'adj', type: 'neuron.adjacency', col: 2, row: 2, params: { groupByType: true } },
    { id: 'roi', type: 'neuron.roiCounts', col: 2, row: 3 },
    // Both cached summaries, and `primaryOnly: false` on one of them deliberately: the filter
    // is the default, so leaving it on everywhere would let the branch that skips it rot.
    {
      id: 'roicomp',
      type: 'neuron.roiCompleteness',
      col: 2,
      row: 8,
      params: { primaryOnly: false },
    },
    {
      id: 'roiconn',
      type: 'neuron.roiConnectivity',
      col: 2,
      row: 9,
      params: { measure: 'weight' },
    },
    {
      id: 'paths',
      type: 'neuron.paths',
      col: 2,
      row: 4,
      params: { maxHops: 3, minWeight: 10, topN: 20, collapseTypes: false },
    },

    /*
     * Two Influence nodes, for the reason there are two NBLAST nodes: the emitter branches on
     * whether `Candidates` is wired, and one node would record only the branch it happened to
     * be. The second also carries a published denominator, which is the arm that emits a
     * `fetch_neurons` divisor rather than summing the fetched input list.
     */
    {
      id: 'infl',
      type: 'neuron.influence',
      col: 2,
      row: 10,
      params: { maxHops: 3, minWeight: 5, gain: 0.5 },
    },
    {
      id: 'inflPerQuery',
      type: 'neuron.influence',
      col: 2,
      row: 12,
      params: { maxHops: 2, perQuery: true },
    },
    {
      id: 'inflCand',
      type: 'neuron.influence',
      col: 2,
      row: 11,
      params: { maxHops: 4, gain: 0.75, denominator: 'all', frontierLimit: 500 },
    },

    /*
     * `Carry fields` on both collection nodes, and the two columns are chosen to cover the
     * branch each emitter has: `status` is an ordinary carry, and `type` is the one navis
     * refuses (it computes `type` itself), so the notebook's note-and-skip path is in the golden
     * beside R's plain assignment of both.
     */
    {
      id: 'skel',
      type: 'neuron.skeletons',
      col: 2,
      row: 5,
      params: { limit: 20, carry: ['status', 'type'] },
    },
    {
      id: 'mesh',
      type: 'neuron.meshes',
      col: 2,
      row: 6,
      params: { limit: 10, carry: ['status'] },
    },
    { id: 'syn', type: 'neuron.synapses', col: 2, row: 7, params: { polarity: 'pre' } },
    /*
     * Attach Attributes on the reduced similarity matrix, which is the chain this node exists
     * for and the arm that matters here: the table keys on `label` rather than `neuronId`, so
     * `matchOn` is doing work and both cells emit a picked key instead of the fixed one
     * `Carry fields` emits three cards up. `columns` is left empty — every column, which is the
     * node's own rule and the opposite of the param's.
     */
    {
      id: 'attach',
      type: 'neuron.attachAttributes',
      col: 11,
      row: 3,
      params: { matchOn: 'label', columns: ['sim_mean', 'sim_max'] },
    },
    /*
     * A second instance, reaching the three things the first cannot. It is on the **synapse
     * cloud**, which is a frame in both languages rather than a NeuronList — Python writes
     * columns off an indexed frame where it otherwise calls `set_neuron_attributes`, and R
     * passes a column of ids where it otherwise passes `names()`. Its `columns` is **empty**,
     * which is this node's "every column" default. And the table it reads is a neuron table
     * carrying its own `neuronId`, which is the *left* key: the emitted cells must not assign
     * over the geometry's own id, and before `carryable` was shared they both did — the canvas
     * dropped it and neither golden could show the disagreement.
     */
    {
      id: 'attachPoints',
      type: 'neuron.attachAttributes',
      col: 11,
      row: 7,
      params: { matchOn: 'neuronId', columns: [] },
    },
    /*
     * A second Synapses node, for the reason there are two NBLAST nodes: both emitters branch on
     * this node's two new controls, and the first one takes neither. `synapseUnit` and
     * `minConfidence` are each a *divergence* note in one export and an argument in the other —
     * neuprint-python always de-duplicates and takes `confidence=`, neuprintr does neither — so
     * with only the default node the goldens pinned the branch that emits nothing.
     */
    {
      id: 'synLinks',
      type: 'neuron.synapses',
      col: 2,
      row: 8,
      params: { polarity: 'pre', synapseUnit: 'links', minConfidence: 0.8 },
    },
    /*
     * Synapses Between, twice for the Synapses pair's reason: both emitters branch on `location`
     * and on whether a floor is set, and a node on its defaults pins only the branch that emits
     * neither. The targets come from `labels` so the two ports carry two different frames.
     */
    { id: 'between', type: 'neuron.synapsesBetween', col: 2, row: 9 },
    {
      id: 'betweenPost',
      type: 'neuron.synapsesBetween',
      col: 2,
      row: 10,
      params: { location: 'post', minConfidence: 0.8 },
    },
    // One side open each way, and each fragments setting once: the open end labelled `:Neuron`
    // against a bare one, in both the notebook's `fetch_custom` cell and the R chunk.
    { id: 'betweenDown', type: 'neuron.synapsesBetween', col: 2, row: 11 },
    {
      id: 'betweenUp',
      type: 'neuron.synapsesBetween',
      col: 2,
      row: 12,
      params: { includeFragments: true },
    },

    /*
     * Two NBLAST nodes, for the reason there are two Select One nodes: the emitters branch on
     * whether a Target is wired, and one node would record only the branch that happens to be
     * an all-by-all. The symmetric one also takes the non-default `symmetry` so the golden
     * shows `nblast(x, x)` rather than `nblast_allbyall`, which is the substitution most
     * likely to go wrong unnoticed.
     */
    {
      id: 'nblast',
      type: 'neuron.nblast',
      col: 3,
      row: 5,
      params: { symmetry: 'mean', labelColumn: 'type' },
    },
    {
      id: 'nblastPair',
      type: 'neuron.nblast',
      col: 3,
      row: 6,
      params: { symmetry: 'none', resample: 0, useAlpha: true },
    },

    /*
     * Three Distance between nodes, one per branch of its emitter, which is the same argument the two
     * NBLAST nodes make. The methods reach genuinely different calls — `within` adds the
     * cable-overlap note that says where navis parts company, `centroid` drops `symmetry`
     * entirely — and the mesh one is the only node in this graph that makes the rtree note
     * appear, which is the one a reader has to act on before the cell will run at a usable speed.
     */
    {
      id: 'distance',
      type: 'neuron.distance',
      col: 3,
      row: 13,
      params: { method: 'nearest', statistic: 'mean', labelColumn: 'type' },
    },
    {
      id: 'distanceWithin',
      type: 'neuron.distance',
      col: 3,
      row: 14,
      params: { method: 'within', within: 2, report: 'fraction', symmetry: 'min' },
    },
    {
      id: 'distanceMesh',
      type: 'neuron.distance',
      col: 3,
      row: 15,
      params: { method: 'centroid' },
    },

    /*
     * One k-NN node, with a label column picked: that is the branch where the emitted frame
     * gains columns the notebook does not carry, so it is the one whose note has to appear.
     */
    {
      id: 'nblastKnn',
      type: 'neuron.nblastKnn',
      col: 3,
      row: 7,
      params: { k: 5, symmetry: 'mean', labelColumn: 'type' },
    },

    /*
     * The clustering trio, hung off the all-by-all NBLAST — which is the wiring it exists for,
     * and the only matrix in this graph that is square over one population. Two Cut nodes for
     * the reason there are two NBLAST nodes: the emitters branch on `mode`, and the two
     * branches are genuinely different calls (`cut_tree` against `fcluster`, `k =` against
     * `h =`), so one node would record only whichever happened to be the default.
     */
    /*
     * syNBLAST, off the synapse cloud. One node rather than two: its emitter branches on a
     * wired Target the same way NBLAST's does, but that branch is three lines of the same
     * closure — where NBLAST's is a different fastcore function — so the all-by-all is the
     * one worth recording and the pair is not.
     */
    {
      id: 'synblast',
      type: 'neuron.synblast',
      col: 3,
      row: 8,
      params: { symmetry: 'mean', polarityColumn: 'polarity', labelColumn: 'type' },
    },

    /*
     * Both cleaning nodes, and two of the first because its emitter's `method` is a three-way
     * branch that produces genuinely different fastcore calls — `resample_skeleton` returns
     * six arrays and interpolates the radii, `downsample_skeleton` returns four and gathers
     * them. One node would record whichever happened to be set. Same reasoning as the two
     * NBLAST nodes and the two Cut nodes.
     */
    {
      id: 'cleanskel',
      type: 'neuron.cleanSkeletons',
      col: 3,
      row: 9,
      params: { heal: true, healMaxDist: 10, smooth: 2, method: 'resample', spacing: 1 },
    },
    {
      id: 'cleanskeldown',
      type: 'neuron.cleanSkeletons',
      col: 3,
      row: 10,
      params: { method: 'downsample', factor: 4 },
    },
    /*
     * Simplify Skeletons three times, one per thinning call, since each is a different fastcore
     * function with a different argument (a factor, a distance, a squared distance). The pruning
     * rides along on two of them, once repeating and once not, so `coda_prune_twigs` and both
     * values of its `repeat` are recorded too.
     */
    {
      id: 'simplifyevery',
      type: 'neuron.simplifySkeletons',
      col: 3,
      row: 16,
      params: { prune: 5, repeat: true, method: 'every', factor: 3 },
    },
    {
      id: 'simplifyrdp',
      type: 'neuron.simplifySkeletons',
      col: 3,
      row: 17,
      params: { method: 'rdp', tolerance: 0.25 },
    },
    {
      id: 'simplifyvw',
      type: 'neuron.simplifySkeletons',
      col: 3,
      row: 18,
      params: { prune: 2, method: 'vw', area: 0.05 },
    },
    /*
     * Every mesh step on at once. Unlike the skeleton pipeline these four are independent
     * `if`s rather than a branch, so one node with all of them set reaches every line.
     */
    {
      id: 'cleanmesh',
      type: 'neuron.cleanMeshes',
      col: 3,
      row: 11,
      params: {
        dropInternals: true,
        fillHoles: true,
        ratio: 0.25,
        smooth: 10,
        method: 'taubin',
        volumeCorrection: true,
      },
    },

    /*
     * Every control the cell emits off its default, so each argument is named: a fragment
     * threshold before skeletor's call and the thorough shave after it, the two steps it adds.
     */
    {
      id: 'skeletonize',
      type: 'neuron.skeletonize',
      col: 4,
      row: 12,
      params: {
        waves: 2,
        stepSize: 3,
        minFragment: 100,
        radiusAgg: 'median',
        shave: 'thorough',
        shaveCutoff: 2,
        fixZeroRadii: true,
      },
    },

    /*
     * All three match modes, because they are three different fastcore functions returning
     * three different shapes — and the two cutoff spellings, because `percentage` is a band
     * around each row's own best and `threshold` is one number, which is the pair most likely
     * to be conflated by whoever edits this next.
     */
    {
      id: 'matchtop',
      type: 'neuron.nblastMatches',
      col: 4,
      row: 8,
      params: { mode: 'top', n: 5, skipSelf: true, direction: 'higher' },
    },
    {
      id: 'matchabove',
      type: 'neuron.nblastMatches',
      col: 4,
      row: 9,
      params: { mode: 'above', cutoff: 'percentage', percentage: 0.05, skipSelf: true },
    },
    {
      id: 'matchcount',
      type: 'neuron.nblastMatches',
      col: 4,
      row: 10,
      params: { mode: 'count', cutoff: 'threshold', threshold: 0.4, skipSelf: false },
    },

    /*
     * Three, and for the fixture's stated reason rather than for redundancy: this emitter
     * branches on **which port is wired**, and the three branches are three different calls —
     * a precomputed distance matrix, a similarity built here first, and a k-NN graph that never
     * builds one. A single instance would leave two of them uncovered by any golden file.
     */
    {
      id: 'embed',
      type: 'core.embed',
      col: 5,
      row: 7,
      params: { neighbors: 8, minDist: 0.15, seed: 7 },
    },
    {
      id: 'embedFeatures',
      type: 'core.embed',
      col: 10,
      row: 3,
      params: {
        neighbors: 6,
        layout: 'long',
        observations: 'neuronId',
        featureColumn: 'feature',
        value: 'weight',
        metric: 'cosine',
      },
    },
    {
      id: 'embedKnn',
      type: 'core.embed',
      col: 5,
      row: 8,
      params: { neighbors: 5, scoreIs: 'similarity' },
    },

    { id: 'linkage', type: 'cluster.linkage', col: 4, row: 5, params: { method: 'average' } },
    { id: 'cut', type: 'cluster.cut', col: 5, row: 5, params: { mode: 'count', count: 4 } },
    {
      id: 'cutH',
      type: 'cluster.cut',
      col: 5,
      row: 6,
      params: { mode: 'height', height: 0.6 },
    },
    /*
     * The mixed-dataset mode, which has no single-call equivalent in either language and emits a
     * TODO. In the fixture so the refusal is *recorded* — before this it fell through to a count
     * cut and both goldens showed a plausible, wrong analysis.
     */
    {
      id: 'cutMixed',
      type: 'cluster.cut',
      col: 5,
      row: 7,
      params: { mode: 'mixed', maxShare: 0.75 },
    },
    // A selection set, since that is the branch whose emitted frame is not simply empty.
    /*
     * The two label-to-neuron nodes, one on each branch of their shared emitter: `sel` has no
     * Neurons wired, so its labels are read as neuron ids, and `clu` has one, so it matches as
     * text and carries the cluster number across. One node would record only whichever branch
     * happened to be wired — the same reason there are two NBLAST nodes and two Select Ones.
     */
    { id: 'sel', type: 'cluster.selectedToNeurons', col: 7, row: 5 },
    {
      id: 'clu',
      type: 'cluster.clustersToNeurons',
      col: 6,
      row: 6,
      params: { matchColumn: 'type' },
    },

    {
      id: 'dendro',
      type: 'out.dendrogram',
      col: 6,
      row: 5,
      // Positions rather than labels, which is what the viewer writes — a label column can
      // name two leaves the same thing.
      //
      // `Annotations` is wired below, so the golden carries the relabel branch: the plot draws
      // cell types while `Selected` still carries the matrix's own labels, which is the one
      // asymmetry a reader of the notebook has to be able to see.
      params: { orientation: 'down', selection: ['0', '2'], labelColumn: 'type' },
    },

    {
      id: 'filter',
      type: 'core.filterTable',
      col: 3,
      params: { column: 'weight', op: 'ge', value: '10' },
    },
    {
      id: 'sort',
      type: 'core.sort',
      col: 4,
      params: { column: 'weight', descending: true, limit: 500 },
    },
    /*
     * Fed by `skel` below, since this node splits a *collection* rather than a table. Two rows
     * rather than one, and one of them a regex: the R chunk joins its predicates with `&`, which
     * a single-row node would leave untested, and the fields are morphology attributes because
     * that is what a collection carries.
     */
    {
      id: 'split',
      type: 'neuron.splitNeurons',
      col: 3,
      row: 5,
      params: {
        filters: encodeRows([
          { field: 'type', op: 'matches', values: ['LC4.*'] },
          { field: 'cableLength', op: 'ge', values: ['100000'] },
        ]),
      },
    },
    /*
     * Fed by `skel` and by the *connection* table below it, on a column that is deliberately not
     * this node's default: the emitted cells read the picker rather than the literal `neuronId`,
     * and a fixture sitting on the default records a cell that would look identical if they did
     * not. It is also the gesture the node exists for — draw the partners the filter kept — where
     * the skeletons are already fetched and there is no table left in front of them.
     */
    {
      id: 'pickneurons',
      type: 'neuron.selectNeurons',
      col: 5,
      row: 5,
      params: { idColumn: 'postId' },
    },
    {
      id: 'sample',
      type: 'core.sample',
      col: 5,
      params: { mode: 'random', count: 200, seed: 7 },
    },
    {
      id: 'dedupe',
      type: 'core.dedupe',
      col: 6,
      // `last` rather than the default, so the golden records the argument that differs from
      // pandas' own default — a fixture on `first` would pass with the parameter omitted.
      params: { columns: ['preType', 'postType'], keep: 'last' },
    },
    /*
     * `type` then `instance`, which is the shape this node is for: one fact spread over several
     * columns, the first filled-in one winning. A source column too, since that is a second
     * emitted line and a second generated helper — the branch a fixture without one records as
     * absent rather than as untested.
     */
    {
      id: 'combine',
      type: 'core.combineColumns',
      col: 3,
      row: 1,
      params: { columns: ['type', 'instance'], into: 'label', sourceColumn: 'label_from' },
    },
    /*
     * The `join` aggregation, which is the one that emits a generated helper rather than a
     * pandas method name — and the only route by which `coda_join` reaches a golden, where
     * `probe-py-helpers.py` can actually run it.
     *
     * **Two** value columns, which is the other thing only a golden shows: an aggregation over
     * several columns is several *named* aggregations in one `.agg()` and several `summarise`
     * arguments, and the shape that had to be checked is the second one, not the first. The
     * numeric node further down stays single-column deliberately — one value column is still the
     * ordinary case and the branch that would rot if nothing kept it.
     */
    {
      id: 'joined',
      type: 'core.groupBy',
      col: 4,
      row: 1,
      params: { by: ['type'], agg: 'join', value: ['instance', 'status'] },
    },
    /*
     * `min`, which is here for the same reason `join` is: it is the other aggregation whose R form
     * is a generated helper rather than a function name. `min(x, na.rm = TRUE)` answers `Inf` for
     * a group holding nothing but absences — with a warning, once per group — where Coda answers
     * null, so `coda_min` is what the document has to call. Without a node reaching it, the helper
     * ships in the registry and never appears in a golden or under `check-export.R`, which is an
     * emitter nobody exercises.
     */
    {
      id: 'extremes',
      type: 'core.groupBy',
      col: 4,
      row: 2,
      params: { by: ['type'], agg: 'min', value: ['size'] },
    },
    {
      id: 'group',
      type: 'core.groupBy',
      col: 7,
      params: { by: ['preType', 'postType'], agg: 'sum', value: ['weight'] },
    },
    {
      id: 'select',
      type: 'core.select',
      col: 8,
      params: { columns: ['preType', 'postType', 'sum_weight'] },
    },
    {
      id: 'join',
      type: 'core.join',
      col: 9,
      params: { leftKey: 'preType', rightKey: 'preType', how: 'left', suffix: '_r' },
    },
    /*
     * Two more directions, because they are three branches the `left` node above cannot reach:
     * `outer` and `right` deduplicate *opposite* sides, and both keys are named differently
     * here, which is what makes pandas keep a second key column Coda does not publish — so the
     * fillna-and-drop only a golden would show ever gets written down.
     */
    {
      id: 'joinOuter',
      type: 'core.join',
      col: 9,
      row: 1,
      params: { leftKey: 'preType', rightKey: 'postType', how: 'outer', suffix: '_r' },
    },
    {
      id: 'joinRight',
      type: 'core.join',
      col: 9,
      row: 2,
      params: { leftKey: 'preType', rightKey: 'postType', how: 'right', suffix: '_r' },
    },
    /*
     * Two Relabels, because the branches that differ are the *target column* and `unmatched`,
     * and one node reaches one of each. The first appends under a name and puts the original
     * back where the mapping said nothing; the second rewrites in place and drops those rows —
     * so the golden carries both spellings of a helper call whose arguments are the whole
     * operation. `null`, the default and the third mode, is what `probe-py-helpers.py` runs.
     */
    {
      id: 'relabel',
      type: 'core.relabel',
      col: 5,
      row: 1,
      params: {
        column: 'type',
        keyColumn: 'type',
        valueColumn: 'label',
        into: 'shared',
        unmatched: 'keep',
      },
    },
    {
      id: 'relabelDrop',
      type: 'core.relabel',
      col: 6,
      row: 1,
      params: {
        column: 'preType',
        keyColumn: 'type',
        valueColumn: 'label',
        into: '',
        unmatched: 'drop',
      },
    },
    /*
     * A comparison over two synthetic "datasets", which is what the everything graph can offer:
     * the Labels sockets take any table, so the coalesce output stands in for a mapping. That is
     * not a workflow anybody would build — coverage is the job — but it is the only route by
     * which `coda_compare_connectivity` reaches a golden, where the probes can actually run it.
     */
    {
      id: 'compare',
      type: 'compare.connectivity',
      col: 7,
      row: 1,
      params: {
        datasetCount: 2,
        name1: 'flywire',
        pre1: 'preId',
        post1: 'postId',
        weight1: 'weight',
        name2: 'hemibrain',
        pre2: 'preId',
        post2: 'postId',
        // Empty on purpose: the second dataset counts one per row, which is the branch that
        // leaves `weight` out of the emitted spec entirely.
        weight2: '',
        idColumn: 'neuronId',
        labelColumn: 'label',
        minWeight: 2,
      },
    },
    /*
     * Both directions, because they are two branches of one helper and a fixture on `add` alone
     * records `remove` as absent rather than as untested. The second also names a dataset column,
     * which is the third branch.
     */
    {
      id: 'qualify',
      type: 'core.qualifyIds',
      col: 4,
      row: 2,
      params: { column: 'neuronId', direction: 'add', prefix: 'flywire' },
    },
    {
      id: 'unqualify',
      type: 'core.qualifyIds',
      col: 5,
      row: 2,
      params: { column: 'neuronId', direction: 'remove', into: 'dataset' },
    },
    {
      id: 'stack',
      type: 'core.stack',
      col: 10,
      params: { sourceColumn: 'origin', label1: 'Direct', label2: 'Indirect' },
    },
    {
      id: 'pivot',
      type: 'core.pivot',
      col: 11,
      params: { rows: 'preType', columns: 'postType', value: 'weight', agg: 'sum' },
    },
    { id: 'norm', type: 'core.normalize', col: 12, params: { mode: 'row' } },
    /*
     * Reduce twice, on `unpivot`'s reasoning: one instance reaches half of the emitter. The
     * halves here are the axis — every expression is written against rows, so the column arm is
     * a transpose nothing else exercises — and the diagonal, which only applies where the two
     * label lists agree and so can only be shown on a matrix that is square over one
     * population. Between them they also emit all seven statistics, which is what pins the
     * `min`/`max` helpers and pandas' `ddof=1`.
     */
    {
      id: 'reduce',
      type: 'core.reduceMatrix',
      col: 10,
      row: 3,
      params: {
        axis: 'rows',
        /*
         * Six of the seven. `min` is deliberately absent: `coda_min` is requested by exactly one
         * node in this graph — the Group By — which is what lets `export.test.ts` show that the
         * R emitter asks for the helpers a statistic needs rather than generating both. The
         * `min` arm is pinned there instead, beside its mirror.
         */
        stats: ['mean', 'median', 'sd', 'max', 'sum', 'n'],
        prefix: 'sim',
        excludeDiagonal: true,
      },
    },
    {
      id: 'reduceCols',
      type: 'core.reduceMatrix',
      col: 13,
      row: 1,
      params: { axis: 'columns', stats: ['mean', 'max'], prefix: '' },
    },
    /*
     * Unpivot twice, because one instance reaches half of its emitter. Against a *known* schema
     * it can name the kept columns and does; against the pivot's wide table — which publishes no
     * schema until it has run — there is nothing to name, and the cell has to say "everything
     * not folded" as a rule rather than as a list. The second is also the pair read backwards,
     * which is the arrangement somebody will actually build.
     */
    {
      id: 'unpivot',
      type: 'core.unpivot',
      col: 4,
      row: 3,
      params: {
        columns: ['pre', 'post'],
        keep: ['neuronId', 'type'],
        nameInto: 'side',
        valueInto: 'synapses',
        dropEmpty: true,
      },
    },
    {
      id: 'unpivotWide',
      type: 'core.unpivot',
      col: 12,
      row: 1,
      params: {
        columns: ['DNp02', 'PVLP002'],
        keep: [],
        nameInto: 'postType',
        valueInto: 'weight',
      },
    },

    /*
     * The similarity pair, twice each, because both nodes have a branch a single instance
     * cannot reach. Partner Vectors emits a `neurons=` argument only when that optional port is
     * wired — the other route reads the `direction` column instead — and it omits `untyped`
     * entirely when partners are grouped by id, since `visibleIf` hides it and a hidden param
     * is not in the provenance key. Similarity has the two layouts, and Euclidean is the metric
     * whose Output setting is hidden, so `effectiveOutput` is only exercised by picking it.
     */
    {
      id: 'pvec',
      type: 'neuron.partnerVectors',
      col: 8,
      row: 2,
      params: { partnerBy: 'type', untyped: 'id', weight: 'weight', weighting: 'raw' },
    },
    {
      id: 'pvecId',
      type: 'neuron.partnerVectors',
      col: 8,
      row: 3,
      params: { partnerBy: 'id', weight: 'weight', weighting: 'fraction' },
    },
    /*
     * A third, wired to Labels — the arm that replaces `partner_by`/`untyped` with a mapping and
     * emits three different arguments. The two above cover the other branch twice over and
     * neither reaches this one, so renaming `labelId` would have passed CI in both languages.
     */
    {
      id: 'pvecLabels',
      type: 'neuron.partnerVectors',
      col: 8,
      row: 4,
      params: {
        weight: 'weight',
        weighting: 'raw',
        labelId: 'neuronId',
        labelName: 'label',
      },
    },
    {
      id: 'simil',
      type: 'core.similarity',
      col: 9,
      row: 3,
      params: {
        layout: 'long',
        observations: 'neuronId',
        features: 'feature',
        value: 'weight',
        metric: 'cosine',
        output: 'similarity',
      },
    },
    {
      id: 'similWide',
      type: 'core.similarity',
      col: 9,
      row: 4,
      params: {
        layout: 'wide',
        idColumn: 'neuronId',
        wideFeatures: ['pre', 'post'],
        metric: 'euclidean',
        output: 'similarity',
      },
    },

    /*
     * Twice, and that is not redundancy: the emitter branches on the input's *kind*, because a
     * navis NeuronList slices as `nl[i:i+1]` where a frame needs `.iloc`. One on each side, or
     * the golden file records only the half that happens to be a DataFrame.
     */
    {
      id: 'pick',
      type: 'core.selectOne',
      col: 5,
      row: 1,
      params: { selected: 3, live: false },
    },
    {
      id: 'pickSkel',
      type: 'core.selectOne',
      col: 3,
      row: 10,
      params: { selected: 0, live: true },
    },

    /*
     * With `Space` set, which is the branch that emits code. Unset, both emitters refuse — the
     * canvas reads the space off the *value* and an exporter has only params — and a fixture
     * that took the refusal would put a TODO in both goldens and record nothing about the call.
     * The hemibrain fixture is genuinely `JRCFIB2018F`, so this is the honest setting as well
     * as the informative one.
     */
    {
      id: 'mirror',
      type: 'neuron.mirror',
      col: 3,
      row: 11,
      params: { space: 'JRCFIB2018F' },
    },

    /*
     * Its sibling, on the same skeletons and set the same way. `JRCFIB2018F` is a brain space,
     * so this takes the branch that *emits* — the nerve-cord branch refuses, and a fixture that
     * exercised the refusal would record nothing about the call it is here to pin.
     */
    {
      id: 'xform',
      type: 'neuron.xform',
      col: 3,
      row: 12,
      params: { space: 'JRCFIB2018F' },
    },

    /*
     * The mirrored set stacked back onto the original — the co-visualisation shape, and the one
     * that exercises the source column. Skeletons rather than synapses, so this takes the
     * NeuronList branch; the points branch is `core.stack`'s code and is covered by that node.
     */
    {
      id: 'stackneurons',
      type: 'neuron.stack',
      col: 4,
      row: 11,
      params: { sourceColumn: 'side', label1: 'Original', label2: 'Mirrored' },
    },

    /*
     * A second one, on points, because both emitters **branch on the input kind** and emit
     * unrelated cells for the two: a neuron list concatenates as an object, a point cloud as a
     * frame. One node would record whichever branch it happened to take. Same reasoning as the
     * two NBLAST nodes above.
     *
     * It also gives R a stack it can actually emit. The one above is fed by Mirror Neurons,
     * which R declines, so that cell is a cascade — which is the honest depiction of R's gap
     * rather than a hole in the coverage, but it does mean nothing would exercise the R
     * emitter's code without this.
     */
    /*
     * A custom registration, built from the uploaded table and wired into both consumers. Two
     * branches ride on it that nothing else reaches: `navis.xform` rather than `xform_brain`,
     * and `mirror_brain(warp=<transform>)` rather than a bool. Both are exact translations
     * where the registry branches are approximations, so a golden that skipped them would
     * record only the lossy half of this node.
     */
    {
      id: 'landmarks',
      type: 'core.landmarkTransform',
      col: 3,
      row: 13,
      params: {
        sourceX: 'x',
        sourceY: 'y',
        sourceZ: 'z',
        targetX: 'x2',
        targetY: 'y2',
        targetZ: 'z2',
        targetUnits: 'um',
        targetSpace: 'JRC2018U',
      },
    },
    {
      id: 'xformcustom',
      type: 'neuron.xform',
      col: 4,
      row: 13,
      params: {},
    },
    /*
     * **Three** inputs, not two, and that is the point of it: both emitters loop over the
     * sockets, and at an arity of two every loop body is also what the old fixed pair emitted —
     * so a golden at two would record nothing about the variadic half. R's `bind_rows` in
     * particular has to leave the comma off its last frame.
     */
    {
      id: 'stackpoints',
      type: 'neuron.stack',
      col: 4,
      row: 7,
      params: {
        inputCount: 3,
        sourceColumn: 'batch',
        label1: 'Run 1',
        label2: 'Run 2',
        label3: 'Run 3',
      },
    },

    {
      id: 'upload',
      type: 'core.uploadTable',
      col: 3,
      row: 3,
      // `created` holds the `Time columns` lines, both languages, in the goldens.
      params: {
        fileName: 'annotations.csv',
        idColumn: 'root_id',
        textColumns: ['cluster'],
        timeColumns: ['created'],
      },
    },
    {
      /*
       * Microns rather than nanometres, because the scaling arm is the half that can be wrong:
       * a file already in nanometres emits the read and nothing else, so the branch the goldens
       * have to hold is the one that multiplies — and the one where the two exporters have to
       * agree on the factor and on what to call the unit.
       */
      id: 'meshupload',
      type: 'core.uploadMesh',
      col: 3,
      row: 2,
      params: { fileName: 'glomeruli.obj', units: 'um' },
    },
    {
      /*
       * In voxels, because the conversion is the half that can be wrong: both exporters write the
       * corners already in nanometres, and the goldens are where a cell multiplying them again
       * would show. The corners are typed in the wrong order on purpose, so min and max are sorted.
       */
      id: 'bbox',
      type: 'core.boundingBox',
      col: 3,
      row: 4,
      params: {
        cornerA: '200, 100, 50',
        cornerB: '100, 300, 40',
        units: 'voxels',
        voxelSize: '4, 4, 40',
        name: 'calyx box',
      },
    },
    {
      id: 'url',
      type: 'core.tableFromUrl',
      col: 3,
      row: 4,
      params: { url: 'https://example.org/embedding.csv', textColumns: ['layer'] },
    },
    /*
     * On the URL branch because that is the chain this node exists for: somebody else's table,
     * whose id column is called `root_id` and whose cell typing is called `cell_type`, made to
     * speak Coda's two vocabulary words before anything downstream reads either by name. Its
     * schema is genuinely unknown at export time — `Table from URL` keeps one per URL in a
     * session-scoped map — so this also records the branch where `renameMapping` has nothing to
     * resolve against and emits the pairs as typed.
     */
    {
      id: 'rename',
      type: 'core.rename',
      col: 4,
      row: 5,
      params: { renames: ['["root_id","neuronId"]', '["cell_type","type"]'] },
    },
    /*
     * On the neuron branch rather than the URL one, because the schema has to be *known* for
     * this node to record anything: two of its three emitted steps — the cast of a widened
     * column and the creation of an added one — exist only where the incoming dtypes are. The
     * three rules are the three shapes worth pinning: an ordinary overwrite, a column that did
     * not exist, and a value that does not fit the column it is written into.
     */
    {
      id: 'edit',
      type: 'core.editTable',
      col: 3,
      row: 15,
      params: {
        edits: [
          '{"w":"type==LC4 status==Traced","c":"type","v":"LC4a"}',
          '{"w":"status==Traced","c":"group","v":"reviewed"}',
          '{"w":"type~^LPLC[0-9]+$","c":"pre","v":"unknown"}',
        ],
      },
    },
    /*
     * Table to Points on the suggestion set's Tips, which is the node's own case: a table with
     * coordinates in it, read as geometry so the ends can be drawn. It carries `neuronId` and
     * `e_tip`, so the emitted cell has to keep columns *and* build the three it mints.
     *
     * `4, 4, 40` rather than the truthful `1, 1, 1`: at the identity scale both emitters write
     * no multiplication at all, so a golden taken there would pass with that half of them
     * deleted. These tips are nanometres; the scale is here to exercise the emitted code.
     */
    {
      id: 'tippoints',
      type: 'core.tablePoints',
      col: -1,
      row: 9,
      params: { x: 'x', y: 'y', z: 'z', carry: ['neuronId', 'e_tip'], scale: '4, 4, 40' },
    },
    /*
     * A suggestion set, wired to nothing. It is a source — two parquet files at a URL — so there
     * is nothing upstream of it. Pointed at a *directory* rather than at one manifest, because
     * that is the production shape and it is the branch where the emitter has to resolve the
     * chosen set's path for itself.
     */
    {
      id: 'suggestions',
      type: 'seam:loadMergeCandidates',
      col: -2,
      row: 9,
      // The *directory*, without its index file, which is what a reader pastes: the emitter has
      // to fill that in exactly as the card does, or the notebook reads somewhere else.
      params: { url: 'https://example.org/seam/aedes/', set: 'rv2' },
    },
    /*
     * The review tap, wired to the suggestions above it. Carries two verdicts, because the
     * emitter's two branches are "nothing judged" and "some judged" and only one of them
     * exercises the join.
     */
    {
      id: 'review',
      type: 'seam:proofreadMerges',
      col: -1,
      row: 9,
      params: {
        // Keyed on neuron and piece; the third, of the old `end_uid:` shape, is left out.
        verdicts:
          '648518346341397760/648518347608868926=accept;' +
          '648518346341397760/648518347368875056=reject;0:648518347000000000=accept',
        current: '648518346341397760|0',
      },
    },
    /*
     * The one annotation source that is not backend-specific, which is why it is here rather
     * than in `caveGraph`: it needs no client and no credential, so it emits in **both**
     * languages and a fixture that only reached it through the CAVE graph would leave R's
     * golden with nothing in it. Chained onto the upload, since the join is a separate branch
     * of the emitter and an unwired one records only half the cell.
     */
    {
      id: 'gsheet',
      type: 'annotation.googleSheet',
      col: 4,
      row: 4,
      params: {
        sheet:
          'https://docs.google.com/spreadsheets/d/1s0Pl9uTJ7Rl0Q1cQeXsp3s5kCsPRk9dU8jZ6yQnB4Vw/edit#gid=1874360847',
        idColumn: 'root_id',
        columns: 'cell_type, side',
      },
    },

    {
      id: 'net',
      type: 'net.build',
      col: 7,
      row: 2,
      params: {
        source: 'preType',
        target: 'postType',
        weight: 'sum_weight',
        directed: true,
        minWeight: 5,
      },
    },

    /*
     * A subgraph around a selection. `hops` rather than `component` because it is the mode with
     * something to get wrong — the hop count and the walk direction both reach the emitted call,
     * where `component` is one library function with no arguments from the card.
     */
    {
      id: 'netfilter',
      type: 'net.filter',
      col: 8,
      row: 2,
      params: {
        column: 'weightOut',
        op: 'ge',
        value: '20',
        expand: 'hops',
        hops: 2,
        direction: 'downstream',
      },
    },
    {
      id: 'dotmotif',
      type: 'net.dotmotif',
      col: 8,
      row: 4,
      params: { query: 'A -> B\nB -> C\nA !> C', maxMatches: 25 },
    },

    /*
     * The regex arm of the same node, and it earns its cells: `matches` is the one operator
     * carrying a note — JavaScript semantics against Python `re` and against POSIX ERE — and no
     * fixture used it, in either language, for either Filter node. That gap is what let the R
     * `net.filter` silently drop the caveat its Python twin printed. A golden per language now
     * fails if either stops saying it.
     */
    {
      id: 'netregex',
      type: 'net.filter',
      col: 8,
      row: 3,
      params: { column: 'id', op: 'matches', value: '^LC[0-9]+$', expand: 'component' },
    },

    /*
     * The metrics pair, chained the way they compose on the canvas: Centrality writes its
     * columns onto the network and Metrics reads the result, so the golden records both the
     * helper calls and the vertex-attribute writeback that puts them back on the graph.
     *
     * `samples` is deliberately non-zero. It is the one setting where the two documents differ
     * from the canvas *and from each other* — Python drops the summary's path statistics,
     * because networkx will not say which distances its pivots saw, and R runs the exact sweep,
     * because igraph has no pivot sampling at all — and both emitters say so in a `NOTE`. A
     * golden with sampling off would record neither sentence.
     */
    {
      id: 'central',
      type: 'net.centrality',
      col: 9,
      row: 2,
      params: {
        betweenness: true,
        closeness: true,
        pagerank: true,
        eigenvector: true,
        communities: true,
        weighted: true,
        samples: 200,
        seed: 7,
        resolution: 1.2,
        damping: 0.85,
      },
    },
    {
      id: 'netmetrics',
      type: 'net.metrics',
      col: 10,
      row: 2,
      params: { plotX: 'degree', plotY: 'betweenness', bins: 12, logScale: true },
    },

    { id: 'table', type: 'out.table', col: 12 },
    /*
     * A second Table, filtered, for the same reason there are two Select One nodes: the first
     * one is fed by the **pivot**, whose wide schema is observed rather than inferred, so no
     * clause on it can resolve at export time and the golden would record only the branch that
     * binds `filtered = out`. This one hangs off `group`, whose columns are known — and its
     * four clauses are one of each shape the emitters branch on: a numeric comparison, a bare
     * text value (an escaped regex, case-insensitively), an explicit regex, and a negation.
     */
    {
      id: 'tableFilt',
      type: 'out.table',
      col: 12,
      row: 2,
      params: {
        filters: [
          '["sum_weight",">=10"]',
          '["preType","LC"]',
          '["postType","~^DN"]',
          '["n","!1"]',
        ],
      },
    },
    /*
     * Describe Table, on `group` rather than on the pivot: its own emitter needs no schema,
     * but a summary of a table whose columns are only *observed* would be a summary of
     * nothing anybody can read back against the canvas.
     */
    { id: 'describe', type: 'out.describe', col: 12, row: 3 },
    { id: 'heat', type: 'out.heatmap', col: 12, row: 1, params: { showValues: false } },
    /*
     * Three more, off the same pivot, so the Order tab and the palettes reach the goldens: the
     * clustermap order with a viridis ramp, columns by name, and one row deciding the columns
     * under a diverging ColorBrewer set. None changes what `heat` above emits, which is the
     * unsorted default.
     */
    {
      id: 'heatClustered',
      type: 'out.heatmap',
      col: 13,
      row: 1,
      params: { sortBy: 'cluster', clusterMetric: 'correlation', palette: 'viridis' },
    },
    {
      id: 'heatByLabel',
      type: 'out.heatmap',
      col: 13,
      row: 3,
      // Independent columns by name, so the natural-order helper is in the goldens for the
      // helper probes to run.
      params: { sortBy: 'label', sortAxis: 'columns', sortFollow: false, palette: 'mako' },
    },
    {
      id: 'heatFiltered',
      type: 'out.heatmap',
      col: 13,
      row: 4,
      // A regex down one axis and a negated literal across the other, so both spellings of the
      // filter and the `~`/`!` arm reach the goldens. `cellShape` rides here rather than on a
      // node of its own: neither document draws circles, so what it contributes is one note, and
      // the golden's job is to show that note standing beside a tile plot in both languages.
      params: {
        rowFilter: '/^LC[0-9]+$',
        colFilter: '!DN',
        sortBy: 'total',
        cellShape: 'circle',
      },
    },
    {
      id: 'heatLog',
      type: 'out.heatmap',
      col: 13,
      row: 5,
      // The log arm and a manual pair, so the transformed fill and the raw annotations both
      // reach the goldens — and `showValues` with `log` is the case where they differ.
      params: { logColor: true, colorMin: '0', colorMax: '50', showValues: true },
    },
    /*
     * The Labels tab, on the one square matrix in this graph whose axes are root ids — which is
     * the case the port exists for, and the case a `Pivot` of cell types cannot show. A filter
     * beside it on purpose: the relabel runs first, so `/^LC` matches the names the annotation
     * table just wrote, and the golden is where that ordering is read.
     */
    {
      id: 'heatNamed',
      type: 'out.heatmap',
      col: 13,
      row: 6,
      /*
       * A selection as well, and on this node rather than a seventh: the two Selected ports
       * read the *arrival* labels, which only differ from the drawn ones where the Labels tab
       * has run — so this is the one node in the graph where the tracking lines are emitted at
       * all, and it carries a filter and a sort for them to survive.
       */
      params: {
        rowFilter: '/^LC',
        sortBy: 'label',
        selection: ['r:0', 'r:1', 'r:3', 'c:0'],
      },
    },
    {
      id: 'heatByRow',
      type: 'out.heatmap',
      col: 13,
      row: 2,
      params: {
        sortBy: 'value',
        sortKey: 'LC4',
        sortAxis: 'columns',
        sortReverse: true,
        scale: 'diverging',
        divergingPalette: 'RdBu',
        showValues: true,
      },
    },
    {
      id: 'bar',
      type: 'out.barChart',
      col: 8,
      row: 1,
      params: { category: 'preType', value: 'sum_weight' },
    },
    {
      // Long: one line per type, joined by X, X logged.
      id: 'lines',
      type: 'out.lineChart',
      col: 9,
      row: 3,
      params: { x: 'pre', ys: ['post'], series: 'type', order: 'x', xLog: true },
    },
    {
      // Wide: no Y picked, so every numeric column but X, joined in row order.
      id: 'linesWide',
      type: 'out.lineChart',
      col: 9,
      row: 4,
      params: { x: 'pre', order: 'rows' },
    },
    {
      // A second Y axis: no Y picked, so every numeric column but X and the one on Y2.
      id: 'linesTwin',
      type: 'out.lineChart',
      col: 9,
      row: 5,
      params: { x: 'pre', y2s: ['post'] },
    },
    {
      id: 'scatter',
      type: 'out.scatter',
      col: 8,
      row: 3,
      params: {
        x: 'pre',
        y: 'post',
        // Real param ids. This said `colorColumn: 'type'`, which no param on `out.scatter` is
        // called — so the golden showed a seaborn call with no `hue=` and nothing said so.
        pointColorMode: 'categorical',
        pointColorBy: 'type',
        pointShapeMode: 'categorical',
        pointShapeBy: 'type',
        xLog: true,
        yLog: true,
        trend: 'linear',
        idColumn: 'neuronId',
        selection: ['1001'],
      },
    },
    /*
     * The three label-shaped selections, one of each: a histogram whose selection is a pair of
     * value *ranges*, a pie whose selection is a category label, and a box plot whose selection
     * is a group label. Each exporter resolves those into a `Selected` frame its own way, and
     * the branch that resolves nothing is already covered by every other viewer here.
     */
    {
      id: 'hist',
      type: 'out.histogram',
      col: 8,
      row: 4,
      params: {
        value: 'pre',
        series: 'type',
        logX: true,
        // Automatic bins on both sides, which is the branch where the two disagree and both
        // documents have to say so.
        binMode: 'auto',
        selection: ['10:100', '100:1000:c'],
      },
    },
    {
      id: 'pie',
      type: 'out.pie',
      col: 8,
      row: 5,
      params: {
        category: 'preType',
        value: 'sum_weight',
        shape: 'donut',
        maxSlices: 6,
        selection: ['LC4'],
      },
    },
    {
      id: 'dist',
      type: 'out.distribution',
      col: 8,
      row: 6,
      params: {
        value: 'pre',
        group: 'type',
        style: 'both',
        // The one whisker rule ggplot cannot express, so the R document's refusal note is in
        // the golden rather than only in the emitter.
        whiskers: 'p5p95',
        logAxis: true,
        maxGroups: 12,
        selection: ['LC4'],
      },
    },
    {
      /*
       * A second box plot, because `style` and `orientation` fan out into branches the first
       * one cannot reach: swarm-over-box, and the axis pair swapped. Both exporters read the
       * orientation off which of `x`/`y` is numeric, so a golden that only ever showed one way
       * round would record half the translation.
       */
      id: 'dist2',
      type: 'out.distribution',
      col: 8,
      row: 7,
      params: {
        value: 'pre',
        group: 'type',
        style: 'swarmBox',
        orientation: 'columns',
        maxGroups: 8,
      },
    },
    {
      id: 'netview',
      type: 'out.network',
      col: 8,
      row: 2,
      params: { minLinkWeight: 10, hideIsolated: true },
    },
    /*
     * Fed from `Influence`, which is the table this node exists for: `influence` is the ranked
     * measure and `isSeed` the flag, so the golden covers the two arms that are otherwise never
     * reached — the ring, and the share that leaves those rows out of both halves.
     *
     * Every branch of the cell is switched on for the same reason the Flow Chart's fixture is:
     * the flag, the labels, the share panel and a selection are four separate `if`s in both
     * emitters.
     *
     * **This one reaches the notebook and not the R document**, and the second node below is
     * why there are two. `neuron.influence` is refused in R — see docs/nodes-connectivity.md —
     * so nothing binds its output there and every node downstream of it is skipped, which would
     * leave the R emitter written and never once executed by a golden.
     */
    {
      id: 'rankview',
      type: 'out.rank',
      col: 3,
      row: 10,
      params: {
        value: 'influence',
        flagColumn: 'isSeed',
        labelColumn: 'type',
        idColumn: 'neuronId',
        labelTop: 5,
        valueLog: true,
        rankLog: true,
        showShare: true,
        selection: ['720575940628857210'],
      },
    },
    /*
     * The same node on a table both languages emit, which is what puts the R cell in the golden
     * at all — see the note on `rankview`. Deliberately the *plain* arm: no flag column and no
     * labels, so the two fixtures between them cover both sides of every `if` in the emitters
     * rather than the same side twice.
     */
    {
      id: 'rankweights',
      type: 'out.rank',
      col: 3,
      row: 11,
      params: {
        value: 'weight',
        idColumn: 'postId',
        labelTop: 0,
        valueLog: true,
        rankLog: true,
        showShare: true,
      },
    },
    /*
     * Fed from `Paths`, not from `net.build`, because its network is the one whose node schema
     * has something to layer *by*: `hop` and `role` are `PATH_NODE_SCHEMA`'s, so the golden
     * covers the `layer_attr` arm rather than the longest-path fallback — and that arm is the
     * one where the emitted layering and the canvas's can disagree.
     *
     * Every branch of the cell is switched on here for the same reason each NBLAST node is
     * doubled: a weighted arrow, a named label column, an edge label from a column rather than
     * from the weight, and a selection, are four separate `if`s in both emitters. The fold is
     * on as well, which emits no code at all — it is the divergence note, and a note nothing
     * exercises is a note that rots.
     */
    {
      id: 'flowview',
      type: 'out.flowChart',
      col: 3,
      row: 4,
      params: {
        layerColumn: 'hop',
        labelColumn: 'role',
        edgeLabelColumn: 'pairs',
        edgeLabels: 'on',
        direction: 'lr',
        routing: 'orthogonal',
        weightedArrows: true,
        foldPerLayer: 4,
        selection: ['720575940628857210'],
      },
    },
    {
      // Named regions rather than the empty picker, so the golden shows the branch that puts a
      // literal list in the cell — the primary-set branch is the one `out.rois` already covers.
      id: 'roimesh',
      type: 'neuron.roiMeshes',
      col: 2,
      row: 9,
      params: { rois: ['EB', 'FB'] },
    },
    {
      /*
       * Points in Volumes on the pair already here — a synapse cloud and the two named region
       * shells — which is the graph the node exists for. The column is left at its default,
       * since the emitters spell whatever `volumeColumnName` answers and a renamed one pins no
       * branch the default does not.
       *
       * The cloud is `between`'s rather than `syn`'s so that `Synapses to Edges` below it has a
       * partner column to count against: `neuron.synapses` on neuPrint carries none, which is
       * that node's own rule and not something to work around here. Nothing about this cell
       * changes — it reads x/y/z — and the chain the three now form is the one the two nodes
       * were built for.
       */
      id: 'inrois',
      type: 'neuron.pointsInVolumes',
      col: 3,
      row: 11,
    },
    {
      /*
       * Synapses to Edges on the region-labelled cloud, split on the column the node above
       * minted: `Connectivity ▸ Split by region` for a backend that has none, which is the
       * workflow this node exists for. Left on the fixed orientation, which is the reading a
       * `Synapses Between` cloud needs — the polarity branch has no honest configuration in
       * either fixture (it wants a query-relative cloud carrying a partner, which only CAVE's
       * `Synapses` produces, and that node's emitters are neuPrint's), so it is run rather than
       * emitted: `probe-py-helpers.py` and `probe-r-helpers.R` exercise both orientations.
       */
      id: 'synedges',
      type: 'neuron.synapseEdges',
      col: 4,
      row: 11,
      params: { by: ['roi'] },
    },
    { id: 'v3d', type: 'out.viewer3d', col: 3, row: 5 },
    {
      /*
       * Everything the scene carries that a fetch cannot recover: an edit of each kind, hidden
       * neurons kept with their `visible` column, and a categorical colour with an override — so
       * the golden records the palette, the edit lists, the lookup an addition needs and the one
       * a hidden neuron does not.
       */
      id: 'ng',
      type: 'out.neuroglancer',
      col: 3,
      row: 6,
      params: {
        selectionEdits: ['+998', '+999', '-1001', '~1002'],
        hiddenNeurons: 'keep',
        segmentColorMode: 'categorical',
        segmentColorBy: 'type',
        segmentColorOverrides: JSON.stringify({ LC4: '#123456' }),
        layout: 'xy-3d',
        layers: 'segmentation',
      },
    },
    { id: 'profile', type: 'out.profile', col: 3, row: 7, params: { selection: ['1001'] } },
    {
      /*
       * A second Profile, grouped, for `probe-py-helpers.py`'s reason one node over: the two
       * modes emit genuinely different cells — one folds every frame to a mean per cell type
       * with a spread, the other does not — so a fixture carrying only the ungrouped one leaves
       * the fold unexported, unrun and unread. `pinned` is deliberately absent: a pin under a
       * grouping is one group's members, and the emitter widens to the whole table there.
       */
      id: 'typeprofile',
      type: 'out.profile',
      col: 3,
      row: 10,
      params: { groupBy: 'type', topN: 5 },
    },
    {
      id: 'summary',
      type: 'out.datasetSummary',
      col: 3,
      row: 8,
      params: { status: 'Traced', topTypes: 15 },
    },
    {
      id: 'rois',
      type: 'out.rois',
      col: 3,
      row: 9,
      params: { view: 'dorsal', explode: 40, colorBy: 'preCompleteness' },
    },
    {
      id: 'dl',
      type: 'out.download',
      col: 13,
      params: { filename: 'partners', format: 'csv' },
    },
    /*
     * Deliberately **not** on its defaults. A separator and a quote are what the two emitters
     * write into the joined line, and a fixture sitting on `newline` + unquoted would compare
     * the one combination whose Python is a bare `join` — the branch that cannot be wrong.
     */
    {
      id: 'copyIds',
      type: 'out.copyIds',
      col: 13,
      row: 1,
      params: { separator: 'commaSpace', quoted: true },
    },

    {
      id: 'note',
      type: 'note.text',
      col: 3,
      row: -1,
      params: { text: '## The transform chain\n\nEverything below runs locally.' },
    },
    {
      id: 'muted',
      type: 'core.filterTable',
      col: 9,
      row: 2,
      params: { column: 'weight', op: 'gt', value: '1' },
    },
  ]

  for (const spec of nodes) g = place(g, spec)

  const edges: Array<[string, string, string, string]> = [
    ['ds', 'dataset', 'find', 'dataset'],
    ['ds', 'dataset', 'summary', 'dataset'],
    ['ds', 'dataset', 'explore', 'dataset'],
    ['ds', 'dataset', 'ids', 'dataset'],
    ['ds', 'dataset', 'labels', 'dataset'],
    ['ds', 'dataset', 'explore', 'dataset'],
    ['ds', 'dataset', 'cypher', 'dataset'],
    ['ds', 'dataset', 'conn', 'dataset'],
    ['ds', 'dataset', 'conn2', 'dataset'],
    ['ds', 'dataset', 'adj', 'dataset'],
    ['ds', 'dataset', 'roi', 'dataset'],
    ['ds', 'dataset', 'roicomp', 'dataset'],
    ['ds', 'dataset', 'roiconn', 'dataset'],
    ['ds', 'dataset', 'paths', 'dataset'],
    ['ds', 'dataset', 'skel', 'dataset'],
    ['ds', 'dataset', 'mesh', 'dataset'],
    ['ds', 'dataset', 'syn', 'dataset'],
    ['ds', 'dataset', 'synLinks', 'dataset'],
    ['ds', 'dataset', 'between', 'dataset'],
    ['ds', 'dataset', 'betweenPost', 'dataset'],
    ['ds', 'dataset', 'betweenDown', 'dataset'],
    ['ds', 'dataset', 'betweenUp', 'dataset'],
    ['ds', 'dataset', 'desc', 'dataset'],

    ['find', 'neurons', 'conn', 'neurons'],
    ['find', 'neurons', 'conn2', 'neurons'],
    ['find', 'neurons', 'adj', 'sources'],
    ['labels', 'neurons', 'adj', 'targets'],
    ['find', 'neurons', 'roi', 'neurons'],
    ['ds', 'dataset', 'infl', 'dataset'],
    ['ds', 'dataset', 'inflCand', 'dataset'],
    ['ds', 'dataset', 'inflPerQuery', 'dataset'],
    ['find', 'neurons', 'infl', 'neurons'],
    ['find', 'neurons', 'inflPerQuery', 'neurons'],
    ['find', 'neurons', 'inflCand', 'neurons'],
    ['labels', 'neurons', 'inflCand', 'candidates'],
    ['find', 'neurons', 'paths', 'sources'],
    ['labels', 'neurons', 'paths', 'targets'],
    ['find', 'neurons', 'skel', 'neurons'],
    ['find', 'neurons', 'mesh', 'neurons'],
    ['find', 'neurons', 'syn', 'neurons'],
    ['find', 'neurons', 'synLinks', 'neurons'],
    ['find', 'neurons', 'between', 'sources'],
    ['labels', 'neurons', 'between', 'targets'],
    ['find', 'neurons', 'betweenPost', 'sources'],
    ['labels', 'neurons', 'betweenPost', 'targets'],
    ['find', 'neurons', 'betweenDown', 'sources'],
    ['labels', 'neurons', 'betweenUp', 'targets'],
    ['find', 'neurons', 'scatter', 'in'],
    ['find', 'neurons', 'lines', 'in'],
    ['find', 'neurons', 'linesWide', 'in'],
    ['find', 'neurons', 'linesTwin', 'in'],
    ['find', 'neurons', 'combine', 'in'],
    ['find', 'neurons', 'joined', 'in'],
    ['find', 'neurons', 'extremes', 'in'],
    ['find', 'neurons', 'profile', 'neurons'],
    ['ds', 'dataset', 'profile', 'dataset'],
    ['find', 'neurons', 'typeprofile', 'neurons'],
    ['ds', 'dataset', 'typeprofile', 'dataset'],
    ['ds', 'dataset', 'summary', 'dataset'],
    ['ds', 'dataset', 'rois', 'dataset'],
    ['find', 'neurons', 'ng', 'neurons'],
    ['ds', 'dataset', 'ng', 'dataset'],

    ['conn', 'connections', 'filter', 'in'],
    ['filter', 'out', 'sort', 'in'],
    ['sort', 'out', 'sample', 'in'],
    ['sample', 'out', 'dedupe', 'in'],
    ['dedupe', 'out', 'group', 'in'],
    ['sort', 'out', 'pick', 'in'],
    ['skel', 'skeletons', 'split', 'in'],
    ['skel', 'skeletons', 'pickSkel', 'in'],
    ['skel', 'skeletons', 'mirror', 'in'],
    ['skel', 'skeletons', 'xform', 'in'],
    ['skel', 'skeletons', 'stackneurons', 'in1'],
    ['mirror', 'out', 'stackneurons', 'in2'],
    ['upload', 'out', 'landmarks', 'in'],
    ['landmarks', 'transform', 'xformcustom', 'transform'],
    ['skel', 'skeletons', 'xformcustom', 'in'],
    ['landmarks', 'transform', 'mirror', 'warp'],
    ['syn', 'points', 'stackpoints', 'in1'],
    ['syn', 'points', 'stackpoints', 'in2'],
    ['syn', 'points', 'stackpoints', 'in3'],
    ['group', 'out', 'select', 'in'],
    ['select', 'out', 'join', 'left'],
    ['group', 'out', 'join', 'right'],
    ['join', 'out', 'stack', 'in1'],
    ['select', 'out', 'joinOuter', 'left'],
    ['group', 'out', 'joinOuter', 'right'],
    ['select', 'out', 'joinRight', 'left'],
    ['group', 'out', 'joinRight', 'right'],
    ['conn2', 'connections', 'stack', 'in2'],
    ['conn', 'connections', 'pvec', 'in'],
    ['find', 'neurons', 'pvec', 'neurons'],
    ['conn2', 'connections', 'pvecId', 'in'],
    ['pvec', 'out', 'simil', 'in'],
    ['roi', 'counts', 'similWide', 'in'],
    ['find', 'neurons', 'relabel', 'in'],
    ['combine', 'out', 'relabel', 'map'],
    ['dedupe', 'out', 'relabelDrop', 'in'],
    ['combine', 'out', 'relabelDrop', 'map'],
    ['conn', 'connections', 'compare', 'edges1'],
    ['combine', 'out', 'compare', 'labels1'],
    ['conn2', 'connections', 'compare', 'edges2'],
    ['combine', 'out', 'compare', 'labels2'],
    ['find', 'neurons', 'qualify', 'in'],
    ['qualify', 'out', 'unqualify', 'in'],
    ['conn', 'connections', 'pvecLabels', 'in'],
    ['find', 'neurons', 'pvecLabels', 'neurons'],
    ['combine', 'out', 'pvecLabels', 'labels'],
    ['linkage', 'tree', 'cutMixed', 'in'],
    ['stack', 'out', 'pivot', 'in'],
    ['pivot', 'matrix', 'norm', 'in'],
    ['norm', 'out', 'heat', 'in'],
    ['pivot', 'matrix', 'heatClustered', 'in'],
    ['pivot', 'matrix', 'heatByRow', 'in'],
    ['pivot', 'matrix', 'heatByLabel', 'in'],
    ['pivot', 'matrix', 'heatFiltered', 'in'],
    ['pivot', 'matrix', 'heatLog', 'in'],
    ['simil', 'matrix', 'heatNamed', 'in'],
    ['simil', 'matrix', 'reduce', 'in'],
    ['pivot', 'matrix', 'reduceCols', 'in'],
    // The neuron table that named the observations, naming the axes — see `out.heatmap`.
    ['find', 'neurons', 'heatNamed', 'annotations'],
    ['pivot', 'table', 'table', 'in'],
    ['find', 'neurons', 'unpivot', 'in'],
    ['pivot', 'table', 'unpivotWide', 'in'],
    ['table', 'out', 'dl', 'in'],
    ['find', 'neurons', 'copyIds', 'neurons'],

    ['group', 'out', 'bar', 'in'],
    ['group', 'out', 'pie', 'in'],
    ['find', 'neurons', 'hist', 'in'],
    ['find', 'neurons', 'dist', 'in'],
    ['find', 'neurons', 'dist2', 'in'],
    ['group', 'out', 'tableFilt', 'in'],
    ['group', 'out', 'describe', 'in'],
    ['group', 'out', 'net', 'edges'],
    ['net', 'network', 'netview', 'in'],
    ['infl', 'influence', 'rankview', 'in'],
    ['conn', 'connections', 'rankweights', 'in'],
    ['paths', 'network', 'flowview', 'in'],
    ['net', 'network', 'netfilter', 'in'],
    ['net', 'network', 'dotmotif', 'in'],
    ['net', 'network', 'netregex', 'in'],
    ['net', 'network', 'central', 'in'],
    ['central', 'out', 'netmetrics', 'in'],
    ['syn', 'points', 'synblast', 'query'],
    ['skel', 'skeletons', 'cleanskel', 'in'],
    ['skel', 'skeletons', 'attach', 'in'],
    ['skel', 'skeletons', 'pickneurons', 'in'],
    ['sort', 'out', 'pickneurons', 'neurons'],
    ['reduce', 'out', 'attach', 'table'],
    ['syn', 'points', 'attachPoints', 'in'],
    ['find', 'neurons', 'attachPoints', 'table'],
    ['skel', 'skeletons', 'cleanskeldown', 'in'],
    ['skel', 'skeletons', 'simplifyevery', 'in'],
    ['skel', 'skeletons', 'simplifyrdp', 'in'],
    ['skel', 'skeletons', 'simplifyvw', 'in'],
    ['mesh', 'meshes', 'cleanmesh', 'in'],
    ['cleanmesh', 'out', 'skeletonize', 'in'],
    ['nblast', 'scores', 'matchtop', 'in'],
    ['nblast', 'scores', 'matchabove', 'in'],
    ['nblast', 'scores', 'matchcount', 'in'],
    ['skel', 'skeletons', 'nblastKnn', 'query'],
    ['skel', 'skeletons', 'nblast', 'query'],
    ['skel', 'skeletons', 'nblastPair', 'query'],
    ['skel', 'skeletons', 'nblastPair', 'target'],
    ['skel', 'skeletons', 'distance', 'query'],
    ['skel', 'skeletons', 'distanceWithin', 'query'],
    ['skel', 'skeletons', 'distanceWithin', 'target'],
    ['mesh', 'meshes', 'distanceMesh', 'query'],
    ['nblast', 'scores', 'linkage', 'in'],
    ['nblast', 'scores', 'embed', 'matrix'],
    // Wired, so the golden shows the join rather than the `annotation = None` branch — which is
    // the half that can silently disagree with `core.relabel`'s helper.
    ['find', 'neurons', 'embed', 'annotations'],
    ['pvec', 'out', 'embedFeatures', 'features'],
    /*
     * From the URL table rather than from `NBLAST k-NN`, which is the pairing this port exists
     * for and is a TODO in R — `nat.nblast` has no k-NN equivalent, so wiring it there would
     * leave the whole neighbours branch, `coda_umap_knn` included, unreachable in one of the two
     * languages and therefore unrunnable by `probe:r-helpers`. The port takes any table, which
     * is what makes this a legitimate route rather than a stand-in: a hand-built neighbour list
     * reaches it exactly this way.
     */
    ['url', 'out', 'embedKnn', 'neighbours'],
    ['linkage', 'tree', 'cut', 'in'],
    ['linkage', 'tree', 'cutH', 'in'],
    // Through the Cut rather than off the Linkage, so the golden shows a Dendrogram reading a
    // tree that has been cut — which is the arrangement that colours its branches.
    ['cut', 'tree', 'dendro', 'in'],
    // The same neuron table that fed the clustering, naming the leaves — see `out.dendrogram`.
    ['find', 'neurons', 'dendro', 'annotations'],
    ['dendro', 'selected', 'sel', 'labels'],
    ['cut', 'clusters', 'clu', 'labels'],
    ['find', 'neurons', 'clu', 'neurons'],
    ['skel', 'skeletons', 'v3d', 'skeletons'],
    // A second socket, which R drew as `plot3d(skeletons, synapses)`: a subset, and an error.
    ['syn', 'points', 'v3d', 'points'],
    ['ds', 'dataset', 'roimesh', 'dataset'],
    ['roimesh', 'meshes', 'v3d', 'volumes'],
    ['between', 'points', 'inrois', 'points'],
    ['roimesh', 'meshes', 'inrois', 'volumes'],
    ['inrois', 'inside', 'synedges', 'in'],
    ['stack', 'out', 'muted', 'in'],
    ['url', 'out', 'rename', 'in'],
    ['find', 'neurons', 'edit', 'in'],
    ['upload', 'out', 'gsheet', 'annotations'],
    ['suggestions', 'tips', 'review', 'tips'],
    ['suggestions', 'tips', 'tippoints', 'in'],
    ['suggestions', 'candidates', 'review', 'candidates'],
  ]
  for (const [from, out, to, into] of edges) g = wire(g, from, out, to, into)

  // Muted on the canvas: the notebook has to say so rather than quietly omitting it.
  g = {
    ...g,
    nodes: g.nodes.map((n) =>
      n.id === 'muted' ? { ...n, disabled: true, title: 'Muted step' } : n,
    ),
  }
  return g
}

/**
 * The CAVE half.
 *
 * Kept apart from `everythingGraph` because its datasets are CAVE's — a document of its own in
 * either language — and because it wants a shape the everything graph does not: the reference wiring that made
 * reference edges necessary in the first place. `CAVE table → Update root IDs → Dataset`, with
 * both nodes pointing their Dataset sockets *back* at the dataset they feed, which is two edges
 * between one pair in opposite directions and a cycle at node granularity.
 *
 * The `Custom CAVE` node is here for the reason all six neuPrint families are in the other
 * graph: it and `dataset.flywire` share an emitter but not the branch that resolves a
 * materialization, so a fixture reaching only one of them records only half the code.
 *
 * The chain is three sources deep — FlyTable, then a wide CAVE table, then a long one — because
 * what each adds is different: SeaTable is a whole other library, the wide and long CAVE forms
 * are two branches of one emitter, and only a chain exercises the outer join between them.
 */
export function caveGraph(): CodaGraph {
  let g = emptyGraph('CAVE')
  g.meta = { ...g.meta, description: 'The CAVE nodes, wired the way references exist for.' }

  const nodes: Spec[] = [
    { id: 'ds', type: 'dataset.flywire', col: 4, params: { version: '783' } },
    /*
     * The other two published datastacks, wired to nothing. They share `dataset.flywire`'s
     * generated emitter and reach no branch of it that FlyWire does not, so this is coverage
     * rather than a second assertion — but the coverage is the point: a family added to the
     * table with no fixture node is a dataset the exporter has never been run against.
     */
    { id: 'banc', type: 'dataset.banc', col: 4, row: 4, params: { version: '888' } },
    { id: 'minnie', type: 'dataset.minnie65', col: 4, row: 5, params: { version: '1822' } },
    // Both SeaTable registrations, since they share an emitter and differ in the host it
    // defaults to — a fixture reaching one records half the code.
    {
      id: 'sea',
      type: 'annotation.seaTable',
      col: -2,
      params: { base: 'my base', table: 'types', idColumn: 'root_id' },
    },
    {
      id: 'fly',
      type: 'annotation.flyTable',
      col: -1,
      params: { base: 'main', table: 'info', columns: 'cell_type, side', idColumn: 'root_id' },
    },
    {
      id: 'ann',
      type: 'annotation.caveTable',
      col: 0,
      params: { datastack: 'flywire_fafb_public:783', table: 'nuclei_v1', columns: 'volume' },
    },
    {
      id: 'annLong',
      type: 'annotation.caveTable',
      col: 1,
      params: {
        table: 'hierarchical_neuron_annotations',
        idColumn: 'target_id',
        pivotOn: 'classification_system',
        valueColumn: 'cell_type',
      },
    },
    {
      id: 'filter',
      type: 'core.filterTable',
      col: 2,
      params: { column: 'type', op: 'notEmpty' },
    },
    {
      id: 'repair',
      type: 'cave.updateRootIds',
      col: 3,
      params: { idColumn: 'neuronId', supervoxelColumn: 'supervoxel_id' },
    },
    // The other route, which reads no supervoxel and emits its own helper.
    {
      id: 'repairVote',
      type: 'cave.updateRootIds',
      col: 3,
      row: 3,
      params: { idColumn: 'neuronId', method: 'majority' },
    },
    { id: 'table', type: 'out.table', col: 5, row: 1 },
    {
      id: 'find',
      type: 'neuron.findNeurons',
      col: 5,
      params: { filters: encodeRows([{ field: 'type', op: 'matches', values: ['LC.*'] }]) },
    },
    // A neuPrint-only node on a CAVE dataset: the walk turns an undeclared backend into a TODO,
    // and the golden is where that message is read. Find Neurons used to be this one, and is now
    // written for both — which is the shape of the whole exercise, so the marker moved rather
    // than the assertion being dropped.
    { id: 'summary', type: 'out.datasetSummary', col: 6, params: {} },
    /*
     * And one that *is* written for both, since only its index fetch is backend-specific. The
     * query and the selection are both set so the golden carries the search and the text-keyed
     * `isin` — a CAVE id column is `str`, and comparing it against Python ints matches nothing.
     */
    {
      id: 'explore',
      type: 'neuron.explore',
      col: 5,
      row: 2,
      params: { query: 'side=left', selection: ['720575940628857210'] },
    },
    {
      id: 'custom',
      type: 'dataset.cave',
      col: 0,
      row: 2,
      params: { datastack: 'wclee_aedes_brain', version: '117', neuronTable: 'nuclei' },
    },
    /*
     * The two discovery nodes, and they are here as a *pair* because between them they cover the
     * two ways a CAVE node learns its datastack — the branch `discoveryClient` exists for.
     * `tables` takes it from the Dataset wired to it, whose cell the walk has already bound, so
     * the golden records `<dataset>.client`; `info` takes it from its own field, so the golden
     * records a second `CAVEclient(...)` being constructed. One of them alone would record half
     * the emitter.
     */
    { id: 'tables', type: 'cave.tables', col: 5, row: 3, params: { includeViews: true } },
    {
      id: 'info',
      type: 'cave.tableInfo',
      col: 6,
      row: 3,
      params: { datastack: 'flywire_fafb_public:783', table: 'nuclei_v1' },
    },
    /*
     * Synapses Between on both CAVE branches: FlyWire's configured synapse table, named and with
     * a score column the floor reaches, and the Aedes datastack beside it, whose table the emitter
     * has to take from elsewhere and which has no score for the floor to cut.
     */
    {
      id: 'between',
      type: 'neuron.synapsesBetween',
      col: 6,
      row: 4,
      params: { minConfidence: 50 },
    },
    {
      id: 'betweenAedes',
      type: 'neuron.synapsesBetween',
      col: 1,
      row: 4,
      params: { location: 'post', minConfidence: 2 },
    },
    // Sources only, fragments off: one `in` filter and the index membership after it.
    { id: 'betweenDown', type: 'neuron.synapsesBetween', col: 6, row: 5 },
    /*
     * The CAVE scene, built from the datastack's info rather than fetched, and opened in the
     * datastack's own viewer. One neuron added, so the lookup reads `labels` rather than
     * neuprint-python; one colour for all, the mode with no data to read.
     */
    {
      id: 'ngCave',
      type: 'out.neuroglancer',
      col: 6,
      row: 6,
      params: {
        selectionEdits: ['+720575940600000001'],
        segmentColorMode: 'constant',
        segmentColor: '2',
      },
    },
  ]
  for (const spec of nodes) g = place(g, spec)

  const edges: Array<[string, string, string, string]> = [
    // The reference wiring: both of these name the dataset they feed.
    ['ds', 'dataset', 'annLong', 'dataset'],
    ['ds', 'dataset', 'repair', 'dataset'],
    ['sea', 'annotations', 'fly', 'annotations'],
    ['fly', 'annotations', 'ann', 'annotations'],
    ['ann', 'annotations', 'annLong', 'annotations'],
    ['annLong', 'annotations', 'filter', 'in'],
    ['filter', 'out', 'repair', 'in'],
    ['repair', 'out', 'ds', 'annotations'],
    ['repair', 'out', 'table', 'in'],
    ['ds', 'dataset', 'repairVote', 'dataset'],
    ['filter', 'out', 'repairVote', 'in'],
    ['ds', 'dataset', 'find', 'dataset'],
    ['ds', 'dataset', 'summary', 'dataset'],
    ['ds', 'dataset', 'explore', 'dataset'],
    ['ds', 'dataset', 'tables', 'dataset'],
    ['ds', 'dataset', 'between', 'dataset'],
    ['find', 'neurons', 'between', 'sources'],
    ['find', 'neurons', 'between', 'targets'],
    ['custom', 'dataset', 'betweenAedes', 'dataset'],
    ['find', 'neurons', 'betweenAedes', 'sources'],
    ['find', 'neurons', 'betweenAedes', 'targets'],
    ['ds', 'dataset', 'betweenDown', 'dataset'],
    ['find', 'neurons', 'betweenDown', 'sources'],
    ['ds', 'dataset', 'ngCave', 'dataset'],
    ['find', 'neurons', 'ngCave', 'neurons'],
  ]
  for (const [from, out, to, into] of edges) g = wire(g, from, out, to, into)
  return g
}

/**
 * The Custom Dataset half: the dataset assembled from a neuron table, an edge list and a synapse
 * table on disk, and a precomputed bucket's geometry, with the query nodes that branch on it.
 *
 * Its own graph for `caveGraph`'s reason — R emits none of these, and a Custom Dataset in
 * `everythingGraph` would put a column of TODOs into the R golden. The two files are local and
 * never held, so the footers are unread and every picker resolves to its declared default, which
 * is what a notebook exported from a cold session writes; `export.test.ts` covers a read footer.
 */
export function customGraph(): CodaGraph {
  let g = emptyGraph('Custom dataset')
  g.meta = { ...g.meta, description: 'A dataset assembled from parts, and what asks it.' }

  const nodes: Spec[] = [
    {
      id: 'types',
      type: 'core.tableFromUrl',
      col: 0,
      params: { url: 'https://example.org/cell_types.csv' },
    },
    // A Delta table's folder, as CAVE publishes an edge list: the notebook reads it with deltalake.
    {
      id: 'edgeFile',
      type: 'core.linkTable',
      col: 0,
      row: 1,
      params: { url: 'gs://example-bucket/connectome/edges' },
    },
    {
      id: 'synFile',
      type: 'core.linkTable',
      col: 0,
      row: 2,
      params: { fileId: 'file-synapses', fileName: 'synapses.parquet' },
    },
    // A confidence threshold on the file, read nowhere: it rides on the file to the lookups.
    {
      id: 'synFilter',
      type: 'core.filterTable',
      col: 1,
      row: 2,
      params: { column: 'score', op: 'ge', value: '0.5' },
    },
    {
      id: 'bucket',
      type: 'dataset.ngsource',
      col: 0,
      row: 3,
      params: { url: 'precomputed://gs://flywire_v141_m783' },
    },
    { id: 'custom', type: 'connectome:customDataset', col: 1, params: { name: 'My fly' } },
    {
      id: 'find',
      type: 'neuron.findNeurons',
      col: 2,
      params: { filters: encodeRows([{ field: 'type', op: 'matches', values: ['LC.*'] }]) },
    },
    { id: 'explore', type: 'neuron.explore', col: 2, row: 1, params: { query: 'LC4' } },
    { id: 'ids', type: 'neuron.inputIds', col: 2, row: 2, params: { ids: '1 2 3' } },
    // Both walks: one hop with the neuron table's rows for the set, and the multi-hop one.
    { id: 'conn', type: 'neuron.connectivity', col: 3, params: { neuronRows: 'full' } },
    {
      id: 'walk',
      type: 'neuron.connectivity',
      col: 3,
      row: 1,
      params: { hops: 2, direction: 'both', includeFragments: true },
    },
    { id: 'syn', type: 'neuron.synapses', col: 3, row: 2, params: { polarity: 'pre' } },
    { id: 'between', type: 'neuron.synapsesBetween', col: 3, row: 3 },
    { id: 'skel', type: 'neuron.skeletons', col: 4 },
    // Straight off the bucket rather than through the dataset: the precomputed branch.
    { id: 'mesh', type: 'neuron.meshes', col: 4, row: 1 },
    {
      id: 'rows',
      type: 'core.readRows',
      col: 4,
      row: 2,
      params: { columns: ['pre_pt_root_id', 'x', 'y', 'z'], matchColumn: 'pre_pt_root_id' },
    },
  ]
  for (const spec of nodes) g = place(g, spec)

  const edges: Array<[string, string, string, string]> = [
    ['types', 'out', 'custom', 'neurons'],
    ['edgeFile', 'file', 'custom', 'edges'],
    ['synFile', 'file', 'synFilter', 'in'],
    ['synFilter', 'out', 'custom', 'synapses'],
    ['bucket', 'dataset', 'custom', 'meshes'],
    ['bucket', 'dataset', 'custom', 'skeletons'],
    ['custom', 'dataset', 'find', 'dataset'],
    ['custom', 'dataset', 'explore', 'dataset'],
    ['custom', 'dataset', 'ids', 'dataset'],
    ['custom', 'dataset', 'conn', 'dataset'],
    ['find', 'neurons', 'conn', 'neurons'],
    ['custom', 'dataset', 'walk', 'dataset'],
    ['find', 'neurons', 'walk', 'neurons'],
    ['custom', 'dataset', 'syn', 'dataset'],
    ['find', 'neurons', 'syn', 'neurons'],
    ['custom', 'dataset', 'between', 'dataset'],
    ['find', 'neurons', 'between', 'sources'],
    ['ids', 'neurons', 'between', 'targets'],
    ['custom', 'dataset', 'skel', 'dataset'],
    ['find', 'neurons', 'skel', 'neurons'],
    ['bucket', 'dataset', 'mesh', 'dataset'],
    ['find', 'neurons', 'mesh', 'neurons'],
    ['synFile', 'file', 'rows', 'file'],
    ['find', 'neurons', 'rows', 'ids'],
  ]
  for (const [from, out, to, into] of edges) g = wire(g, from, out, to, into)
  return g
}

/**
 * The CATMAID half: both published VFB instances, a Custom CATMAID, and every query node a CATMAID
 * project can answer.
 *
 * Its own graph rather than part of `everythingGraph`, though both languages emit it: a CATMAID
 * dataset's cells read from a generated class rather than a client, so they are a different
 * document, and keeping them apart keeps the everything golden a neuPrint document.
 *
 * It is also the graph `live.test.ts` runs against VFB (`EXPORT_LIVE=catmaid`) and hands to the probe scripts,
 * which is why its questions are real ones with small answers — fifteen DA1 projection neurons and
 * two named skeletons — rather than the everything graph's placeholders. `lab` is the one node the
 * live run leaves out (`withLab: false`): its server is invented.
 */
export function catmaidGraph({ withLab = true }: { withLab?: boolean } = {}): CodaGraph {
  let g = emptyGraph('CATMAID')
  g.meta = { ...g.meta, description: 'A CATMAID project, and what asks it.' }

  const da1 = encodeRows([{ field: 'type', op: 'is', values: ['Uniglomerular mALT DA1 lPN'] }])
  const nodes: Spec[] = [
    { id: 'fafb', type: 'dataset.catmaid.fafb', col: 0 },
    { id: 'find', type: 'neuron.findNeurons', col: 1, params: { filters: da1 } },
    { id: 'explore', type: 'neuron.explore', col: 1, row: 1, params: { query: 'DA1' } },
    { id: 'ids', type: 'neuron.inputIds', col: 1, row: 2, params: { ids: '16 27' } },
    // One hop with the neuron table's rows for the set, and a two-hop walk both ways.
    {
      id: 'conn',
      type: 'neuron.connectivity',
      col: 2,
      params: { minWeight: 5, neuronRows: 'full' },
    },
    {
      id: 'walk',
      type: 'neuron.connectivity',
      col: 2,
      row: 1,
      params: { hops: 2, direction: 'both', minWeight: 20, includeFragments: true },
    },
    { id: 'adj', type: 'neuron.adjacency', col: 2, row: 2 },
    { id: 'adjType', type: 'neuron.adjacency', col: 2, row: 3, params: { groupByType: true } },
    { id: 'skel', type: 'neuron.skeletons', col: 3 },
    { id: 'syn', type: 'neuron.synapses', col: 3, row: 1 },
    {
      id: 'synPre',
      type: 'neuron.synapses',
      col: 3,
      row: 2,
      params: { polarity: 'pre', minConfidence: 4 },
    },
    // Both sides bound, and one side open: the two routes a CATMAID answer takes. The bound pair
    // reads the postsynaptic link's confidence, floored, which is the other link of each pair.
    {
      id: 'between',
      type: 'neuron.synapsesBetween',
      col: 3,
      row: 3,
      params: { location: 'post', minConfidence: 3 },
    },
    { id: 'betweenOut', type: 'neuron.synapsesBetween', col: 3, row: 4 },
    { id: 'rmesh', type: 'neuron.roiMeshes', col: 4, params: { rois: ['LAL_L', 'MB_PED_R'] } },
    { id: 'rois', type: 'out.rois', col: 4, row: 1 },
    { id: 'desc', type: 'dataset.description', col: 4, row: 2 },
    // L1 meta-annotates no neuron names, so its `type` is each neuron's name.
    { id: 'l1', type: 'dataset.catmaid.l1', col: 0, row: 5 },
    {
      id: 'l1find',
      type: 'neuron.findNeurons',
      col: 1,
      row: 5,
      params: { filters: encodeRows([{ field: 'type', op: 'matches', values: ['MBON-.*'] }]) },
    },
    ...(withLab
      ? [
          {
            id: 'lab',
            type: 'dataset.catmaid',
            col: 0,
            row: 6,
            params: { server: 'catmaid.example.org', project: '3' },
          },
          { id: 'labExplore', type: 'neuron.explore', col: 1, row: 6 },
        ]
      : []),
  ]
  for (const spec of nodes) g = place(g, spec)

  const edges: Array<[string, string, string, string]> = [
    ['fafb', 'dataset', 'find', 'dataset'],
    ['fafb', 'dataset', 'explore', 'dataset'],
    ['fafb', 'dataset', 'ids', 'dataset'],
    ['fafb', 'dataset', 'conn', 'dataset'],
    ['find', 'neurons', 'conn', 'neurons'],
    ['fafb', 'dataset', 'walk', 'dataset'],
    ['ids', 'neurons', 'walk', 'neurons'],
    ['fafb', 'dataset', 'adj', 'dataset'],
    ['find', 'neurons', 'adj', 'sources'],
    ['find', 'neurons', 'adj', 'targets'],
    ['fafb', 'dataset', 'adjType', 'dataset'],
    ['find', 'neurons', 'adjType', 'sources'],
    ['find', 'neurons', 'adjType', 'targets'],
    ['fafb', 'dataset', 'skel', 'dataset'],
    ['ids', 'neurons', 'skel', 'neurons'],
    ['fafb', 'dataset', 'syn', 'dataset'],
    ['ids', 'neurons', 'syn', 'neurons'],
    ['fafb', 'dataset', 'synPre', 'dataset'],
    ['ids', 'neurons', 'synPre', 'neurons'],
    ['fafb', 'dataset', 'between', 'dataset'],
    ['find', 'neurons', 'between', 'sources'],
    ['find', 'neurons', 'between', 'targets'],
    ['fafb', 'dataset', 'betweenOut', 'dataset'],
    ['ids', 'neurons', 'betweenOut', 'sources'],
    ['fafb', 'dataset', 'rmesh', 'dataset'],
    ['fafb', 'dataset', 'rois', 'dataset'],
    ['fafb', 'dataset', 'desc', 'dataset'],
    ['l1', 'dataset', 'l1find', 'dataset'],
  ]
  if (withLab) edges.push(['lab', 'dataset', 'labExplore', 'dataset'])
  for (const [from, out, to, into] of edges) g = wire(g, from, out, to, into)
  return g
}

/**
 * The CAVE graph `live.test.ts` runs (`EXPORT_LIVE=cave`) against FlyWire's public datastack and hands to the
 * probe scripts — `caveGraph`'s node types asked real, small questions, where that graph's
 * params exist to reach branches. Read-only throughout.
 *
 * Its stale ids are four roots of v630's `proofread_neurons` that v783 no longer has, so Update
 * root IDs has something to repair. The CAVE table is keyed by `pt_root_id`, the node's default:
 * `caveGraph` keys the same reference table by `target_id`, which the canvas refuses with "column
 * target_id not found in proofread_neurons", as both documents do — a fixture reaching a branch,
 * not a question anybody can ask.
 */
export function caveProbeGraph(): CodaGraph {
  let g = emptyGraph('CAVE probe')
  g.meta = { ...g.meta, description: 'FlyWire public, asked through every CAVE node.' }

  const lc14b = encodeRows([{ field: 'type', op: 'is', values: ['LC14b'] }])
  const pivot = {
    datastack: 'flywire_fafb_public:783',
    table: 'hierarchical_neuron_annotations',
    pivotOn: 'classification_system',
    valueColumn: 'cell_type',
  }
  const nodes: Spec[] = [
    { id: 'ds', type: 'dataset.flywire', col: 0, params: { version: '783' } },
    { id: 'find', type: 'neuron.findNeurons', col: 1, params: { filters: lc14b } },
    { id: 'explore', type: 'neuron.explore', col: 1, row: 1, params: { query: 'LC14' } },
    { id: 'between', type: 'neuron.synapsesBetween', col: 2, params: { minConfidence: 50 } },
    { id: 'betweenOut', type: 'neuron.synapsesBetween', col: 2, row: 1 },
    { id: 'ann', type: 'annotation.caveTable', col: 2, row: 2, params: pivot },
    {
      id: 'stale',
      type: 'neuron.inputIds',
      col: 1,
      row: 4,
      params: {
        ids: '720575940620360528 720575940626062364 720575940631118354 720575940621553279',
      },
    },
    // Its supervoxel picker falls back to the id column, the only one the ids carry.
    { id: 'repair', type: 'cave.updateRootIds', col: 2, row: 4 },
    {
      id: 'repairVote',
      type: 'cave.updateRootIds',
      col: 2,
      row: 6,
      params: { method: 'majority' },
    },
    {
      id: 'tables',
      type: 'cave.tables',
      col: 2,
      row: 5,
      params: { datastack: 'flywire_fafb_public:783', includeViews: true },
    },
    {
      id: 'info',
      type: 'cave.tableInfo',
      col: 2,
      row: 6,
      params: { datastack: 'flywire_fafb_public:783', table: 'proofread_neurons' },
    },
  ]
  for (const spec of nodes) g = place(g, spec)

  const edges: Array<[string, string, string, string]> = [
    ['ds', 'dataset', 'find', 'dataset'],
    ['ds', 'dataset', 'explore', 'dataset'],
    ['ds', 'dataset', 'between', 'dataset'],
    ['find', 'neurons', 'between', 'sources'],
    ['find', 'neurons', 'between', 'targets'],
    ['ds', 'dataset', 'betweenOut', 'dataset'],
    ['find', 'neurons', 'betweenOut', 'sources'],
    ['stale', 'neurons', 'repair', 'in'],
    ['ds', 'dataset', 'repair', 'dataset'],
    ['stale', 'neurons', 'repairVote', 'in'],
    ['ds', 'dataset', 'repairVote', 'dataset'],
  ]
  for (const [from, out, to, into] of edges) g = wire(g, from, out, to, into)
  return g
}

/**
 * A dataset node wired to one query node, both built over their declared defaults.
 *
 * The counterpart of `everythingGraph` for a setting that lives on the **dataset** and shows up
 * in every query cell below it. The everything graph cannot test one: `paramsFor` above gives its
 * dataset nodes the population checkboxes a graph saved before they existed carries — off — which
 * is what makes the unchanged goldens a proof that such a graph still exports exactly as it did.
 *
 * Here rather than copied into both `export.test.ts` files, which is where it started: the two
 * were character-identical, and a graph builder that drifts between the languages is how their
 * two suites come to be checking different things while both stay green.
 */
export function twoNodeGraph(
  datasetType: string,
  datasetParams: ParamValues,
  queryType: string,
  queryParams: ParamValues = {},
): CodaGraph {
  let g = emptyGraph('two-node')
  for (const [id, type, params] of [
    ['ds', datasetType, datasetParams],
    ['q', queryType, queryParams],
  ] as const) {
    g = addNode(g, {
      id,
      type,
      position: { x: 0, y: 0 },
      params: { ...defaultParams(requireNodeDef(type)), ...params } as ParamValues,
    })
  }
  return addEdge(g, {
    source: 'ds',
    sourceHandle: 'dataset',
    target: 'q',
    targetHandle: 'dataset',
  })
}

/**
 * dataset → find → paths, for the two settings the exporters refuse on.
 *
 * Here rather than in one of the two test files because both refuse, in the same two places and
 * for the same two reasons — and a refusal asserted against a graph each file built for itself is
 * how the pair comes to disagree about which node was even being exported. Over declared
 * defaults, `twoNodeGraph`'s rule above and for its reason.
 */
export function pathsGraph(params: ParamValues = {}): CodaGraph {
  let g = emptyGraph('paths')
  for (const [id, type, nodeParams] of [
    ['ds', 'dataset.hemibrain', { version: 'v1.2.1' }],
    [
      'find',
      'neuron.findNeurons',
      { filters: encodeRows([{ field: 'type', op: 'matches', values: ['LC4'] }]) },
    ],
    ['paths', 'neuron.paths', params],
  ] as const) {
    g = addNode(g, {
      id,
      type,
      position: { x: 0, y: 0 },
      params: { ...defaultParams(requireNodeDef(type)), ...nodeParams } as ParamValues,
    })
  }
  // One neuron set into both ends: what is under test is the node's own settings, and a second
  // search would only be a second thing for a refusal to be about.
  const edges: Array<[string, string, string, string]> = [
    ['ds', 'dataset', 'find', 'dataset'],
    ['ds', 'dataset', 'paths', 'dataset'],
    ['find', 'neurons', 'paths', 'sources'],
    ['find', 'neurons', 'paths', 'targets'],
  ]
  for (const [from, out, to, into] of edges) g = wire(g, from, out, to, into)
  return g
}

/**
 * hemibrain → Find Neurons → one node under test, its named ports wired from those two.
 *
 * The edge-property suites' builder, here for `twoNodeGraph`'s reason: the notebook suite and the
 * R suite each carried a character-identical copy, and two copies drift until the two suites
 * check different graphs while both stay green. Over declared defaults, like the rest.
 */
export function findChainGraph(
  type: string,
  params: ParamValues,
  ports: Record<string, 'dataset' | 'neurons'>,
): CodaGraph {
  let g = emptyGraph('find-chain')
  const nodes: Array<[string, string, ParamValues]> = [
    ['ds', 'dataset.hemibrain', { version: 'v1.2.1' }],
    [
      'find',
      'neuron.findNeurons',
      { filters: encodeRows([{ field: 'type', op: 'matches', values: ['LC4'] }]) },
    ],
    ['n', type, params],
  ]
  for (const [id, nodeType, nodeParams] of nodes) {
    g = addNode(g, {
      id,
      type: nodeType,
      position: { x: 0, y: 0 },
      params: { ...defaultParams(requireNodeDef(nodeType)), ...nodeParams } as ParamValues,
    })
  }
  g = wire(g, 'ds', 'dataset', 'find', 'dataset')
  for (const [port, from] of Object.entries(ports)) {
    g = wire(g, from === 'dataset' ? 'ds' : 'find', from, 'n', port)
  }
  return g
}

/**
 * The FlyTable graph `live.test.ts` runs (`EXPORT_LIVE=flytable`) against FlyWire's `main.info`,
 * read-only. Three reads of one table, because each reaches a different half of the helpers: a
 * named handful spanning the column types the canvas distinguishes (text, single-select, number,
 * checkbox); every column, which adds a date, a multiple-select, long text and a last-modifier,
 * and is where SeaTable's bookkeeping columns would show if a document read them; and a chain,
 * whose `side` collides with the first read's so the join's coalescing rule is exercised.
 */
export function flytableProbeGraph(): CodaGraph {
  let g = emptyGraph('FlyTable probe')
  g.meta = { ...g.meta, description: 'FlyWire’s main.info on FlyTable, read three ways.' }
  const info = { base: 'main', table: 'info' }
  const nodes: Spec[] = [
    {
      id: 'fly',
      type: 'annotation.flyTable',
      col: 0,
      params: { ...info, columns: 'cell_type, side, super_class, top_nt_conf, proofread' },
    },
    { id: 'flyAll', type: 'annotation.flyTable', col: 0, row: 1, params: info },
    {
      id: 'flyChain',
      type: 'annotation.flyTable',
      col: 1,
      params: { ...info, columns: 'hemibrain_type, side' },
    },
  ]
  for (const spec of nodes) g = place(g, spec)
  return wire(g, 'fly', 'annotations', 'flyChain', 'annotations')
}
