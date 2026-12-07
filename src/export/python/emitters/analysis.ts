/**
 * The remaining data nodes: Build Network, the two importers, Paths, the clustering trio, and
 * the connectivity-similarity pair.
 */

// An emitter may reach `src/ui`, which is what keeps the palette in one place rather than
// transcribed into two exporters — the same licence `out.scatter`'s emitter takes.
import { MAX_SERIES } from '../../../style/colors'
import { clusterColor } from '../../../style/encoding'
import { pyList, pyStr, pyValue } from '../py'
import { meshCleanParamsFrom, skeletonCleanParamsFrom } from '../../../nodes/lib/cleanOps'
import { skeletonSimplifyParamsFrom, thins } from '../../../nodes/lib/simplifyOps'
import { skeletonizeParamsFrom } from '../../../nodes/lib/skeletonizeOps'
import { NM_PER_UM } from '../../../data/units'
import {
  distanceKindOf,
  distanceParamsFrom,
  mixedQuantityRefusal,
} from '../../../nodes/lib/geometryDistance'
import { ID_COLUMN_NAME } from '../../../core/ids'
import { rawFileNote } from '../../../data/rawFileUrl'
import { portIdAt } from '../../../core/ports'
import { centralityOptions } from '../../../nodes/analysis/networkCentrality'
import { uploadMeshUnit } from '../../../nodes/query/uploadMesh'
import { BOX_FACES, boxVertices, readBox } from '../../../nodes/lib/boundingBox'
import { registerEmitter } from '../registry'
import type { EmitContext } from '../types'
import { codaIds } from './common'
import { pyFilterMask } from './table'
import { importTimeColumns } from '../../../nodes/lib/tableOps'
import { ISO_TIME } from '../../../core/time'
import { COMMON_SPACE, nerveCordIn, spaceById } from '../../../data/transforms/spaces'
import type { EmbedNote, LinkageNote, SimilarityCall } from '../../plans/analysis'
import type { MatchesNote } from '../../plans/analysis'
import {
  compareConnectivityPlan,
  cutPlan,
  dotmotifPlan,
  embedPlan,
  filterNetworkPlan,
  landmarkPlan,
  linkagePlan,
  matchesPlan,
  partnerVectorsPlan,
  similarityPlan,
} from '../../plans/analysis'
import { dendrogramSelection } from '../../plans/viewers'
import { tableFromUrlPlan } from '../../plans/table'

// ---------------------------------------------------------------------------
// Build Network
// ---------------------------------------------------------------------------

registerEmitter('net.build', (ctx) => {
  const edges = ctx.wired('edges')

  ctx.require('networkx')
  ctx.require('pandas')
  const out = ctx.output('network')
  const source = ctx.column('source') ?? 'preId'
  const target = ctx.column('target') ?? 'postId'
  const weight = ctx.column('weight') ?? 'weight'
  const directed = ctx.params.directed !== false
  const nodes = ctx.input('nodes')

  const lines: string[] = [
    // Parallel links merge, and only `weight` is summed. Coda is deliberate about that: a
    // number in a connectivity table is as often an identifier as a measure, and summing
    // `preId` produces a large plausible integer nobody can spot as nonsense.
    `_links = (`,
    `    ${edges}.groupby([${pyStr(source)}, ${pyStr(target)}], dropna=False)`,
    `    .agg(weight=(${pyStr(weight)}, 'sum'), edges=(${pyStr(weight)}, 'size'))`,
    `    .reset_index()`,
    `)`,
  ]

  const minWeight = Number(ctx.params.minWeight)
  if (minWeight > 0) lines.push(`_links = _links[_links['weight'] >= ${minWeight}]`)

  lines.push(
    `${out} = nx.from_pandas_edgelist(`,
    `    _links,`,
    `    source=${pyStr(source)},`,
    `    target=${pyStr(target)},`,
    `    edge_attr=['weight', 'edges'],`,
    `    create_using=nx.DiGraph if ${directed ? 'True' : 'False'} else nx.Graph,`,
    `)`,
  )

  if (nodes) {
    const nodeKey = ctx.column('nodeKey') ?? 'neuronId'
    lines.push(
      ``,
      // The node join is one row per node, so every column rides along — unlike the link
      // merge above, where a value survives only if every merged row agrees on it.
      `nx.set_node_attributes(`,
      `    ${out},`,
      `    ${nodes}.set_index(${pyStr(nodeKey)}).to_dict('index'),`,
      `)`,
    )
  }

  return lines
})

// ---------------------------------------------------------------------------
// DotMotif
// ---------------------------------------------------------------------------

registerEmitter('net.dotmotif', (ctx) => {
  const plan = dotmotifPlan(ctx)
  return [...ctx.todo(plan.refusal), ...plan.comments]
})

// ---------------------------------------------------------------------------
// Network Metrics
// ---------------------------------------------------------------------------

/**
 * The graph statistics, out of `coda_network_metrics`.
 *
 * A helper rather than inline lines, on `out.describe`'s model and for its reason: the work is
 * a projection and a dozen networkx calls, and a notebook cell is not where somebody should
 * have to read why self-loops leave before the triangles are counted.
 *
 * The pass-through gets the columns written onto it, which is what the node does on the canvas
 * — that is what makes `size by clustering` in a viewer downstream a column picker rather than
 * a second node. `zip` against `G.nodes()` rather than a join on the `id` column, because the
 * helper built its rows by walking that same iterator: a node id in networkx is whatever object
 * the frame was built from, and matching on the string form would miss every integer id.
 */
registerEmitter('net.metrics', (ctx) => {
  const src = ctx.wired('in')

  ctx.require('networkx')
  ctx.require('pandas')
  ctx.helper('coda_network_metrics')

  const out = ctx.output('out')
  const nodes = ctx.output('nodes')
  const summary = ctx.output('summary')

  return [
    `${out} = ${src}`,
    `${nodes}, ${summary} = coda_network_metrics(${out})`,
    `nx.set_node_attributes(`,
    `    ${out},`,
    `    dict(zip(${out}.nodes(), ${nodes}.drop(columns=['id']).to_dict('records'))),`,
    `)`,
    // A bare name on the last line is how a notebook displays a frame — the summary rather
    // than the pass-through, because the summary is what this node is for.
    summary,
  ]
})

// ---------------------------------------------------------------------------
// Network Centrality
// ---------------------------------------------------------------------------

/**
 * Betweenness, closeness, PageRank, eigenvector and Louvain, out of `coda_network_centrality`.
 *
 * Every measure is networkx's own, and that is the whole reason this emitter is short:
 * `scripts/probe-network-metrics.py` pins Coda's implementations against these exact functions,
 * so the notebook is the thing the canvas was checked against rather than a second
 * implementation that could drift from it.
 *
 * The two `NOTE`s are the differences that would otherwise be silent. Under sampling, the
 * summary's path statistics are absent here and present on the canvas — networkx's `k` does not
 * expose the distances its pivots visited, and computing them exactly is the cost sampling was
 * chosen to avoid. And communities come from a different Louvain implementation, so the
 * partition can differ while the modularity matches.
 */
registerEmitter('net.centrality', (ctx) => {
  const src = ctx.wired('in')
  const options = centralityOptions(ctx.params)

  ctx.require('networkx')
  ctx.require('pandas')
  ctx.helper('coda_network_centrality')

  const out = ctx.output('out')
  const nodes = ctx.output('nodes')
  const summary = ctx.output('summary')

  return [
    ...(options.samples > 0 && (options.betweenness || options.closeness)
      ? ctx.note(
          `Betweenness is sampled from ${options.samples} source nodes (\`Sample\`), as in Coda. ` +
            `Mean path length and diameter are left empty, because networkx does not return ` +
            `the distances it measured while sampling.`,
        )
      : []),
    ...(options.communities
      ? ctx.note(
          "Communities come from networkx's Louvain implementation, and Coda uses " +
            "graphology's. Both optimise modularity, but the partition can differ.",
        )
      : []),
    `${out} = ${src}`,
    `${nodes}, ${summary} = coda_network_centrality(`,
    `    ${out},`,
    /*
     * The kwargs are `CentralityOptions`' own keys, not ten hand-written lines that happen to
     * match them. The helper's signature is that interface by construction, so an option added
     * to the node and forgotten here is the failure this spelling removes — and `pyValue`
     * already knows how a boolean and a number are written, which is where `True`/`False` came
     * from before it was a local `flag`.
     */
    ...Object.entries(options).map(([key, value]) => `    ${key}=${pyValue(value)},`),
    `)`,
    `nx.set_node_attributes(`,
    `    ${out},`,
    `    dict(zip(${out}.nodes(), ${nodes}.drop(columns=['id']).to_dict('records'))),`,
    `)`,
    nodes,
  ]
})

// ---------------------------------------------------------------------------
// Filter Network
// ---------------------------------------------------------------------------

/**
 * A subgraph around a selection, in networkx.
 *
 * The seed half goes through `pyFilterMask`, the same function `Filter Table` emits with, so the
 * two nodes that share a name share an operator table here as well as on the canvas. It runs
 * against a frame built from the node attributes rather than against the graph, because that is
 * where the columns are and because pandas is where the mask expression is written to run.
 *
 * `ego_graph` and `node_connected_component` are networkx's own, so the walk is theirs rather
 * than a transcription of ours — the two agree on what a hop is. The one place Coda does
 * something networkx would not is the roll-ups: `degreeIn` and friends are recomputed on a Coda
 * subgraph so a size encoding describes the picture. A networkx graph carries no such columns —
 * `G.degree()` is asked on demand and is therefore right by construction — so there is nothing
 * to emit for it, which is a difference worth *not* writing code for.
 */
registerEmitter('net.filter', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const plan = filterNetworkPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { condition, seed } = plan

  ctx.require('networkx')
  ctx.require('pandas')

  const lines: string[] = []
  const seeds: string[] = []

  if (condition) {
    const built = pyFilterMask('_attrs', condition)
    if (built.mask === undefined) return ctx.todo(built.reason)
    lines.push(
      ...built.notes.flatMap((note) => ctx.note(note)),
      // `orient='index'`, so the frame's index is the node id — which is what the mask selects
      // and therefore what comes back out as the seed set.
      `_attrs = pd.DataFrame.from_dict(dict(${src}.nodes(data=True)), orient='index')`,
      `_seed = set(_attrs.index[${built.mask}])`,
    )
    seeds.push('_seed')
  }

  if (seed) {
    lines.push(`_wired = set(${seed.table}[${pyStr(seed.column)}].dropna().astype(str))`)
    seeds.push('_wired')
  }

  // Unioned, never one overriding the other — both are things somebody asked for.
  lines.push(`_keep = ${seeds.join(' | ')}`)

  const expand = String(ctx.params.expand)
  if (expand === 'component') {
    lines.push(
      // Undirected on purpose: a connected component that respected arrows would be a
      // *reachable set*, which is a different answer wearing the same name.
      `_undirected = ${src}.to_undirected(as_view=True)`,
      `for _n in list(_keep):`,
      `    _keep |= nx.node_connected_component(_undirected, _n)`,
    )
  } else if (expand === 'hops') {
    const hops = Math.max(1, Math.floor(Number(ctx.params.hops)))
    const direction = String(ctx.params.direction)
    if (direction === 'upstream') {
      lines.push(`_walk = ${src}.reverse(copy=False) if ${src}.is_directed() else ${src}`)
    } else {
      lines.push(`_walk = ${src}`)
    }
    lines.push(
      `for _n in list(_keep):`,
      `    _keep |= set(`,
      `        nx.ego_graph(`,
      `            _walk, _n, radius=${hops}, undirected=${direction === 'any' ? 'True' : 'False'}`,
      `        ).nodes`,
      `    )`,
    )
  }

  // `.copy()` rather than the view `subgraph` returns: a view keeps the whole graph alive and
  // refuses mutation, and everything downstream here treats its input as an ordinary graph.
  lines.push(`${out} = ${src}.subgraph(_keep).copy()`)
  return lines
})

