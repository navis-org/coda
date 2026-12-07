/**
 * Node-link network viewer, on Sigma's WebGL renderer.
 *
 * Sigma owns camera, hit-testing and drawing; this component owns the *encoding* — which
 * column drives colour, which drives size — through the shared `resolveColor`/`resolveSize`
 * pair, so the palette rules hold here exactly as they do in the bar chart.
 *
 * Two effects, deliberately:
 *
 *  - **structure** builds the graphology graph and the Sigma instance. It runs only when the
 *    data or the layout changes, because building one resets the camera.
 *  - **style** pushes colours, sizes, labels and arrowheads onto the existing graph. Every
 *    restyle, every selection change and every theme flip goes through here, so the view
 *    you framed survives them.
 *
 * Keeping those apart is the whole reason clicking a node no longer throws the camera back
 * to its default framing: a selection is a style change, not a rebuild.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type Graph from 'graphology'
import type Sigma from 'sigma'

import type { NetworkValue } from '../../core/values'
import { getColumn } from '../../core/values'
import type {
  ColorSpec,
  MarkerShape,
  ShapeSpec,
  SizeSpec,
} from '../../nodes/lib/encodingParams'
import { writeOverrides } from '../../nodes/lib/encodingParams'
import { joinIds } from '../../nodes/lib/copyIds'
import type { Mode } from '../../style/colors'
import { CHART_INK, chartSurface, withAlpha } from '../../style/colors'
import { currentMode } from '../useThemeMode'
import type { ResolvedColor, ResolvedShape, ResolvedSize } from '../../style/encoding'
import { resolveShape, resolveSize } from '../../style/encoding'
import {
  COMPONENT_CHANNEL,
  resolveNetworkEdgeColor,
  resolveNetworkNodeColor,
} from './networkColor'
import { copyText, exportBaseName as makeBaseName, tableToCsvParts } from '../export'
import { cx2Files, networkToGraphml } from '../exportValue'
import { CytoscapeDialog } from './CytoscapeDialog'
import { formatCell } from '../../style/format'
import { findColumn } from '../../core/types'
import { NetworkLegend } from './NetworkLegend'
import type { SvgEdge, SvgNode } from './networkDraw'
import { assignCurvatures, networkToSvg } from './networkDraw'
import type { DragState } from './networkDrag'
import { beginDrag, beyondSlop, dragPositions } from './networkDrag'
import { NetworkContextMenu } from './NetworkContextMenu'
import type { SelectScope } from './networkSelect'
import { expandedSelection, orderByNode, seedsFor } from './networkSelect'
import { recallLayout, rememberLayout } from './layoutMemo'
import type {
  BarnesHut,
  ForceSeed,
  ForceSupervisor,
  LayoutName,
  Orientation,
  Positioned,
} from './networkLayout'
import {
  computeLayout,
  needsForceWorker,
  settleDuration,
  skipToSettled,
  startForceLayout,
} from './networkLayout'
import type { FocusSets, TipContent } from './networkStyle'
import {
  DIM_EDGE,
  DIM_NODE,
  NO_FOCUS,
  describeEdgeTip,
  describeNodeTip,
  dimColor,
  edgeInFocus,
  focusSets,
  makeNodeLabelDrawer,
  makeSelectionRingDrawer,
  tipColumns,
} from './networkStyle'
import type { ExportSource } from './ViewerActions'
import { ViewerActions } from './ViewerActions'
import { useStable } from './useStable'
import { errorMessage } from '../../core/errors'
import { ViewerEmpty } from './ViewerEmpty'
import { DEFAULT_SEARCH, searchHits, searchMatcher } from './pointSearch'

export interface NetworkViewerProps {
  network: NetworkValue
  layout: LayoutName
  /**
   * Positions from the node's `Layout` input, which override `layout` when present.
   *
   * Absent for every network that has nothing wired to that socket, which is why it is not
   * folded into `LayoutName`: the mode somebody chose stays chosen and comes back the moment
   * the wire is pulled.
   */
  given?: Readonly<Record<string, { x: number; y: number }>> | undefined
  iterations: number
  xColumn?: string | undefined
  yColumn?: string | undefined
  /** `layered` only. */
  orientation?: Orientation
  layerColumn?: string | undefined
  /** `grouped` only. */
  groupColumn?: string | undefined
  /** `forceatlas2` only. */
  seed?: ForceSeed
  barnesHut?: BarnesHut
  nodeShape: ShapeSpec
  /**
   * Write a param back, which is how a legend pin survives a rerender.
   *
   * Only the shape key uses it today. The colour key in this viewer is still inert — its
   * overrides are reachable from the 3D viewer's legend and from the inspector, and giving
   * this one a colour picker is a separate decision about a separate channel.
   */
  onParamChange?: ((paramId: string, value: string) => void) | undefined
  /** How much link weight pulls in the force layout. 0 ignores it, 1 is proportional. */
  weightInfluence?: number
  /** `prefuse` only: lay each connected component out on its own and pack the results. */
  partition?: boolean
  /** `prefuse` only: rest length of a link, which sets the scale of the whole layout. */
  springLength?: number
  /**
   * Stable identity for the layout cache — the graph node this viewer is showing.
   *
   * Given one, a settled layout survives closing the viewer and is shared between the card,
   * the inspector and the overlay. Without one the cache is per-mount, which is the behaviour
   * this had before: positions live only as long as the component.
   */
  viewerId?: string | undefined
  nodeColor: ColorSpec
  nodeSize: SizeSpec
  /** Outline in the surface colour, in screen pixels. 0 removes it. */
  nodeBorderWidth?: number
  edgeColor: ColorSpec
  edgeSize: SizeSpec
  /** Constant alpha over every link, for reading a dense graph. */
  edgeOpacity?: number
  showLabels: boolean
  labelColumn?: string | undefined
  /** Arrowheads on a directed network. Ignored when the network is undirected. */
  arrows?: boolean
  /** Draw each link's weight alongside it. */
  edgeLabels?: boolean
  edgeLabelColumn?: string | undefined
  selection: string[]
  /**
   * Size of the network *before* the node's filters ran, so the caption can say what is
   * missing. Absent when the viewer is not showing a filtered node's output.
   */
  sourceCounts?: { nodes: number; links: number }
  onSelectionChange?: (ids: string[]) => void
  compact?: boolean
  baseName?: string
  onExpand?: () => void
  onError?: (message: string) => void
}

/**
 * Where the caption says the layout will not have settled (`NODES_WARN`), and where there is no
 * drawing at all (`MAX_NODES`). Named for the tier rather than for the symptom so that
 * `grep _WARN` finds it — see docs/limits.md.
 *
 * The refusal used to be the first of these. It moved once it was clear what actually happens
 * to a large graph here: `settleDuration` is a **wall-clock** budget on a layout that runs in a
 * worker, so a bigger graph gets a *less settled* arrangement rather than a frozen tab — the
 * failure is a hairball, which is a thing somebody can look at and decide about. Sigma draws in
 * WebGL and does not care. What the hundred thousand is about is the graph build and the edge
 * arrays, which are ordinary JS objects.
 */
const NODES_WARN = 20_000
const MAX_NODES = 100_000

/**
 * Hover tooltips need sigma's edge picking pass, which renders every link a second time
 * into an off-screen texture. Worth it for a readable weight; not worth it on a hairball
 * nobody can hover a single link in anyway.
 */
const EDGE_EVENT_LIMIT = 8_000

/** Above this, links are dropped while the camera moves so panning stays smooth. */
const HIDE_EDGES_ON_MOVE_ABOVE = 4_000

/**
 * Below these, every label is *forced* — drawn regardless of sigma's culling.
 *
 * Sigma's defaults thin labels three ways at once: a node smaller than
 * `labelRenderedSizeThreshold` (6px) never gets one, at most `labelDensity` labels are drawn
 * per 100px grid cell, and an edge label appears only if *both* its endpoints' labels are
 * already drawn. Together that makes labels come and go with zoom and pan, and makes link
 * labels impossible with node labels switched off. For a graph small enough to label
 * exhaustively — which is most type-level connectomes — asking for labels should just mean
 * labels. Above the cap the culling comes back, and the caption says so.
 */
const FORCE_NODE_LABELS_BELOW = 250
const FORCE_EDGE_LABELS_BELOW = 400

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif'

