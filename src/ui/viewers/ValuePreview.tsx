import { useContext, useMemo } from 'react'
import type { ComponentType, ReactNode } from 'react'

import type { GraphNode } from '../../core/graph'
import { caveScopeOf } from '../../nodes/lib/caveParams'
import type { InferContext, ParamValue, ParamValues } from '../../core/node'
import { enumValue } from '../../core/node'
import { filledParams, getNodeDef } from '../../core/registry'
import { ID_COLUMN_NAME } from '../../core/ids'
import { datasetRef, findColumn, schemaOf } from '../../core/types'
import { idColumn } from '../../nodes/lib/tableOps'
import type { Value } from '../../core/values'
import type { PartnerGrouping } from '../../nodes/lib/profileStats'
import {
  asString,
  describeValue,
  isCellModelValue,
  isDatasetValue,
  isLayoutValue,
  isLinkageValue,
  isMatrixValue,
  isMeshesValue,
  isNetworkValue,
  isPointsValue,
  isSkeletonsValue,
  isTableValue,
} from '../../core/values'
import {
  readColorSpec,
  readHiddenKeys,
  readShapeSpec,
  readSizeSpec,
} from '../../nodes/lib/encodingParams'
import { BarChartViewer } from './BarChartViewer'
import { DistributionViewer } from './DistributionViewer'
import type { DistributionStyle } from './DistributionViewer'
import { HistogramViewer } from './HistogramViewer'
import { PieViewer } from './PieViewer'
import { HeatmapViewer } from './HeatmapViewer'
import {
  heatmapLogColor,
  heatmapPaletteOf,
  readColorLimits,
} from '../../nodes/lib/heatmapParams'
import { LazyNetworkViewer, LazyViewer3D } from './LazyViewers'
import type { BackgroundChoice } from './viewer3dScene'
import { NeuroglancerViewer } from './NeuroglancerViewer'
import type { FrameTarget } from '../../nodes/output/neuroglancer'
import {
  CONTROL_FRAME_NM,
  controlFocusNm,
  frameTarget,
  keepsHidden,
} from '../../nodes/output/neuroglancer'
import { parseSceneUrl, sceneVoxelNm, selfHostedViewer } from '../../data/neuroglancer/scene'
import { widthModeOf } from '../../nodes/output/viewer3d'
import { DatasetSummaryViewer } from './DatasetSummaryViewer'
import { NetworkMetricsViewer } from './NetworkMetricsViewer'
import { readColorAs } from '../../nodes/lib/networkMetrics'
import { roisPrimaryOnly } from '../../nodes/lib/roiViewParams'
import { readWeightProperty } from '../../nodes/lib/datasetParam'
import { RoisViewer } from './RoisViewer'
import type { RoiColorMode, RoiLabelMode } from './RoisViewer'
import type { RoiView } from './roiProjection'
import { ProfileViewer } from './ProfileViewer'
import { TopologyViewer } from './TopologyViewer'
import type { ArborSettings } from './NeuronDendrogramViewer'
import { NeuronDendrogramViewer } from './NeuronDendrogramViewer'
import { SplitEditor } from './SplitEditor'
import { CORRECTIONS_PARAM } from '../../nodes/lib/splitCorrections'
import { LineGalleryViewer } from '../vfb/LineGalleryViewer'
import { VfbInfoViewer } from '../vfb/VfbInfoViewer'
import type { GalleryView } from '../../packs/vfb/ops'
import { NeuronBridgeViewer } from './NeuronBridgeViewer'
import { ExportNodeContext } from './exportRegistry'
import { scopedKey, WorkflowScope } from './workflowScope'
import { ScatterViewer } from './ScatterViewer'
import { DendrogramViewer } from './DendrogramViewer'
import { RankViewer } from './RankViewer'
import { LineChartViewer } from './LineChartViewer'
import type { LineOrder } from './lineSeries'
import { yColumnsOf } from '../../nodes/lib/lineChart'
import type { PaletteName } from '../../nodes/lib/encodingParams'
import { SankeyViewer } from './SankeyViewer'
import type { SankeyDirection } from './sankeyLayout'
import { FlowChartViewer } from './FlowChartViewer'
import type { FlowDirection, FlowRouting } from './flowChartLayout'
import type { WhiskerRule } from './boxStats'
import type { Normalize } from './histogramBins'
import type { LayoutName } from './networkLayout'
import type { FilterClause } from '../../nodes/lib/tableFilter'
import { decodeClauses, encodeClauses } from '../../nodes/lib/tableFilter'
import { describeTable } from '../../nodes/lib/describeOps'
import { TableSummary } from './TableSummary'
import { TableViewer } from './TableViewer'
import { LaminarProfileViewer } from '../cortex/LaminarProfileViewer'
import { ModelView } from '../biophys/ModelView'
import { FitView } from '../biophys/FitView'
import { ClampPreview } from '../biophys/ClampPreview'
import { SimulateView } from '../biophys/SimulateView'
import { PointsEditor } from './PointsEditor'
import { MANUAL_PARAM } from '../../nodes/lib/skeletonPoints'
import { frameOf } from '../../packs/cortex/frames'
import { ViewerEmpty } from './ViewerEmpty'

export interface ValuePreviewProps {
  node: GraphNode
  value: Value | undefined
  /** Resolves the node's column params against the live schema. */
  ctx: InferContext
  compact?: boolean
  /** Filename stem for downloads. Omitted in tiny previews that don't offer export. */
  baseName?: string
  /** Provided when the viewer can be enlarged — i.e. not already in the overlay. */
  onExpand?: () => void
  onError?: (message: string) => void
  /**
   * Writes a param back onto the node. Present only where a viewer has something to say —
   * this is the one path by which a viewer feeds the graph.
   *
   * General rather than selection-specific because a viewer's writes are not all selections:
   * Profile's pager writes `page`, which is presentational, alongside the pin, which is not.
   * `onSelectionChange` below is the narrow convenience on top of it, kept because three
   * viewers only ever write a selection and reading `onSelectionChange` at those call sites
   * says more than `onParamChange('selection', …)` does.
   */
  onParamChange?: (paramId: string, value: ParamValue) => void
  /** Several params in one commit, for one edit that spans them: one undo step (`setParams`). */
  onParamsChange?: (values: Readonly<Record<string, ParamValue>>) => void
  onSelectionChange?: (ids: string[]) => void
  /** Realised values on the node's input ports, for viewers that draw several at once. */
  inputValues?: Record<string, Value | undefined>
  /**
   * Draw a tabular value as a text readout rather than as a table.
   *
   * For a surface with no room for one — the inspector, at 320 × 300. A 60-column annotation
   * table there is a horizontally scrolling grid showing about three columns at a time, where
   * `TableSummary` turns the same information ninety degrees and fits it. Reading the table
   * itself is the Table node's job, and the overlay's.
   *
   * The fallback table branch honours it, and so does an entry declaring `inSummary`; any other
   * viewer — a scatter, a heatmap, a profile — keeps its drawing, sized to its box already.
   */
  summary?: boolean
}

/**
 * One empty list, shared.
 *
 * A fresh `[]` per render is a fresh identity, and these reach viewer dep arrays — see the
 * `superRois` note below for the one that costs a relaxation solve per pointer move.
 */
const NO_IDS: string[] = []

/**
 * Picks a viewer for a node's output.
 *
 * Driven by the node's *type* first (an `out.heatmap` renders a heatmap, using its own
 * scale params) and falls back to the value's kind, so selecting any node in the graph
 * shows something useful in the inspector — not just the dedicated output nodes.
 *
 * Also names the node every viewer below is drawing, so `ViewerActions` can publish its picture.
 * A wrapper rather than a provider at each `return`: this component dispatches through fourteen
 * of them, and one missed would leave exactly one viewer whose chart the Download node cannot
 * reach — with nothing failing anywhere to say which.
 */
export function ValuePreview(props: ValuePreviewProps) {
  return (
    <ExportNodeContext.Provider value={props.node.id}>
      <ValuePreviewInner {...props} />
    </ExportNodeContext.Provider>
  )
}