// ---------------------------------------------------------------------------
// Upload Table
// ---------------------------------------------------------------------------

registerEmitter('core.uploadTable', (ctx) => {
  ctx.require('pandas')
  const out = ctx.output('out')
  const fileName = String(ctx.params.fileName)

  const lines: string[] = [
    /*
     * The rows are not in the graph and cannot be — they live in this browser's IndexedDB, and
     * a `.coda.json` sent to a colleague already arrives without them. So the notebook names
     * the file rather than carrying it, which is the same accepted cost with the same honest
     * statement of it. The filename is the one thing here anybody can act on.
     */
    ...ctx.note(
      fileName
        ? `Coda keeps uploaded tables in the browser, so the rows are not in this ` +
            `notebook. Point this at your copy of "${fileName}".`
        : 'This Upload Table node has no file. Point the path below at your CSV.',
    ),
    `${out} = pd.read_csv(${pyStr(fileName || 'your-table.csv')})`,
  ]

  return [...lines, ...shapingLines(ctx, out)]
})

// ---------------------------------------------------------------------------
// Upload Mesh
// ---------------------------------------------------------------------------

/**
 * Region shells read off disk, as `navis.Volume`s.
 *
 * `Upload Table`'s arrangement — the geometry is in this browser's IndexedDB and a `.coda.json`
 * already arrives without it, so the notebook names the files rather than carrying them — and
 * one call covers all three formats: `navis.read_mesh(path, output='volume')` reads OBJ, STL and
 * PLY through trimesh and **names each Volume after the file's stem**, which is exactly the `roi`
 * Coda writes. Checked by running it on all three.
 *
 * The scaling is emitted only when there is one, so a file already in nanometres produces a cell
 * with nothing in it to mistrust.
 */
registerEmitter('core.uploadMesh', (ctx) => {
  ctx.require('navis')
  const out = ctx.output('meshes')
  const fileName = String(ctx.params.fileName)
  const unit = uploadMeshUnit(ctx.params.units)

  return [
    ...ctx.note(
      fileName
        ? `Coda keeps uploaded meshes in the browser, so the geometry is not in this ` +
            `notebook. Point this at your copy of "${fileName}".`
        : 'This Upload Mesh node has no files. Point the paths below at your OBJ, STL or PLY.',
    ),
    `_paths = [${pyStr(fileName || 'your-region.obj')}]`,
    `${out} = [navis.read_mesh(_p, output="volume") for _p in _paths]`,
    ...(unit.nm === 1
      ? []
      : [
          ``,
          `# These files are in ${unit.label} (Coda's \`Units\` setting), and everything`,
          `# downstream expects nanometres, so scale them.`,
          `for _v in ${out}:`,
          `    _v.vertices = _v.vertices * ${unit.nm}`,
        ]),
  ]
})

// ---------------------------------------------------------------------------
// Bounding Box
// ---------------------------------------------------------------------------

/**
 * The box as a one-item list of `navis.Volume`, the shape `ROI Meshes` and `Upload Mesh` emit, so
 * `coda_in_volumes` and the viewers take it unchanged. Corners already in nanometres: `readBox`
 * multiplied voxels out, and the cell would be a second place to get that wrong. The Layers port
 * is a neuroglancer layer, bound to `None` as `Neuroglancer Source`'s is.
 */
registerEmitter('core.boundingBox', (ctx) => {
  const read = readBox(ctx.params)
  if ('error' in read) return ctx.todo(read.error)
  ctx.require('navis')
  return [
    `${ctx.output('meshes')} = [navis.Volume(`,
    `    vertices=${pyRows(boxVertices(read.box))},`,
    `    faces=${pyRows(BOX_FACES)},`,
    `    name=${pyStr(read.name)},`,
    `)]`,
    ...ctx.note('Neuroglancer layers cannot be exported to a notebook, so `Layers` is None.'),
    `${ctx.output('layers')} = None`,
  ]
})

/** Triples as a nested Python list literal, one line. */
function pyRows(rows: readonly (readonly number[])[]): string {
  return `[${rows.map((row) => pyList(row)).join(', ')}]`
}

// ---------------------------------------------------------------------------
// Table from URL
// ---------------------------------------------------------------------------

registerEmitter('core.tableFromUrl', (ctx) => {
  ctx.require('pandas')
  const out = ctx.output('out')
  const plan = tableFromUrlPlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { typed, url } = plan

  // The counterpart of the upload node, and the one property that separates them: a URL is
  // reproducible, so this node needs nothing carried alongside the notebook. `rawFileUrl` for
  // the reason its header gives, and the note names the pasted link so the emitted address does
  // not read as a typo beside the one on the card.
  return [
    ...(url === typed ? [] : ctx.note(rawFileNote(typed, 'pandas'))),
    `${out} = pd.read_csv(${pyStr(url)})`,
    ...shapingLines(ctx, out),
  ]
})

/**
 * The two shaping controls both importers share.
 *
 * Applied after the read and both lossless, exactly as `uploadShapeTable` applies them — which
 * is what lets them cost no re-parse and never disagree with the rows already read.
 *
 * **The id rename carries a retype**, because on the canvas it always did: `uploadShapeSchema`
 * types the renamed column `str` and `uploadShapeTable` stringifies its cells, so a document
 * that only renamed held `int64` where the canvas held text — the "never disagree" above,
 * quietly false. Keyed on what the column comes out *as*, which is `uploadShapeSchema`'s own
 * rule, so it is part of the rename rather than a second thing to remember after it.
 */
