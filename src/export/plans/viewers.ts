/**
 * What the viewers' exports decide, before either language says it: whether a chart has anything
 * to draw, and whether a Selected port holds anything.
 *
 * Neither is a refusal. A viewer is a tap — it binds its pass-through whatever else happens — so
 * an unset picker or a gesture nobody made becomes a note where the drawing or the selection
 * would have been. Each note is one rule stated once: `nothingDrawn` for a picker left unset,
 * `nothingSelected` for a selection left empty, with the gesture's own words (`NOTHING_SELECTED`)
 * the one fact that varies by node. The test behind each — which pickers a drawing needs, which
 * column a selection is matched against — is each chart's plan, so a renderer reads a note or the
 * values and never asks the question itself.
 */

import type { ParamValues } from '../../core/node'
import type { FieldTerm } from '../../data/terms'
import type { ColorSpec } from '../../nodes/lib/encodingParams'
import type { ValueRange } from '../../nodes/lib/chartSelection'
import {
  MISSING_LABEL,
  decodeIndices,
  decodeLabels,
  decodeRanges,
} from '../../nodes/lib/chartSelection'
import { decodeClauses, resolveFilters } from '../../nodes/lib/tableFilter'
import type { NeutralContext, Noted, Refusable } from '../neutral'
import { dtypeOf } from '../neutral'
import { showsEdgeLabels } from '../../nodes/lib/flowChartOps'
import { xSettingApplies } from '../../nodes/lib/chartAxes'
import { selectionIds } from '../selection'
import { yColumnsOf } from '../../nodes/lib/lineChart'
import { readColorSpec } from '../../nodes/lib/encodingParams'
import { keepsHidden } from '../../nodes/output/neuroglancer'
import { decodeSelectionEdits } from '../../data/neuroglancer/selectionEdits'
import { compareIds } from '../../core/ids'
import { MUTED, constantColor, literalColor } from '../../style/encoding'
import { paletteColors } from '../../style/colors'

/** What the chart plans read: params and the column pickers. */
type ChartContext = Pick<NeutralContext, 'params' | 'column'>

/** What a plan reads that also resolves a multi-picker against the input's schema. */
type SchemaChartContext = ChartContext & Pick<NeutralContext, 'columns' | 'schema'>

/** The nodes whose selection note is planned here. */
type SelectingNode =
  | 'out.histogram'
  | 'out.pie'
  | 'out.distribution'
  | 'out.scatter'
  | 'out.viewer3d'
  | 'out.dendrogram'
  | 'out.rank'
  | 'out.flowChart'
  | 'out.profile'
  | 'neuron.explore'

/** How each node's selection is made, and the port it fills. */
const NOTHING_SELECTED: Record<SelectingNode, { gesture: string; port: string }> = {
  'out.histogram': { gesture: 'No bars are selected on the canvas', port: 'Selected' },
  'out.pie': { gesture: 'No slices are selected on the canvas', port: 'Selected' },
  'out.distribution': { gesture: 'No boxes are selected on the canvas', port: 'Selected' },
  'out.scatter': { gesture: 'Nothing is lassoed on the canvas', port: 'Selected' },
  'out.viewer3d': { gesture: 'Nothing is picked in the viewer', port: 'Selected' },
  'out.dendrogram': { gesture: 'No branch is selected on the canvas', port: 'Selected' },
  'out.rank': { gesture: 'No point is selected on the canvas', port: 'Selected' },
  'out.flowChart': { gesture: 'No box is selected on the canvas', port: 'Selected' },
  'out.profile': { gesture: 'No neuron is pinned on the canvas', port: 'Current' },
  'neuron.explore': { gesture: 'Nothing is ticked on the canvas', port: 'Selected' },
}

function nothingSelected(type: SelectingNode): string {
  const { gesture, port } = NOTHING_SELECTED[type]
  return `${gesture}, so ${port} is empty.`
}

/** `missing` names the pickers, as `'value'` or `'x or y'`. */
function nothingDrawn(missing: string): string {
  return `No ${missing} column is picked, so nothing is drawn.`
}

/**
 * A viewer's stored id selection — `selectionIds`, exact decimal text — or the note saying it is
 * empty. For the viewers whose selection is ids and nothing else.
 */