function ValuePreviewInner({
  node,
  value,
  ctx,
  compact = false,
  baseName,
  onExpand,
  onError,
  onParamChange,
  onParamsChange,
  onSelectionChange,
  inputValues,
  summary,
}: ValuePreviewProps) {
  // Forwarded to every viewer; kept in one place so a new viewer can't forget export.
  const shared: SharedViewerProps = {
    compact,
    ...(baseName ? { baseName } : {}),
    ...(onExpand ? { onExpand } : {}),
    ...(onError ? { onError } : {}),
  }

  /*
   * The params every entry reads, each declared default filled (`withDefaults`), so an entry
   * reads `params.x` rather than writing the default out a second time beside it — the copy
   * invariant 4 names, which drifts the day a declaration changes. An enum is read off its
   * declared options (`enumValue`), for the same reason.
   */
  const def = getNodeDef(node.type)
  const params = filledParams(node)
  const choice = <T extends string>(id: string): T =>
    def ? enumValue<T>(def, params, id) : (String(params[id]) as T)

  /*
   * Up here rather than in the table fallback below, because this component returns early a
   * dozen times and a hook after a conditional return is not a hook. Keyed on the stored
   * `string[]`, which changes only when somebody edits a filter — decoding inline would mint a
   * fresh array every store tick, and `TableViewer` resets its draft whenever this changes
   * identity, so it would discard what was being typed and re-filter and re-page on each one.
   */
  const filterClauses = useMemo(() => decodeClauses(params.filters), [params.filters])

  /*
   * Up here for the same reason, and keyed the same way — on the stored `string[]`, which
   * changes only when a viewer writes a selection. `idList` copies, six viewers key memos and
   * effects on the result, and a heatmap rectangle over a wide matrix is thousands of entries:
   * minted fresh per render it would defeat every one of those memos on every store tick.
   */
  const selection = useMemo(() => idList(params.selection), [params.selection])

  /*
   * The node's key within its workflow, for what a viewer holds beyond a render — a kept renderer,
   * a remembered camera. Resolved here, where every surface's viewer is dispatched with the node in
   * hand, rather than in each viewer that keeps something. See `WorkflowScope`.
   */
  const workflowId = useContext(WorkflowScope)
  const viewerKey = scopedKey(workflowId, node.id)

  /*
   * A summary means "no second renderer", not just "no grid": an entry declaring `inSummary` is
   * replaced here, by a line naming what is drawn on its card or by the value's ordinary preview.
   * Why each, and what was measured, is on the field.
   */
  const viewer = VIEWERS[node.type]
  const standIn = summary ? viewer?.inSummary : undefined
  if (standIn && standIn !== 'preview') {
    return <DrawnElsewhere noun={standIn.drawnElsewhere} {...(onExpand ? { onExpand } : {})} />
  }

  // An entry drawing from its inputs goes ahead of the guard; one that declines falls through.
  if (viewer && standIn !== 'preview' && (value || viewer.withoutValue)) {
    const drawn = viewer.render({
      node,
      value,
      ctx,
      params,
      choice,
      shared,
      inputValues,
      onParamChange,
      onParamsChange,
      onSelectionChange,
      selection,
      viewerKey,
      workflowId,
    })
    if (drawn !== undefined) return drawn
  }

  if (!value) {
    return <ViewerEmpty>No result yet — run the graph to see output.</ViewerEmpty>
  }

  if (isMatrixValue(value)) {
    return <HeatmapViewer matrix={value} {...shared} />
  }

  if (isTableValue(value)) {
    // out.table declares its page size; other nodes fall back to a sensible default.
    const pageSize = Number(params.pageSize)
    /*
     * The filter controls are `out.table`'s alone, because it is the only node with a port to
     * put the result on. This same component draws the preview for *every* table in the app —
     * a Filter node's own output, a Group By's, an upload's — and handing those a control that
     * writes `filters` would be a control writing a param the node does not declare.
     *
     * Both halves travel together for the same reason: `TableViewer` reads the pair as one
     * decision, so there is no state in which the row can be edited and not stored.
     */
    const filtering =
      node.type === 'out.table'
        ? {
            filters: filterClauses,
            onFiltersChange: (next: FilterClause[]) =>
              onParamChange?.('filters', encodeClauses(next)),
            showFilters: params.showFilters === true,
            onShowFiltersChange: (show: boolean) => onParamChange?.('showFilters', show),
          }
        : {}
    if (summary) return <TableSummary table={value} />
    /*
     * Describe Table draws its *second* port, not the value on its first.
     *
     * Its pass-through is the input unchanged, so drawing `value` would make it a second Table
     * node with a different name. The summary is what the node is for — and it is rebuilt here
     * rather than plumbed through because `ValuePreview` is handed one output value, the
     * primary port's, which for a tap is deliberately the one that carries the input on.
     *
     * That is not a second pass over the data: `describeTable` is memoised on the table object,
     * and this is the very object `evaluate` was given. It also hands back the same result on
     * every render, which is what keeps the viewer's page from resetting under it.
     */
    const drawn = node.type === 'out.describe' ? describeTable(value) : value
    return (
      <TableViewer
        table={drawn}
        pageSize={Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 100}
        {...filtering}
        {...shared}
      />
    )
  }

  if (value.kind === 'dataset') {
    return (
      <ViewerEmpty>
        <strong>{value.label}</strong>
        <br />
        {value.sourceId} · {value.datasetId}
      </ViewerEmpty>
    )
  }

  if (
    isNetworkValue(value) ||
    isSkeletonsValue(value) ||
    isMeshesValue(value) ||
    isPointsValue(value)
  ) {
    // Rendered by the dedicated viewers below; this is the fallback when one is wired
    // somewhere that has no viewer node attached.
    return <ViewerEmpty>{describeValue(value)}</ViewerEmpty>
  }

  /*
   * Scalars print themselves. A layout, a linkage, a transform, a layer set and a table file have
   * nothing to draw on their own — an arrangement for someone else's nodes, a tree wired to no
   * Dendrogram, a mapping with nothing passing through it, a layer with no scene to sit in, rows
   * nobody has read yet — so all five fall back to the summary the footer shows.
   */
  const summarised =
    value.kind === 'layout' ||
    value.kind === 'linkage' ||
    value.kind === 'cellModel' ||
    value.kind === 'transform' ||
    value.kind === 'layers' ||
    value.kind === 'tableFile'
  return <ViewerEmpty>{summarised ? describeValue(value) : String(value.value)}</ViewerEmpty>
}

/** What every viewer takes, so a new one cannot ship without export or expand. */
interface SharedViewerProps {
  compact: boolean
  baseName?: string
  onExpand?: () => void
  onError?: (message: string) => void
}

/** What a `VIEWERS` entry is handed: `ValuePreview`'s own props, and the readers every entry shares. */
type ViewerProps = Pick<
  ValuePreviewProps,
  | 'node'
  | 'value'
  | 'ctx'
  | 'inputValues'
  | 'onParamChange'
  | 'onParamsChange'
  | 'onSelectionChange'
> & {
  params: ParamValues
  choice: <T extends string>(id: string) => T
  shared: SharedViewerProps
  selection: string[]
  /** The node's key within its workflow — a WebGL viewer's `viewerId`. See `scopedKey`. */
  viewerKey: string
  /** The workflow (document) the node is drawn in: the active document's id (`WorkflowScope`). */
  workflowId: string
}