function shapingLines(ctx: EmitContext, out: string): string[] {
  const lines: string[] = []
  const idColumn = String(ctx.params.idColumn)
  const textColumns = ctx.columns('textColumns')
  const timeColumns = importTimeColumns({
    idColumn,
    textColumns,
    timeColumns: ctx.columns('timeColumns'),
  })

  if (idColumn) {
    // Nodes address columns by name, so a file whose author wrote `root_id` cannot meet
    // neuron data until it is renamed.
    lines.push(
      `${out} = ${out}.rename(columns={${pyStr(idColumn)}: 'neuronId'})`,
      codaIds(ctx, out, ID_COLUMN_NAME),
    )
  }
  if (textColumns.length > 0) {
    // Widening only, and null stays null: `str(None)` is the four-letter word "None", which
    // would read as a value everywhere downstream.
    lines.push(
      `for _c in ${pyList(textColumns)}:`,
      `    ${out}[_c] = ${out}[_c].astype('string')`,
    )
  }
  if (timeColumns.length > 0) {
    // ISO 8601 only, no zone read as UTC, and anything else empty — `parseTime`'s rule, which
    // the card counts in a warning.
    // The canvas's pattern first (`ISO_TIME`): pandas' ISO8601 also takes `2024-06`.
    lines.push(
      `for _c in ${pyList(timeColumns)}:`,
      `    _t = ${out}[_c].astype('string').str.strip()`,
      `    _t = _t.where(_t.str.fullmatch(${pyStr(ISO_TIME.source)}, case=False, na=False))`,
      `    ${out}[_c] = pd.to_datetime(_t, format='ISO8601', utc=True, errors='coerce')`,
    )
  }
  return lines
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

registerEmitter('neuron.paths', (ctx) => {
  const c = ctx.wired('dataset')
  const sources = ctx.wired('sources')
  const targets = ctx.wired('targets')
  if (!sources || !targets) return ctx.todo('Paths needs both `Sources` and `Targets` wired.')

  const collapse = ctx.params.collapseTypes !== false
  const maxHops = Number(ctx.params.maxHops)
  const minWeight = Number(ctx.params.minWeight)

  if (collapse) {
    /*
     * The default mode has no equivalent, and it is worth being precise about why rather than
     * emitting something close. Coda traverses the **type-collapsed** graph: LC4 is one node,
     * a hop expands every LC4 neuron, and the result is aggregated back to types before
     * anything is pruned. That finds LC4 → PLP1 → DNp01 even when no single PLP1 neuron both
     * receives from an LC4 and projects to a DNp01 — and it is not recoverable by collapsing a
     * neuron-level result afterwards, because the neuron-level search never returns either
     * edge. Cypher cannot walk a derived graph without GDS, so neither `fetch_shortest_paths`
     * nor `fetch_paths` can express it.
     */
    return ctx.todo(
      'Paths with `Collapse types` ticked has no neuprint-python equivalent. Coda searches ' +
        'a graph in which all neurons of a cell type count as one node, which finds routes ' +
        'that a search between individual neurons does not, and Cypher cannot express this ' +
        'without GDS. Untick `Collapse types` to export this node, or write the search by hand.',
    )
  }

  /*
   * Refused for `Connectivity`'s `Normalize` reason and one more of this node's own. Its
   * denominator is a *group's* total — every neuron of a cell type summed — which
   * `fetch_paths` has no notion of, and `Min fraction` prunes the frontier as the search grows,
   * so a notebook without it does not merely lack two columns: it walks a different graph and
   * returns different routes. That is the substitution the node refuses to make, one layer out.
   */
  if (ctx.params.normalize === true) {
    return ctx.todo(
      'Paths with `Normalize` ticked has no neuprint-python equivalent. Its denominator is ' +
        'the synapse total of a whole group, and `Min fraction` prunes the search as it runs, ' +
        'so an export without them would return different routes. Untick `Normalize` to ' +
        'export this node.',
    )
  }

  ctx.require('neuprint', 'fetch_paths')
  ctx.require('networkx')
  ctx.helper('coda_paths_network')
  const out = ctx.output('paths')
  /*
   * Bound, and it has to be: `emit.ts` binds every output port of a node whose emitter produced
   * code, so a port the cell never assigns is a name a downstream cell refers to and nothing
   * creates. That went unnoticed while nothing downstream read it — `out.network` ignores its
   * `Layout` socket and the fixture fed it from `net.build` — and `out.flowChart` reads it, which
   * is how `check-export.py` came to report `undefined name 'paths_network'`.
   *
   * `Layout` is left unbound, which is the honest half: an ELK arrangement has no equivalent
   * here, and no emitter reads that port. Binding it to something invented would be worse than
   * a name nothing asks for.
   */
  const network = ctx.output('network')

  return [
    ...ctx.note(
      "neuprint's `fetch_paths` returns every route within `Max hops`. Coda also ranks " +
        'routes by their weakest link and keeps the strongest. This cell does not, so it ' +
        'returns all routes, unranked.',
    ),
    `${out} = fetch_paths(`,
    `    ${sources}['neuronId'].tolist(),`,
    `    ${targets}['neuronId'].tolist(),`,
    `    min_weight=${minWeight},`,
    `    max_path_length=${maxHops},`,
    `    client=${c},`,
    `)`,
    ``,
    // The graph the routes span, which is what Coda's Network port carries.
    `${network} = coda_paths_network(${out})`,
  ]
})

// ---------------------------------------------------------------------------
// NBLAST
// ---------------------------------------------------------------------------

/**
 * The units sentence both NBLAST emitters carry, and the dotprops block all three call sites
 * build. Written once here rather than three times below — `common.ts` is the home for the
 * cross-file version of this, but these two emitters are the only readers.
 */
/**
 * The three matrix emitters all index their frame by neuron id where Coda labelled the rows.
 *
 * `MICRON_NOTE`'s shape one note over: written out per emitter it was already byte-identical in
 * two of them, which is how the third comes to say something slightly different.
 */
const labelNote = (label: string): string =>
  `Coda labels the rows by "${label}". This frame is indexed by neuron id, which is what ` +
  `other navis functions expect.`

const MICRON_NOTE =
  'NBLAST is calibrated in micrometres (navis: "Neurons should be in microns as NBLAST is ' +
  'optimized for that"). This cell converts using the units navis stores on each neuron.'

function dotpropsLines(from: string, name: string, k: number, resample: number): string[] {
  return [
    `${name} = navis.make_dotprops(`,
    `    ${from}.convert_units('um'),`,
    `    k=${k},`,
    ...(resample > 0 ? [`    resample=${resample},`] : []),
    `)`,
  ]
}

/**
 * The one node whose Python is the *same implementation*, not a translation of it.
 *
 * Coda runs navis-fastcore in the browser and navis reaches for the very same wheel when it is
 * installed, so a notebook of this cell is not an approximation of what the canvas did — it is
 * what the canvas did, on a machine with cores. Two things still differ and both are said out
 * loud rather than papered over: units, and how the symmetric case is spelled.
 */
registerEmitter('neuron.nblast', (ctx) => {
  const query = ctx.wired('query')
  const target = ctx.input('target')
  ctx.require('navis')

  const out = ctx.output('scores')
  const dots = `${ctx.name}_dp`
  const k = Number(ctx.params.k)
  const resample = Number(ctx.params.resample)
  const symmetry = String(ctx.params.symmetry)
  const normalized = ctx.params.normalize !== false
  const useAlpha = ctx.params.useAlpha === true

  const lines: string[] = [
    /*
     * `convert_units` rather than a division by 1000: navis carries the unit on the neuron, so
     * this is right for a dataset whose voxels are not 8 nm and it *raises* rather than
     * silently scaling where the unit is unknown. Coda has to use the factor, because its own
     * skeletons are nanometres by construction.
     */
    ...ctx.note(MICRON_NOTE),
    ...dotpropsLines(query, dots, k, resample),
  ]

  const targetDots = target ? `${ctx.name}_target_dp` : undefined
  if (target && targetDots) lines.push(...dotpropsLines(target, targetDots, k, resample))

  const common = [
    `    normalized=${normalized ? 'True' : 'False'},`,
    ...(useAlpha ? [`    use_alpha=True,`] : []),
  ]

  if (!target && symmetry === 'none') {
    // navis's own docstring: "A more efficient way than running nblast(query=x, target=x)".
    lines.push(`${out} = navis.nblast_allbyall(`, `    ${dots},`, ...common, `)`)
  } else {
    if (!target) {
      lines.push(
        ...ctx.note(
          `nblast_allbyall has no symmetry option, so this cell uses ` +
            `nblast(x, x, scores='${symmetry}') instead. The scores are the same; it is ` +
            `slightly slower.`,
        ),
      )
    }
    lines.push(
      `${out} = navis.nblast(`,
      `    ${dots},`,
      `    ${targetDots ?? dots},`,
      `    scores=${pyStr(symmetry === 'none' ? 'forward' : symmetry)},`,
      ...common,
      `)`,
    )
  }

  const label = ctx.column('labelColumn')
  if (label) {
    lines.push(...ctx.note(labelNote(label)))
  }
  return lines
})

/**
 * navis has this one outright — `nblast_knn(..., format='long')` returns the same tidy frame
 * this node emits, which makes the translation a rename rather than a reshape.
 *
 * The rename is not cosmetic. navis calls the columns `query` and `target`; Coda calls them
 * `queryId` and `targetId` because `isIdentifierColumn` reads a name's last word to decide
 * whether a number is an identifier or a quantity, and a column called `query` prints body
 * 527536 as "527,536". Emitting navis's names would leave every downstream cell addressing
 * columns that are not there.
 */
registerEmitter('neuron.nblastKnn', (ctx) => {
  const query = ctx.wired('query')
  const target = ctx.input('target')
  ctx.require('navis')

  const out = ctx.output('matches')
  const dots = `${ctx.name}_dp`
  const tangentK = Number(ctx.params.tangentK)
  const resample = Number(ctx.params.resample)
  const symmetry = String(ctx.params.symmetry)

  const lines: string[] = [
    ...ctx.note(MICRON_NOTE),
    ...dotpropsLines(query, dots, tangentK, resample),
  ]

  const targetDots = target ? `${ctx.name}_target_dp` : undefined
  if (target && targetDots) lines.push(...dotpropsLines(target, targetDots, tangentK, resample))

  lines.push(
    `${out} = navis.nblast_knn(`,
    `    ${dots},`,
    ...(targetDots ? [`    target=${targetDots},`] : []),
    `    k=${Number(ctx.params.k)},`,
    `    scores=${pyStr(symmetry === 'none' ? 'forward' : symmetry)},`,
    `    n_candidates=${Number(ctx.params.nCandidates)},`,
    `    format='long',`,
    `    normalized=${ctx.params.normalize !== false ? 'True' : 'False'},`,
    ...(ctx.params.useAlpha === true ? [`    use_alpha=True,`] : []),
    `)`,
    // Coda's column names, so anything wired after this node addresses the same frame.
    `${out} = ${out}.rename(columns={'query': 'queryId', 'target': 'targetId'})`,
  )

  const label = ctx.column('labelColumn')
  if (label) {
    lines.push(
      ...ctx.note(
        `Coda also adds "${label}" for each side as queryLabel / targetLabel. To get them ` +
          `here, join them from the neuron table.`,
      ),
    )
  }
  return lines
})

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

/**
 * **A Coda tree carries its labels and a SciPy `Z` does not**, which is the one shape decision
 * in this trio. `Z` is `(n - 1) x 4` of numbers and nothing in it says which observation index
 * 3 was; the matrix's row labels are what a dendrogram and a cluster table both need.
 *
 * So the tree output binds the `Z` — a real linkage matrix, so `fcluster`, `cut_tree`,
 * `dendrogram` and `cophenet` all take it directly, which is what a reader wants — and its
 * labels and leaf order ride alongside under derived names. The walk gives every emitter its
 * input's *variable name*, so a node downstream reconstructs the companions from that with no
 * channel between emitters and nothing to keep in step.
 */
function companions(variable: string): { labels: string; order: string; clusters: string } {
  return {
    labels: `${variable}_labels`,
    order: `${variable}_order`,
    // The third arrived with the Dendrogram's `cluster`/`color` columns: a cut is a fact about
    // the tree in Coda, where SciPy keeps it in whatever variable `cut_tree` was assigned to.
    // Bound to `None` by Linkage and to the cut by Cut Tree, so a Dendrogram can read it either
    // way without knowing which is upstream.
    clusters: `${variable}_clusters`,
  }
}

/**
 * The notes a Linkage cell can carry, keyed as `linkagePlan` decides them — this document's own
 * wording, since the R document reads the other triangle. `auto`'s note is shared plan text.
 */
const LINKAGE_NOTES: Record<LinkageNote, string> = {
  symmetryOff:
    '`Symmetry` is "use the matrix as it is", so only the upper triangle is read: ' +
    '`squareform` ignores the lower half, as fastcore does. If the matrix is not ' +
    'symmetric, the values in the lower half are discarded.',
}

/** Each of `linkagePlan`'s ways of making the matrix symmetric, in numpy. */
const SYMMETRISE = {
  mean: '(_m + _m.T) / 2',
  min: 'np.minimum(_m, _m.T)',
  max: 'np.maximum(_m, _m.T)',
} as const

registerEmitter('cluster.linkage', (ctx) => {
  const src = ctx.wired('in')
  const plan = linkagePlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  ctx.require('numpy')
  ctx.require('scipyCluster', 'leaves_list', 'linkage')
  ctx.require('scipyDistance', 'squareform')

  const tree = ctx.output('tree')
  const ordered = ctx.output('ordered')
  const { labels, order, clusters } = companions(tree)
  const note = (key: LinkageNote) =>
    plan.notes.includes(key) ? ctx.note(LINKAGE_NOTES[key]) : []
  const combined = plan.combine ? SYMMETRISE[plan.combine] : '_m'

  return [
    ...ctx.note(
      'Coda runs navis-fastcore, which produces the same linkage matrix as SciPy. Checked ' +
        'against scipy.cluster.hierarchy.linkage on NBLAST-shaped matrices: identical merge ' +
        'order, heights agreeing to 1e-15.',
    ),
    `_m = np.asarray(${src}, dtype=float)`,
    ...note('symmetryOff'),
    // `checks=False` because the diagonal is never read either here or in fastcore, and a
    // self-score of 1 makes a diagonal of 0 distance that `squareform`'s checks would want
    // anyway. Turning them on would refuse a matrix that clusters perfectly well.
    `_d = ${plan.invert ? `1.0 - (${combined})` : combined}`,
    `${tree} = linkage(squareform(_d, checks=False), method=${pyStr(plan.method)})`,
    `${labels} = list(getattr(${src}, 'index', range(len(_m))))`,
    `${order} = leaves_list(${tree})`,
    // Nothing has cut it yet, and `None` says so where an empty list would read as "cut into
    // nothing" — the same absent-is-not-empty distinction the tree value itself draws.
    `${clusters} = None`,
    // The block-diagonal picture, which is what the second port is for.
    `${ordered} = ${src}.iloc[${order}, ${order}]`,
    ...ctx.note(plan.autoNote),
  ]
})

/**
 * `cut_tree`, not `fcluster(..., 'maxclust')`, and the difference is not cosmetic.
 *
 * Both cut a tree into k groups and they disagree on ties: `maxclust` finds the lowest height
 * leaving *at most* k clusters, so on six observations in three tied pairs it answers three
 * clusters for k = 2, 4 and 5 alike. `cut_tree` undoes the last k - 1 merges and returns
 * exactly k, which is what Coda's node does — verified as the same partition on all 300
 * comparisons across the five methods offered.
 */
registerEmitter('cluster.cut', (ctx) => {
  const src = ctx.wired('in')
  const { labels, order } = companions(src)
  ctx.require('pandas')
  ctx.require('numpy')

  const clustersOut = ctx.output('clusters')
  const tree = ctx.output('tree')
  const out = companions(tree)
  // The mixed-dataset mode is refused in both languages; `cutPlan` records why.
  const plan = cutPlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const byHeight = plan.by === 'height'
  ctx.require('scipyCluster', byHeight ? 'fcluster' : 'cut_tree')
  const cut = byHeight
    ? `fcluster(${src}, t=${plan.at}, criterion='distance')`
    : `cut_tree(${src}, n_clusters=${plan.at}).ravel()`

  return [
    ...ctx.note(plan.note),
    `_raw = np.asarray(${cut})`,
    ...ctx.note(
      'Coda numbers clusters left to right as the dendrogram draws them, and SciPy numbers ' +
        'them differently. The groups are the same; this cell renumbers them to match Coda.',
    ),
    `_renumber = {c: i + 1 for i, c in enumerate(dict.fromkeys(_raw[${order}]))}`,
    `_cluster = [_renumber[c] for c in _raw]`,
    `_position = {int(obs): i for i, obs in enumerate(${order})}`,
    `${clustersOut} = pd.DataFrame({`,
    `    'label': ${labels},`,
    `    'cluster': _cluster,`,
    `    'order': [_position[i] for i in range(len(${labels}))],`,
    `})`,
    `${clustersOut}['size'] = ${clustersOut}.groupby('cluster')['label'].transform('size')`,
    ``,
    // The tree passes through, companions and all, so a Dendrogram wired after this one still
    // finds its labels.
    `${tree} = ${src}`,
    `${out.labels} = ${labels}`,
    `${out.order} = ${order}`,
    `${out.clusters} = _cluster`,
  ]
})

/**
 * SciPy's `orientation` is named for where the **root** goes, not the leaves — checked against
 * the docstring rather than guessed. Coda's "leaves on the right" is therefore `'left'`, and
 * getting it backwards produces a mirrored picture that looks perfectly reasonable.
 */
registerEmitter('out.dendrogram', (ctx) => {
  const src = ctx.wired('in')
  const { labels, order, clusters } = companions(src)
  ctx.require('pandas')
  ctx.require('matplotlib')
  ctx.require('scipyCluster', 'dendrogram')

  const out = ctx.output('out')
  const selected = ctx.output('selected')
  const outNames = companions(out)
  const down = String(ctx.params.orientation) === 'down'
  // Leaf positions, not names — `dendrogramSelection` says why.
  const selection = dendrogramSelection(ctx.params)

  /*
   * The Annotations port, and it reaches only the `labels=` argument.
   *
   * The canvas relabels leaves presentationally — `${outNames.labels}` below is still the
   * matrix's own labels and is what `Selected` and everything downstream read — so emitting
   * this into the *drawing* and nowhere else is what makes the notebook's picture the canvas's
   * picture without making its data a different data. Getting that backwards would put cell
   * types in the frame `Selected to Neurons` merges on, which matches nothing.
   *
   * Wired-but-unset is a real state (both pickers are `optional`), so all three are required
   * before anything is emitted — the same three-way test `displayLabels` makes.
   */
  const annotations = ctx.input('annotations')
  const matchColumn = ctx.column('matchColumn')
  const labelColumn = ctx.column('labelColumn')
  const named = Boolean(annotations && matchColumn && labelColumn)
  const relabel: string[] = named
    ? [
        /*
         * **Blanks dropped here, everything else by `coda_relabel`.** Dropping them is the one
         * rule that helper does not carry: it maps a matched-but-null to null, where a leaf has
         * to keep the label the matrix gave it.
         *
         * `notna()` is not enough and the difference was measured, not reasoned about: `dropna`
         * keeps the empty string, so a neuron whose `type` is `''` — which neuPrint returns for
         * an untyped body and every CSV upload can carry — drew a blank leaf here while the
         * canvas drew its id.
         */
        `${ctx.name}_named = ${annotations}.loc[`,
        `    ${annotations}[${pyStr(labelColumn!)}].notna()`,
        `    & (${annotations}[${pyStr(labelColumn!)}].astype(str) != '')`,
        `]`,
        /*
         * First occurrence wins and keys match as text — `firstByKey`'s rule and `rowKey`'s,
         * both inside `coda_relabel` rather than spelled out again. Spelled out, the key was
         * `.astype(str)`, which `coda_match_keys` exists to correct: an `i64` column carrying
         * one null is `float64` in pandas and prints `'101.0'` against a leaf label of `'101'`,
         * so the notebook silently matched nothing where the canvas matched everything.
         *
         * A one-column frame in and a column out, because the labels are a list here rather
         * than a column of the frame being rewritten.
         */
        `${ctx.name}_shown = coda_relabel(`,
        `    pd.DataFrame({'label': ${outNames.labels}}),`,
        `    'label',`,
        `    ${ctx.name}_named,`,
        `    ${pyStr(matchColumn!)},`,
        `    ${pyStr(labelColumn!)},`,
        `    unmatched='keep',`,
        `)['label']`,
        ``,
      ]
    : []
  if (named) ctx.helper('coda_relabel')
  const shown = named ? `${ctx.name}_shown` : outNames.labels

  const lines = [
    `${out} = ${src}`,
    `${outNames.labels} = ${labels}`,
    `${outNames.order} = ${order}`,
    `${outNames.clusters} = ${clusters}`,
    ``,
    ...relabel,
    `plt.figure(figsize=(10, 6))`,
    `dendrogram(`,
    `    ${out},`,
    // The drawn names, which are the matrix's own unless Annotations is wired.
    `    labels=${shown},`,
    // 'left' puts the root at the left and the leaves to its right.
    `    orientation=${pyStr(down ? 'top' : 'left')},`,
    ...(ctx.params.showLabels === false ? [`    no_labels=True,`] : []),
    `)`,
    `plt.tight_layout()`,
    `plt.show()`,
    ``,
  ]

  /*
   * The palette is read off the real one rather than restated — an emitter may reach `src/ui`,
   * which is half of why the registry is separate from the node definitions. Coda's dark ramp,
   * because `evaluate` pins it: see `EMITTED_MODE` in the node.
   *
   * Worth knowing that this does **not** make the drawing above match: `scipy.dendrogram` has a
   * colour scheme of its own and takes `link_color_func` to override it. What matches is the
   * column, which is what anything downstream reads.
   */
  const palette = Array.from({ length: MAX_SERIES }, (_, i) => clusterColor(i + 1, 'dark'))
  const uncut = clusterColor(0, 'dark')

  if (selection.note === undefined) {
    lines.push(
      // Bare integers, because these index `labels` and key `_position`. `decodeIndices`
      // carries the argument; its `number[]` is what keeps them out of `pySelection`.
      `_picked = ${pyList(selection.positions)}`,
      `_position = {int(obs): i for i, obs in enumerate(${outNames.order})}`,
      `_palette = ${pyList(palette)}`,
      `_cluster_of = lambda i: 0 if ${outNames.clusters} is None else int(${outNames.clusters}[i])`,
      // Cycling past the eighth, as the tree draws it — see `clusterColor`.
      `_colour_of = lambda c: ${pyStr(uncut)} if c <= 0 else _palette[(c - 1) % ${MAX_SERIES}]`,
      `${selected} = pd.DataFrame({`,
      `    'label': [${outNames.labels}[i] for i in _picked],`,
      `    'order': [_position[i] for i in _picked],`,
      `    'cluster': [_cluster_of(i) for i in _picked],`,
      `    'color': [_colour_of(_cluster_of(i)) for i in _picked],`,
      `}).sort_values('order')`,
    )
  } else {
    lines.push(
      ...ctx.note(selection.note),
      `${selected} = pd.DataFrame({'label': [], 'order': [], 'cluster': [], 'color': []})`,
    )
  }
  return lines
})

/**
 * `Selected to Neurons` / `Clusters to Neurons` — one emitter, two registrations, exactly as
 * the node is one operation under two names.
 *
 * **`merge` compares by value and Coda compares as text**, which is the whole care in this
 * cell. An NBLAST labelled by neuron id produces the *string* `"722817260"` against an `int64`
 * column, so a plain `left_on='neuronId', right_on='label'` merges nothing at all — zero rows,
 * no error, on the single most common wiring. Both sides are cast to `str` into a scratch key
 * for that reason, which reproduces `joinTables`' `String(cell)` rule exactly.
 *
 * The `drop_duplicates` is the second half of the same fidelity: Coda takes the first row for a
 * repeated label where `merge` would emit the cross product, turning a duplicate into extra
 * neurons nobody selected.
 */
function labelsToNeuronsEmitter(ctx: EmitContext): string[] {
  const labels = ctx.wired('labels')
  const neurons = ctx.input('neurons')
  ctx.require('pandas')

  const out = ctx.output('neurons')
  const labelColumn = ctx.column('labelColumn') ?? 'label'
  const suffix = String(ctx.params.suffix)

  if (!neurons) {
    ctx.require('numpy')
    return [
      ...ctx.note(
        'No neuron table is wired to `Neurons`, so the labels are read as neuron ids. ' +
          'Rows that are not valid ids are dropped, as in Coda.',
      ),
      /*
       * Ends in `coda_ids`, like every other seam that mints a Coda id column. It used to end
       * in `astype('int64')`, which is the one thing an id column must not be: the node's own
       * `usableId` produces exact text, so a notebook typing the same column as an integer
       * disagrees with the canvas on the column everything joins by.
       *
       * `to_numeric(errors='coerce')` stays as the *filter* — it is how a label that is not an
       * id is found and dropped, which is what the node does — and `coda_ids` casts what
       * survives straight back, exactly at width.
       */
      `${out} = ${labels}.copy()`,
      `${out}['neuronId'] = pd.to_numeric(${out}[${pyStr(labelColumn)}], errors='coerce')`,
      `${out} = ${out}[${out}['neuronId'].notna()].drop(columns=[${pyStr(labelColumn)}])`,
      codaIds(ctx, out, 'neuronId'),
      // neuronId first, as the node emits it — a column order nothing depends on but everything
      // downstream is read by a person.
      `${out} = ${out}[['neuronId'] + [c for c in ${out}.columns if c != 'neuronId']]`,
    ]
  }

  const matchColumn = ctx.column('matchColumn') ?? 'neuronId'
  return [
    ...ctx.note(
      'Coda matches labels as text, so both sides are converted to strings first. ' +
        'Otherwise "722817260" would match nothing in an int64 column.',
    ),
    `_left = ${neurons}.assign(_key=${neurons}[${pyStr(matchColumn)}].astype(str))`,
    `_right = ${labels}.assign(_key=${labels}[${pyStr(labelColumn)}].astype(str))`,
    // First match wins, as it does in Coda; merge would otherwise emit the cross product.
    `_right = _right.drop_duplicates('_key').drop(columns=[${pyStr(labelColumn)}])`,
    `${out} = _left.merge(_right, on='_key', how='inner', suffixes=('', ${pyStr(suffix)}))`,
    `${out} = ${out}.drop(columns=['_key'])`,
  ]
}

registerEmitter('cluster.selectedToNeurons', labelsToNeuronsEmitter)
registerEmitter('cluster.clustersToNeurons', labelsToNeuronsEmitter)

// ---------------------------------------------------------------------------
// Mirror Neurons
// ---------------------------------------------------------------------------

/**
 * `navis.mirror_brain`, which is the function Coda's mirror is a re-implementation of.
 *
 * A faithful translation rather than an approximation of one: navis flips about
 * `bbox.min + bbox.max` along the template's mirror axis, and Coda's `flipAt` is generated from
 * that same bounding box by `scripts/gen-transforms.py`. The two cannot drift, because only one
 * of them is written down.
 *
 * **`warp` is passed explicitly either way**, never left to the default. navis' default is
 * `"auto"` — apply the correction wherever a registration exists — so an omitted argument would
 * emit a notebook that does more or less than the canvas did depending on the template, and
 * disagrees with it by several micrometres without saying so.
 *
 * The two sides use *different landmarks for the same correction*, which is worth knowing
 * before comparing outputs to the nanometre: Coda ships a copy of navis-flybrains' own mirror
 * sets, so a space flybrains has since re-fitted would differ until `gen-transforms.py` is
 * re-run. The affine halves cannot differ at all — `check-mirror.py` holds them to exact
 * agreement — so any discrepancy is the spline and is bounded by what the landmarks disagree
 * about.
 *
 * Coda's space ids **are** the template names flybrains and fishbrains register, which is not
 * luck: `spaces.ts` took them from those packages so this translation could be a variable rather
 * than a lookup table. What *does* need looking up is which package to import — importing it is
 * what registers the template — and the manifest carries that as `package`.
 *
 * **`mirror_axis` is passed explicitly for the same reason `warp` is.** navis' `"auto"` reads the
 * template's own axis only in recent versions and falls back to `x` otherwise, and `Fish2` is
 * flipped across `y`: an omitted argument would mirror a fish about the wrong plane on an older
 * navis, landing a plausible neuron somewhere else entirely.
 */
registerEmitter('neuron.mirror', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const space = String(ctx.params.space)

  /*
   * A space this cell cannot name. The canvas reads it off the geometry at run time, which is a
   * value; an exporter has only params and types. Rather than guess a template — and mirror
   * somebody's neurons about the wrong midline in a file they will run tomorrow — it says so.
   */
  if (!space) {
    return ctx.todo(
      'Mirror Neurons reads the template space from the neurons themselves, which the ' +
        'exporter cannot see. Set `Space` on the node, or pass template= here by hand.',
    )
  }

  // The node's `validate` reports this too; here it would be a cell naming a template no
  // package registers, which fails in the notebook rather than on the canvas.
  const template = spaceById(space)
  if (!template?.mirror) {
    return ctx.todo(`Coda has no mirror for "${space}", so there is no template to use here.`)
  }

  ctx.require('navis')
  ctx.require(template.package)
  /*
   * `warp=` takes a Transform as readily as a bool — that is navis' own signature — so a wired
   * Landmark Transform translates by *name* rather than by being approximated. The flip still
   * comes from the template, which is what the canvas does too.
   */
  const supplied = ctx.input('warp')
  const warp = supplied ?? (ctx.params.warp === false ? 'False' : 'True')
  return [
    `${out} = navis.mirror_brain(${src}, template="${space}", ` +
      `mirror_axis="${template.mirror.axis}", warp=${warp})`,
  ]
})