export function pickedIds(
  ctx: Pick<NeutralContext, 'params'>,
  type: 'out.viewer3d' | 'out.profile' | 'neuron.explore',
): Noted<{ ids: string[] }> {
  const ids = selectionIds(ctx)
  return ids.length > 0 ? { ids } : { note: nothingSelected(type) }
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

export interface TableViewerPlan {
  /** The header filters that resolve against the input, which the document applies. */
  terms: FieldTerm[]
  /**
   * One note per clause the canvas is ignoring. A clause the card leaves out is one the document
   * must leave out too — and say so, or the two quietly report different row counts.
   */
  ignored: string[]
}

export function tableViewerPlan(
  ctx: Pick<NeutralContext, 'params' | 'schema'>,
): TableViewerPlan {
  const { terms, problems } = resolveFilters(
    ctx.schema('in'),
    decodeClauses(ctx.params.filters),
  )
  return {
    terms,
    ignored: problems.map((problem) => `${problem.message}, so this filter is not applied.`),
  }
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

export type BarChartPlan = Noted<{ category: string; value: string; series?: string }>

export function barChartPlan(ctx: ChartContext): BarChartPlan {
  const category = ctx.column('category')
  const value = ctx.column('value')
  if (!category || !value) return { note: nothingDrawn('category or value') }
  const series = ctx.params.useSeries === true ? ctx.column('series') : undefined
  return { category, value, series }
}

/**
 * A Line Chart: X, the Y columns, the series, whether lines are joined by X, and the two log axes.
 * Zoom is the canvas's alone.
 *
 * `ys` is resolved here — with none picked, every numeric column but X and the series, by the
 * canvas's own `yColumnsOf` — so a notebook gets the literal list the canvas drew. It comes back
 * empty only where the input's schema is not known at export time, and each language then writes
 * the same rule out against the table it has.
 */
export type LineChartPlan = Noted<{
  x: string
  ys: string[]
  series?: string
  byX: boolean
  xLog: boolean
  /** As `ScatterPlan`'s: `unknown` where the schema is not known at export, for code to ask. */
  xTime: boolean | 'unknown'
  yLog: boolean
  /** Columns on the second Y axis, on the right; empty for none. */
  y2s: string[]
  y2Log: boolean
}>

export function lineChartPlan(ctx: SchemaChartContext): LineChartPlan {
  const x = ctx.column('x')
  if (!x) return { note: nothingDrawn('x') }
  const series = ctx.column('series')
  const schema = ctx.schema('in')
  const y2s = ctx.columns('y2s')
  const xType = dtypeOf(ctx, 'in', x)
  const xTime = xType === undefined ? 'unknown' : xType === 'time'
  return {
    x,
    ys: schema ? yColumnsOf(schema, ctx.columns('ys'), x, series, y2s) : ctx.columns('ys'),
    ...(series ? { series } : {}),
    byX: ctx.params.order !== 'rows',
    // A time X is a date axis, never a log one, as the viewer draws it.
    xLog: xSettingApplies(xTime === true, ctx.params.xLog === true),
    xTime,
    yLog: ctx.params.yLog === true,
    y2s,
    y2Log: y2s.length > 0 && ctx.params.y2Log === true,
  }
}

export interface HistogramPlan {
  /**
   * The value ranges the bars cover — the same decode the node runs, so the document and the
   * canvas cut the table at the same numbers.
   */
  selected: Noted<{ column: string; ranges: ValueRange[] }>
  drawn: Noted<{ value: string; series?: string }>
}

export function histogramPlan(ctx: ChartContext): HistogramPlan {
  const value = ctx.column('value')
  const series = ctx.column('series')
  const ranges = decodeRanges(ctx.params.selection)
  return {
    selected:
      ranges.length > 0 && value
        ? { column: value, ranges }
        : { note: nothingSelected('out.histogram') },
    drawn: value ? { value, series } : { note: nothingDrawn('value') },
  }
}

/** The marks picked by label — the slices or boxes — and the column they name values of. */
export interface PickedLabels {
  column: string
  /** Verbatim, as the canvas compares them — `decodeLabels`. */
  labels: string[]
  /**
   * Whether one of them is `markLabel`'s name for a null, so the document matches a missing
   * value too. The label stays in `labels`: a cell really holding that string is picked as well.
   */
  missing: boolean
}

/** A selection of marks by label, or the note saying it is empty. */
export type LabelSelection = Noted<PickedLabels>

function pickedLabels(
  ctx: ChartContext,
  column: string | undefined,
  type: 'out.pie' | 'out.distribution',
): LabelSelection {
  const labels = decodeLabels(ctx.params.selection)
  return labels.length > 0 && column
    ? { column, labels, missing: labels.includes(MISSING_LABEL) }
    : { note: nothingSelected(type) }
}

export interface PiePlan {
  /** What the slices are. Present whenever `drawn` is not a note. */
  category?: string
  selected: LabelSelection
  drawn: Noted<{ value?: string }>
}

export function piePlan(ctx: ChartContext): PiePlan {
  const category = ctx.column('category')
  return {
    category,
    selected: pickedLabels(ctx, category, 'out.pie'),
    drawn: category ? { value: ctx.column('value') } : { note: nothingDrawn('category') },
  }
}

export interface DistributionPlan {
  /** The grouping, which the boxes are drawn and selected by. */
  group?: string
  selected: LabelSelection
  drawn: Noted<{ value: string }>
}

export function distributionPlan(ctx: ChartContext): DistributionPlan {
  const value = ctx.column('value')
  const group = ctx.column('group')
  return {
    group,
    selected: pickedLabels(ctx, group, 'out.distribution'),
    drawn: value ? { value } : { note: nothingDrawn('value') },
  }
}

export interface ScatterPlan {
  /** The lassoed ids and the column they are matched against. */
  selected: Noted<{ column: string; ids: string[] }>
  drawn: Noted<{
    x: string
    y: string
    /**
     * Whether X is a `time` — a date axis, so no log scale and no equal aspect, as the viewer
     * draws it — or `unknown` where the schema is not known at export (an Upload's rows are in
     * the browser), for code that must then ask when it runs.
     */
    xTime: boolean | 'unknown'
    xLog: boolean
    yLog: boolean
    equalAspect: boolean
  }>
}

/**
 * What neither document reproduces of `by value`'s ramp, as the sentence both write.
 *
 * seaborn's `hue=` and ggplot's `colour =` each choose a ramp of their own over the data's range,
 * so a ramp, typed ends, a centre or a log chosen on the card is a picture the exported plot does
 * not draw. Said rather than silently dropped; undefined on the defaults, which neither library
 * matched before these controls existed either, and while typed ends are being ignored on the
 * card too. Reproducing them — `hue_norm`, `scale_colour_viridis_c(limits =)` — is left for when
 * it can be checked by running both, as the Heatmap's were.
 */
export function valueScaleNote(spec: ColorSpec): string | undefined {
  // `readColorSpec` sets a scale under `by value` alone, so its presence is the mode check.
  const { scale } = spec
  if (!scale || !spec.column) return undefined
  const limits = scale.limits.problem ? {} : scale.limits
  const parts: string[] = []
  if (scale.diverging) {
    parts.push(`the ${scale.palette} ramp centred on ${scale.center}`)
    if (limits.max !== undefined) parts.push(`a spread of ${limits.max}`)
  } else {
    if (scale.palette !== 'coda') parts.push(`the ${scale.palette} ramp`)
    if (limits.min !== undefined) parts.push(`a minimum of ${limits.min}`)
    if (limits.max !== undefined) parts.push(`a maximum of ${limits.max}`)
    if (scale.log) parts.push('a log colour scale')
  }
  if (parts.length === 0) return undefined
  return (
    `On the canvas ${spec.column} is coloured with ${parts.join(', ')}. This plot uses the ` +
    `library's default ramp over the data's range.`
  )
}

export function scatterPlan(ctx: SchemaChartContext): ScatterPlan {
  const x = ctx.column('x')
  const y = ctx.column('y')
  // A type unknown at export draws its axes as asked, as the Line Chart's plan does.
  const xType = x === undefined ? undefined : dtypeOf(ctx, 'in', x)
  const xTime = xType === undefined ? 'unknown' : xType === 'time'

  const ids = selectionIds(ctx)
  const idColumn = ctx.column('idColumn')
  return {
    selected:
      ids.length > 0 && idColumn
        ? { column: idColumn, ids }
        : { note: nothingSelected('out.scatter') },
    drawn:
      x && y
        ? {
            x,
            y,
            xTime,
            // An X of unknown type keeps both here; the emitters ask when the code runs.
            xLog: xSettingApplies(xTime === true, ctx.params.xLog === true),
            yLog: ctx.params.yLog === true,
            equalAspect: xSettingApplies(xTime === true, String(ctx.params.aspect) === 'equal'),
          }
        : { note: nothingDrawn('x or y') },
  }
}

// ---------------------------------------------------------------------------
// Rank Plot
// ---------------------------------------------------------------------------

export interface RankPlan {
  selected: Noted<{ column: string; ids: string[] }>
  /** The ranked measure, or why there is nothing to draw. */
  drawn: Noted<{ value: string }>
  /** Column naming a point, where one is picked. */
  labelColumn: string | undefined
  /** Column whose truthy rows are ringed and kept out of the share. */
  flagColumn: string | undefined
  descending: boolean
  valueLog: boolean
  rankLog: boolean
  /** Whether the second panel is drawn at all. */
  showShare: boolean
  labelTop: number
}

/**
 * What both documents need to draw a ranking.
 *
 * Here rather than in either emitter for `scatterPlan`'s reason: an emitter that spelled the
 * defaults out would be a second copy of them, and the one that matters most is `valueLog` —
 * on by default here where every other log control in the app is off, so an emitter reading
 * `params.valueLog === true` would quietly export a linear plot of a card that is logarithmic.
 */
export function rankPlan(ctx: ChartContext): RankPlan {
  const value = ctx.column('value')
  const ids = selectionIds(ctx)
  const idColumn = ctx.column('idColumn')
  return {
    selected:
      ids.length > 0 && idColumn
        ? { column: idColumn, ids }
        : { note: nothingSelected('out.rank') },
    drawn: value ? { value } : { note: nothingDrawn('a value column') },
    labelColumn: ctx.column('labelColumn'),
    flagColumn: ctx.column('flagColumn'),
    descending: ctx.params.descending !== false,
    valueLog: ctx.params.valueLog !== false,
    rankLog: ctx.params.rankLog !== false,
    showShare: ctx.params.showShare !== false,
    labelTop: Math.max(0, Math.floor(Number(ctx.params.labelTop))),
  }
}

// ---------------------------------------------------------------------------
// Flow Chart
// ---------------------------------------------------------------------------

export interface FlowChartPlan {
  /** Node column the layering is read from; absent means longest path. */
  layerColumn: string | undefined
  /** Node column naming each box; absent means the node's own id. */
  labelColumn: string | undefined
  /**
   * Edge column printed on the arrows, already resolved — `weight` where the picker is empty.
   *
   * Resolved here rather than left as `undefined` for the same reason `edgeLabels` is a boolean
   * rather than the `auto` enum: unresolved, each emitter writes the same two-branch ternary and
   * "empty means the weight" is a decision made in three places.
   */
  edgeLabelColumn: string
  /** Which way the layers run. Each emitter maps this to its own library's spelling. */
  direction: 'lr' | 'tb'
  /** Whether the arrows carry a number, with the `auto` setting already resolved. */
  edgeLabels: boolean
  /** Arrow thickness follows the weight. */
  weighted: boolean
  selected: Noted<{ ids: string[] }>
  /**
   * What the document's figure will not reproduce, one sentence each.
   *
   * Both libraries lay a layered graph out and neither draws what the card draws, so the notes
   * are the honest half of this emitter rather than a disclaimer. Computed here because the two
   * documents diverge on *which* of them apply — igraph does crossing minimisation and dummy-node
   * routing where networkx does neither — so each emitter appends its own and both start from
   * these.
   */
  divergences: string[]
}

/**
 * What both documents need to draw the diagram, and what each of them cannot.
 *
 * Here rather than in either emitter for `scatterPlan`'s reason: the resolved layer column and
 * the resolved `auto` label setting are decisions, and two copies of a decision drift. The
 * `auto` one especially — it depends on the node count, so an emitter that guessed would print
 * numbers on a figure whose card has none.
 */
export function flowChartPlan(ctx: ChartContext): FlowChartPlan {
  const ids = selectionIds(ctx)
  const fold = Number(ctx.params.foldPerLayer)
  const divergences: string[] = []
  if (Number.isFinite(fold) && fold > 0) {
    // The fold is presentational, so the *value* passed on is the same either way — but the
    // card's picture has folded boxes in it and this one will not. Said rather than
    // reimplemented: `foldFlowGraph`'s ranking and edge merging is a page of code to reproduce
    // for a figure whose author can filter upstream instead.
    divergences.push(
      `The card merges each layer past ${fold} boxes into one "+N others" box (\`Fold past\`). ` +
        `This figure shows every box. Filter upstream to match the card.`,
    )
  }
  return {
    layerColumn: ctx.column('layerColumn'),
    labelColumn: ctx.column('labelColumn'),
    edgeLabelColumn: ctx.column('edgeLabelColumn') || 'weight',
    direction: String(ctx.params.direction) === 'tb' ? 'tb' : 'lr',
    /*
     * `showsEdgeLabels`, actually called — the rule exists in one place precisely so the card
     * and the notebook cannot answer it differently, and a comparison here against
     * `EDGE_LABEL_AUTO_MAX` is that rule written a second time.
     *
     * A count of 0 because an emitter sees a schema and never a value, so it cannot count boxes.
     * `auto` therefore resolves the way it does on a small graph, which is the card's own answer
     * for the graphs this node is for.
     */
    edgeLabels: showsEdgeLabels(String(ctx.params.edgeLabels) as 'auto' | 'on' | 'off', 0),
    weighted: ctx.params.weightedArrows !== false,
    selected: ids.length > 0 ? { ids } : { note: nothingSelected('out.flowChart') },
    divergences,
  }
}

// ---------------------------------------------------------------------------
// 3D Viewer, Neuroglancer, Dendrogram
// ---------------------------------------------------------------------------

export type Viewer3dPlan = Refusable<{
  /**
   * The wired Skeletons, Meshes and Points sockets, each with its upstream variable. The port is
   * kept because R draws each kind with a different call: `plot3d` takes one neuronlist and reads
   * a second argument as its `subset`, and a points table is not a neuronlist at all.
   */
  geometry: Array<{ port: 'skeletons' | 'meshes' | 'points'; variable: string }>
  /** The Volumes socket, which carries a list of shells where the other three carry one object. */
  volumes?: string
  selected: Noted<{ ids: string[] }>
}>

/**
 * Four optional geometry sockets rather than one input, and the node is *not* a tap: its only
 * output is the neurons picked in the viewer. Assuming the pass-through shape every other viewer
 * has is what once made it emit "nothing is wired" for a node plainly wired up.
 */
export function viewer3dPlan(ctx: Pick<NeutralContext, 'params' | 'input'>): Viewer3dPlan {
  const geometry = (['skeletons', 'meshes', 'points'] as const).flatMap((port) => {
    const variable = ctx.input(port)
    return variable ? [{ port, variable }] : []
  })
  const volumes = ctx.input('volumes')
  if (geometry.length === 0 && !volumes) {
    return { refusal: 'No geometry is wired to this 3D Viewer.' }
  }
  return { geometry, volumes, selected: pickedIds(ctx, 'out.viewer3d') }
}

/**
 * How a Neuroglancer node's segments are coloured, as both documents write it.
 *
 * `none` leaves neuroglancer's own hash colours, which is what the card's default mode sends: no
 * colour data at all. `constant` is one `segmentDefaultColor`. `flat` is a data-driven mode with
 * no column to read: the card then colours each input neuron the flat colour, one map entry each,
 * and leaves a neuron added in the viewer on neuroglancer's colour, which a default would not. The two data-driven modes carry
 * what the canvas would otherwise read from the palette module, so a document cannot pick a
 * different palette from the card's: `categorical` the palette's own hexes and the overrides that
 * are colours, `literal` the colour a cell that is not one is drawn in.
 */
export type NeuroglancerColors =
  | { kind: 'none' }
  | { kind: 'constant'; color: string }
  | { kind: 'flat'; color: string }
  | { kind: 'literal'; column: string; fallback: string }
  | {
      kind: 'categorical'
      column: string
      palette: string[]
      overrides: Record<string, string>
    }

/** Above the edit lists, in both documents. */
export const EDITS_NOTE =
  "Neurons added, removed or hidden by double-clicking in the card's neuroglancer. Coda " +
  'applies these on top of the Neurons input; empty one to leave it out.'

export interface NeuroglancerPlan {
  /** Neurons double-clicked into the scene, sorted as the param stores them. */
  added: string[]
  /** Neurons double-clicked out of it. */
  removed: string[]
  /** Neurons listed but hidden. Empty unless `keepHidden`, where hiding is not removing. */
  hidden: string[]
  keepHidden: boolean
  layout: string
  layers: string
  showSlices: boolean
  /** The node's `Warn above`. */
  limit: number
  colors: NeuroglancerColors
  /** What the document cannot carry over, one sentence each. */
  notes: string[]
}

/**
 * A Neuroglancer node, as both documents write it: the scene the dataset publishes, fetched live,
 * pointed at the input's neurons plus the edits made in the card's own neuroglancer, which arrive as
 * literal lists because they were gestures rather than data.
 *
 * The rules are the node's own readers (`decodeSelectionEdits`, `keepsHidden`, `readColorSpec`)
 * and the palette module's, so the card and the documents cannot disagree about what the params
 * mean. What a document does with them — which scene, which viewer — is the language's half.
 */
export function neuroglancerPlan(
  ctx: Pick<NeutralContext, 'params' | 'input' | 'column'>,
): NeuroglancerPlan {
  const edits = decodeSelectionEdits(ctx.params.selectionEdits)
  const keepHidden = keepsHidden(ctx.params)
  const sorted = (ids: ReadonlySet<string>) => [...ids].sort(compareIds)
  const notes: string[] = []
  if (ctx.input('layers')) {
    notes.push(
      'The layers wired to Extra layers are not in this scene, since a Neuroglancer Source ' +
        'exports no layer. Add them to the scene by hand if you need them.',
    )
  }
  return {
    added: sorted(edits.added),
    removed: sorted(edits.removed),
    hidden: keepHidden ? sorted(edits.hidden) : [],
    keepHidden,
    layout: String(ctx.params.layout),
    layers: String(ctx.params.layers),
    showSlices: ctx.params.showSlices === true,
    limit: Number(ctx.params.limit),
    colors: neuroglancerColors(ctx, notes),
    notes,
  }
}

function neuroglancerColors(
  ctx: Pick<NeutralContext, 'params' | 'input' | 'column'>,
  notes: string[],
): NeuroglancerColors {
  const spec = readColorSpec('segment', ctx.params, ctx.column)
  if (spec.mode === 'default') return { kind: 'none' }
  const color = constantColor(spec, 'dark')
  if (spec.mode === 'constant') return { kind: 'constant', color }
  // No rows: nothing is coloured, and a neuron added in the viewer keeps neuroglancer's colour.
  if (!ctx.input('neurons')) return { kind: 'none' }
  // `resolveColor`'s own fallback with no column: every input neuron flat, one entry each.
  if (!spec.column) return { kind: 'flat', color }
  switch (spec.mode) {
    case 'literal':
      return { kind: 'literal', column: spec.column, fallback: MUTED }
    case 'categorical':
      return {
        kind: 'categorical',
        column: spec.column,
        palette: paletteColors(spec.palette, 'dark'),
        overrides: Object.fromEntries(
          Object.entries(spec.overrides ?? {}).flatMap(([label, value]) => {
            const color = literalColor(value)
            return color ? [[label, color]] : []
          }),
        ),
      }
    default:
      notes.push(
        `On the canvas the neurons are coloured by value of \`${spec.column}\`. That ramp is ` +
          "not translated, so this scene keeps neuroglancer's own colours.",
      )
      return { kind: 'none' }
  }
}

/**
 * The selected leaves, as *positions* rather than names: a label column can call two leaves the
 * same thing, so the canvas holds the observation index. `decodeIndices` is the node's own reader,
 * so the canvas and both documents cannot disagree about what the param holds.
 */
export function dendrogramSelection(params: ParamValues): Noted<{ positions: number[] }> {
  const positions = decodeIndices(params.selection)
  return positions.length > 0 ? { positions } : { note: nothingSelected('out.dendrogram') }
}