/** Counter behind the per-mount cache key; see `memoKey`. */
let anonymousViewers = 0

/**
 * A cheap stand-in for a set of given positions, for the layout memo's signature.
 *
 * Not `JSON.stringify` of the positions: that is two floats per node in a string rebuilt on
 * every render of the structure effect's dependency list, on a value that may carry thousands
 * of nodes. Summing the coordinates alongside the count catches every change that actually
 * moves something — the node *set* is already compared separately, by id, before a memo is
 * reused at all.
 */
export function fingerprintPositions(
  positions: Readonly<Record<string, { x: number; y: number }>> | undefined,
): string {
  if (!positions) return ''
  let count = 0
  let sum = 0
  for (const key in positions) {
    const at = positions[key]
    if (!at) continue
    count += 1
    sum += at.x + at.y
  }
  return `${count}:${Math.round(sum)}`
}

interface Rendered {
  graph: Graph
  sigma: Sigma
  /** Node ids in insertion order; the index is also the attribute-table row. */
  nodeIds: string[]
  /** Sigma edge keys paired with the edge-table row they came from. */
  edges: Array<{ key: string; row: number }>
  /** Present only for the force layout, which is the only one that keeps moving. */
  supervisor?: ForceSupervisor | undefined
}

interface Placement {
  /** Container-relative pixels, tracking the pointer. */
  x: number
  y: number
  /** Anchor to the tooltip's right edge / below the pointer, near the viewer's edges. */
  flip: boolean
  below: boolean
}

interface Tip extends TipContent, Placement {
  /** Which mark summoned it, so a link under the pointer cannot displace a node's tooltip. */
  kind: 'node' | 'edge'
}

interface MenuState {
  /** Client coordinates — the menu is `position: fixed`, unlike the tooltip. */
  at: { x: number; y: number }
  /** What the commands act on. Empty for the canvas itself, which anchors nothing. */
  seeds: string[]
  /** What was right-clicked, in words. */
  caption: string
}

/**
 * Tooltip geometry, mirrored by `.network-tip` in the stylesheet.
 *
 * There are no text metrics without layout, so the height is estimated from the row count
 * rather than measured — the same approach the SVG legend takes. It only has to be close:
 * its whole job is deciding which side of the pointer the box hangs off.
 */
const TIP_MAX_WIDTH = 200
const TIP_TITLE_HEIGHT = 18
const TIP_ROW_HEIGHT = 14
const TIP_GAP = 8

/**
 * Keep the tooltip inside the viewer. It lives in an `overflow: hidden` box, so a tooltip
 * that overhangs is not merely awkward — it is cut off.
 *
 * A node's tooltip carries a title and up to six rows, so unlike the single-line link
 * tooltip this grew from, it is tall enough that "is there room above the pointer?" has to
 * be asked against its actual row count.
 */
function tipPlacement(
  size: { width: number; height: number },
  event: { x: number; y: number },
  rows: number,
): Placement {
  const tall = TIP_TITLE_HEIGHT + rows * TIP_ROW_HEIGHT + TIP_GAP
  return {
    x: event.x,
    y: event.y,
    flip: event.x > size.width - TIP_MAX_WIDTH,
    below: event.y < tall,
  }
}

/** Neighbour lookup tolerating ids the graph lacks — a selection can outlive its node. */
function neighbourLookup(graph: Graph): (id: string) => Iterable<string> {
  return (id) => (graph.hasNode(id) ? graph.neighbors(id) : [])
}

interface NetworkStyle {
  colors: ResolvedColor
  sizes: ResolvedSize
  shapes: ResolvedShape
  borderWidth: number
  edgeColors: ResolvedColor
  edgeOpacity: number
  edgeWidths: ResolvedSize
  /** Undefined when labels are switched off. */
  nodeLabels: string[] | undefined
  edgeLabels: string[] | undefined
  curvatures: number[]
  arrows: boolean
  mode: Mode
}

/**
 * `useStable` for a set of positions, keyed by the cheap fingerprint rather than by JSON.
 *
 * A layout arrives from the scheduler's cache and so is *already* identity-stable in practice
 * — but the structure effect is the most expensive dependency list in this component (see
 * `networkRebuild.test.tsx`), and "in practice" is what it went wrong on last time. This costs
 * one pass over the record per render and no allocation, where `useStable` would stringify two
 * floats per node.
 */
function useStablePositions(
  value: Readonly<Record<string, { x: number; y: number }>> | undefined,
): Readonly<Record<string, { x: number; y: number }>> | undefined {
  const key = fingerprintPositions(value)
  const held = useRef<{
    key: string
    value: Readonly<Record<string, { x: number; y: number }>> | undefined
  }>({ key, value })
  if (held.current.key !== key) held.current = { key, value }
  return held.current.value
}

/** Sigma edge program for a link, given whether it needs an arrowhead and whether it bows. */
function edgeType(arrow: boolean, curved: boolean): string {
  if (curved) return arrow ? 'curvedArrow' : 'curve'
  return arrow ? 'arrow' : 'line'
}

/**
 * Links take *muted* ink, not grid ink.
 *
 * A link is a mark carrying data, not chrome. Grid ink is 1.27:1 against the dark surface
 * and 1.33:1 against the light one — below the 3:1 floor for non-text, which is to say
 * invisible, and an arrowhead nobody can see indicates no direction at all. Muted is
 * 4.9:1 dark / 3.5:1 light and stays achromatic, so it never competes with the categorical
 * node colours. Labels stay in text ink, a step brighter, so they read on top of the lines.
 */
function linkColor(mode: Mode): string {
  return CHART_INK[mode].muted
}

/** Push the current encoding onto an existing graph, then repaint. */
function applyStyle(
  rendered: Rendered,
  style: NetworkStyle,
  directed: boolean,
  isSelected: (id: string) => boolean,
): void {
  const { graph, sigma } = rendered
  const ink = CHART_INK[style.mode]
  const links = linkColor(style.mode)
  const border = chartSurface(style.mode)

  const forceNodeLabels =
    style.nodeLabels !== undefined && graph.order <= FORCE_NODE_LABELS_BELOW
  const forceEdgeLabels =
    style.edgeLabels !== undefined && graph.size <= FORCE_EDGE_LABELS_BELOW

  // Bulk updaters, not per-item setters: graphology fires one aggregate event for these,
  // where a `setNodeAttribute` loop fires one refresh per node.
  graph.updateEachNodeAttributes(
    (_id, attrs) => {
      const row = Number(attrs.row)
      return {
        ...attrs,
        color: style.colors.at(row),
        // The border eats *inward* from the radius, so the encoded size is added back to it.
        // Without that a size-4 node loses 44% of its area to a 1px outline, and the size
        // encoding stops meaning what its legend says.
        size: style.sizes.at(row) + style.borderWidth,
        borderColor: border,
        borderSize: style.borderWidth,
        shape: style.shapes.at(row),
        label: style.nodeLabels?.[row] ?? '',
        forceLabel: forceNodeLabels,
      }
    },
    {
      attributes: [
        'color',
        'size',
        'borderColor',
        'borderSize',
        'shape',
        'label',
        'forceLabel',
      ],
    },
  )

  const arrows = directed && style.arrows
  graph.updateEachEdgeAttributes(
    (_key, attrs) => {
      const row = Number(attrs.row)
      const curvature = style.curvatures[row] ?? 0
      return {
        ...attrs,
        size: style.edgeWidths.at(row),
        color: withAlpha(style.edgeColors.at(row), style.edgeOpacity),
        curvature,
        type: edgeType(arrows, curvature !== 0),
        label: style.edgeLabels?.[row] ?? '',
        forceLabel: forceEdgeLabels,
      }
    },
    { attributes: ['size', 'color', 'curvature', 'type', 'label', 'forceLabel'] },
  )

  sigma.setSettings({
    renderLabels: style.nodeLabels !== undefined,
    renderEdgeLabels: style.edgeLabels !== undefined,
    labelColor: { color: ink.secondary },
    edgeLabelColor: { color: ink.secondary },
    defaultEdgeColor: links,
    // Both drawers replace a sigma default that is wrong here rather than merely plain: its
    // labels carry no halo where the SVG export's do, and its hover draws a hardcoded white
    // pill that every *selected* node was being routed through. See `networkStyle.ts`.
    defaultDrawNodeLabel: makeNodeLabelDrawer(style.mode),
    defaultDrawNodeHover: makeSelectionRingDrawer(style.mode, isSelected),
    // Forced labels are drawn every frame anyway, so dropping them mid-gesture would only
    // make them flicker. Above the cap they are being culled regardless, and skipping the
    // 2D-canvas text pass is the cheapest way to keep a pan smooth.
    hideLabelsOnMove: !forceNodeLabels,
  })
  sigma.refresh()
}