/**
 * Transform Neurons, as `navis.xform_brain`.
 *
 * The verb is the same and the *route* is not, which is the thing this cell has to be honest
 * about. Coda fits one thin-plate spline through landmarks generated offline against the full
 * navis stack; navis walks its bridging graph through whatever CMTK and H5 registrations are
 * installed. So the notebook is not a reproduction of the canvas — it is the **long route the
 * canvas took a shortcut through**, which is the better answer of the two and worth having.
 *
 * How much better: measured on 500 FlyWire shell vertices, the two agree to **0.9 µm median**.
 * That is the cost of the shortcut, and it is smaller than the difference between two animals.
 *
 * **A nerve cord bound for `JRC2018U` is refused rather than emitted**, and this is the one that
 * would otherwise be a silent wrong answer. That template is a brain with no nerve cord in it.
 * Coda registers a VNC to `JRCVNC2018U` and then *places* it beside the brain by a fixed affine;
 * navis has no such registration, so `xform_brain` routes a nerve cord through a brain
 * deformation field instead — 100% of sample points land outside it, it warns as much, and the
 * answer comes back 97 µm from Coda's. A cell that runs, warns and returns nonsense is worse
 * than a TODO.
 *
 * Scoped to that target, deliberately. A nerve cord bound for *another dataset's* space is a
 * route navis may well have directly and better — `MANC → JRCFIB2022M` is one — so refusing
 * every VNC transform would decline cells that are correct.
 *
 * **A dataset-to-dataset target routes differently on the two sides**, and the note says so
 * without overstating it. Coda goes out through the hub and back; navis finds its own route,
 * usually direct. That costs Coda a second fit and — measured, restricted to the region the
 * target actually covers — about the sum of the two one-hop errors, 1.3–1.9 µm, with no
 * compounding. Where the two really part company is a target that does not cover the neuron at
 * all, and there neither answer means much: navis' own deformation field warns on the same
 * region.
 */