interface ViewerEntry {
  /** Drawn before the "No result yet" guard, from the node's inputs — see `VIEWERS`. */
  withoutValue?: boolean
  /**
   * The card offers ⤢ and ⇥ before a run, because its full-size surface is where the run is set
   * up — Simulate's partner list, the Compartment Model's channels. An opt-in beside
   * `withoutValue` rather than implied by it: the other entries drawing without a value open on
   * "No result yet" full size, and had never offered to before.
   */
  opensBeforeRun?: true
  /**
   * Draws from its inputs too, so its card shows a preview before its own value — but after the
   * guard, unlike `withoutValue`. Profile and Neuroglancer.
   */
  readsInputs?: boolean
  /**
   * What the inspector's `summary` shows instead of this entry; absent, the entry as anywhere else.
   *
   * - **A noun** — a line saying the thing is drawn on its card, for a viewer that costs a graphics
   *   context. A second copy of a WebGL renderer is not free the way a second `<svg>` is: measured
   *   on a 21-neuron scene with the card, the inspector and the overlay up, 3 contexts, 170 kB
   *   uploaded into each, and one background change costing 154 draw calls across the three. The
   *   noun is what the line calls it, kept on the entry so the two cannot name different things.
   * - **`'preview'`** — the value's ordinary preview, for an entry that *stands in* for that preview
   *   on full-size surfaces: a transform whose full-size view is an editor of its output (Split
   *   Axon/Dendrite). Its card has no preview to keep, so the inspector keeps the generic one.
   */
  inSummary?: 'preview' | { drawnElsewhere: string }
  /**
   * Drawings under the full-size sidebar's tabs, keyed by `ParamGroup.id`: a picture of what that
   * tab's params describe, redrawn as they change — Simulate's waveform under Clamp. Handed the
   * node's params with defaults filled. `clampPreview.test.tsx` holds every key to a tab the node has.
   */
  tabFigures?: Readonly<Record<string, ComponentType<{ params: ParamValues }>>>
  /** The picture, or `undefined` to decline: dispatch carries on as though there were no entry. */
  render: (props: ViewerProps) => ReactNode
}

/**
 * The node types with a viewer of their own, and how each is drawn — `NODE_BODIES`' shape, for
 * `ValuePreview`: one entry per type rather than a chain of `node.type ===` branches.
 *
 * **`withoutValue` and `inSummary` are the structural facts an entry carries** — the second is
 * what the inspector draws instead, and is documented on the field. Five viewers draw before the
 * "No result yet" guard because their picture is on their *inputs*: two have no outputs, and so
 * never a value (Dataset Summary, ROI Viewer), and two have an output that arrives a scheduler
 * step after the thing they draw (3D View, Graph Metrics), and Simulate's partner list is chosen
 * before the run that makes its value. Every other entry is handed a value.
 *
 * **An entry declines by returning `undefined`** — its input or its value is not the kind it
 * draws — and dispatch carries on to the guard and the value-kind fallbacks. Entries are called,
 * not mounted, so none adds a component to the tree.
 *
 * `CodaNodeView` asks the table which cards have a preview before their own value
 * (`drawsFromInputs`): the `withoutValue` entries, and the ones marked `readsInputs`.
 */