export function NetworkViewer({
  network,
  given,
  layout,
  iterations,
  xColumn,
  yColumn,
  orientation,
  layerColumn,
  groupColumn,
  seed,
  barnesHut,
  weightInfluence,
  partition,
  springLength,
  viewerId,
  nodeColor,
  nodeSize,
  nodeShape,
  onParamChange,
  nodeBorderWidth = 1,
  edgeColor,
  edgeSize,
  edgeOpacity = 1,
  showLabels,
  labelColumn,
  arrows = true,
  edgeLabels = false,
  edgeLabelColumn,
  selection,
  sourceCounts,
  onSelectionChange,
  compact = false,
  baseName,
  onExpand,
  onError,
}: NetworkViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const renderedRef = useRef<Rendered | null>(null)
  const [cytoscapeOpen, setCytoscapeOpen] = useState(false)
  /*
   * Cache key. Falls back to a per-mount id so a viewer with no identity behaves as it always
   * did — positions surviving a rebuild, but not an unmount.
   */
  const fallbackKey = useRef<string>(`anon-${++anonymousViewers}`)
  const memoKey = viewerId ?? fallbackKey.current
  /*
   * A boolean, not a tri-state. It was `'idle' | 'laying-out' | 'ready'`, but only
   * `'laying-out'` was ever distinguished at the render site — so `'idle'` and `'ready'` were
   * interchangeable, including on the error path, which set `'idle'` and looked like it was
   * signalling something.
   */
  const [layingOut, setLayingOut] = useState(false)
  const [tip, setTip] = useState<Tip | null>(null)
  /*
   * The open context menu, or null.
   *
   * Its anchors and its caption are captured when it opens rather than derived on render: a
   * menu is a snapshot of one gesture, and re-deriving "what did you right-click" from live
   * state would have it change under the pointer.
   */
  const [menu, setMenu] = useState<MenuState | null>(null)
  /** Whether the force layout is still moving. Undefined for the static layouts. */
  const [settling, setSettling] = useState<boolean | undefined>(undefined)
  /*
   * Whether anything in this drawing was placed by hand.
   *
   * Only for the caption, and it earns its row: a dragged arrangement lasts as long as the
   * session and no longer — it is not written to the document — so a graph that comes back
   * laid out afresh would otherwise look like the drag was thrown away for no reason. Same
   * standing as `labels thinned`: say what the picture is not promising.
   */
  const [movedByHand, setMovedByHand] = useState(false)
  const [query, setQuery] = useState('')
  /*
   * Bumped to re-run the layout from scratch. It sits in the structure effect's dependency
   * list, so a bump rebuilds — which is heavy, and is exactly what "lay it out again" means.
   * The camera survives, because `sameIds` still matches and the saved state is restored.
   */
  const [layoutNonce, setLayoutNonce] = useState(0)
  const mode = currentMode()

  // Every spec below arrives as a fresh object each render; pin them by value so the
  // memoised encodings — and the effects keyed on them — only change when they mean to.
  const stableGiven = useStablePositions(given)
  const stableNodeColor = useStable(nodeColor)
  const stableNodeSize = useStable(nodeSize)
  const stableNodeShape = useStable(nodeShape)
  const stableEdgeColor = useStable(edgeColor)
  const stableEdgeSize = useStable(edgeSize)
  const stableSelection = useStable(selection)

  const selectionSet = useMemo(() => new Set(stableSelection), [stableSelection])
  const selectionRef = useRef(selectionSet)
  selectionRef.current = selectionSet
  const isSelected = useCallback((id: string) => selectionRef.current.has(id), [])

  /*
   * What the focus view is anchored on, and which node the pointer is over.
   *
   * Refs rather than state because the sigma reducers read them on every repaint: routing
   * either through React would put a re-render between a pointer move and the frame that
   * answers it. `hoveredNodeRef` is also how a hover overrides the selection's focus and
   * hands it back on leave.
   */
  const focusRef = useRef<FocusSets>(NO_FOCUS)
  const hoveredNodeRef = useRef<string | null>(null)
  // Read by the selection effect, which must not take the focus back from a live search.
  const queryRef = useRef(query)
  queryRef.current = query

  const networkRef = useRef(network)
  networkRef.current = network
  const iterationsRef = useRef(iterations)
  iterationsRef.current = iterations
  const barnesHutRef = useRef(barnesHut)
  barnesHutRef.current = barnesHut
  const weightInfluenceRef = useRef(weightInfluence)
  weightInfluenceRef.current = weightInfluence
  const onSelectionRef = useRef(onSelectionChange)
  onSelectionRef.current = onSelectionChange
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  /*
   * Dragging is an expanded-view gesture: a 150px card preview is not where anyone arranges
   * a figure, and its canvas shares a mouse button with the graph node it sits on.
   *
   * Through a ref rather than a dependency, because the structure effect's dependency list is
   * the most expensive one in this component (see `networkRebuild.test.tsx`) and `compact`
   * does not change for a given mount anyway.
   */
  const compactRef = useRef(compact)
  compactRef.current = compact

  const nodeIds = useMemo(
    () => getColumn(network.nodes, 'id').map((cell) => String(cell ?? '')),
    [network.nodes],
  )

  /*
   * `resolveColor` through a network-aware wrapper, for the two modes a column cannot express:
   * a node's connected component, and a link borrowing the colour of the node at one of its
   * ends. Everything else — the palette, the slots, the legend — is still the shared one.
   *
   * Keyed on the whole `network` rather than on `network.nodes`, because the component mode
   * reads the *links* to decide a node's colour.
   */
  const colors = useMemo(
    () => resolveNetworkNodeColor(network, stableNodeColor, mode),
    [network, stableNodeColor, mode],
  )
  const sizes = useMemo(
    () => resolveSize(network.nodes, stableNodeSize),
    [network.nodes, stableNodeSize],
  )
  const shapes = useMemo(
    () => resolveShape(network.nodes, stableNodeShape),
    [network.nodes, stableNodeShape],
  )
  // Depends on the resolved node colours, not on their spec: a link borrows whatever its
  // endpoint was actually painted, folded `Other` and hand-picked overrides included.
  const edgeColors = useMemo(
    () => resolveNetworkEdgeColor(network, stableEdgeColor, mode, colors),
    [network, stableEdgeColor, mode, colors],
  )
  const edgeWidths = useMemo(
    () => resolveSize(network.edges, stableEdgeSize, { areaScaled: false }),
    [network.edges, stableEdgeSize],
  )
  const curvatures = useMemo(() => assignCurvatures(network), [network])

  const nodeLabels = useMemo(() => {
    if (!showLabels) return undefined
    const column = labelColumn ? network.nodes.data[labelColumn] : undefined
    return nodeIds.map((id, i) => String(column?.[i] ?? id))
  }, [nodeIds, network.nodes, labelColumn, showLabels])

  const edgeLabelText = useMemo(() => {
    if (!edgeLabels) return undefined
    const name = edgeLabelColumn || 'weight'
    const column = network.edges.data[name]
    if (!column) return undefined
    // The schema, not the name, so a `time` label reads as a date.
    const schema = findColumn(network.edges.schema, name) ?? name
    return Array.from({ length: network.edges.length }, (_, i) => {
      const cell = column[i]
      if (cell === null || cell === undefined) return ''
      return formatCell(cell, schema)
    })
  }, [network.edges, edgeLabels, edgeLabelColumn])

  const nodeLabelsRef = useRef(nodeLabels)
  nodeLabelsRef.current = nodeLabels

  // The columns a node tooltip reports: whatever the encodings named, then the roll-ups. Shape
  // is in the list for the same reason colour and size are — a network shaped by a column the
  // tooltip never mentions makes the reader guess what the marks mean.
  const tipFields = useMemo(
    () =>
      tipColumns(network.nodes.schema, [
        stableNodeColor.column,
        stableNodeSize.column,
        stableNodeShape.mode === 'categorical' ? stableNodeShape.column : undefined,
      ]),
    [
      network.nodes.schema,
      stableNodeColor.column,
      stableNodeSize.column,
      stableNodeShape.mode,
      stableNodeShape.column,
    ],
  )
  const tipFieldsRef = useRef(tipFields)
  tipFieldsRef.current = tipFields

  const style = useMemo<NetworkStyle>(
    () => ({
      colors,
      sizes,
      shapes,
      borderWidth: Math.max(0, nodeBorderWidth),
      edgeColors,
      edgeOpacity,
      edgeWidths,
      nodeLabels,
      edgeLabels: edgeLabelText,
      curvatures,
      arrows,
      mode,
    }),
    [
      colors,
      sizes,
      shapes,
      nodeBorderWidth,
      edgeColors,
      edgeOpacity,
      edgeWidths,
      nodeLabels,
      edgeLabelText,
      curvatures,
      arrows,
      mode,
    ],
  )
  // Read by the structure effect, which finishes asynchronously and so cannot rely on the
  // style effect having run.
  const styleRef = useRef(style)
  styleRef.current = style

  const exportSource: ExportSource = useMemo(
    () => ({
      // Nodes and edges are two tables; the node table is the one people want in a
      // spreadsheet, and the edge table is reachable from the passthrough output.
      csv: () => tableToCsvParts(network.nodes),
      // The one format that carries *both* halves in one file, with their dtypes — for
      // Cytoscape, NetworkX, Gephi and igraph. Attributes only: no positions, so this file is
      // the same one Build Network writes for the same network, and the layout on screen is
      // not smuggled into a document that says nothing about how it was made.
      graphml: () => networkToGraphml(network),
      // The one that *does* carry positions, because it is for opening this graph in Cytoscape
      // Web, where the arrangement on screen is the thing worth taking across.
      cx2: (name) => cx2Files(network, name, renderedPositions(renderedRef.current)),
      svg: () => buildSvg(renderedRef.current, styleRef.current, network),
    }),
    [network],
  )

  const tooBig = network.nodes.length > MAX_NODES
  const empty = network.nodes.length === 0
  // One name for the ⤓ files and for the network in Cytoscape Web.
  const exportName = baseName ?? makeBaseName(undefined, 'network')

  // What the node's filters removed. Silence here would leave a graph that is simply smaller
  // than the data with nothing on screen to say why — the same failure `labels thinned` was
  // added to avoid.
  const hiddenNodes = Math.max(0, (sourceCounts?.nodes ?? 0) - network.nodes.length)
  const hiddenLinks = Math.max(0, (sourceCounts?.links ?? 0) - network.edges.length)
  const filteredNote = [
    hiddenNodes > 0 ? `${hiddenNodes.toLocaleString()} nodes` : '',
    hiddenLinks > 0 ? `${hiddenLinks.toLocaleString()} links` : '',
  ]
    .filter(Boolean)
    .join(', ')

  // Labels past these caps are thinned by the renderer. Say so rather than let people
  // conclude the viewer is unreliable.
  const thinned =
    (showLabels && network.nodes.length > FORCE_NODE_LABELS_BELOW) ||
    (edgeLabels && network.edges.length > FORCE_EDGE_LABELS_BELOW)

  // Both read through refs so they stay stable: the structure effect lists them as
  // dependencies, and a fresh identity per render would rebuild the renderer.
  const describeEdge = useCallback(
    (row: number): TipContent => describeEdgeTip(networkRef.current, row),
    [],
  )
  const describeNode = useCallback(
    (row: number): TipContent =>
      describeNodeTip(
        networkRef.current,
        row,
        tipFieldsRef.current,
        nodeLabelsRef.current?.[row],
      ),
    [],
  )

  // --- structure: graph + renderer -----------------------------------------
  useEffect(() => {
    if (tooBig || empty) return
    const container = containerRef.current
    if (!container) return

    let cancelled = false
    let hoveredEdge: string | null = null
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    /** The drag in progress, or null. See the block that wires it up, below. */
    let drag: DragState | null = null
    /**
     * Set on a drop that actually moved something, cleared on the next press.
     *
     * Sigma emits a `click` at the end of one of these drags — see the wiring below — so
     * without this, dropping a node would toggle its selection every time.
     */
    let draggedAway = false
    /*
     * The browser's own menu, out of the way.
     *
     * On the container rather than in the three sigma handlers, because sigma routes a
     * right-click to exactly one of `rightClickNode` / `rightClickEdge` / `rightClickStage` —
     * and the edge arm is live only while `enableEdgeEvents` is, so a handler-by-handler
     * suppression would have a hole in it that opens above eight thousand links. Bound here
     * rather than inside `run` so the cleanup below can always match it.
     *
     * Compact keeps the browser menu: dragging and this menu are both expanded-view gestures,
     * and taking away a menu without offering one leaves a dead right-click.
     */
    const suppressBrowserMenu = (native: MouseEvent) => {
      if (!compactRef.current) native.preventDefault()
    }
    container.addEventListener('contextmenu', suppressBrowserMenu)
    setLayingOut(true)

    /*
     * Everything that decides the arrangement. A stored layout is restored only while this
     * still matches, so switching algorithm, orientation or seed recomputes — and so does
     * pressing re-layout, since the nonce is in here.
     */
    const signature = JSON.stringify([
      fingerprintPositions(stableGiven),
      layout,
      iterations,
      xColumn,
      yColumn,
      orientation,
      layerColumn,
      groupColumn,
      seed,
      barnesHut,
      weightInfluence,
      partition,
      springLength,
      layoutNonce,
    ])
    const remembered = recallLayout(memoKey, nodeIds, signature)
    /*
     * Carried through the memo so the caption stays true across a rebuild: a restored layout
     * that somebody arranged by hand is still a hand-made arrangement.
     */
    let handMoved = remembered?.moved === true
    setMovedByHand(handMoved)

    const run = async () => {
      try {
        const [
          { default: Graphology },
          { default: SigmaRenderer },
          rendering,
          curve,
          shapeProgram,
          positions,
        ] = await Promise.all([
          import('graphology'),
          import('sigma'),
          import('sigma/rendering'),
          import('@sigma/edge-curve'),
          // Dynamic for the same reason sigma is: it extends `NodeProgram`, so importing it
          // evaluates `sigma/rendering`, which touches WebGL globals jsdom has none of.
          import('./nodeShapeProgram').then((m) => m.NodeShapeProgram),
          // A remembered layout skips the computation outright — including, for the force
          // layout, the settling that earned it.
          remembered?.positions ??
            computeLayout(network, {
              ...(stableGiven ? { given: stableGiven } : {}),
              layout,
              iterations,
              xColumn,
              yColumn,
              orientation,
              layerColumn,
              groupColumn,
              ...(seed ? { seed } : {}),
              ...(barnesHut ? { barnesHut } : {}),
              ...(weightInfluence === undefined ? {} : { weightInfluence }),
              ...(partition === undefined ? {} : { partition }),
              ...(springLength === undefined ? {} : { springLength }),
            }),
        ])
        if (cancelled) return

        const graph = new Graphology({
          type: network.directed ? 'directed' : 'undirected',
          multi: false,
        })

        nodeIds.forEach((id, row) => {
          const position = positions.get(id) ?? { x: 0, y: 0 }
          // `row` ties a graph node back to its attribute-table row, which is what every
          // encoding is indexed by. Insertion order would do the same job until the day
          // something reorders the graph.
          graph.addNode(id, {
            x: position.x,
            y: position.y,
            row,
            size: 4,
            color: '',
            label: '',
          })
        })

        const sourceColumn = getColumn(network.edges, 'source')
        const targetColumn = getColumn(network.edges, 'target')
        /*
         * `weight` is for the *layout*, not for drawing — sigma reads `size` for thickness and
         * ignores this. It has to be here because the worker settles this graph directly, and
         * graphology's weight getter coerces a missing attribute to 1 without complaint: the
         * force layout silently ignored synapse counts on every graph big enough to need the
         * worker, while every smaller one — which goes through `toGraphology` — used them.
         */
        const weightColumn = network.edges.data['weight']
        const edges: Rendered['edges'] = []
        for (let row = 0; row < network.edges.length; row++) {
          const source = String(sourceColumn[row] ?? '')
          const target = String(targetColumn[row] ?? '')
          if (source === target) continue
          if (!graph.hasNode(source) || !graph.hasNode(target)) continue
          if (graph.hasEdge(source, target)) continue
          const weight = Number(weightColumn?.[row] ?? 1)
          edges.push({
            key: graph.addEdge(source, target, {
              row,
              size: 1,
              label: '',
              weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
            }),
            row,
          })
        }

        if (cancelled) return
        renderedRef.current?.sigma.kill()

        const sigma = new SigmaRenderer(graph, container, {
          labelSize: 11,
          labelFont: FONT,
          edgeLabelFont: FONT,
          edgeLabelSize: 10,
          minCameraRatio: 0.05,
          maxCameraRatio: 20,
          // Sigma's wheel defaults animate a 1.7× jump over 250ms and swallow any further
          // tick inside 50ms of the last. On a trackpad, which emits a stream of small
          // deltas, that reads as lag: most events are dropped and the survivors overshoot.
          // Smaller steps over a shorter animation track the gesture instead.
          zoomingRatio: 1.25,
          zoomDuration: 110,
          // Sigma hides a label whose node renders smaller than this, which with a default
          // node size of 4 means "no labels until you zoom in". Importance is already
          // expressed by the label grid, which ranks candidates by size.
          labelRenderedSizeThreshold: 0,
          hideEdgesOnMove: network.edges.length > HIDE_EDGES_ON_MOVE_ABOVE,
          enableEdgeEvents: network.edges.length <= EDGE_EVENT_LIMIT,
          edgeProgramClasses: {
            line: rendering.EdgeLineProgram,
            arrow: rendering.EdgeArrowProgram,
            curve: curve.default,
            curvedArrow: curve.EdgeCurvedArrowProgram,
          },
          /*
           * Bordered marks, one of six shapes each. Sigma ships neither: its only node program
           * is an unbordered disc, and a border is what stops a node dissolving into the links
           * crossing behind it. `@sigma/node-border` supplied the border and nothing else —
           * its geometry is `length(v_diffVector)` at every setting — so `nodeShapeProgram.ts`
           * now owns both.
           *
           * Registered under `circle`, which is sigma's *default node type* rather than a claim
           * about the mark: every node reaches this program without carrying a `type`, and the
           * shape it draws comes from the per-node `shape` attribute.
           *
           * It deliberately declares no `drawLabel`/`drawHover`: sigma prefers a program's own
           * drawers over the settings, so supplying them here would quietly discard the haloed
           * labels and the selection ring.
           */
          nodeProgramClasses: { circle: shapeProgram },
          /*
           * Everything outside the focused ego network *recedes*; nothing is erased.
           *
           * Each mark keeps its own hue and travels towards the surface instead, so the
           * context around a focus still has structure in it. Replacing the colour with a
           * flat ink — which this did — threw the categorical encoding away the moment
           * anything was selected, and on the dark canvas that ink was close enough to the
           * background that selecting one node read as deleting every other.
           *
           * `highlighted` is what routes a node through the hover canvas, which is where its
           * selection ring is drawn. See `makeSelectionRingDrawer`.
           */
          nodeReducer: (node, data) => {
            const selected = selectionRef.current.has(node)
            const { focus } = focusRef.current
            if (focus.size === 0 || focus.has(node)) {
              return selected ? { ...data, highlighted: true } : data
            }
            return {
              ...data,
              color: dimColor(String(data.color ?? ''), styleRef.current.mode, DIM_NODE),
              label: '',
            }
          },
          edgeReducer: (edge, data) => {
            const sets = focusRef.current
            if (sets.focus.size === 0) return data
            if (edgeInFocus(sets, graph.source(edge), graph.target(edge))) return data
            return {
              ...data,
              color: dimColor(String(data.color ?? ''), styleRef.current.mode, DIM_EDGE),
              label: '',
            }
          },
        })

        const refocus = (anchors: Iterable<string>) => {
          focusRef.current = focusSets(neighbourLookup(graph), anchors)
          sigma.refresh()
        }

        /*
         * --- dragging nodes ---------------------------------------------------
         *
         * Sigma ships no node dragging; this is the whole of it. `networkDrag.ts` holds the
         * arithmetic — which nodes a grab picks up, where they land — so that half is testable
         * without a GPU. What is left here is event wiring, and four things about it fail
         * silently:
         *
         *  - **The rescale box has to be pinned before the first move.** With `autoRescale`
         *    on, sigma normalises positions against the node extent and recomputes it on every
         *    refresh — so dragging one node outward rescales *every* node and the graph shrinks
         *    away under the cursor. `setCustomBBox` freezes the box for the life of this
         *    renderer, and ⤢ is what clears it: after a drag, "fit to view" has to mean "frame
         *    everything again, including what I dragged out there".
         *  - **`preventSigmaDefault` is what stops the camera panning under the drag**, because
         *    the captor emits `mousemovebody` and only afterwards reads that flag.
         *  - **…and it is also why sigma still emits a click at the end.** The captor's own
         *    drag counter (`draggedEventsTolerance`, what normally suppresses a click after a
         *    pan) is incremented *after* that same check, so it stays at zero for every drag
         *    here. `draggedAway` is our own tolerance, and `DRAG_SLOP` is the hand-tremor
         *    allowance that keeps a plain click a click.
         *  - **The end of the drag comes from the captor's `mouseup`, not from
         *    `upNode`/`upStage`**: the captor listens on the document, so releasing outside the
         *    canvas ends the drag instead of leaving a node stuck to the pointer.
         *
         * Nothing is pinned against the force layout. A running supervisor keeps moving what
         * you dropped — deliberately, since a graph big enough to still be settling is one
         * where the physics is doing the arranging; freeze it (❙❙) first, or drag once it has
         * stopped.
         */
        const positionOf = (id: string): Positioned | undefined =>
          graph.hasNode(id)
            ? {
                x: Number(graph.getNodeAttribute(id, 'x')),
                y: Number(graph.getNodeAttribute(id, 'y')),
              }
            : undefined

        /**
         * Write moved positions onto the graph.
         *
         * One node goes through `mergeNodeAttributes`, which graphology reports as a single
         * node update and sigma answers with a partial refresh of that node alone. A
         * multi-node drag goes through the bulk updater instead: one aggregate event and one
         * full re-index, which is the cheaper trade only once several nodes moved at once.
         */
        const placeNodes = (moved: Map<string, Positioned>) => {
          if (moved.size === 1) {
            for (const [id, at] of moved) graph.mergeNodeAttributes(id, at)
            return
          }
          graph.updateEachNodeAttributes(
            (id, attrs) => {
              const at = moved.get(id)
              return at ? { ...attrs, x: at.x, y: at.y } : attrs
            },
            { attributes: ['x', 'y'] },
          )
        }

        const announceMoved = () => {
          if (handMoved) return
          handMoved = true
          setMovedByHand(true)
        }

        sigma.on('downNode', ({ node, event }) => {
          draggedAway = false
          if (compactRef.current) return
          // Left button only. The captor emits `mousedown` for every button but pans on the
          // left one alone, so without this a right-click would carry a node off with it.
          const original: MouseEvent | TouchEvent = event.original
          if ('button' in original && original.button !== 0) return
          const started = beginDrag(node, selectionRef.current, positionOf, {
            graph: sigma.viewportToGraph(event),
            viewport: { x: event.x, y: event.y },
          })
          if (!started) return
          drag = started
          if (!sigma.getCustomBBox()) sigma.setCustomBBox(sigma.getBBox())
          container.style.cursor = 'grabbing'
        })
        // A press on the stage is the other way a click can begin, and it has to clear the
        // flag too — otherwise one drag would swallow the next click on empty canvas.
        sigma.on('downStage', () => {
          draggedAway = false
        })

        const endDrag = () => {
          if (!drag) return
          draggedAway = drag.moved
          drag = null
          container.style.cursor = hoveredNodeRef.current ? 'grab' : ''
        }
        sigma.getMouseCaptor().on('mouseup', endDrag)

        /*
         * --- the context menu ------------------------------------------------
         *
         * Sigma routes a right-click to exactly one of three events, so all three are taken:
         * a node, a link (only while `enableEdgeEvents` is on), or the canvas. The browser's
         * own menu is suppressed on the container — see `suppressBrowserMenu`.
         *
         * What each one anchors on is the whole decision. A node anchors on `seedsFor`, the
         * same rule the drag uses and the same one `NodeContextMenu` uses on the canvas: a
         * right-click inside the selection acts on the selection, one outside it on that node.
         * A **link** anchors on both its ends, which is what makes right-clicking a wire mean
         * something rather than being the hole in the coverage. The canvas anchors on nothing,
         * and gets the whole-graph verbs instead.
         */
        const screenPoint = (event: {
          x: number
          y: number
          original: MouseEvent | TouchEvent
        }) => {
          const original = event.original
          if ('clientX' in original) return { x: original.clientX, y: original.clientY }
          // A `contextmenu` is always a MouseEvent; this is the honest fallback rather than a
          // cast, and it costs one layout read on a gesture that happens by hand.
          const rect = container.getBoundingClientRect()
          return { x: rect.left + event.x, y: rect.top + event.y }
        }

        /**
         * Opening the menu dismisses the tooltip.
         *
         * They are summoned by the same pointer over the same mark, so without this the menu
         * comes up on top of a tooltip describing the node it is already named after.
         */
        const openMenu = (state: MenuState) => {
          setTip(null)
          setMenu(state)
        }

        /** A node in words, by the tooltip's rule: the label is usually the id. */
        const labelFor = (id: string) => {
          const row = nodeIds.indexOf(id)
          const label = row >= 0 ? nodeLabelsRef.current?.[row] : undefined
          return label && label !== id ? `${label} · ${id}` : id
        }

        sigma.on('rightClickNode', ({ node, event }) => {
          if (compactRef.current) return
          const seeds = seedsFor(node, selectionRef.current)
          openMenu({
            at: screenPoint(event),
            seeds,
            caption: seeds.length > 1 ? `${seeds.length} nodes selected` : labelFor(node),
          })
        })
        sigma.on('rightClickEdge', ({ edge, event }) => {
          if (compactRef.current) return
          const source = graph.source(edge)
          const target = graph.target(edge)
          openMenu({
            at: screenPoint(event),
            seeds: [source, target],
            caption: `${source} ${network.directed ? '→' : '–'} ${target}`,
          })
        })
        sigma.on('rightClickStage', ({ event }) => {
          if (compactRef.current) return
          openMenu({
            at: screenPoint(event),
            seeds: [],
            caption: `${nodeIds.length.toLocaleString()} nodes`,
          })
        })

        sigma.on('clickNode', ({ node }) => {
          // A drop is not a click — see `draggedAway`.
          if (draggedAway) return
          const selected = selectionRef.current
          const next = selected.has(node)
            ? [...selected].filter((id) => id !== node)
            : [...selected, node]
          onSelectionRef.current?.(next)
        })
        sigma.on('clickStage', () => {
          // Dragging a node out over empty canvas ends with a click on the stage, which would
          // otherwise clear the selection you had just finished arranging.
          if (draggedAway) return
          if (selectionRef.current.size > 0) onSelectionRef.current?.([])
        })
        // Hovering a node focuses its ego network and reports what colour and size are
        // encoding — the numbers a reader can see the *effect* of and has no other way to
        // recover. Focus overrides the selection's rather than compounding it: a hover is a
        // momentary "show me this instead", and the selection returns on leave.
        sigma.on('enterNode', ({ node, event }) => {
          hoveredNodeRef.current = node
          // The only affordance dragging gets. A node that can be picked up has to say so
          // before it is picked up, and there is nowhere else on this canvas to say it.
          if (!drag && !compactRef.current) container.style.cursor = 'grab'
          refocus([node])
          const row = Number(graph.getNodeAttribute(node, 'row'))
          if (!Number.isFinite(row)) return
          const content = describeNode(row)
          setTip({
            ...tipPlacement(sigma.getDimensions(), event, content.lines.length),
            ...content,
            kind: 'node',
          })
        })
        sigma.on('leaveNode', () => {
          hoveredNodeRef.current = null
          // Not while dragging: the pointer outruns the node it is carrying, and the cursor
          // flickering between grab and default mid-gesture reads as having dropped it.
          if (!drag) container.style.cursor = ''
          refocus(selectionRef.current)
          setTip((current) => (current?.kind === 'node' ? null : current))
        })

        sigma.on('enterEdge', ({ edge, event }) => {
          // The node is drawn on top of its links, so it is what the pointer is really on;
          // a link entering underneath must not displace its tooltip.
          if (hoveredNodeRef.current) return
          const row = Number(graph.getEdgeAttribute(edge, 'row'))
          if (!Number.isFinite(row)) return
          hoveredEdge = edge
          const content = describeEdge(row)
          setTip({
            ...tipPlacement(sigma.getDimensions(), event, content.lines.length),
            ...content,
            kind: 'edge',
          })
        })
        sigma.on('leaveEdge', () => {
          hoveredEdge = null
          setTip((current) => (current?.kind === 'edge' ? null : current))
        })
        // Sigma announces the mark once, on entry. Following the pointer from there is
        // what makes the tooltip read as belonging to the cursor rather than to a spot.
        sigma.on('moveBody', ({ event }) => {
          if (drag) {
            const viewport = { x: event.x, y: event.y }
            if (drag.moved || beyondSlop(drag, viewport)) {
              drag.moved = true
              placeNodes(dragPositions(drag, sigma.viewportToGraph(viewport)))
              announceMoved()
            }
            // Two different defaults, both wrong here: sigma's is to pan the camera, and the
            // browser's is to start a text selection across the canvas.
            event.preventSigmaDefault()
            event.original.preventDefault()
          }
          if (!hoveredEdge && !hoveredNodeRef.current) return
          setTip((current) =>
            current
              ? {
                  ...current,
                  ...tipPlacement(sigma.getDimensions(), event, current.lines.length),
                }
              : current,
          )
        })

        // A rebuild starts from sigma's default framing. When the node set is unchanged —
        // a theme flip, a re-mount — that would silently throw away a view someone had
        // deliberately framed, so it is restored instead.
        if (remembered?.camera) sigma.getCamera().setState(remembered.camera)

        // A rebuild starts with nothing hovered, so the focus is whatever the selection
        // asks for — otherwise a selected graph would come back unfocused after a restyle.
        focusRef.current = focusSets(neighbourLookup(graph), selectionRef.current)
        renderedRef.current = { graph, sigma, nodeIds, edges }
        applyStyle(renderedRef.current, styleRef.current, network.directed, isSelected)
        setLayingOut(false)

        /*
         * The force layout settles in a worker, against the graph that now exists.
         *
         * Started here rather than beside `computeLayout` because the supervisor respawns its
         * worker on every `nodeAdded`/`edgeAdded`, so starting it before the graph was built
         * would restart the layout once per node. It also stops on a timer: an unattended
         * layout that never stops keeps a worker and a render loop alive behind whatever the
         * user does next.
         */
        // Only a graph too big to settle synchronously gets a supervisor; below the
        // threshold `computeLayout` has already returned finished positions.
        /*
         * Only a graph too big to settle synchronously gets a supervisor — and never one whose
         * layout was restored, because re-settling a layout somebody worked for is exactly the
         * loss the memo exists to prevent. Re-layout (↻) is how you ask for it to move again.
         */
        // Given positions are somebody's arrangement, not a seed: settling them would undo
        // the very thing that was handed in.
        if (
          !stableGiven &&
          layout === 'forceatlas2' &&
          needsForceWorker(nodeIds.length) &&
          !remembered
        ) {
          const supervisor = await startForceLayout(graph, barnesHut, weightInfluence)
          if (cancelled || renderedRef.current?.graph !== graph) {
            supervisor.kill()
            return
          }
          renderedRef.current.supervisor = supervisor
          setSettling(true)
          settleTimer = setTimeout(() => {
            supervisor.stop()
            setSettling(false)
          }, settleDuration(iterations))
        } else {
          setSettling(undefined)
        }
      } catch (error) {
        if (cancelled) return
        setLayingOut(false)
        onErrorRef.current?.(errorMessage(error))
      }
    }

    void run()
    return () => {
      cancelled = true
      container.removeEventListener('contextmenu', suppressBrowserMenu)
      if (settleTimer) clearTimeout(settleTimer)
      const current = renderedRef.current
      if (current) {
        // Off the graph, where the supervisor has been moving them ever since: where it stopped
        // is what is worth keeping.
        rememberLayout(memoKey, {
          nodeIds: current.nodeIds,
          signature,
          positions: graphPositions(current.graph),
          camera: current.sigma.getCamera().getState(),
          // So the caption can still say so after a rebuild restores this.
          moved: handMoved,
        })
        // Killed, not stopped: a stopped supervisor keeps its worker alive.
        current.supervisor?.kill()
        current.sigma.kill()
      }
      renderedRef.current = null
      hoveredNodeRef.current = null
      focusRef.current = NO_FOCUS
      setTip(null)
      setMenu(null)
    }
  }, [
    network,
    nodeIds,
    stableGiven,
    layout,
    iterations,
    xColumn,
    yColumn,
    orientation,
    layerColumn,
    groupColumn,
    seed,
    barnesHut,
    weightInfluence,
    partition,
    springLength,
    memoKey,
    layoutNonce,
    tooBig,
    empty,
    describeEdge,
    describeNode,
    isSelected,
  ])

  // --- style: everything that must not rebuild the renderer -----------------
  useEffect(() => {
    const rendered = renderedRef.current
    if (!rendered) return
    applyStyle(rendered, style, network.directed, isSelected)
  }, [style, network.directed, isSelected])

  /*
   * Search reuses the focus machinery rather than adding a second highlight channel — but it
   * anchors on *only* the matches, with no neighbourhood. A hover asks "what does this touch?";
   * a search asks "where are these?", and pulling in neighbours would answer a question nobody
   * typed. Links touching a match still light, which is what makes a match readable in place.
   */
  // The Scatter Plot's matching (`pointSearch.ts`), so a `/pattern` means the same in both boxes.
  const matches = useMemo(() => {
    const matcher = searchMatcher(query, DEFAULT_SEARCH)
    const rows = searchHits(
      nodeIds.length,
      (row) => [nodeIds[row]!, nodeLabels?.[row] ?? ''],
      matcher,
    )
    return rows.map((row) => nodeIds[row]!)
  }, [query, nodeIds, nodeLabels])

  useEffect(() => {
    const rendered = renderedRef.current
    if (!rendered) return
    if (query.trim()) {
      const set = new Set(matches)
      focusRef.current = { anchors: set, focus: set }
    } else if (hoveredNodeRef.current === null) {
      focusRef.current = focusSets(neighbourLookup(rendered.graph), selectionRef.current)
    }
    rendered.sigma.refresh()
  }, [query, matches])

  const fitToView = useCallback(() => {
    const rendered = renderedRef.current
    if (!rendered) return
    /*
     * Unpin the rescale box a drag froze, or this frames the graph as it was *before* the
     * drag and leaves whatever was dragged outside it off screen — the one gesture that can
     * take a node beyond the box, answered by the one button whose job is to find everything.
     * `refresh` is what re-reads it: `setCustomBBox` only schedules a render.
     */
    if (rendered.sigma.getCustomBBox()) {
      rendered.sigma.setCustomBBox(null)
      rendered.sigma.refresh()
    }
    void rendered.sigma.getCamera().animatedReset({ duration: 180 })
  }, [])

  const toggleSettling = useCallback(() => {
    const supervisor = renderedRef.current?.supervisor
    if (!supervisor) return
    if (supervisor.isRunning()) {
      supervisor.stop()
      setSettling(false)
    } else {
      supervisor.start()
      setSettling(true)
    }
  }, [])

  /**
   * Stop watching and land on the settled layout.
   *
   * Runs the remaining iterations synchronously, which blocks the main thread — acceptable
   * only because it takes an explicit press. `skipToSettled` bounds it by wall clock, but at
   * ten seconds that is a backstop against an unbounded graph rather than a promise of
   * responsiveness.
   */
  const skipSettling = useCallback(() => {
    const rendered = renderedRef.current
    if (!rendered?.supervisor) return
    rendered.supervisor.stop()
    setSettling(false)
    void skipToSettled(
      rendered.graph,
      iterationsRef.current,
      barnesHutRef.current,
      weightInfluenceRef.current,
    ).then(() => {
      renderedRef.current?.sigma.refresh()
    })
  }, [])

  // A selection is read from a ref by the reducers, so it only needs a repaint — but the
  // focus it anchors has to be recomputed, unless a hover is currently overriding it.
  useEffect(() => {
    const rendered = renderedRef.current
    if (!rendered) return
    // A live search owns the focus; neither a hover nor a selection may take it back until
    // the box is cleared.
    if (hoveredNodeRef.current === null && !queryRef.current.trim()) {
      focusRef.current = focusSets(neighbourLookup(rendered.graph), selectionSet)
    }
    rendered.sigma.refresh()
  }, [selectionSet])

  if (empty) {
    return <ViewerEmpty>Network has no nodes</ViewerEmpty>
  }

  if (tooBig) {
    return (
      <ViewerEmpty>
        {network.nodes.length.toLocaleString()} nodes is more than this viewer can build a graph
        for.
        <br />
        Aggregate upstream — group connectivity by type before building the network.
      </ViewerEmpty>
    )
  }

  return (
    <div className="viewer">
      <div
        ref={containerRef}
        className="network-canvas nowheel"
        style={{ background: chartSurface(mode) }}
      />

      {!compact && (
        /*
         * Verbs, not settings. Fitting the view, re-running a layout and freezing one are
         * *actions* — they have no value to store, so they cannot live in the styling panel
         * beside the params. Finding a node is here for the same reason: it is a way of
         * looking, and it writes nothing until you press Enter.
         */
        <div className="network-strip nodrag">
          <button
            type="button"
            className="network-strip__btn"
            title="Fit the whole graph in view"
            aria-label="Fit to view"
            onClick={fitToView}
          >
            ⤢
          </button>
          <button
            type="button"
            className="network-strip__btn"
            title="Lay the graph out again"
            aria-label="Re-run layout"
            onClick={() => setLayoutNonce((n) => n + 1)}
          >
            ↻
          </button>
          {settling !== undefined && (
            <>
              <button
                type="button"
                className="network-strip__btn"
                title={
                  settling ? 'Freeze the layout where it is' : 'Let the layout keep settling'
                }
                aria-label={settling ? 'Freeze layout' : 'Resume layout'}
                aria-pressed={!settling}
                onClick={toggleSettling}
              >
                {settling ? '❙❙' : '▶'}
              </button>
              <button
                type="button"
                className="network-strip__btn"
                title="Skip the animation and land on the settled layout"
                aria-label="Skip to settled layout"
                onClick={skipSettling}
              >
                ⏭
              </button>
            </>
          )}
          <input
            className="network-strip__find"
            type="search"
            value={query}
            placeholder="Find…"
            aria-label="Find nodes"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Enter turns a search into a selection, which is the only thing here that
              // writes to the graph — and it is undoable like any other selection change.
              if (event.key === 'Enter' && matches.length > 0) onSelectionRef.current?.(matches)
              if (event.key === 'Escape') setQuery('')
            }}
          />
          {query.trim() && (
            <span className="network-strip__count">{matches.length.toLocaleString()}</span>
          )}
        </div>
      )}

      {layingOut && <div className="viewer__overlay-note">laying out…</div>}

      {tip && (
        <div
          className="network-tip"
          style={{
            left: tip.x,
            top: tip.y,
            // Anchored to the pointer with a fixed gap rather than a multiple of the box's
            // own height, which with six rows would fling it clean out of the viewer.
            transform: `translate(${tip.flip ? '-100%' : '0'}, ${
              tip.below ? `${TIP_GAP}px` : `calc(-100% - ${TIP_GAP}px)`
            })`,
          }}
        >
          <div className="network-tip__title">{tip.title}</div>
          {tip.lines.map((line) => (
            <div key={line} className="network-tip__row">
              {line}
            </div>
          ))}
        </div>
      )}

      {menu && !compact && (
        <NetworkContextMenu
          at={menu.at}
          seeds={menu.seeds}
          caption={menu.caption}
          directed={network.directed}
          selected={stableSelection.length}
          total={nodeIds.length}
          /*
           * Every command replaces the selection rather than adding to it — and since each
           * result contains its own anchors, replacing is what makes running `Select connected`
           * twice reach two hops out. Writing the selection is undoable like any other param.
           */
          onExpand={(scope: SelectScope) =>
            onSelectionRef.current?.(expandedSelection(network, menu.seeds, scope))
          }
          onSelectAll={() => onSelectionRef.current?.(nodeIds)}
          onClear={() => onSelectionRef.current?.([])}
          onCopy={() => {
            // Node order, not the order the anchors happen to be in: a list somebody pastes
            // into a segmentation viewer should not depend on which node they clicked first.
            const ids =
              menu.seeds.length > 0 ? orderByNode(network, new Set(menu.seeds)) : nodeIds
            void copyText(joinIds(ids)).catch((error) =>
              onErrorRef.current?.(errorMessage(error)),
            )
          }}
          onFit={fitToView}
          onClose={() => setMenu(null)}
        />
      )}

      <NetworkLegend
        colors={colors}
        /*
         * Node keys are otherwise unnamed — nodes being the default subject of a node-link
         * drawing — but a strip reading `1 2 3 4` with nothing saying what the numbers are is
         * the one case where that economy costs more than it saves.
         */
        {...(stableNodeColor.mode === 'component' ? { colorName: COMPONENT_CHANNEL } : {})}
        shapes={shapes}
        {...(onParamChange
          ? {
              onReshape: (label: string, shape: MarkerShape) =>
                onParamChange(
                  'nodeShapeOverrides',
                  writeOverrides({ ...(stableNodeShape.overrides ?? {}), [label]: shape }),
                ),
            }
          : {})}
        edgeColors={edgeColors}
        nodeSize={{ spec: stableNodeSize, resolved: sizes }}
        edgeWidth={{ spec: stableEdgeSize, resolved: edgeWidths }}
        compact={compact}
      />

      <div className="viewer__caption">
        <span>
          {network.nodes.length.toLocaleString()} nodes ·{' '}
          {network.edges.length.toLocaleString()} links
          {stableSelection.length > 0 && ` · ${stableSelection.length} selected`}
        </span>
        {filteredNote && !compact && (
          <span
            className="viewer__note"
            title="Removed by the Filter tab — from this node's output as well as from the drawing."
          >
            {filteredNote} filtered
          </span>
        )}
        {colors.legend?.kind === 'categorical' && colors.legend.cycled && !compact && (
          // The legend cannot say this — two identical swatches read as a mistake rather than
          // as a statement — so the caption does, exactly as the dendrogram's always has.
          <span
            className="viewer__note"
            title="More categories than the palette has colours, so two of them share a hue. Pick a bigger palette on the Node tab — tab20 gives twenty before anything repeats."
          >
            colours repeat
          </span>
        )}
        {thinned && !compact && (
          <span className="viewer__note" title="Too many labels to draw them all — zoom in.">
            labels thinned
          </span>
        )}
        {network.nodes.length > NODES_WARN && !compact && (
          // The layout is time-budgeted, so past this it stops where it got to rather than
          // where it converged. Said plainly, because a half-settled hairball otherwise reads
          // as the connectome's shape.
          <span
            className="viewer__note"
            title="More nodes than the layout budget settles: the arrangement stops where it got to, so distance between nodes means less than usual. Re-layout to keep going, or group upstream."
          >
            layout unsettled
          </span>
        )}
        {movedByHand && !compact && (
          <span
            className="viewer__note"
            title="Nodes you dragged stay where you put them for this session — the card, the inspector and this view share them — but positions are not saved with the document, so reopening the file lays the graph out again. Re-layout (↻) discards them now."
          >
            moved by hand
          </span>
        )}
        {stableGiven && !compact && (
          <span
            className="viewer__note"
            title="Positions came in on the Layout input, so the Layout setting is not being used."
          >
            layout from input
          </span>
        )}
        <button
          type="button"
          className="viewer-actions__btn nodrag"
          title="Open in Cytoscape Web"
          aria-label="Open in Cytoscape Web"
          disabled={empty}
          onClick={() => setCytoscapeOpen(true)}
        >
          ↗{!compact && <span>Cytoscape Web</span>}
        </button>
        {cytoscapeOpen ? (
          <CytoscapeDialog
            network={network}
            name={exportName}
            readPositions={() => renderedPositions(renderedRef.current)}
            onClose={() => setCytoscapeOpen(false)}
          />
        ) : null}
        <ViewerActions
          baseName={exportName}
          source={exportSource}
          compact={compact}
          onExpand={onExpand}
          onError={onError}
        />
      </div>
    </div>
  )
}