registerEmitter('neuron.xform', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')

  /*
   * A supplied transform short-circuits the whole route question, here as on the canvas —
   * `navis.xform` applies a Transform directly where `xform_brain` looks one up by template.
   * This is the branch that needs no note at all: both sides are running the same spline over
   * the same landmarks, so there is nothing to be approximate about.
   */
  const supplied = ctx.input('transform')
  if (supplied) {
    ctx.require('navis')
    return [`${out} = navis.xform(${src}, transform=${supplied})`]
  }

  const space = String(ctx.params.space)

  /*
   * The same gap `neuron.mirror` has, and for the same reason: the canvas reads the source space
   * off the geometry, which is a *value*, and an exporter has only params and types. Guessing a
   * template here would transform somebody's neurons out of a space they were never in, in a
   * file they run tomorrow.
   */
  if (!space) {
    return ctx.todo(
      'Transform Neurons reads the source space from the neurons themselves, which the ' +
        'exporter cannot see. Set `Space` on the node, or pass source= here by hand.',
    )
  }

  const target = String(ctx.params.target)

  if (target === COMMON_SPACE.id && nerveCordIn(space).any) {
    return ctx.todo(
      `${space} contains a nerve cord, but ${COMMON_SPACE.id} is a brain-only template. ` +
        'Coda registers the VNC to JRCVNC2018U and places it beside the brain with a fixed ' +
        'affine. navis has no equivalent: it would send the VNC through a brain deformation ' +
        'field and return coordinates about 97 µm off, with only a warning. Transform to ' +
        'JRCVNC2018U instead, or place the VNC yourself with ' +
        'navis.transforms.AffineTransform.',
    )
  }

  ctx.require('navis')
  ctx.require('flybrains')
  const note =
    target === COMMON_SPACE.id
      ? 'navis uses its full bridging graph here, while Coda uses a single spline fitted to ' +
        'landmarks sampled from that graph. The two agree to about 0.9 µm, and this cell is ' +
        'the more accurate. The result is in micrometres, which navis records on each neuron, ' +
        'so convert explicitly anywhere downstream that needs nanometres.'
      : `Coda transforms via ${COMMON_SPACE.id} and navis transforms directly, so expect ` +
        'the two to differ by one to two micrometres. Where the target does not cover the ' +
        'neuron (the hemibrain is one hemisphere), neither answer is reliable; navis warns ' +
        'about this itself.'
  return [
    ...ctx.note(note),
    `${out} = navis.xform_brain(${src}, source="${space}", target="${target}")`,
  ]
})

/**
 * Landmark Transform, as `navis.transforms.TPStransform`.
 *
 * The one place the translation is exact rather than merely faithful: Coda fits this spline
 * with navis-fastcore's `TpsTransform`, which agrees with `navis.transforms.TPStransform` to
 * ~1e-14 relative — the same relationship the clustering emitter has to `scipy`. So the
 * notebook is not approximating the canvas here, it is running the other implementation of the
 * identical fit.
 *
 * Units are multiplied in rather than declared, because navis carries a unit on a *neuron* and
 * this is a bare array. Emitted only where the factor is not 1, so the ordinary nanometre case
 * reads as plainly as it is.
 */
registerEmitter('core.landmarkTransform', (ctx) => {
  const table = ctx.wired('in')
  const out = ctx.output('transform')

  const plan = landmarkPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { from, to } = plan

  ctx.require('navis')
  const scaled = (names: string[], units: unknown) => {
    const values = `${table}[[${names.map(pyStr).join(', ')}]].values`
    return units === 'um' ? `${values} * 1000` : values
  }

  return [
    `${out} = navis.transforms.TPStransform(`,
    `    ${scaled(from, ctx.params.sourceUnits)},`,
    `    ${scaled(to, ctx.params.targetUnits)},`,
    `)`,
  ]
})

// ---------------------------------------------------------------------------
// syNBLAST
// ---------------------------------------------------------------------------

/**
 * The second node whose Python is the *same implementation* rather than a translation.
 *
 * `navis.synblast` exists and is deliberately not what this emits. navis's version takes
 * neurons carrying a `connectors` table, and Coda's input is a bare point cloud — the frame
 * `fetch_synapses` returned, several nodes upstream, possibly filtered since. Rebuilding
 * `TreeNeuron`s from it in order to hand them to a wrapper around the very function below
 * would be a longer cell doing the same arithmetic with one more thing to go wrong.
 *
 * fastcore takes `(N, 4)` arrays — `[x, y, z, type]` — which is what the frame already is.
 */
registerEmitter('neuron.synblast', (ctx) => {
  const query = ctx.wired('query')
  const target = ctx.input('target')
  ctx.require('fastcore')
  ctx.require('numpy')

  const out = ctx.output('scores')
  const polarity = ctx.column('polarityColumn')
  const label = ctx.column('labelColumn')
  const symmetry = String(ctx.params.symmetry)
  const groups = `${ctx.name}_groups`
  const build = `${ctx.name}_connectors`
  // Namespaced like every other name this file binds. Unprefixed, two syNBLAST nodes in one
  // notebook would each define `VOXEL_UM` at top level and the second would silently overwrite
  // whatever the reader had corrected in the first.
  const voxelUm = `${ctx.name}_voxel_um`

  const lines: string[] = [
    ...ctx.note(
      'syNBLAST is calibrated in micrometres like NBLAST, and neuprint-python returns synapse ' +
        'locations in raw voxels (8 nm on the hemibrain). Check that this factor is right for ' +
        'your dataset.',
    ),
    `${voxelUm} = 8 / 1000`,
    ``,
    /*
     * A closure rather than two copies of the group-by, because the target side needs exactly
     * the same treatment and the two coming apart is a matrix compared against itself in
     * different units. Emitted as a `def` so the notebook reads as one idea.
     */
    `def ${build}(frame):`,
    `    """One (N, 4) array of [x, y, z, type] per neuron, in first-appearance order."""`,
    `    out, labels = [], []`,
    `    for key, rows in frame.groupby('neuronId', sort=False):`,
    `        block = np.empty((len(rows), 4))`,
    `        block[:, :3] = rows[['x', 'y', 'z']].to_numpy() * ${voxelUm}`,
    polarity
      ? `        block[:, 3] = (rows[${pyStr(polarity)}] == 'post').astype(float)`
      : `        block[:, 3] = 0.0`,
    `        out.append(block)`,
    /*
     * Guarded rather than indexed, and this is the one line where the notebook cannot simply
     * mirror the canvas. Coda's label picker offers every column of *its* synapse schema, and
     * neuprint-python's frame carries fewer of them — `type` is the cell type in Coda and is
     * not in this frame at all (see the Synapses cell). Falling back to the neuron id is what
     * Coda itself does for an empty cell, so the shape of the answer is the same either way.
     */
    label
      ? `        labels.append(` +
        `str(rows[${pyStr(label)}].iloc[0]) if ${pyStr(label)} in rows.columns else str(key))`
      : `        labels.append(str(key))`,
    `    return out, labels`,
    ``,
    `${groups}, ${groups}_labels = ${build}(${query})`,
  ]

  if (target) lines.push(`${groups}_t, ${groups}_t_labels = ${build}(${target})`)

  if (label) {
    lines.push(
      ...ctx.note(
        `Coda labels the rows by "${label}". neuprint-python's synapse table has fewer ` +
          `columns (no cell type, for example), so where the column is missing this uses ` +
          `the neuron id. Join it from a neuron table to match Coda.`,
      ),
    )
  }

  if (!polarity) {
    lines.push(
      ...ctx.note(
        '`Polarity` is not set, so inputs and outputs are pooled together and compared ' +
          'with each other. `by_type` is off to match.',
      ),
    )
  }

  lines.push(
    `${out} = fastcore.synblast(`,
    `    ${groups},`,
    ...(target ? [`    ${groups}_t,`] : [`    None,`]),
    `    by_type=${polarity ? 'True' : 'False'},`,
    `    normalize=${ctx.params.normalize !== false ? 'True' : 'False'},`,
    `    symmetry=${symmetry === 'none' ? 'None' : pyStr(symmetry)},`,
    `)`,
    // A bare ndarray out of fastcore; Coda's matrix carries its labels, and every viewer and
    // clustering cell downstream indexes by them.
    `${out} = pd.DataFrame(`,
    `    ${out},`,
    `    index=${groups}_labels,`,
    `    columns=${target ? `${groups}_t_labels` : `${groups}_labels`},`,
    `)`,
  )
  ctx.require('pandas')
  return lines
})