const VIEWERS: Record<string, ViewerEntry> = {
  /*
   * Drawn without a value, and that is the whole reason this node renders at all.
   *
   * Every other viewer here has an output port, so after a run it has a value and the guard is
   * a "nothing yet" state it passes through once. This one has **no outputs**, so its value is
   * undefined forever — after the guard its entry is unreachable and the card shows "No result
   * yet" permanently, which is exactly what it did until a real browser was pointed at it. The
   * jsdom test renders the viewer directly and cannot see this; `valuePreview` covers it now.
   */
  'out.datasetSummary': {
    withoutValue: true,
    render: ({ ctx, params, choice, shared, inputValues, onParamChange }) => {
      // Drawn entirely from its *input*, like Profile and the neuroglancer frame — but unlike
      // them it has nothing of its own it could ever be keyed on.
      const dataset = inputValues?.dataset
      return (
        <DatasetSummaryViewer
          sourceId={isDatasetValue(dataset) ? dataset.sourceId : undefined}
          datasetId={isDatasetValue(dataset) ? dataset.datasetId : undefined}
          status={String(params.status)}
          attributes={ctx.columns('attributes')}
          // Absence spelled the way `absentMeans` spells it, never as the default: a stored node
          // with no key predates the control and meant the whole list. `deserializeGraph` writes
          // it in, so this is the belt to that document's braces.
          chartsMode={params.chartsMode === 'add' ? 'add' : 'replace'}
          topTypes={Number(params.topTypes)}
          measure={choice<'pre' | 'post'>('completenessMeasure')}
          onMeasure={(measure) => onParamChange?.('completenessMeasure', measure)}
          sort={choice<'label' | 'value'>('completenessSort')}
          onSort={(sort) => onParamChange?.('completenessSort', sort)}
          onReload={() => onParamChange?.('refresh', Number(params.refresh) + 1)}
          {...shared}
        />
      )
    },
  },
  // No outputs, so no value ever: `out.datasetSummary`'s case exactly.
  'out.rois': {
    withoutValue: true,
    render: ({ params, choice, shared, inputValues, onParamChange }) => {
      const dataset = inputValues?.dataset
      return (
        <RoisViewer
          sourceId={isDatasetValue(dataset) ? dataset.sourceId : undefined}
          datasetId={isDatasetValue(dataset) ? dataset.datasetId : undefined}
          view={choice<RoiView>('view')}
          explode={Number(params.explode)}
          colorBy={choice<RoiColorMode>('colorBy')}
          labels={choice<RoiLabelMode>('labels')}
          hemisphere={choice<'both' | 'left' | 'right'>('hemisphere')}
          primaryOnly={roisPrimaryOnly(params)}
          // A shared constant, not a fresh `[]`: this prop reaches `shown`'s dep array, and a new
          // identity per render voids the projection *and* `relaxShifts` — 220 passes over n²/2
          // pairs — on every pointer move of a pan. `withDefaults` fills an absent key with its own
          // shared empty list, so this now guards only a value that is not a list at all.
          superRois={Array.isArray(params.superRois) ? (params.superRois as string[]) : NO_IDS}
          opacity={Number(params.opacity)}
          refresh={Number(params.refresh)}
          {...(onParamChange ? { onParamChange } : {})}
          {...shared}
        />
      )
    },
  },
  /*
   * Drawn without a value, like `out.rois`, and for a sharper reason.
   *
   * This node's own output is the *selection* — empty until it runs — while the scene is on its
   * inputs. After the guard, a 3D View could only draw after its own evaluation, which is one
   * whole scheduler step after the geometry it draws arrived. That is invisible on a finished
   * run and fatal to a streamed one: `ctx.publish` grows the value on the upstream port while
   * the fetch node is still running, and this card is the thing that has to notice.
   *
   * Gated on an input actually being present rather than rendering unconditionally, so a graph
   * that has never run still says "No result yet" instead of standing up a WebGL context to
   * draw nothing.
   */
  'out.viewer3d': {
    inSummary: { drawnElsewhere: 'This 3D scene' },
    withoutValue: true,
    render: ({
      ctx,
      params,
      choice,
      shared,
      inputValues,
      onParamChange,
      onSelectionChange,
      selection,
      viewerKey,
    }) => {
      const skeletons = inputValues?.skeletons
      const meshes = inputValues?.meshes
      const points = inputValues?.points
      const volumes = inputValues?.volumes
      if (!(skeletons || meshes || points || volumes)) return undefined
      return (
        <LazyViewer3D
          skeletons={isSkeletonsValue(skeletons) ? skeletons : undefined}
          meshes={isMeshesValue(meshes) ? meshes : undefined}
          points={isPointsValue(points) ? points : undefined}
          volumes={isMeshesValue(volumes) ? volumes : undefined}
          skeletonColor={readColorSpec('skeleton', params, ctx.column)}
          meshColor={readColorSpec('mesh', params, ctx.column)}
          pointColor={readColorSpec('point', params, ctx.column)}
          volumeColor={readColorSpec('volume', params, ctx.column)}
          skeletonWidth={Number(params.skeletonWidth)}
          skeletonWidthMode={widthModeOf(params)}
          skeletonRadiusWidth={Number(params.skeletonRadiusWidth)}
          skeletonWorldWidth={Number(params.skeletonWorldWidth)}
          lightIntensity={Number(params.lightIntensity)}
          // Defaults to false, so a graph saved before this param existed opens with the
          // scene unpickable — which is the new default rather than a migration.
          selectByClick={params.selectByClick === true}
          // `Number` rather than a cast, and it covers the alpha graphs that stored this as a
          // boolean before it became a strength: `true` is 1 and `false` is 0, which is exactly
          // what those two meant.
          ambientOcclusion={Number(params.ambientOcclusion)}
          meshOpacity={Number(params.meshOpacity)}
          pointSize={Number(params.pointSize)}
          volumeOpacity={Number(params.volumeOpacity)}
          // The node id, so the card and the overlay share one camera instead of resetting each
          // other — the same prop the network viewer takes for its layout and camera.
          viewerId={viewerKey}
          background={choice<BackgroundChoice>('background')}
          refit={params.refit === true}
          // Through the reader beside `readColorSpec`, because `colorParams({ legend })` is what
          // names these params — spelling `skeletonHidden` here is a fifth place that has to agree
          // with the factory that generates it and the viewer that writes it back.
          hidden={{
            skeleton: readHiddenKeys('skeleton', params),
            mesh: readHiddenKeys('mesh', params),
            point: readHiddenKeys('point', params),
            volume: readHiddenKeys('volume', params),
          }}
          shown={{
            skeletons: params.showSkeletons !== false,
            meshes: params.showMeshes !== false,
            points: params.showPoints !== false,
            volumes: params.showVolumes !== false,
          }}
          selection={selection}
          onSelectionChange={onSelectionChange}
          {...(onParamChange ? { onParamChange } : {})}
          {...shared}
        />
      )
    },
  },
  /*
   * Drawn without a value, on `out.viewer3d`'s terms: the card is drawn from the *input*
   * network, so it has something to show the moment the node upstream has run rather than one
   * scheduler step later. Reading the input is also what makes the card free — `networkMetrics`
   * is memoised on the network object, and the input is the object `evaluate` was handed, so
   * the card and the run share one triangle count. Drawing the node's own `out` network would
   * be a different object and therefore a second one.
   *
   * Gated on the input actually being a network, so a graph that has never run says "No result
   * yet" instead of rendering an empty tile grid.
   */
  'net.metrics': {
    withoutValue: true,
    render: ({ ctx, params, shared, inputValues, onParamChange }) => {
      if (!isNetworkValue(inputValues?.in)) return undefined
      return (
        <NetworkMetricsViewer
          network={inputValues.in}
          plotX={ctx.column('plotX')}
          plotY={ctx.column('plotY')}
          plotColor={ctx.column('plotColor')}
          plotColorAs={readColorAs(params.plotColorAs)}
          plotSize={ctx.column('plotSize')}
          plotShape={ctx.column('plotShape')}
          histColumn={String(params.histColumn)}
          bins={Number(params.bins)}
          histVertical={params.histVertical === true}
          logScale={params.logScale === true}
          /*
           * The param ids stay in the dispatcher, where every other node's are — the card knows
           * it is changing an axis, not which key that is stored under.
           *
           * Spread rather than one `onParamChange?.(…)` arrow per control, because an arrow that swallows
           * the call is still a function: the card would see a writer on every surface and draw
           * live-looking controls that do nothing on the one surface that cannot store them.
           */
          {...(onParamChange
            ? {
                onPlotX: (next: string) => onParamChange('plotX', next),
                onPlotY: (next: string) => onParamChange('plotY', next),
                onPlotColor: (next: string) => onParamChange('plotColor', next),
                onPlotColorAs: (next: string) => onParamChange('plotColorAs', next),
                onPlotSize: (next: string) => onParamChange('plotSize', next),
                onPlotShape: (next: string) => onParamChange('plotShape', next),
                onHistColumn: (next: string) => onParamChange('histColumn', next),
                onBins: (next: number) => onParamChange('bins', next),
                onHistVertical: (next: boolean) => onParamChange('histVertical', next),
              }
            : {})}
          {...shared}
        />
      )
    },
  },
  'out.network': {
    inSummary: { drawnElsewhere: 'This network' },
    render: ({
      node,
      value,
      ctx,
      params,
      choice,
      shared,
      inputValues,
      onParamChange,
      onSelectionChange,
      selection,
    }) => {
      if (!isNetworkValue(value)) return undefined
      // The node filters its own output, so the caption compares what it drew against what
      // arrived to say how much was removed.
      const source = inputValues?.in
      // Positions from the Layout socket win over the Layout param — see the port's comment on
      // the node definition. Read off the input rather than the node's own output because a
      // layout is somebody else's result passing through, exactly like the 3D viewer's geometry.
      const given = inputValues?.layout
      return (
        <LazyNetworkViewer
          network={value}
          {...(isLayoutValue(given) ? { given: given.positions } : {})}
          {...(isNetworkValue(source)
            ? { sourceCounts: { nodes: source.nodes.length, links: source.edges.length } }
            : {})}
          layout={choice<LayoutName>('layout')}
          iterations={Number(params.iterations)}
          xColumn={ctx.column('xColumn')}
          yColumn={ctx.column('yColumn')}
          orientation={choice<'tb' | 'lr'>('layoutOrientation')}
          layerColumn={ctx.column('layerColumn')}
          groupColumn={ctx.column('groupColumn')}
          seed={choice<'spectral' | 'circle'>('seed')}
          barnesHut={choice<'on' | 'off' | 'auto'>('barnesHut')}
          weightInfluence={Number(params.weightInfluence)}
          // `separate` is the default and the reason the layout is here; anything else is the
          // explicit "all at once" comparison. See `prefusePositions`.
          partition={params.partition !== 'together'}
          springLength={Number(params.springLength)}
          // Keyed to the graph node, so a layout settled in the overlay is still there when it
          // is reopened — and is shared with the card and the inspector.
          viewerId={node.id}
          nodeColor={readColorSpec('node', params, ctx.column)}
          nodeSize={readSizeSpec('node', params, ctx.column, { min: 4, max: 18 })}
          nodeShape={readShapeSpec('node', params, ctx.column)}
          {...(onParamChange ? { onParamChange } : {})}
          nodeBorderWidth={Number(params.nodeBorderWidth)}
          edgeColor={readColorSpec('edge', params, ctx.column)}
          edgeSize={readSizeSpec('edge', params, ctx.column, { min: 0.5, max: 6 })}
          edgeOpacity={Number(params.edgeOpacity)}
          showLabels={params.showLabels !== false}
          labelColumn={ctx.column('labelColumn')}
          arrows={params.arrows !== false}
          edgeLabels={params.edgeLabels === true}
          edgeLabelColumn={ctx.column('edgeLabelColumn')}
          selection={selection}
          onSelectionChange={onSelectionChange}
          {...shared}
        />
      )
    },
  },
  /*
   * Not behind `LazyViewers`, which every other network drawing here is.
   *
   * That split is about weight: sigma and three each pull a WebGL renderer into the chunk, and
   * a card that is not on screen should not pay for one. This viewer is SVG and its whole
   * dependency is `flowChartLayout.ts` — a few hundred lines of arithmetic — so a lazy boundary
   * would buy a loading state and nothing else.
   */
  'out.flowChart': {
    render: ({ value, ctx, params, choice, shared, onSelectionChange, selection }) => {
      if (!isNetworkValue(value)) return undefined
      return (
        <FlowChartViewer
          network={value}
          direction={choice<FlowDirection>('direction')}
          routing={choice<FlowRouting>('routing')}
          labelColumn={ctx.column('labelColumn')}
          layerColumn={ctx.column('layerColumn')}
          edgeLabelColumn={ctx.column('edgeLabelColumn')}
          edgeLabels={choice<'auto' | 'on' | 'off'>('edgeLabels')}
          foldPerLayer={Number(params.foldPerLayer)}
          weightedArrows={params.weightedArrows !== false}
          nodeColor={readColorSpec('node', params, ctx.column)}
          selection={selection}
          onSelectionChange={onSelectionChange}
          {...shared}
        />
      )
    },
  },
  'out.profile': {
    readsInputs: true,
    render: ({ ctx, params, shared, inputValues, onParamChange, selection }) => {
      // Drawn from the *input*, like the 3D and neuroglancer viewers: the node's own output is
      // a pass-through, so keying the profile on it would show the same table twice over.
      const neurons = inputValues?.neurons
      const dataset = inputValues?.dataset
      return (
        <ProfileViewer
          neurons={isTableValue(neurons) ? neurons : undefined}
          sourceId={isDatasetValue(dataset) ? dataset.sourceId : undefined}
          datasetId={isDatasetValue(dataset) ? dataset.datasetId : undefined}
          // The chain, not just the id: this card names a partner's *type* in words, so without
          // it the tiles would disagree with the ports an inch away.
          annotations={isDatasetValue(dataset) ? dataset.annotations : undefined}
          edges={isDatasetValue(dataset) ? dataset.edges : undefined}
          // Resolved through `ctx.column` like every other picker, so the profile's subject and
          // the inspector's control cannot disagree about which column is set.
          groupBy={ctx.column('groupBy')}
          page={Number(params.page)}
          onPage={(next) => onParamChange?.('page', next)}
          pinned={selection}
          onPin={(ids) => onParamChange?.('selection', ids)}
          minWeight={Number(params.minWeight)}
          countBy={readWeightProperty(params.countBy)}
          topN={Number(params.topN)}
          chips={ctx.columns('chips')}
          {...shared}
        />
      )
    },
  },
  'out.neuronbridge': {
    readsInputs: true,
    render: ({ params, choice, shared, inputValues, onParamChange }) => {
      // Drawn from the *input*, like Profile: this node's `out` port is a pass-through.
      const neurons = inputValues?.neurons
      const dataset = isDatasetValue(inputValues?.dataset) ? inputValues.dataset : undefined
      return (
        <NeuronBridgeViewer
          neurons={isTableValue(neurons) ? neurons : undefined}
          sourceId={dataset?.sourceId}
          datasetId={dataset?.datasetId}
          page={Number(params.page)}
          onPage={(next) => onParamChange?.('page', next)}
          method={choice<'cds' | 'pppm'>('method')}
          onMethod={(next) => onParamChange?.('method', next)}
          collections={idList(params.collections)}
          onCollections={(next) => onParamChange?.('collections', next)}
          tiles={Number(params.tiles)}
          version={String(params.version)}
          pins={idList(params.pins)}
          onPins={(next) => onParamChange?.('pins', next)}
          // Each key is its param's id, so the setter is `onParamChange` itself.
          view={{
            compare: choice('compare'),
            lmView: choice('lmView'),
            emOpacity: Number(params.emOpacity),
            emTint: choice('emTint'),
            freeze: params.freeze === true,
          }}
          onView={(key, value) => onParamChange?.(key, value)}
          {...shared}
        />
      )
    },
  },
  'vfb:info': {
    readsInputs: true,
    render: ({ ctx, params, shared, inputValues, onParamChange }) => {
      // Drawn from the *input*, like the gallery: this node's `out` port is a pass-through.
      const terms = inputValues?.terms
      return (
        <VfbInfoViewer
          terms={isTableValue(terms) ? terms : undefined}
          column={ctx.column('termColumn')}
          page={Number(params.page)}
          onPage={(next) => onParamChange?.('page', next)}
          {...shared}
        />
      )
    },
  },
  'vfb:gallery': {
    readsInputs: true,
    render: ({ params, shared, inputValues, onParamChange }) => {
      // Drawn from the *input*, like NeuronBridge: this node's `out` port is a pass-through.
      const images = inputValues?.images
      return (
        <LineGalleryViewer
          // Keyed on the step size, so changing it starts the card over at one step.
          key={String(params.tiles)}
          images={isTableValue(images) ? images : undefined}
          tiles={Number(params.tiles)}
          pins={idList(params.pins)}
          onPins={(next) => onParamChange?.('pins', next)}
          mode={params.view as GalleryView}
          onMode={(next) => onParamChange?.('view', next)}
          withTemplate={Boolean(params.withTemplate)}
          onWithTemplate={(next) => onParamChange?.('withTemplate', next)}
          {...shared}
        />
      )
    },
  },
  'out.topology': {
    render: ({ params, choice, shared, inputValues, onParamChange, selection, viewerKey }) => {
      // Drawn from the *input*, like Profile and the 3D viewer: this node's own `out` port is a
      // pass-through, so keying the card on it would show the same table twice over.
      const neurons = inputValues?.neurons
      const dataset = inputValues?.dataset
      return (
        <TopologyViewer
          neurons={isTableValue(neurons) ? neurons : undefined}
          sourceId={isDatasetValue(dataset) ? dataset.sourceId : undefined}
          datasetId={isDatasetValue(dataset) ? dataset.datasetId : undefined}
          annotations={isDatasetValue(dataset) ? dataset.annotations : undefined}
          edges={isDatasetValue(dataset) ? dataset.edges : undefined}
          page={Number(params.page)}
          onPage={(next) => onParamChange?.('page', next)}
          pinned={selection}
          onPin={(ids) => onParamChange?.('selection', ids)}
          colorBy={choice('colorBy')}
          onColorBy={(next) => onParamChange?.('colorBy', next)}
          showMesh={params.showMesh !== false}
          showSkeleton={params.showSkeleton !== false}
          showSynapses={params.showSynapses !== false}
          onLayer={(id, on) => onParamChange?.(id, on)}
          partners={idList(params.partners)}
          onPartners={(next) => onParamChange?.('partners', next)}
          grouping={choice<PartnerGrouping>('grouping')}
          onGrouping={(next) => onParamChange?.('grouping', next)}
          direction={choice('direction')}
          onDirection={(next) => onParamChange?.('direction', next)}
          partnerQuery={String(params.partnerQuery)}
          onPartnerQuery={(next) => onParamChange?.('partnerQuery', next)}
          tab={choice('tab')}
          onTab={(next) => onParamChange?.('tab', next)}
          railOpen={params.railOpen !== false}
          onRailOpen={(open) => onParamChange?.('railOpen', open)}
          // The one control here that is data rather than presentation: it adds columns to the
          // Morphometrics port, so writing it marks the graph stale.
          split={params.split === true}
          onSplit={(on) => onParamChange?.('split', on)}
          flowThresh={Number(params.flowThresh)}
          splitVal={Number(params.splitVal)}
          onSplitParam={(id, next) => onParamChange?.(id, next)}
          heal={params.heal === true}
          onHeal={(on) => onParamChange?.('heal', on)}
          pointSize={Number(params.pointSize)}
          skeletonWidth={Number(params.skeletonWidth)}
          skeletonOpacity={Number(params.skeletonOpacity)}
          dimOpacity={Number(params.dimOpacity)}
          meshOpacity={Number(params.meshOpacity)}
          skeletonColor={String(params.skeletonColor)}
          onSkeletonColor={(hex) => onParamChange?.('skeletonColor', hex)}
          onVisual={(id, next) => onParamChange?.(id, next)}
          viewerId={viewerKey}
          {...shared}
        />
      )
    },
  },
  /*
   * Not a viewer — a transform — so its card has no preview and keeps its threshold rows; this is
   * what its *full-size* surfaces draw instead of the generic geometry preview: the split on a
   * dendrogram, with the corrections editor. A dashboard cell is one of those surfaces, so the
   * thresholds on the rail and the branches below them are tuned in one place. Draws the node's own
   * `Skeletons` output, labelled and corrected, so the picture is what flows downstream.
   */
  'neuron.splitCompartments': {
    inSummary: 'preview',
    render: ({ value, params, inputValues, onParamChange }) =>
      isSkeletonsValue(value) ? (
        <SplitEditor
          skeletons={value}
          synapses={isPointsValue(inputValues?.synapses) ? inputValues.synapses : undefined}
          corrections={params[CORRECTIONS_PARAM]}
          showSynapses={params.showSynapses === true}
          onParamChange={onParamChange}
        />
      ) : undefined,
  },
  /*
   * Split Axon/Dendrite's shape again: a transform whose full-size view, under `placed by hand`, is
   * where its points are placed. Drawn from the *input* skeletons, since the points go on them;
   * under the other placements it declines and the cloud's ordinary preview is drawn.
   */
  'neuron.skeletonPoints': {
    inSummary: 'preview',
    render: ({ params, inputValues, onParamChange, viewerKey }) =>
      params.placement === 'manual' && isSkeletonsValue(inputValues?.in) ? (
        <PointsEditor
          skeletons={inputValues.in}
          points={params[MANUAL_PARAM]}
          viewerKey={viewerKey}
          onParamChange={onParamChange}
        />
      ) : undefined,
  },
  'out.neuronDendrogram': {
    readsInputs: true,
    render: ({ node, ctx, params, choice, shared, inputValues, onParamChange, selection }) => {
      // Drawn from the *input*, like Profile and Topology: the node's `out` port is a pass-through.
      const neurons = inputValues?.neurons
      const dataset = isDatasetValue(inputValues?.dataset) ? inputValues.dataset : undefined
      const partnerTable = inputValues?.partners
      const settings: ArborSettings = {
        layout: choice('layout'),
        metric: choice('metric'),
        rm: Number(params.rm),
        ri: Number(params.ri),
        root: choice('root'),
        rootNode: Number(params.rootNode),
        order: choice('order'),
        minTwig: Number(params.minTwig),
        angleChange: Number(params.angleChange),
        angleDecrease: Number(params.angleDecrease),
        daylight: Number(params.daylight),
        colorBy: String(params.colorBy),
        branchColor: choice('branchColor'),
        branchPalette: String(params.branchPalette),
        widthBy: choice('widthBy'),
        lineWidth: Number(params.lineWidth),
        synapseSize: Number(params.synapseSize),
        unlitOpacity: Number(params.unlitOpacity),
        partnersChosen: params.partnersChosen === true,
        grouping: choice<PartnerGrouping>('grouping'),
        direction: choice('direction'),
        partnerQuery: String(params.partnerQuery),
        focus: String(params.focus),
        tab: choice('tab'),
        railOpen: params.railOpen !== false,
      }
      /*
       * The param's own options, resolved here where the inference context is: one vocabulary for
       * the card's control and the inspector's, rather than a second list read off the cloud.
       */
      const colorParam = getNodeDef(node.type)?.params?.find((p) => p.id === 'colorBy')
      const colorOptions =
        colorParam?.kind === 'enum'
          ? typeof colorParam.options === 'function'
            ? colorParam.options(ctx)
            : colorParam.options
          : []
      return (
        <NeuronDendrogramViewer
          colorOptions={colorOptions}
          neurons={isTableValue(neurons) ? neurons : undefined}
          // A table without `neuronId` lights nothing; `validate` says why.
          {...(isTableValue(partnerTable) && findColumn(partnerTable.schema, ID_COLUMN_NAME)
            ? { partnerIds: idColumn(partnerTable) }
            : {})}
          sourceId={dataset?.sourceId}
          datasetId={dataset?.datasetId}
          annotations={dataset?.annotations}
          edges={dataset?.edges}
          page={Number(params.page)}
          onPage={(next) => onParamChange?.('page', next)}
          pinned={selection}
          onPin={(ids) => onParamChange?.('selection', ids)}
          partners={idList(params.partners)}
          settings={settings}
          onSetting={(id, value) => onParamChange?.(id, value)}
          {...shared}
        />
      )
    },
  },
  'out.neuroglancer': {
    readsInputs: true,
    render: ({
      node,
      value,
      ctx,
      params,
      shared,
      inputValues,
      viewerKey,
      workflowId,
      onParamChange,
    }) => {
      // The scene, the segments and the colours are all in the URL the node emitted; the
      // neuron table comes along only so the legend can be drawn beside the frame.
      const neurons = inputValues?.neurons
      /*
       * Which layers of the scene are the app's own, for the splice — see the prop's own note. Both
       * halves come off this node's inputs, which is the only place they exist: the URL cannot carry
       * them, and a published state's preset selections make them unguessable from the scene.
       */
      const dataset = inputValues?.dataset
      const extra = inputValues?.layers
      /*
       * Where a `Control` wire is pointing the camera. Read here rather than in `evaluate`
       * because a camera is not part of a scene: a scene whose `position` changed is a scene
       * pointed somewhere else, and re-navigates. Converted from nanometres with the scene's own
       * `dimensions`, which the URL already carries — so a controller says where in the units
       * every caller has, and nothing has to fetch to find out how big a voxel is.
       */
      const control = inputValues?.control
      const focusNm = controlFocusNm(isTableValue(control) ? control : undefined)
      const voxel = focusNm ? sceneVoxelNm(parseSceneUrl(asString(value)) ?? {}) : undefined
      const focus = focusNm && voxel ? focusNm.map((nm, i) => nm / voxel[i]!) : undefined
      // Across the coarsest axis's units, so the span is the same physical distance whichever
      // axis a scene samples most coarsely.
      const focusWidth = voxel ? CONTROL_FRAME_NM / Math.max(...voxel) : undefined
      // What the frame opens — `Viewer type` and `Viewer`. The link (`value`) is the datastack's.
      const target = frameTarget(params)
      return (
        <NeuroglancerViewer
          // A CAVE dataset's neurons can be split from the card (`K`, `ui/seam/splitKey.ts`).
          splitTarget={caveScopeOf(dataset?.kind === 'dataset' ? dataset : undefined)}
          // The card itself, so a split's new roots go into its neurons — where it can write them.
          splitCard={onParamChange ? { docId: workflowId, nodeId: node.id } : undefined}
          url={asString(value)}
          focus={focus}
          focusWidth={focusWidth}
          neurons={isTableValue(neurons) ? neurons : undefined}
          color={readColorSpec('segment', params, ctx.column)}
          scale={Number(params.uiScale)}
          layerBar={params.showLayerBar === true}
          // Neurons double-clicked into or out of the scene, written back onto the node. Absent
          // where this surface cannot write params, and the frame is then only looked at.
          selectionEdits={params.selectionEdits}
          // Where it was looking, so a saved workflow or a share link reopens there.
          savedView={params.view}
          {...(onParamChange
            ? {
                onSelectionEdits: (next: string[]) => onParamChange('selectionEdits', next),
                onSavedView: (text: string) => onParamChange('view', text),
              }
            : {})}
          viewerType={target.flavour}
          frameViewer={frameBase(target)}
          keepHidden={keepsHidden(params)}
          datasetId={dataset?.kind === 'dataset' ? dataset.datasetId : undefined}
          extraLayers={extra?.kind === 'layers' ? extra.items.length : 0}
          // The node's key within its workflow, so the card and the overlay are one continuous
          // viewer session rather than two: the frame itself is kept under it, and its whole state
          // remembered under it once the frame is gone. Scoped, since a kept frame answering for
          // the same node id in another open workflow would show that workflow's scene.
          viewerId={viewerKey}
          {...shared}
        />
      )
    },
  },
  'out.dendrogram': {
    render: ({
      value,
      ctx,
      params,
      choice,
      shared,
      inputValues,
      onSelectionChange,
      selection,
    }) => {
      if (!isLinkageValue(value)) return undefined
      // The value on the second port, not the type: a wire says a table is coming, and only a run
      // says what is in it. Unwired, muted or not yet run are one state here and all three draw
      // the tree's own labels — the reading `out.viewer3d` and `out.rois` take of the same field.
      const annotations = inputValues?.annotations
      // Through `ctx.column`, never `ctx.params` — invariant 5, and what keeps the picture from
      // naming a column the emitted notebook would not.
      const matchColumn = ctx.column('matchColumn')
      const labelColumn = ctx.column('labelColumn')
      return (
        <DendrogramViewer
          linkage={value}
          orientation={choice<'down' | 'right'>('orientation')}
          showLabels={params.showLabels !== false}
          {...(isTableValue(annotations) ? { annotations } : {})}
          {...(matchColumn ? { matchColumn } : {})}
          {...(labelColumn ? { labelColumn } : {})}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  'out.heatmap': {
    render: ({ value, params, choice, shared, onSelectionChange, selection }) => {
      if (!isMatrixValue(value)) return undefined
      return (
        <HeatmapViewer
          matrix={value}
          scale={choice<'diverging' | 'sequential'>('scale')}
          palette={heatmapPaletteOf(params)}
          limits={readColorLimits(params)}
          logColor={heatmapLogColor(params)}
          showValues={params.showValues === true}
          cellShape={choice<'square' | 'circle'>('cellShape')}
          // The param verbatim: both axes live in one `ids` param, so a rectangle is one commit
          // and an undo takes back the whole of it. `chartSelection.ts` owns the grammar.
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  'out.scatter': {
    render: ({
      value,
      ctx,
      params,
      choice,
      shared,
      onParamChange,
      onSelectionChange,
      selection,
    }) => {
      if (!isTableValue(value)) return undefined
      const x = ctx.column('x')
      const y = ctx.column('y')
      // "Not known yet" and "nothing to pick" are different states and want different words —
      // see `NoColumns`, which is where that distinction now lives for every chart here.
      if (!x || !y)
        return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="two numeric columns" />
      const label = ctx.column('labelBy')
      const id = ctx.column('idColumn')
      return (
        <ScatterViewer
          table={value}
          xColumn={x}
          yColumn={y}
          xScale={params.xLog === true ? 'log' : 'linear'}
          yScale={params.yLog === true ? 'log' : 'linear'}
          aspect={choice<'equal' | 'fit'>('aspect')}
          color={readColorSpec('point', params, ctx.column)}
          size={readSizeSpec('point', params, ctx.column, { min: 3, max: 12 })}
          shape={readShapeSpec('point', params, ctx.column)}
          {...(onParamChange ? { onParamChange } : {})}
          {...(label ? { labelColumn: label } : {})}
          {...(id ? { idColumn: id } : {})}
          opacity={Number(params.opacity)}
          vectorMarks={params.vectorMarks === true}
          hoverColumns={ctx.columns('hoverColumns')}
          {...(params.pointLabels === true
            ? {
                pointLabels: {
                  limit: Number(params.labelLimit),
                  lines: params.labelLines === true,
                  unplaced: choice<'hide' | 'dim'>('unplacedLabels'),
                },
              }
            : {})}
          trend={choice<'linear' | 'none'>('trend')}
          trendPerGroup={params.trendPerGroup !== false}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  /*
   * SVG, decimated to a few samples per pixel column, so not behind `LazyViewers` (Rank Plot's
   * reason, below). The Y default — every numeric column but X and Series — is resolved here
   * against the table that arrived, by `yColumnsOf`, the rule the export plan reads too.
   */
  'out.lineChart': {
    render: ({ value, ctx, params, choice, shared }) => {
      if (!isTableValue(value)) return undefined
      const x = ctx.column('x')
      if (!x)
        return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a numeric or time X column" />
      const series = ctx.column('series')
      const y2s = ctx.columns('y2s')
      return (
        <LineChartViewer
          table={value}
          x={x}
          ys={yColumnsOf(value.schema, ctx.columns('ys'), x, series, y2s)}
          y2s={y2s}
          y2Log={params.y2Log === true}
          series={series}
          order={choice<LineOrder>('order')}
          xLog={params.xLog === true}
          yLog={params.yLog === true}
          palette={choice<PaletteName>('palette')}
          {...shared}
        />
      )
    },
  },
  /*
   * Not behind `LazyViewers`, which the heavy viewers here are.
   *
   * That split is about weight: sigma and three each pull a WebGL renderer into the chunk. This
   * one is SVG and its whole dependency is `rankSeries.ts` plus the scale helpers `ScatterViewer`
   * already loads, so a lazy boundary would buy a loading state and nothing else.
   */
  'out.rank': {
    render: ({ value, ctx, params, shared, onSelectionChange, selection }) => {
      if (!isTableValue(value)) return undefined
      const valueColumn = ctx.column('value')
      // "Not known yet" and "nothing to pick" are different states and want different words —
      // `NoColumns` is where that distinction lives for every chart here.
      if (!valueColumn) {
        return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a numeric column" />
      }
      const label = ctx.column('labelColumn')
      const flag = ctx.column('flagColumn')
      const id = ctx.column('idColumn')
      return (
        <RankViewer
          table={value}
          valueColumn={valueColumn}
          {...(label ? { labelColumn: label } : {})}
          {...(flag ? { flagColumn: flag } : {})}
          {...(id ? { idColumn: id } : {})}
          pointColor={readColorSpec('point', params, ctx.column)}
          descending={params.descending !== false}
          valueLog={params.valueLog !== false}
          rankLog={params.rankLog !== false}
          showShare={params.showShare !== false}
          labelTop={Number(params.labelTop)}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  /*
   * SVG and a few hundred marks, so not behind `LazyViewers` — the same call `out.rank` makes,
   * and for the same reason: a lazy boundary here would buy a loading state and nothing else.
   */
  'out.sankey': {
    render: ({ value, ctx, params, choice, shared, onSelectionChange, selection }) => {
      if (!isTableValue(value)) return undefined
      const layer = ctx.column('layerColumn')
      const from = ctx.column('sourceColumn')
      const to = ctx.column('targetColumn')
      if (!layer || !from || !to) {
        return (
          <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a layer, a from and a to column" />
        )
      }
      const value_ = ctx.column('valueColumn')
      const id = ctx.column('idColumn')
      return (
        <SankeyViewer
          table={value}
          layerColumn={layer}
          sourceColumn={from}
          targetColumn={to}
          {...(value_ ? { valueColumn: value_ } : {})}
          {...(id ? { idColumn: id } : {})}
          direction={choice<SankeyDirection>('direction')}
          foldPerLayer={Number(params.foldPerLayer)}
          labelValues={params.labelValues !== false}
          bandColor={readColorSpec('band', params, ctx.column)}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  'out.barChart': {
    render: ({ value, ctx, params, shared }) => {
      if (!isTableValue(value)) return undefined
      const category = ctx.column('category')
      const valueColumn = ctx.column('value')
      const series = params.useSeries === true ? ctx.column('series') : undefined
      if (!category || !valueColumn) {
        return (
          <NoColumns
            known={!!schemaOf(ctx.inputs.in)}
            what="a category and a numeric value column"
          />
        )
      }
      return (
        <BarChartViewer
          table={value}
          categoryColumn={category}
          valueColumn={valueColumn}
          {...(series && series !== category ? { seriesColumn: series } : {})}
          sortBars={params.sortBars !== false}
          {...shared}
        />
      )
    },
  },
  'out.histogram': {
    render: ({ value, ctx, params, choice, shared, onSelectionChange, selection }) => {
      if (!isTableValue(value)) return undefined
      const valueColumn = ctx.column('value')
      if (!valueColumn) {
        return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a numeric column" />
      }
      const series = ctx.column('series')
      return (
        <HistogramViewer
          table={value}
          valueColumn={valueColumn}
          {...(series && series !== valueColumn ? { seriesColumn: series } : {})}
          binMode={choice<'fixed' | 'auto'>('binMode')}
          bins={Number(params.bins)}
          log={params.logX === true}
          normalize={choice<Normalize>('normalize')}
          cumulative={params.cumulative === true}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  /*
   * The Compartment Model's channel list, edited — the card shows it as a count. Before any run,
   * like Simulate's partner list: which channels a model has is decided before it is built. The
   * built model, where there is one, says which regions this neuron has.
   */
  'biophys:model': {
    withoutValue: true,
    opensBeforeRun: true,
    inSummary: 'preview',
    render: ({ value, inputValues, params, onParamChange, onParamsChange }) => (
      <ModelView
        onParamsChange={onParamsChange}
        skeletons={isSkeletonsValue(inputValues?.neuron) ? inputValues.neuron : undefined}
        model={isCellModelValue(value) ? value : undefined}
        params={params}
        onParamChange={onParamChange}
      />
    ),
  },
  /*
   * The Biophysics pack's. Not a viewer, so its card keeps its param rows; full size, the fit read
   * whole — traces, parameters, error — with Apply to Compartment Model. Its outputs, so after a run.
   */
  'biophys:fit': {
    inSummary: 'preview',
    render: ({ node, value }) => <FitView nodeId={node.id} fitted={value} />,
  },
  /*
   * The Biophysics pack's. Not a viewer, so its card keeps its param rows and draws nothing; its
   * full-size surfaces show the wired model's partners to tick, drawn before any run — `withoutValue`,
   * since choosing who fires is what comes *before* the run — and, once it has run, Playback.
   */
  'biophys:simulate': {
    withoutValue: true,
    tabFigures: { clamp: ClampPreview },
    opensBeforeRun: true,
    inSummary: 'preview',
    render: ({
      node,
      inputValues,
      params,
      onParamChange,
      onParamsChange,
      ctx,
      viewerKey,
      shared,
    }) => {
      const model = isCellModelValue(inputValues?.model) ? inputValues.model : undefined
      return (
        <SimulateView
          nodeId={node.id}
          model={model}
          params={params}
          record={inputValues?.record}
          spikes={inputValues?.spikes}
          current={inputValues?.current}
          column={(id) => ctx.column(id)}
          viewerKey={viewerKey}
          baseName={shared.baseName}
          onError={shared.onError}
          onParamChange={onParamChange}
          onParamsChange={onParamsChange}
        />
      )
    },
  },
  /*
   * The Cortex pack's viewer. The frame is read off the Dataset wire's *type* — identity, known
   * before anything runs — so the layers draw with the first result rather than after a second.
   */
  'cortex:laminarProfile': {
    render: ({ value, ctx, params, choice, shared, onSelectionChange, selection }) => {
      if (!isTableValue(value)) return undefined
      const depth = ctx.column('depth')
      if (!depth) return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a depth column" />
      const series = ctx.column('series')
      const facet = ctx.column('facet')
      const frame = frameOf(datasetRef(ctx.inputs.dataset))
      return (
        <LaminarProfileViewer
          table={value}
          depthColumn={depth}
          {...(series && series !== depth ? { seriesColumn: series } : {})}
          {...(facet && facet !== depth ? { facetColumn: facet } : {})}
          facetMax={Number(params.facetMax)}
          {...(frame ? { frame } : {})}
          binUm={Number(params.binUm)}
          normalize={choice<'count' | 'percent'>('normalize')}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  'out.pie': {
    render: ({ value, ctx, params, choice, shared, onSelectionChange, selection }) => {
      if (!isTableValue(value)) return undefined
      const category = ctx.column('category')
      if (!category)
        return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a category column" />
      const valueColumn = ctx.column('value')
      return (
        <PieViewer
          table={value}
          categoryColumn={category}
          {...(valueColumn && valueColumn !== category ? { valueColumn } : {})}
          shape={choice<'pie' | 'donut'>('shape')}
          sortSlices={params.sortSlices !== false}
          maxSlices={Number(params.maxSlices)}
          sliceLabels={choice<'percent' | 'value' | 'none'>('sliceLabels')}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
  'out.distribution': {
    render: ({ value, ctx, params, choice, shared, onSelectionChange, selection }) => {
      if (!isTableValue(value)) return undefined
      const valueColumn = ctx.column('value')
      if (!valueColumn) {
        return <NoColumns known={!!schemaOf(ctx.inputs.in)} what="a numeric column" />
      }
      const group = ctx.column('group')
      return (
        <DistributionViewer
          table={value}
          valueColumn={valueColumn}
          {...(group && group !== valueColumn ? { groupColumn: group } : {})}
          style={choice<DistributionStyle>('style')}
          orientation={choice<'columns' | 'rows'>('orientation')}
          points={choice<'none' | 'outliers'>('points')}
          whiskers={choice<WhiskerRule>('whiskers')}
          log={params.logAxis === true}
          sortByMedian={params.sortGroups !== false}
          maxGroups={Number(params.maxGroups)}
          selection={selection}
          {...(onSelectionChange ? { onSelectionChange } : {})}
          {...shared}
        />
      )
    },
  },
}

/** The drawing under a node's sidebar tab, if its entry has one (`ViewerEntry.tabFigures`). */
export function tabFigure(
  type: string,
  tab: string,
): ComponentType<{ params: ParamValues }> | undefined {
  return VIEWERS[type]?.tabFigures?.[tab]
}

/** Every node type's tab figures, for the sweep that holds their keys to real tabs. */
export function tabFigureKeys(): readonly (readonly [type: string, tab: string])[] {
  return Object.entries(VIEWERS).flatMap(([type, entry]) =>
    Object.keys(entry.tabFigures ?? {}).map((tab) => [type, tab] as const),
  )
}

/** Whether a node type's card has a preview before its own value, drawn from its inputs. */
export function drawsFromInputs(type: string): boolean {
  const entry = VIEWERS[type]
  return entry?.withoutValue === true || entry?.readsInputs === true
}

/**
 * Whether a node's full-size surface has something to draw before it has run: an entry that says
 * so (`opensBeforeRun`). Narrower than `drawsFromInputs`, whose `readsInputs` entries still draw after
 * the guard and so have nothing to show full size until a result arrives. Simulate's partner list
 * is the case that asked — chosen before the run it feeds.
 */
export function opensWithoutValue(type: string): boolean {
  return VIEWERS[type]?.opensBeforeRun === true
}

/**
 * What the inspector shows in place of a second renderer — `ViewerEntry.inSummary`'s noun.
 *
 * On the entry rather than on the definition because what it names is "renders through WebGL", a
 * property of the viewer component, which nothing on a `NodeDefinition` knows. `LazyViewers.tsx`
 * is the other place that knows, for the same reason and about the same two.
 */
function DrawnElsewhere({ noun, onExpand }: { noun: string; onExpand?: () => void }) {
  return (
    <ViewerEmpty stacked>
      <span title="A WebGL viewer takes a graphics context and its own copy of the geometry on the GPU, so it is drawn in one place at a time.">
        {noun} is drawn on its card.
      </span>
      {onExpand && (
        <button type="button" className="btn btn--ghost" onClick={onExpand}>
          Open full size
        </button>
      )}
    </ViewerEmpty>
  )
}

/*
 * A param read as a list of strings, for the several that are one.
 *
 * Absent is empty, and so is a value of the wrong shape. Loading does not fill missing params
 * with defaults, so a graph saved before a list param existed has no key for it — which has to
 * read as "none of them", not as a reason to throw inside a render.
 */
function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : []
}

/**
 * The empty state a chart shows when its column has not resolved.
 *
 * One component rather than five copies, because the *distinction* it draws is the part worth
 * getting right and is easy to lose: a schema that has not arrived is not a table with nothing
 * in it. A `core.pivot` upstream publishes its wide columns only once it has run — and again
 * not at all after a reload — so "pick a column" there names something nobody can see yet.
 *
 * The scatter and the bar chart wrote it inline first, with the distinction spelled out in a
 * comment on each; they go through here now, so the sentence exists once.
 */
function NoColumns({ known, what }: { known: boolean; what: string }) {
  return (
    <ViewerEmpty>
      {known ? `Pick ${what} to plot.` : 'Columns not known yet — run the graph.'}
    </ViewerEmpty>
  )
}

/** The deployment a Neuroglancer card's frame opens; undefined frames the link's own. */
function frameBase(target: FrameTarget): string | undefined {
  if (target.use === 'own') return selfHostedViewer()
  return target.use === 'custom' ? target.base : undefined
}