/** The positions on screen, or `undefined` while nothing is drawn — what both CX2 routes take. */
function renderedPositions(rendered: Rendered | null): Map<string, Positioned> | undefined {
  return rendered ? graphPositions(rendered.graph) : undefined
}

/**
 * Every node's position as the graph holds it — graph coordinates, sigma's y-up.
 *
 * Read off the graph rather than off whatever was computed: the supervisor and a drag both keep
 * writing here, and where the nodes are now is what the layout memo keeps and what the CX2 export
 * takes to Cytoscape Web — in graph units, not `buildSvg`'s viewport ones, so how far somebody had
 * zoomed does not leak into the file.
 */
function graphPositions(graph: Graph): Map<string, Positioned> {
  const positions = new Map<string, Positioned>()
  graph.forEachNode((id, attrs) => {
    positions.set(id, { x: Number(attrs.x), y: Number(attrs.y) })
  })
  return positions
}

/**
 * Snapshot the live view as SVG.
 *
 * Reads sigma's *display* data rather than the graph's own attributes, so the export
 * inherits whatever the reducers did — a focused selection exports focused — and takes
 * positions through the camera, so it exports the framing on screen rather than a
 * canonical one the user never chose.
 */
function buildSvg(
  rendered: Rendered | null,
  style: NetworkStyle,
  network: NetworkValue,
): SVGSVGElement | null {
  if (!rendered) return null
  const { graph, sigma, nodeIds, edges } = rendered
  const { width, height } = sigma.getDimensions()
  if (!width || !height) return null

  const minThickness = Number(sigma.getSetting('minEdgeThickness')) || 1
  // Which labels sigma actually drew, not which ones exist. Exporting every label of a
  // graph whose labels are being culled would produce a wall of overlapping text that the
  // screen never showed.
  const shownNodeLabels = sigma.getNodeDisplayedLabels()
  const shownEdgeLabels = sigma.getEdgeDisplayedLabels()

  const slot = new Map<string, number>()
  const nodes: SvgNode[] = []
  nodeIds.forEach((id) => {
    const display = sigma.getNodeDisplayData(id)
    if (!display || display.hidden) return
    const attrs = graph.getNodeAttributes(id)
    const at = sigma.graphToViewport({ x: Number(attrs.x), y: Number(attrs.y) })
    slot.set(id, nodes.length)
    nodes.push({
      id,
      x: at.x,
      y: at.y,
      radius: Math.max(1, sigma.scaleSize(display.size)),
      color: display.color,
      borderWidth: style.borderWidth,
      // Read off the graph rather than re-resolved: whatever the renderer drew is what the
      // export has to draw, which is the same rule the colours already follow.
      shape: attrs.shape as MarkerShape | undefined,
      label: shownNodeLabels.has(id) ? (display.label ?? '') : '',
    })
  })

  const svgEdges: SvgEdge[] = []
  for (const { key, row } of edges) {
    const display = sigma.getEdgeDisplayData(key)
    if (!display || display.hidden) continue
    const source = slot.get(graph.source(key))
    const target = slot.get(graph.target(key))
    if (source === undefined || target === undefined) continue
    svgEdges.push({
      source,
      target,
      width: Math.max(minThickness, sigma.scaleSize(display.size)),
      color: display.color,
      curvature: style.curvatures[row] ?? 0,
      label: shownEdgeLabels.has(key) ? (display.label ?? '') : '',
    })
  }

  const ink = CHART_INK[style.mode]
  return networkToSvg({
    width,
    height,
    nodes,
    edges: svgEdges,
    arrows: network.directed && style.arrows,
    background: chartSurface(style.mode),
    nodeLabelColor: ink.secondary,
    edgeLabelColor: ink.secondary,
    nodeBorderColor: chartSurface(style.mode),
    font: FONT,
    ...(style.colors.legend ? { legend: style.colors.legend } : {}),
    title: `Network — ${nodes.length} nodes, ${svgEdges.length} links`,
  })
}