// ---------------------------------------------------------------------------
// NBLAST Matches
// ---------------------------------------------------------------------------

const MATCHES_NOTES: Record<MatchesNote, string> = {
  autoDirection:
    '`Best means` is "from the matrix", so Coda reads from the matrix whether its values ' +
    'are scores or distances. A DataFrame cannot record that, so this cell assumes higher ' +
    'is better. Set distances=True below if this is a distance matrix.',
}

/**
 * The third same-implementation cell, and the one where it matters most.
 *
 * A top-N per row is four lines of pandas and everybody writes them slightly differently. The
 * two rules worth preserving exactly are fastcore's: `percentage` is a band around each
 * group's **own** best value rather than a quantile of the matrix, and `skip_self` is the
 * *diagonal* rather than a comparison of labels. A notebook that re-derived either would
 * disagree with the canvas on precisely the rows a reader would go and check.
 */
registerEmitter('neuron.nblastMatches', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('fastcore')
  ctx.require('numpy')
  ctx.require('pandas')

  const out = ctx.output('matches')
  /*
   * Through the node's own decoder rather than transcribed. `decodeRenames` and
   * `resolveFilters` set this precedent for the same reason: a param's *interpretation* — that
   * `axis` is the string `'0'` but means the number 0, that `skipSelf` is `!== false` — lives
   * in `nodes/lib` and the emitters import it, so a notebook cannot come to disagree with the
   * canvas about what a control did.
   */
  const plan = matchesPlan(ctx.params)
  const p = plan.match
  const { mode, axis, direction, skipSelf, cutoff } = p

  const m = `${ctx.name}_m`
  const groups = `${ctx.name}_groups`
  const targets = `${ctx.name}_targets`

  const lines: string[] = [
    `${m} = np.ascontiguousarray(${src}, dtype=float)`,
    // The labels of the scanned axis, and of the other one. Which is which is the whole of
    // what `axis` controls, so both are bound rather than indexed inline.
    axis === 0
      ? `${groups} = list(getattr(${src}, 'index', range(${m}.shape[0])))`
      : `${groups} = list(getattr(${src}, 'columns', range(${m}.shape[1])))`,
    axis === 0
      ? `${targets} = list(getattr(${src}, 'columns', range(${m}.shape[1])))`
      : `${targets} = list(getattr(${src}, 'index', range(${m}.shape[0])))`,
  ]

  /*
   * `distances` is Coda's "Best means", and `auto` reads `MatrixValue.measure` — which lives on
   * the *value* and not on the type, so it is decided at run time and an emitter cannot see it.
   * It is not guessable either: the same port carries an NBLAST similarity, a Pivot's counts
   * and a normalised distance matrix. So `auto` emits the majority answer and says so, which
   * is the convention every other unknowable here follows.
   */
  const distances = direction === 'lower'

  const common = [
    `    axis=${axis},`,
    `    distances=${distances ? 'True' : 'False'},`,
    `    skip_self=${skipSelf ? 'True' : 'False'},`,
  ]
  const cut =
    cutoff === 'percentage'
      ? `    percentage=${p.percentage},`
      : `    threshold=${p.threshold},`

  lines.push(...plan.notes.flatMap((note) => ctx.note(MATCHES_NOTES[note])))

  if (mode === 'count') {
    lines.push(
      `_counts = fastcore.count_matches(`,
      `    ${m},`,
      cut,
      ...common,
      `)`,
      `${out} = pd.DataFrame({'query': ${groups}, 'matches': _counts})`,
    )
    return lines
  }

  if (mode === 'top') {
    lines.push(
      /*
       * `n` is clamped here exactly as `clampN` clamps it on the canvas, and that is not
       * belt-and-braces: fastcore *raises* when `n` exceeds the scanned axis, so a graph that
       * Coda ran fine — clamped, with a warning — used to export a notebook that failed on a
       * cell the reader did not write. The clamp needs the matrix's own width, which only the
       * notebook has, so it is emitted rather than resolved.
       */
      `_n = min(${p.n}, ${m}.shape[${axis === 0 ? 1 : 0}]${skipSelf ? ' - 1' : ''})`,
      `_idx, _values = fastcore.top_matches(`,
      `    ${m},`,
      `    n=_n,`,
      ...common,
      `)`,
      // fastcore pads a short group with -1 / NaN to keep the two arrays rectangular. Kept out
      // of the frame rather than carried into it, exactly as Coda drops it.
      `_rows, _n = _idx.shape`,
      `_group = np.repeat(np.arange(_rows), _n)`,
      `_rank = np.tile(np.arange(1, _n + 1), _rows)`,
      `_flat_idx, _flat_val = _idx.ravel(), _values.ravel()`,
      `_keep = _flat_idx >= 0`,
    )
  } else {
    lines.push(
      `_offsets, _flat_idx, _flat_val = fastcore.matches_above(`,
      `    ${m},`,
      cut,
      ...common,
      `)`,
      `_counts = np.diff(_offsets)`,
      `_group = np.repeat(np.arange(len(_counts)), _counts)`,
      `_rank = np.concatenate([np.arange(1, c + 1) for c in _counts]) if len(_flat_idx) else _flat_idx`,
      `_keep = np.ones(len(_flat_idx), dtype=bool)`,
    )
  }

  lines.push(
    `${out} = pd.DataFrame({`,
    `    'query': np.asarray(${groups}, dtype=object)[_group[_keep]],`,
    `    'target': np.asarray(${targets}, dtype=object)[_flat_idx[_keep]],`,
    `    'rank': _rank[_keep],`,
    `    'score': _flat_val[_keep],`,
    `})`,
  )
  return lines
})

// ---------------------------------------------------------------------------
// Clean Skeletons / Clean Meshes
// ---------------------------------------------------------------------------

/**
 * Both cleaning nodes emit **fastcore**, not navis, and that is a considered choice.
 *
 * navis wraps some of this and would read more idiomatically over a `NeuronList` — but only
 * some. `navis.smooth_skeleton` is a moving average over a *node count* where Coda's control
 * is a Gaussian whose kernel is a *distance*, so emitting it would name a function whose one
 * argument means something else; and navis wraps neither `drop_internals` nor the
 * boundary-capping trio at all. Half a pipeline in navis and half in fastcore is worse than
 * either, and fastcore is what the canvas actually ran.
 *
 * The cost is that both cells loop over the neurons rather than mapping over a `NeuronList`,
 * which is what a reader would have to write anyway to reach these functions.
 */

const CLEAN_UNITS_NOTE =
  'Coda stores coordinates in nanometres and these settings are in micrometres, so the ' +
  'distances below are the card’s values times 1000. If your neurons are in other units ' +
  '(neuprintr and neuprint-python both return voxels), scale them to match.'

/**
 * The top of both skeleton cells' loop: a neuron's nodes as row numbers. Row numbers as node ids,
 * which is what Coda's `parents` array already is — and what makes every fastcore call after it
 * index straight back into `coords` and anything else read off `nodes`.
 */
const SKELETON_ROWS = [
  `    nodes = _neuron.nodes.reset_index(drop=True)`,
  `    ids = np.arange(len(nodes))`,
  `    lookup = pd.Series(ids, index=nodes['node_id'])`,
  `    parents = np.where(`,
  `        nodes['parent_id'] >= 0, lookup.reindex(nodes['parent_id']).to_numpy(), -1`,
  `    ).astype(np.int64)`,
  `    coords = nodes[['x', 'y', 'z']].to_numpy(dtype=float)`,
]

registerEmitter('neuron.cleanSkeletons', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('fastcore')
  ctx.require('numpy')
  ctx.require('pandas')
  ctx.require('navis')

  const out = ctx.output('out')
  // The node's own decoder and the node's own constant. `NM_PER_UM` is the one number
  // `docs/python-pyodide.md` calls "the whole of the fix" for the nm/µm trap, and a literal
  // 1000 here would be a second, unpinned spelling of it in the half of the codebase where a
  // wrong scale produces a plausible neuron rather than an error.
  const p = skeletonCleanParamsFrom(ctx.params)
  const { heal, method } = p
  const healMaxDist = p.healMaxDist * NM_PER_UM
  const smooth = p.smooth * NM_PER_UM
  const spacing = p.spacing * NM_PER_UM
  const factor = p.factor

  const body: string[] = [...SKELETON_ROWS, `    radii = nodes['radius'].to_numpy(dtype=float)`]

  if (heal) {
    body.push(
      `    parents = fastcore.heal_skeleton(`,
      `        ids, parents, coords, method=${pyStr(p.healMethod)},`,
      `        max_dist=${healMaxDist > 0 ? healMaxDist : 'None'},`,
      `    )`,
    )
  }
  if (smooth > 0) {
    body.push(`    coords = fastcore.smooth_skeleton_gaussian(ids, parents, coords, ${smooth})`)
  }
  if (method === 'resample' && spacing > 0) {
    body.push(
      `    ids, parents, coords, source, alpha, _ = fastcore.resample_skeleton(`,
      `        ids, parents, coords, ${spacing}`,
      `    )`,
      // fastcore's own prescription for carrying a per-node column across a resample.
      `    radii = radii[source[:, 0]] * (1 - alpha) + radii[source[:, 1]] * alpha`,
    )
  } else if (method === 'downsample' && factor > 1) {
    body.push(
      `    keep, parents, _, _ = fastcore.downsample_skeleton(ids, parents, ${factor})`,
      `    coords, radii, ids = coords[keep], radii[keep], keep`,
    )
  }

  return [
    ...ctx.note(CLEAN_UNITS_NOTE),
    // A loop rather than `NeuronList.apply`, because every call below takes bare arrays. The
    // neuron *count* never changes, which is what keeps the list joinable to its metadata.
    `_cleaned = []`,
    `for _neuron in navis.NeuronList(${src}):`,
    ...body,
    /*
     * `ids` and `parents` are already a matching pair of *node ids* at this point, whichever
     * branch ran — resampling mints fresh ones and downsampling keeps a subset of the
     * originals, and both return parents in the same numbering as the ids beside them. navis
     * takes arbitrary node ids, so nothing is re-based here. Coda's own `parents` array holds
     * row *positions* instead, which is why `skeletons.py` re-indexes and this does not.
     */
    `    _out = pd.DataFrame({`,
    `        'node_id': ids,`,
    `        'parent_id': parents,`,
    `        'x': coords[:, 0], 'y': coords[:, 1], 'z': coords[:, 2],`,
    `        'radius': radii,`,
    `    })`,
    `    _cleaned.append(navis.Skeleton(_out, id=_neuron.id, units=_neuron.units))`,
    `${out} = navis.NeuronList(_cleaned)`,
  ]
})

/**
 * Simplify Skeletons, in fastcore for the reason both cleaning nodes are: `simplify_rdp` and
 * `simplify_vw` have no navis wrapper, and `navis.prune_twigs` has neither of the two protections
 * the canvas adds (`coda_prune_twigs` says which).
 *
 * Every array stays in the neuron's own **row numbers** from start to finish — fastcore takes
 * arbitrary ids, and the thinning calls are handed the pruned rows as ids — so the output is
 * `nodes.iloc[ids]` with every column the neuron had, and only `parent_id` rewritten.
 */
registerEmitter('neuron.simplifySkeletons', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('fastcore')
  ctx.require('numpy')
  ctx.require('pandas')
  ctx.require('navis')

  const out = ctx.output('out')
  const p = skeletonSimplifyParamsFrom(ctx.params)
  const prune = p.prune * NM_PER_UM
  const tolerance = p.tolerance * NM_PER_UM
  const area = p.area * NM_PER_UM * NM_PER_UM

  const body: string[] = [
    ...SKELETON_ROWS,
    // navis' soma, where Coda picks the widest soma-labelled node: the same node wherever a
    // neuron has one soma, which is every source but a hand-edited SWC.
    `    _soma = [] if _neuron.soma is None else np.atleast_1d(_neuron.soma)`,
    `    soma = int(lookup.get(_soma[0], -1)) if len(_soma) else -1`,
  ]

  if (prune > 0) {
    ctx.helper('coda_prune_twigs')
    body.push(
      `    ids, parents = coda_prune_twigs(parents, coords, ${prune}, soma=soma, repeat=${p.repeat ? 'True' : 'False'})`,
    )
  }
  const call = thins(p)
    ? {
        none: undefined,
        every: `downsample_skeleton(ids, parents, ${p.factor}, preserve=preserve)`,
        rdp: `simplify_rdp(ids, parents, coords[ids], ${tolerance}, preserve=preserve)`,
        vw: `simplify_vw(ids, parents, coords[ids], ${area}, preserve=preserve)`,
      }[p.method]
    : undefined
  if (call) {
    body.push(
      // The soma survives the thinning too; roots, branch points and leaves always do.
      `    preserve = [soma] if soma in ids else None`,
      `    ids, parents, _, _ = fastcore.${call}`,
    )
  }

  const note =
    p.method === 'vw'
      ? `${CLEAN_UNITS_NOTE} The smallest area is squared, so it is the card’s value times 1,000,000.`
      : CLEAN_UNITS_NOTE
  return [
    ...ctx.note(note),
    // The neuron count never changes, which keeps the list joinable to its metadata.
    `_simplified = []`,
    `for _neuron in navis.NeuronList(${src}):`,
    ...body,
    `    _out = nodes.iloc[ids].copy()`,
    `    _out['parent_id'] = np.where(`,
    `        parents >= 0, nodes['node_id'].to_numpy()[np.maximum(parents, 0)], -1`,
    `    )`,
    `    _simplified.append(navis.Skeleton(_out, id=_neuron.id, units=_neuron.units))`,
    `${out} = navis.NeuronList(_simplified)`,
  ]
})

registerEmitter('neuron.cleanMeshes', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('fastcore')
  ctx.require('numpy')
  ctx.require('navis')
  ctx.helper('coda_mesh')

  const out = ctx.output('out')
  const p = meshCleanParamsFrom(ctx.params)
  const { dropInternals, fillHoles, ratio, smooth } = p

  const body: string[] = [
    `    v, f = _neuron.vertices.astype(float), _neuron.faces.astype(np.uint32)`,
  ]

  if (dropInternals) {
    body.push(
      `    v, f, _keep, _passes = fastcore.drop_internals(`,
      `        v, f,`,
      `        threshold=${p.openness},`,
      `        n_rays=${p.rays},`,
      `        iterations=${p.passes},`,
      `    )`,
    )
  }
  if (fillHoles) {
    body.push(
      `    _he = fastcore.boundary_halfedges(f)`,
      `    if len(_he):`,
      `        _rings, _offsets = fastcore.trace_loops(_he)`,
      `        _caps = fastcore.triangulate_rings(_rings, _offsets, v)`,
      // The caps re-use the boundary vertices and mint none, so this is a face append.
      `        if len(_caps):`,
      `            f = np.vstack([f, _caps]).astype(np.uint32)`,
    )
  }
  if (ratio < 1) {
    body.push(`    v, f, _vmap = fastcore.simplify_mesh(f, v, ratio=${ratio})`)
  }
  if (smooth > 0) {
    body.push(
      `    v = fastcore.smooth_mesh(`,
      `        f, v,`,
      `        method=${pyStr(p.method)},`,
      `        iterations=${smooth},`,
      `        weights='cotangent',`,
      // Without this an open mesh's rim rolls inwards under any of these filters, and a neuron
      // cut off at the edge of a dataset is open by construction.
      `        preserve_border=True,`,
      `        volume_correction=${p.volumeCorrection ? 'True' : 'False'},`,
      `    )`,
    )
  }

  return [
    ...(dropInternals
      ? ctx.note(
          '`Drop internal membrane` needs faces wound outward, because rays are cast in the ' +
            'direction each face normal points. A mesh wound inward comes back empty, and one ' +
            'wound inconsistently silently loses parts of its surface.',
        )
      : []),
    `_cleaned = []`,
    `for _neuron in navis.NeuronList(${src}):`,
    ...body,
    `    _cleaned.append(coda_mesh((v, f), id=_neuron.id, units=_neuron.units))`,
    `${out} = navis.NeuronList(_cleaned)`,
  ]
})

/**
 * skeletor itself, which is what the card's implementation was trimmed from and is held against
 * (`scripts/probe-skeletonize.py`): with navis-fastcore installed the two agree node for node.
 * What Coda adds is the mesh clean-up before the call (`coda_mesh_pieces`) and the tidy-up after
 * it (`coda_tidy_skeleton`).
 */
registerEmitter('neuron.skeletonize', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('fastcore')
  ctx.require('skeletor')
  ctx.require('pandas')
  ctx.require('navis')
  ctx.helper('coda_mesh_pieces')

  const out = ctx.output('out')
  const p = skeletonizeParamsFrom(ctx.params)
  // The tidy-up only where the card asks for one, so an all-off card is skeletor's call alone.
  const tidies = p.shave !== 'off' || p.fixZeroRadii
  if (tidies) ctx.helper('coda_tidy_skeleton')
  const tidy = tidies
    ? [
        `    _swc = coda_tidy_skeleton(`,
        `        _swc,`,
        `        shave=${pyStr(p.shave)},`,
        // The card's micrometres in the nanometres the coordinates are in.
        `        cutoff=${p.shaveCutoff * NM_PER_UM},`,
        `        fix_zero_radii=${p.fixZeroRadii ? 'True' : 'False'},`,
        `    )`,
      ]
    : []
  return [
    ...ctx.note(
      'skeletor gives the same skeleton as the card only with navis-fastcore installed; ' +
        'without it, its igraph fallback can break spanning-tree ties differently.',
    ),
    // The meshes a notebook fetches carry no soma, so none of the card's soma steps can follow.
    ...ctx.note(
      'The card also labels the soma and roots each skeleton there, where the source gives a ' +
        'soma position' +
        (p.somaCleanup || p.detectSoma
          ? ', and cleans up or detects the soma as set on it'
          : '') +
        '; this cell does not. Use navis.reroot_skeleton with the soma position to root it.',
    ),
    // The item count never changes: a mesh with nothing left keeps its slot as an empty skeleton.
    `_skeletons = []`,
    `for _neuron in navis.NeuronList(${src}):`,
    `    v, f = coda_mesh_pieces(_neuron.vertices, _neuron.faces, min_vertices=${p.minFragment})`,
    `    if len(f):`,
    `        _swc = sk.skeletonize.by_wavefront(`,
    `            (v, f),`,
    `            waves=${p.waves},`,
    `            step_size=${p.stepSize},`,
    `            radius_agg=${pyStr(p.radiusAgg)},`,
    `            progress=False,`,
    `        ).swc`,
    `    else:`,
    `        _swc = pd.DataFrame(columns=['node_id', 'parent_id', 'x', 'y', 'z', 'radius'])`,
    ...tidy,
    `    _skeletons.append(navis.Skeleton(_swc, id=_neuron.id, units=_neuron.units))`,
    `${out} = navis.NeuronList(_skeletons)`,
  ]
})

// ---------------------------------------------------------------------------
// Partner Vectors and Similarity Matrix
// ---------------------------------------------------------------------------

/**
 * Both cells are a call into a generated helper rather than inline pandas, which is the choice
 * `coda_join` and `coda_combine` already made and for the same reason: the rules that matter
 * here are the ones a reader would get subtly wrong — an unconditional direction prefix, an
 * untyped partner standing in for itself, a sparse matrix that is never densified — and a
 * dozen lines of chained pandas in every notebook is a dozen chances for one of them to be
 * transcribed differently.
 *
 * Params hidden by `visibleIf` are left out of the call rather than passed with their stored
 * value. They are excluded from the provenance key (invariant 4), so `evaluate` cannot have
 * read them, and a cell that names one would be putting an argument in the notebook that the
 * run it mirrors never used.
 */
registerEmitter('neuron.partnerVectors', (ctx) => {
  const src = ctx.wired('in')
  const plan = partnerVectorsPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { weight } = plan

  ctx.helper('coda_partner_vectors')
  const neurons = ctx.input('neurons')
  const labels = ctx.input('labels')
  const partnerBy = String(ctx.params.partnerBy)

  /*
   * A wired mapping supersedes both grouping params, so they are left out of the call rather
   * than emitted beside it — a cell reading `partner_by='type', labels=…` invites the reading
   * that the two combine, which is the one thing they do not do.
   */
  const grouping = labels
    ? [
        `    labels=${labels},`,
        `    label_id=${pyStr(ctx.column('labelId') ?? ID_COLUMN_NAME)},`,
        `    label_name=${pyStr(ctx.column('labelName') ?? 'label')},`,
      ]
    : [
        `    partner_by=${pyStr(partnerBy)},`,
        ...(partnerBy === 'type' ? [`    untyped=${pyStr(String(ctx.params.untyped))},`] : []),
      ]

  return [
    `${ctx.output('out')} = coda_partner_vectors(`,
    `    ${src},`,
    ...(neurons ? [`    neurons=${neurons},`] : []),
    ...grouping,
    `    weight=${pyStr(weight)},`,
    `    weighting=${pyStr(String(ctx.params.weighting))},`,
    `)`,
  ]
})

/**
 * `coda_similarity_long|wide(...)`, for the two nodes that reach it: `core.similarity`, and
 * `core.embed`'s Features port. Which call, with which columns, is `plans/analysis.ts`'s; this only
 * writes it, and asks for the helper once there is a call to write.
 */
function similarityLines(
  ctx: EmitContext,
  out: string,
  src: string,
  call: SimilarityCall,
): string[] {
  ctx.helper('coda_similarity')
  const tail = [`    metric=${pyStr(call.metric)},`, `    output=${pyStr(call.output)},`, `)`]
  if (call.layout === 'wide') {
    return [
      `${out} = coda_similarity_wide(`,
      `    ${src},`,
      `    id_column=${pyStr(call.idColumn)},`,
      `    columns=${pyList(call.columns)},`,
      ...tail,
    ]
  }
  return [
    `${out} = coda_similarity_long(`,
    `    ${src},`,
    `    observations=${pyStr(call.observations)},`,
    `    features=${pyStr(call.features)},`,
    ...(call.value ? [`    value=${pyStr(call.value)},`] : []),
    ...tail,
  ]
}

registerEmitter('core.similarity', (ctx) => {
  const plan = similarityPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  return similarityLines(ctx, ctx.output('matrix'), ctx.wired('in'), plan.call)
})

// ---------------------------------------------------------------------------
// Compare Connectivity
// ---------------------------------------------------------------------------

/**
 * Type-level edge comparison across datasets.
 *
 * The rules all live in `coda_compare_connectivity`, which is the same call this file's Relabel
 * emitter makes one operation over and for the same reason: four of them are silent-wrong-answer
 * rules, and inlining them per node would put four copies of each into a notebook with two
 * comparisons in it.
 *
 * The dataset *names* come from `resolveDatasetNames`, the node's own function (`nodes/lib/edgeComparison.ts`), rather than
 * being re-read off the params here. They are the output's column names and they are
 * deduplicated (invariant 3): two datasets typed "A" become `weight_A` and `weight_A_2`, and an
 * emitter that re-derived that rule would name a column the canvas does not have.
 *
 * Blocked in practice today — the Labels sockets are normally fed by `compare.matchTypes`, which
 * has no emitter, and `emit.ts` reports a node wired to an unemitted one as blocked before it
 * reaches here. It is written anyway because the port takes any table: a hand-built mapping from
 * `Upload Table` reaches this path now, and the bundled-CSV idea in `docs/export.md` would open
 * the common one.
 */
registerEmitter('compare.connectivity', (ctx) => {
  const spec = compareConnectivityPlan(ctx)
  if (spec.refusal !== undefined) return ctx.todo(spec.refusal)
  const specs: string[] = []
  for (const [i, columns] of spec.columns.entries()) {
    const index = i + 1
    const entry = [
      `'name': ${pyStr(spec.names[i]!)}`,
      `'edges': ${ctx.wired(portIdAt('edges', index))}`,
      `'labels': ${ctx.wired(portIdAt('labels', index))}`,
      `'pre': ${pyStr(columns.pre)}`,
      `'post': ${pyStr(columns.post)}`,
      // Absent rather than empty: the helper reads a missing key as "count each row as one",
      // which is what an unweighted edge list means.
      ...(columns.weight ? [`'weight': ${pyStr(columns.weight)}`] : []),
      `'id_column': ${pyStr(spec.idColumn)}`,
      `'label_column': ${pyStr(spec.labelColumn)}`,
    ]
    specs.push(`    {${entry.join(', ')}},`)
  }

  ctx.require('pandas')
  ctx.helper('coda_compare_connectivity')
  return [
    `${ctx.output('comparison')}, ${ctx.output('counts')} = coda_compare_connectivity([`,
    ...specs,
    `], min_weight=${spec.minWeight})`,
  ]
})

// ---------------------------------------------------------------------------
// Embedding
// ---------------------------------------------------------------------------

/** The notes an Embedding cell can carry after its UMAP call, keyed as `embedPlan` decides them. */
const EMBED_NOTES: Record<EmbedNote, string> = {
  autoDistance:
    'Scores are similarities, so the distance is 1 − score, as in the Linkage node. ' +
    'A matrix that already holds distances is used as it is.',
}

/**
 * UMAP, and **the one emitter in this file whose cell is the reference rather than the
 * translation**.
 *
 * Everywhere else the emitted call either *is* what Coda ran (`fastcore`) or has been measured
 * to agree with it — fastcore's linkage against SciPy's, merge order identical on 60 trials.
 * Here it is the other way round: `umap-learn` needs numba, Pyodide ships none, so the canvas
 * runs PAIR-code's `umap-js` and this cell runs the package it was ported from. The
 * hyperparameters carry over exactly; the picture does not, and neither would two seeds of one
 * implementation. The `NOTE` says so, because a reader comparing two plots is otherwise left to
 * conclude one of them is broken.
 *
 * The three routes stay three cells' worth of one emitter rather than three emitters, for the
 * node's own reason: they differ only in how the k-NN graph is arrived at, and everything after
 * that — the frame, the annotation join, the parameters — is shared.
 */
registerEmitter('core.embed', (ctx) => {
  const plan = embedPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { settings, input } = plan
  if (input.refusal !== undefined) return ctx.todo(input.refusal)

  // Only once there is a route to write, as in the R document: a refused cell imports nothing.
  ctx.require('numpy')
  ctx.require('pandas')
  ctx.require('umap')

  const out = ctx.output('out')
  const umapSettings = [
    `    n_components=2,`,
    `    min_dist=${pyValue(settings.minDist)},`,
    `    spread=${pyValue(settings.spread)},`,
    ...(settings.epochs !== undefined ? [`    n_epochs=${settings.epochs},`] : []),
    // The seed is the node's, so the notebook is at least reproducible *with itself* — which is
    // the property the card offers and the one a reader is most likely to want back.
    `    random_state=${settings.seed},`,
  ]

  const lines: string[] = ctx.note(
    'Coda runs umap-js, a JavaScript port of umap-learn, because umap-learn needs numba, ' +
      'which is not available in the browser. The settings below match the card and the ' +
      'neighbourhoods are the same, but the layout will differ in detail, just as two runs ' +
      'with different seeds would.',
  )

  if (input.route === 'neighbours') {
    ctx.helper('coda_umap_knn')
    lines.push(
      `_labels, _idx, _dists = coda_umap_knn(`,
      `    ${input.src},`,
      `    query=${pyStr(input.query)},`,
      `    target=${pyStr(input.target)},`,
      ...(input.score ? [`    score=${pyStr(input.score)},`] : []),
      `    scores_are=${pyStr(input.scoreIs)},`,
      `    k=${settings.neighbours},`,
      `)`,
      // `X` is read only for its length once the neighbours are precomputed, which is the whole
      // point of this route — the vectors it would otherwise hold are what was skipped.
      `_xy = umap.UMAP(`,
      `    n_neighbors=_idx.shape[1],`,
      ...umapSettings,
      `    precomputed_knn=(_idx, _dists, None),`,
      `).fit_transform(np.zeros((len(_labels), 1)))`,
    )
  } else {
    // The Features route writes the Similarity Matrix node's own call first, asking it for
    // distances — so a graph that does this in two cards and one that does it in one produce the
    // same matrix.
    let source = input.src
    if (input.route === 'features') {
      source = '_features'
      lines.push(...similarityLines(ctx, source, input.src, input.call))
    }
    lines.push(
      `_m = np.asarray(${source}, dtype=float)`,
      `_labels = [str(x) for x in getattr(${source}, 'index', range(len(_m)))]`,
      `_d = ${input.invert ? '1.0 - _m' : '_m'}`,
      `_xy = umap.UMAP(`,
      `    n_neighbors=min(${settings.neighbours}, len(_labels) - 1),`,
      ...umapSettings,
      `    metric='precomputed',`,
      `).fit_transform(_d)`,
    )
    for (const key of input.notes) lines.push(...ctx.note(EMBED_NOTES[key]))
  }

  lines.push(
    `${out} = pd.DataFrame({`,
    `    'label': _labels,`,
    `    'umap1': _xy[:, 0],`,
    `    'umap2': _xy[:, 1],`,
    `})`,
  )

  if (plan.annotations) {
    const { table, key, value } = plan.annotations
    ctx.helper('coda_relabel')
    // The same join the canvas does, through the helper `core.relabel` already emits rather
    // than a hand-rolled `.map`: an `i64` id column with one null becomes `float64` in pandas
    // and prints `'101.0'`, which matches nothing. `coda_relabel` carries `coda_match_keys`.
    lines.push(
      `${out} = coda_relabel(`,
      `    ${out},`,
      `    'label',`,
      `    ${table},`,
      `    key=${pyStr(key)},`,
      `    value=${pyStr(value)},`,
      `    into='annotation',`,
      `    unmatched='null',`,
      `)`,
    )
  } else {
    // Written unconditionally, because the node's schema carries it whether or not the port is
    // wired — a column that appears with the wire would empty every picker downstream of a
    // graph reopened without it.
    lines.push(`${out}['annotation'] = None`)
  }
  return lines
})

/**
 * Distance between: the node's own arithmetic, in `coda_neuron_distance`.
 *
 * **Not `navis.cable_overlap`**, although one of the three methods looks exactly like it. The
 * two do not compute the same number — that function sums the length of every query node that
 * came back as some target point's nearest neighbour, so a node picked twice counts twice and a
 * node picked by nobody counts not at all — and the gap is small enough to be invisible and large
 * enough to matter: 1378.68 against 1361.03 on two of navis's own example neurons at 2 µm. A cell
 * that quietly answers one per cent away from the canvas is the failure the refusal policy exists
 * for, so this emits the canvas's rules and says where navis differs.
 *
 * Nothing else here is a divergence, which is why there is one call and two notes.
 */
registerEmitter('neuron.distance', (ctx) => {
  const query = ctx.wired('query')
  const target = ctx.input('target')
  const out = ctx.output('matrix')
  const method = String(ctx.params.method)
  const kinds = [ctx.inputType('query')?.kind, ctx.inputType('target')?.kind]

  /*
   * **The fourth renderer of one sentence**, beside `validate`, `evaluate` and — by accident —
   * the R emitter, whose mesh TODO happens to swallow the same graphs. `coda_neuron_distance`
   * averages the two directions with no guard of its own, so without this the one comparison the
   * canvas refuses is the one the notebook computes silently. `synapseEdges`' rule.
   */
  const mixed = mixedQuantityRefusal({
    params: distanceParamsFrom(ctx.params),
    queryKind: distanceKindOf(kinds[0]),
    targetKind: distanceKindOf(kinds[1]),
  })
  if (mixed !== undefined) return ctx.todo(mixed)

  ctx.require('navis')
  ctx.helper('coda_neuron_distance')

  const lines: string[] = [
    /*
     * `convert_units` rather than a division by 1000, which is `neuron.nblast`'s call and its
     * reason: navis carries the unit on the neuron, so this is right for a dataset whose voxels
     * are not 8 nm and it *raises* where the unit is unknown rather than silently scaling. Coda
     * has to use the factor, its own geometry being nanometres by construction.
     */
    ...ctx.note(
      'Coda reports micrometres (square micrometres for surface measures). This cell ' +
        'converts using the units navis stores on each neuron.',
    ),
  ]

  if (kinds.includes('meshes')) {
    lines.push(
      ...ctx.note(
        "Distances are measured to the nearest point on a mesh's surface, so they do not " +
          'depend on how finely the mesh is triangulated. trimesh needs **rtree** for this ' +
          '(`pip install rtree`). Without it, every point is checked against every ' +
          'triangle, at 131 points a second on a 71,424-face neuron.',
      ),
    )
  }
  if (method === 'within') {
    lines.push(
      ...ctx.note(
        'navis.cable_overlap computes a similar but different number: it counts each ' +
          'query node once for every target point that picks it. On two example neurons ' +
          'at 2 µm the two give 1378.68 and 1361.03.',
      ),
    )
  }

  lines.push(
    `${out} = coda_neuron_distance(`,
    `    ${query}.convert_units('um'),`,
    ...(target ? [`    ${target}.convert_units('um'),`] : [`    None,`]),
    `    method=${pyStr(method)},`,
    ...(method === 'nearest' ? [`    statistic=${pyStr(String(ctx.params.statistic))},`] : []),
    ...(method === 'within'
      ? [
          `    within=${Number(ctx.params.within)},`,
          `    report=${pyStr(String(ctx.params.report))},`,
        ]
      : []),
    ...(method !== 'centroid' ? [`    symmetry=${pyStr(String(ctx.params.symmetry))},`] : []),
    `)`,
  )

  const label = ctx.column('labelColumn')
  if (label) {
    lines.push(...ctx.note(labelNote(label)))
  }
  return lines
})
