/**
 * Graph data model + structural operations.
 *
 * This is the serialised form: a `.coda.json` file *is* a `CodaGraph`. Keep it boring
 * and additive — old files must keep loading. Positions live here because the graph
 * file is the document; the UI owns nothing that a reload should lose.
 */

import type { DashboardLayout } from './dashboard'
import { pruneDashboard, storedDashboard, validDashboard } from './dashboard'
import { compactParams, expandParams } from './compactIds'
import { MISSING_TYPE, documentNode, placeholderParams } from './missing'
import type { ParamValues, ResolvedPort } from './node'
import { hasPortGroups, allInputPorts, inputPorts, outputPorts } from './ports'
import { currentType, getNodeDef, typesWithLoops, typesWithReferenceInputs } from './registry'
import type { CalloutTone } from './markdown'
import { CALLOUT_TONES } from './markdown'
import type { CachePolicy } from './cachePolicy'
import { validCachePolicy } from './cachePolicy'

export const GRAPH_FORMAT_VERSION = 1

export interface GraphNode {
  id: string
  /** Registered node type, e.g. "core.filterTable". */
  type: string
  position: { x: number; y: number }
  params: ParamValues
  /** User-renamed header; falls back to the definition's label. */
  title?: string
  /** Collapsed nodes hide their body and show sockets only. */
  collapsed?: boolean
  /**
   * Folds the param rows *and* the port rows away, leaving the header, any body and the footer —
   * so on a viewer the drawing gains both bands. Distinct from `collapsed`, which keeps none of
   * those; the point here is a card that has been set up and now wants to be looked at.
   *
   * Named for the params alone because that is what it folded when it was written, and the name
   * is in saved files. Read it as "the rows are folded".
   */
  paramsCollapsed?: boolean
  /** Muted nodes pass through / produce nothing, without being deleted. */
  disabled?: boolean
  /**
   * User-set card size, in flow units. Absent means "whatever the node definition asks for",
   * which is the case for every node until someone drags a corner — so this stays out of the
   * saved file unless it carries a decision.
   */
  size?: { width: number; height: number }
  /**
   * Guidance docked to the card's edge, authored by whoever generated or shared the graph.
   *
   * On the node rather than in a document-level list, which is the whole reason there is nothing
   * to keep in step: duplicate, copy/paste, `subgraphOf` and delete carry a hint with its card
   * for free, where `GraphGroup`'s membership needs an alive/claimed pass on every load. A group
   * spans nodes and has to be a document object; a hint belongs to exactly one card.
   *
   * Absent on almost every node, and that is the point — a hint is written by the Workflow
   * Wizard, a starter or a Zoo entry, or by somebody preparing a workflow to share (the node
   * menu's **Add Hint…**, through `setNodeHints`), so it stays out of a saved file unless somebody
   * put it there. Writing one *is* an edit, where dismissing one is not — see `NodeHint`.
   */
  hints?: NodeHint[]
  /**
   * The card this note is a caption of — an annotation's field, naming a node id.
   *
   * **Declared rather than inferred**, which is the whole point: an arrange never moves a note,
   * because a note is somebody's sentence about a *place*, but a caption's place is a card, and
   * left behind it ended up hundreds of units from what it describes. So the builder that places
   * a caption (`AnnotationChain.caption`, in `wizard/build.ts`) writes this, and the layout moves
   * exactly the notes that carry it (`layout/companions.ts`' `captionView`) — never a note that
   * merely happens to sit near a card.
   *
   * An id reference like a group's membership, so it has the same three places to stop naming
   * something: dropped on load and on delete when the card is not there (`pruneCaptions`), and
   * remapped by a paste or duplicate (`cloneCaptions`).
   */
  captionOf?: string
  /**
   * How long this node may answer from the data it downloaded — **Cache lifetime** on the card's
   * `cached 3d ago` label. See `core/cachePolicy.ts`.
   *
   * On the node rather than in `params` because a param is in the provenance key, and changing a
   * lifetime must not re-run anything. Absent unless somebody chose something, which is every
   * node's default and keeps it out of a saved file.
   */
  cache?: CachePolicy
}

/*
 * A hint's tone is one of `markdown.ts`'s `CALLOUT_TONES`, by name.
 *
 * **A name and not a colour**, for the reason `GROUP_COLORS` is: a `.coda.json` arrives from a
 * gist, from the Zoo, from a mailed file, and a tone spent straight into an inline `style` is a
 * CSS injection with a `--var` and a `url()` in it. These resolve to tokens in `theme.css` at
 * render time.
 *
 * The vocabulary is the callout tones, imported rather than restated — the help documents already draw
 * admonitions in exactly these three, and a second three-word list meaning the same thing is how
 * "tip" comes to be blue in one place and green in another. The stylesheet agrees by sharing one
 * `--cal`.
 */

/** Which border a hint docks to. */
export const HINT_SIDES = ['top', 'bottom'] as const
export type HintSide = (typeof HINT_SIDES)[number]

/** What an absent `NodeHint.tone` and `NodeHint.side` mean — the one spelling of each default. */
export const DEFAULT_HINT_TONE: CalloutTone = 'note'
export const DEFAULT_HINT_SIDE: HintSide = 'bottom'

/**
 * A hint with its defaults left out, so a saved file carries only decisions — spent by
 * `validHints`, so every hint a file or the editor hands over arrives in this form.
 */
function normalHint({ text, tone, side }: NodeHint): NodeHint {
  return {
    text,
    ...(tone && tone !== DEFAULT_HINT_TONE ? { tone } : {}),
    ...(side && side !== DEFAULT_HINT_SIDE ? { side } : {}),
  }
}

/** Two hint lists that draw the same boxes — an explicit default and an absent one agree. */
export function sameHints(a: readonly NodeHint[], b: readonly NodeHint[]): boolean {
  return (
    a.length === b.length &&
    a.every((h, i) => {
      const x = normalHint(h)
      const y = normalHint(b[i]!)
      return x.text === y.text && x.tone === y.tone && x.side === y.side
    })
  )
}

/**
 * A dismissable box docked to a node's top or bottom border.
 *
 * **Not a Text note, and the difference is what it is anchored to.** A note is a card of its own
 * that somebody positions; it survives being read, and it is the right home for a paragraph
 * about why a threshold is 10. A hint points at *one card* — "search for and select neurons
 * here" — so it moves when the card moves, and it goes away once it has been read. Two sentences
 * is the ceiling in practice: the box is the card's width.
 *
 * **There is no `dismissed` field, and its absence is load-bearing.** Dismissing is not an edit:
 * it must not enter the undo stack, must not mark the file dirty, and must not ride down a share
 * link and arrive pre-dismissed for the person being shown the workflow. What has been read is a
 * fact about the reader, so it lives in `localStorage` keyed on the hint's own text — see
 * `ui/hints.ts`.
 */
export interface NodeHint {
  /**
   * The prose, in the `markdown.ts` subset the Text note and the dataset blurb already render.
   *
   * The same subset rather than plain text because the copy this replaced had inline code in it
   * — `Min weight`, `LC.*` — and a hint that spelled a param name as bare prose would be naming
   * a control the reader then has to find by guessing which words were literal.
   */
  text: string
  /** Absent means `DEFAULT_HINT_TONE`. */
  tone?: CalloutTone
  /** Absent means `DEFAULT_HINT_SIDE` — under the card, where the wire out of it is not. */
  side?: HintSide
}

/**
 * No hints — the answer most `readerHints` give most of the time.
 *
 * Here rather than four times over, which is what it had become (`ui/hints.ts`,
 * `nodes/table/linkTable.ts`, `packs/annotation/bigclust.ts`, `packs/seam/suggestMerges.ts`).
 * A shared constant rather than a fresh `[]` per call because the card asks on every render to
 * decide whether to mount its hint stack at all, and `NodeDefinition.readerHints` asks for a
 * module-level constant in as many words.
 */
export const NO_HINTS: readonly NodeHint[] = []

export interface GraphEdge {
  id: string
  source: string
  sourceHandle: string
  target: string
  targetHandle: string
}

/** A wire before it is an edge, as the graph builders write one down. */
export type Wire = readonly [from: string, fromPort: string, to: string, toPort: string]

/**
 * The colours a group frame may be drawn in, by name.
 *
 * **A name and not a CSS colour**, and that is a safety property as well as a theming one. A
 * `.coda.json` arrives from a gist, from the Zoo, from a mailed file — and the frame's colour is
 * spent straight into an inline `style`, where an arbitrary string is a CSS injection with a
 * `--var` and a `url()` in it. A name off this list resolves to a token in `theme.css` at render
 * time, so the document carries a choice rather than a value, and the two themes each get the
 * hue that was validated for them (`style/colors.ts`).
 */
export const GROUP_COLORS = ['grey', 'blue', 'orange', 'green', 'pink', 'violet'] as const
export type GroupColor = (typeof GROUP_COLORS)[number]

/**
 * A frame drawn around a set of cards, and the set itself.
 *
 * Membership is a **list of node ids**, not a parent link on the node and not a rectangle. Both
 * alternatives were available and both are worse here:
 *
 *  - React Flow's own `parentId` makes a child's `position` relative to its parent, which would
 *    change the meaning of a field every saved file, the layout engine, the splice hit test and
 *    the exporters already read absolutely. Groups are decoration; they have no business
 *    re-basing the document's coordinates.
 *  - A stored rectangle would need somebody to keep it in step with the cards inside it. The box
 *    is *derived* instead (`layout/groupBounds.ts`), so a card that moves, is resized, collapses
 *    or folds its params drags the frame with it and nothing can go stale.
 *
 * **A node belongs to at most one group and groups do not nest.** So "which box owns this card"
 * always has an answer — which is what the collapse-a-group feature will need, and what an
 * overlapping model could not give it. `createGroup` enforces it by moving a node out of its old
 * group rather than refusing.
 */
export interface GraphGroup {
  id: string
  /** Members, by node id. Never empty — an emptied group is dropped, see `pruneGroups`. */
  nodeIds: string[]
  /** Drawn above the frame's top-left corner. Absent means an unnamed frame. */
  title?: string
  /** Absent means the default grey. See `GROUP_COLORS`. */
  color?: GroupColor
  /** A tint inside the frame rather than outline-only. Off by default. */
  filled?: boolean
  /** A dashed outline rather than a solid one. Off by default. */
  dashed?: boolean
  /**
   * Params of member cards to put on the folded box, in the order somebody picked them.
   *
   * A **reference, never a copy** — `{node, param}` names a card and one of its params, and the
   * control the box draws writes through the same `setParam` the card's own control does. So
   * there is one value with two editors, which is the whole feature: a folded group you can
   * still drive without unfolding it. Nothing about evaluation, the cache or the provenance key
   * changes, because nothing about the *param* changes.
   *
   * Only meaningful while `collapsed` — an expanded frame's cards carry their own controls, and
   * a second copy of one a few pixels away would be two editors for one value on screen at once.
   * Kept when the group is unfolded, so folding it again brings the same controls back.
   *
   * Goes stale the four ways a membership list does, and is checked in the same two places:
   * `validGroups` on load (a file arrives from a gist naming a param this build has never had)
   * and `pruneGroups` on delete.
   */
  exposed?: ExposedParam[]
  /**
   * Folded into one node-sized box, with its members not drawn.
   *
   * In the document, like `GraphNode.collapsed` and unlike the canvas lock: a workflow of forty
   * cards whose author folded the four boring halves is a workflow that should *arrive* folded,
   * through a saved file, a share link or a Zoo entry. Absent means expanded, which is the
   * default and what every file written before this existed meant — so this is not a case for
   * `absentMeans`.
   *
   * Nothing else about a collapsed group is stored. The box's position, its size, which wires
   * cross its boundary and what the mini-map draws are all derived from the members, for
   * `groupBox`'s reason: six things move a frame's contents and none of them knows it exists.
   * See `layout/collapse.ts`.
   */
  collapsed?: boolean
}

/** One member card's param, promoted onto the frame's folded box. See `GraphGroup.exposed`. */
export interface ExposedParam {
  /** A member of the same group. Never anything else — `validGroups` drops the rest. */
  node: string
  /** A param id declared by that node's type. */
  param: string
}

export interface CodaGraph {
  version: number
  nodes: GraphNode[]
  edges: GraphEdge[]
  /**
   * Frames drawn around sets of cards. Absent on every graph nobody has grouped anything in,
   * which is why it is optional rather than an empty array — an old file must round trip
   * byte-identically through a load and a save.
   */
  groups?: GraphGroup[]
  /**
   * The grid view of this graph: which nodes are worth looking at, and where they sit.
   *
   * In the document rather than beside it, and that is the one place this feature departs from
   * the pinned dock — which deliberately does *not* store which node is pinned, because a node
   * id means nothing in the next graph. The same argument inverts here: a dashboard is a set of
   * ids that only mean something in *this* graph, which is exactly why it belongs to it. A
   * dashboard is also the thing worth sending somebody, so it travels with the file, the share
   * link and the Zoo entry.
   *
   * Absent on every graph nobody has put a node on, for `groups`' reason: an old file must round
   * trip byte-identically. See `core/dashboard.ts` for what is allowed to be in one.
   */
  dashboard?: DashboardLayout
  /** Restored on load so a saved graph reopens where you left it. */
  viewport?: { x: number; y: number; zoom: number }
  meta?: {
    name?: string
    description?: string
    /** ISO 8601. */
    createdAt?: string
    modifiedAt?: string
    /**
     * The gist this workflow was last shared to, if it has been.
     *
     * In the document rather than beside it because that is what lets Share *update* the link
     * somebody already has instead of littering a second gist every time it is pressed. A gist
     * id is public by construction, so nothing private travels with it.
     *
     * `owner` is what makes it safe to carry: a graph you were *sent* names somebody else's
     * gist, and sharing it must create your own rather than PATCH theirs and get a 404 with
     * nothing to explain it. See `data/share/gist.ts`.
     */
    gist?: { id: string; owner?: string }
    /**
     * The shortcut whose workflow this document was opened from (`packs/shortcuts.ts`,
     * `workflow: true`), so a second visit to `coda.science/<id>` switches to it rather than
     * opening another copy. A duplicate drops it, as it drops `gist`: the copy is not the one the
     * link opened.
     */
    shortcut?: string
  }
}

export function emptyGraph(name = 'Untitled'): CodaGraph {
  return { version: GRAPH_FORMAT_VERSION, nodes: [], edges: [], meta: { name } }
}

/** The single edge feeding an input port, if any. Input ports are single-connection. */
export function edgeInto(
  graph: CodaGraph,
  nodeId: string,
  portId: string,
): GraphEdge | undefined {
  return graph.edges.find((e) => e.target === nodeId && e.targetHandle === portId)
}

/**
 * Nodes keyed by id.
 *
 * Every pass over a graph — inference, key computation, state refresh, execution — walks the
 * topological order and needs the node behind each id. Done with `find` that is a linear scan
 * per step, i.e. O(N²) per pass and several passes per keystroke.
 */
export function nodesById(graph: CodaGraph): Map<string, GraphNode> {
  const index = new Map<string, GraphNode>()
  for (const node of graph.nodes) index.set(node.id, node)
  return index
}

/** Key for the single edge feeding one input port. */
export function portKey(nodeId: string, portId: string): string {
  return `${nodeId}\u0000${portId}`
}

/**
 * The edge feeding each input port, keyed by `portKey`.
 *
 * `edgeInto` scans every edge, and is asked once per input port of every node — so building
 * this once turns O(N·P·E) into O(E). Later edges do not displace earlier ones, matching
 * `edgeInto`'s `find`, though `addEdge` already keeps input ports single-connection.
 */
export function inboundIndex(graph: CodaGraph): Map<string, GraphEdge> {
  const index = new Map<string, GraphEdge>()
  for (const edge of graph.edges) {
    const key = portKey(edge.target, edge.targetHandle)
    if (!index.has(key)) index.set(key, edge)
  }
  return index
}

/**
 * Direct neighbours of every node, in one pass over the edges.
 *
 * `dependencies`/`dependents` each filter the whole edge list and allocate four arrays, which
 * is fine for one question and quadratic inside a traversal — and these traversals run on
 * every graph mutation, several times over. Built here instead so a walk costs O(N+E) rather
 * than O(N·E).
 *
 * First-appearance order is preserved, because `topoSort` promises ties break on the graph's
 * own order and its determinism reaches a provenance key.
 */
function neighbourIndex(
  edges: readonly GraphEdge[],
  from: 'source' | 'target',
): Map<string, string[]> {
  const to = from === 'source' ? 'target' : 'source'
  const index = new Map<string, string[]>()
  for (const edge of edges) {
    const key = edge[from]
    const list = index.get(key)
    if (!list) index.set(key, [edge[to]])
    else if (!list.includes(edge[to])) list.push(edge[to])
  }
  return index
}

/** Walk a neighbour index transitively from `nodeId`, excluding the node itself. */
function closure(index: Map<string, string[]>, nodeId: string): Set<string> {
  const out = new Set<string>()
  const stack = [...(index.get(nodeId) ?? [])]
  while (stack.length) {
    const id = stack.pop()!
    if (out.has(id)) continue
    out.add(id)
    const next = index.get(id)
    if (next) stack.push(...next)
  }
  return out
}

/** Transitive downstream closure, excluding the node itself. */
export function descendants(graph: CodaGraph, nodeId: string): Set<string> {
  return closure(neighbourIndex(graph.edges, 'source'), nodeId)
}

/** Transitive upstream closure, excluding the node itself. */
export function ancestors(graph: CodaGraph, nodeId: string): Set<string> {
  return closure(neighbourIndex(graph.edges, 'target'), nodeId)
}

/**
 * The upstream closure over every edge, as a function so the index is built once for however many
 * nodes are asked about. Reference edges included, since a node whose referenced node failed is
 * refused too — and since one may point upstream (`asReference`), a node can be in its own set.
 */
export function ancestorsOf(graph: CodaGraph): (nodeId: string) => Set<string> {
  const index = neighbourIndex(graph.edges, 'target')
  return (nodeId) => closure(index, nodeId)
}

/**
 * The downstream closure along **dataflow edges only**: what a node's output reaches. A reference
 * edge may point upstream (`asReference`), and following it would reach nodes above this one.
 */
export function dataflowDescendants(graph: CodaGraph, nodeId: string): Set<string> {
  return closure(neighbourIndex(dataflowEdges(graph), 'source'), nodeId)
}

/**
 * Whether this graph could contain a loop at all — `mayHaveReferences`' twin.
 *
 * Asked before `loopRegion` or `loopsIn` walk anything, so a graph with no `For Each` in it pays
 * a `Set` lookup per node and allocates nothing. The scheduler asks once per run and the canvas
 * once per frame memo.
 */
export function mayHaveLoops(nodes: readonly GraphNode[]): boolean {
  const types = typesWithLoops()
  return types.size > 0 && nodes.some((n) => types.has(n.type))
}

/**
 * The nodes a loop re-runs — everything reachable from its begin node that is not *past* an exit.
 *
 * The walk stops **at** a `loop: 'end'` node rather than before it, and that asymmetry is the
 * whole definition. An exit folds once per pass, so it is inside; everything after it reads the
 * finished accumulation, so it is outside. Stopping *before* the exit would leave the fold
 * running once on the last element, and stopping after it would re-run the whole tail of the
 * graph per element.
 *
 * Walking forward from the begin node rather than intersecting `descendants(begin)` with
 * `ancestors(exit)` is what makes a fan-out correct: a node reachable by a path that never
 * touches an exit is in the region even when *another* path to it goes through one, and the set
 * intersection quietly drops it.
 *
 * Includes the begin node itself, because it re-runs too — emitting a different element is what
 * a pass *is*.
 */
export function loopRegion(graph: CodaGraph, beginId: string): Set<string> {
  const index = neighbourIndex(graph.edges, 'source')
  const types = nodesById(graph)
  const out = new Set<string>([beginId])
  const stack = [beginId]
  while (stack.length) {
    const id = stack.pop()!
    for (const next of index.get(id) ?? []) {
      if (out.has(next)) continue
      out.add(next)
      const type = types.get(next)?.type
      if (type === undefined || getNodeDef(type)?.loop !== 'end') stack.push(next)
    }
  }
  return out
}

/**
 * Every loop in the graph, outermost first, as `beginId → region`.
 *
 * Ordered by region size descending so a nested loop is always listed after the loop containing
 * it. The scheduler relies on that: it claims region nodes for the outermost loop it finds, and
 * an inner loop then runs *inside* each of the outer one's passes rather than being hoisted out
 * of it — which would be the same nodes re-run in the wrong order with nothing saying so.
 */
export function loopsIn(graph: CodaGraph): Array<{ beginId: string; region: Set<string> }> {
  // No `mayHaveLoops` guard: the filter below is already a single pass that allocates an empty
  // array on a loop-free graph, so the memo would only walk the nodes a second time. It earns
  // its keep where the walk it guards is the expensive part — `resolveScope`.
  const loops = graph.nodes
    .filter((n) => getNodeDef(n.type)?.loop === 'begin')
    .map((n) => ({ beginId: n.id, region: loopRegion(graph, n.id) }))
  return loops.sort((a, b) => b.region.size - a.region.size)
}

/**
 * Whether this graph could contain a reference edge at all.
 *
 * Asked before anything walks the edges, because exactly one node type in the registry declares a
 * reference input — so on every graph without one the machinery below costs a `Set` lookup per
 * node and allocates nothing. It is worth the guard: `topoSort` runs twice per keystroke and
 * `wouldCreateCycle` once per pointer move of a link drag, and both used to build a node-type
 * index and a filtered edge array whatever the graph held. Measured at 1.4 µs → 0.13 µs.
 */
function mayHaveReferences(nodes: readonly GraphNode[]): boolean {
  const types = typesWithReferenceInputs()
  return types.size > 0 && nodes.some((n) => types.has(n.type))
}

/**
 * Whether a node type's port is declared a reference — see `PortDef.reference`.
 *
 * A question about a **port**, which is what the flag is on. It was phrased about an edge, which
 * meant `wouldCreateCycle` had to fabricate one with three placeholder fields to ask about a wire
 * that did not exist yet.
 *
 * Exported for the one caller that has wires and no graph: `layout/columns.ts` places a graph
 * *before* it is assembled, so a companion can be put beside a host that is already where it
 * belongs, and it has to leave a reference out of a card's depth for `dataflowEdges`' reason.
 */
export function isReferencePort(nodeType: string | undefined, portId: string): boolean {
  if (!nodeType) return false
  const def = getNodeDef(nodeType)
  /*
   * Every arity, not this node's — there is no node here, only a type and a port id. A group
   * expanded at `max` covers every id the type could ever carry, so an id that is not in there
   * cannot be a reference at any count. See `core/ports.ts`.
   */
  return !!def && allInputPorts(def).some((p) => p.id === portId && p.reference === true)
}

/** Whether anything is wired from `nodeId`'s output `outputId`, by an ordinary or a reference wire. */
export function feedsFrom(graph: CodaGraph, nodeId: string, outputId: string): boolean {
  return graph.edges.some((edge) => edge.source === nodeId && edge.sourceHandle === outputId)
}

/**
 * The node that **names** one output of another: the first whose `reference` port is wired from
 * it, or `undefined`.
 *
 * The other direction of a reference wire, for a card that has to act on whoever reads it —
 * `seam:proofreadMerges` runs the search its `Extended` output is wired back to. Asked of the port's own
 * declaration rather than of a type id the caller would have to know: the reader says it reads
 * by reference, and that is the whole of what joins the two.
 *
 * A string or nothing, so a store selector can return it as it is (invariant 7).
 */
export function referrerOf(
  graph: CodaGraph,
  nodeId: string,
  outputId: string,
): string | undefined {
  for (const edge of graph.edges) {
    if (edge.source !== nodeId || edge.sourceHandle !== outputId) continue
    const target = graph.nodes.find((node) => node.id === edge.target)
    if (isReferencePort(target?.type, edge.targetHandle)) return edge.target
  }
  return undefined
}

/**
 * The edges that create an ordering dependency — every edge except one landing on a `reference`
 * port.
 *
 * **One filter, in the one place both the indegree count and its decrement derive from.** That is
 * not a stylistic choice: `topoSort`'s own note records the bug where the count came from
 * `graph.edges` and the decrement from `neighbourIndex`, so a target joined twice never reached
 * zero and came out `cyclic`. Filtering anywhere but here would re-introduce exactly that shape,
 * with a reference edge counted once and decremented never.
 *
 * A reference names a node rather than consuming its output — see `PortDef.reference`. It is
 * excluded here, in `wouldCreateCycle` and — through `referenceEdgeIds` — by the layout, whose
 * `arrangeScope` asks it for the same reason: a two-edge round trip is not a cycle, and ELK has
 * no way of being told so. Excluded **nowhere else**: invalidation still follows it, so
 * dropping a dataset's result still reaches the node that read its identity. That walk is
 * `descendantsOf` in `scheduler.ts` — *not* the `descendants` exported here, which has no
 * production caller. Whoever consolidates the two must keep it walking every edge.
 *
 * Returns `graph.edges` itself when nothing can be filtered, so the common graph allocates
 * nothing at all.
 */
function dataflowEdges(graph: CodaGraph): readonly GraphEdge[] {
  if (!mayHaveReferences(graph.nodes)) return graph.edges
  const types = new Map(graph.nodes.map((n) => [n.id, n.type]))
  return graph.edges.filter(
    (edge) => !isReferencePort(types.get(edge.target), edge.targetHandle),
  )
}

/**
 * The ids of every edge that names a node rather than carrying its output.
 *
 * A set rather than a predicate the caller asks per edge, because the caller is the canvas and
 * that would put a `getNodeDef` in the middle of the edge memo.
 */
export function referenceEdgeIds(graph: CodaGraph): Set<string> {
  const out = new Set<string>()
  if (!mayHaveReferences(graph.nodes)) return out
  const types = new Map(graph.nodes.map((n) => [n.id, n.type]))
  for (const edge of graph.edges) {
    if (isReferencePort(types.get(edge.target), edge.targetHandle)) out.add(edge.id)
  }
  return out
}

// ---------------------------------------------------------------------------
// Topological order
// ---------------------------------------------------------------------------

export interface TopoResult {
  /** Node ids in dependency order. Nodes inside cycles are omitted. */
  order: string[]
  /** Ids that could not be ordered because they sit on/behind a cycle. */
  cyclic: string[]
}

/**
 * Kahn's algorithm. Deterministic: ties break on the graph's node order.
 *
 * **The indegree is counted over `outgoing` rather than over `graph.edges`, and that is a fix
 * rather than a tidy-up.** `neighbourIndex` deduplicates — it answers "which nodes does this
 * one feed", which is what the closure walks need — so a pair of nodes joined by *two* wires
 * appears there once. Counting the edges instead gave the target an indegree of 2 against a
 * single decrement, so it never reached zero, never entered the order, and came out in
 * `cyclic`. Two nodes joined twice is not a cycle; it is `Paths → Network` handing over both
 * its network and its layout, or Explore's `Hits` and `Selected` arriving at one Join.
 *
 * The symptom is worth recognising because it does not look like a sort problem: the *link* is
 * allowed, since `wouldCreateCycle` is a different and correct walk, and then every column
 * picker on the target empties out — inference drops a cyclic node's types — while a result
 * cached from before the second wire went in stays on screen. So the node reads as having lost
 * its schema rather than as having been excluded from the order.
 *
 * Deriving the count from the very index that decrements it is what makes the two unable to
 * disagree again.
 */
export function topoSort(graph: CodaGraph): TopoResult {
  const outgoing = neighbourIndex(dataflowEdges(graph), 'source')

  const indegree = new Map<string, number>()
  for (const n of graph.nodes) indegree.set(n.id, 0)
  for (const [source, targets] of outgoing) {
    // An edge with a dangling end belongs to neither count; the node it names does not exist.
    if (!indegree.has(source)) continue
    for (const target of targets) {
      if (!indegree.has(target)) continue
      indegree.set(target, (indegree.get(target) ?? 0) + 1)
    }
  }

  const ready = graph.nodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).map((n) => n.id)
  const order: string[] = []
  // A cursor rather than `shift()`, which is O(N) per pop and made Kahn's own loop quadratic.
  for (let head = 0; head < ready.length; head++) {
    const id = ready[head]!
    order.push(id)
    for (const next of outgoing.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1
      indegree.set(next, remaining)
      if (remaining === 0) ready.push(next)
    }
  }

  const ordered = new Set(order)
  const cyclic = graph.nodes.filter((n) => !ordered.has(n.id)).map((n) => n.id)
  return { order, cyclic }
}

/**
 * A topological order with every reference's source moved ahead of its reader, where it can be.
 *
 * `topoSort` deliberately ignores reference edges — that is what lets a node take a dataset it
 * also feeds, and it is the right order for *running*, where the reader waits on nothing.
 * Anything that instead **writes the nodes out**, so that one node's text can name another, wants
 * the opposite. `src/export/order.ts` is that caller and holds the reasoning; this is only the
 * transformation.
 *
 * **Only a node with no dataflow inputs is lifted**, and that condition is not a precaution — it
 * is the same one that makes a reference sound, made checkable. A reference is valid because the
 * referenced node's identity comes from its params alone; a node that *consumes* something cannot
 * be written above what it consumes, and the wiring references exist for is exactly that shape:
 * `CAVE table → Update root IDs → Dataset` puts the dataset after both nodes referencing it, so
 * hoisting it above them would classify it `blocked` by its own annotations and cascade a false
 * TODO to everything downstream — the very failure the hoist was added to prevent, arrived at
 * from the other side.
 *
 * A reader left ahead of its reference is not stranded: the walk does not treat an unbound
 * reference port as blocking, and an emitter reading one falls back to the referenced node's
 * *type*, which is all a dataset reference ever promised. **Not so for a source read through
 * `NodeDefinition.asReference`**: its value is in its params, not its type, and such a node
 * consumes inputs, so it is never lifted. No node of that kind has an emitter yet; one that gets
 * one has to write the params' answer out itself.
 *
 * Relative order is preserved on both sides, so a graph with no references is untouched.
 */
export function referencesFirst(order: readonly string[], graph: CodaGraph): string[] {
  if (!mayHaveReferences(graph.nodes)) return [...order]
  const types = new Map(graph.nodes.map((n) => [n.id, n.type]))
  const referenced = new Set<string>()
  const consumes = new Set<string>()
  for (const edge of graph.edges) {
    if (isReferencePort(types.get(edge.target), edge.targetHandle)) referenced.add(edge.source)
    else consumes.add(edge.target)
  }
  const lift = (id: string): boolean => referenced.has(id) && !consumes.has(id)
  // No empty-set branch: with nothing lifted the two filters already produce an order-preserving
  // copy, and a special case for it is one more thing to read.
  return [...order.filter(lift), ...order.filter((id) => !lift(id))]
}

/**
 * Would adding source -> target introduce a cycle?
 *
 * Walks the **dataflow** edges, not all of them: a reference names a node and imposes no order,
 * so a wire that would only close a loop through one is not a loop. Without this the editor
 * refuses precisely the wiring references exist to allow.
 */
export function wouldCreateCycle(
  graph: CodaGraph,
  source: string,
  target: string,
  targetHandle: string,
): boolean {
  if (source === target) return true
  /*
   * The wire *being drawn* can itself be a reference, and then it can never close a loop — it
   * imposes no order. Without this the check refuses precisely the wiring references exist to
   * allow: `Dataset → CAVE table` is refused because `CAVE table → Dataset` already runs the
   * other way, which is the whole arrangement.
   *
   * `targetHandle` is required rather than optional. It was optional to spare three test call
   * sites, and the defaulted answer was the *wrong* one — the existing graph filtered but the new
   * wire treated as dataflow — so a caller that forgot it got a refusal reading as a real cycle.
   */
  const targetType = graph.nodes.find((n) => n.id === target)?.type
  if (isReferencePort(targetType, targetHandle)) return false
  // A cycle appears iff `source` is already reachable from `target` along dataflow edges.
  return closure(neighbourIndex(dataflowEdges(graph), 'source'), target).has(source)
}

// ---------------------------------------------------------------------------
// Mutations (pure — always return a new graph)
// ---------------------------------------------------------------------------

let idCounter = 0

/** Monotonic, collision-free within a session; prefixed so ids stay readable in files. */
export function newId(prefix = 'n'): string {
  idCounter += 1
  return `${prefix}${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

/**
 * What a node is called, for a message about it.
 *
 * The user's own title first, because that is what they are looking at on the canvas. In core
 * rather than beside the exporters that first needed it, so `core/recipes.ts` labels a slot with
 * the same rule an export refusal names a card with.
 */
export function nodeLabel(node: GraphNode | undefined): string {
  if (!node) return 'a node'
  return node.title || getNodeDef(node.type)?.label || node.type
}

/**
 * A graph's name as every surface spells it, with the default filled in.
 *
 * One definition rather than five: the toolbar, the share dialog, the browser shelf, the workflow
 * switcher and `saveWorkflow` each had `(graph.meta?.name ?? '').trim() || 'Untitled'` written
 * out, agreeing by luck. `emptyGraph`'s own default is the same word, and lives next door.
 */
export function graphName(graph: CodaGraph): string {
  return (graph.meta?.name ?? '').trim() || 'Untitled'
}

export function addNode(graph: CodaGraph, node: GraphNode): CodaGraph {
  return { ...graph, nodes: [...graph.nodes, node] }
}

export function updateNode(
  graph: CodaGraph,
  id: string,
  patch: Partial<Omit<GraphNode, 'id'>>,
): CodaGraph {
  const nodes = graph.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n))
  /*
   * The prune lives here rather than on `setNodeParam` because this is the *generic* node patch
   * and `setNodeParam` is one caller of it. The assistant writes params straight through
   * `updateNode` (`assistant/apply.ts`), so a plan that lowered a variadic node's count would
   * otherwise leave edges on ports that are no longer drawn — see `pruneDanglingEdges`.
   */
  return pruneDanglingEdges({ ...graph, nodes }, id)
}

/**
 * A node's resolved ports, looked up and expanded in one step.
 *
 * Every caller that holds a `GraphNode` needs the same three lines — find the definition, guard
 * the unregistered case, pass `node.params` — and the migration to variadic ports wrote them out
 * at a dozen sites. Three of those also hand-rolled the `side === 'output' ? … : …` branch on
 * top. An unregistered type answers with no ports, which is what every one of those sites did
 * with its `?? []`.
 *
 * Here rather than in `core/ports.ts` because that module must not value-import the registry:
 * `registry.ts` already imports it, and the cycle would be real. `graph.ts` imports both
 * already.
 */
export function nodePorts(node: GraphNode, side: 'input' | 'output'): readonly ResolvedPort[] {
  const def = getNodeDef(node.type)
  if (!def) return NO_PORTS
  return side === 'output' ? outputPorts(def, node.params) : inputPorts(def, node.params)
}

/**
 * One of a node's resolved ports by id, or undefined.
 *
 * The `.find` on top of `nodePorts` that three sites had written out identically — the wire check
 * in `inference.ts`, the drag origin, and the edge context menu. A fourth spelling had briefly
 * appeared as a `findOutputPort` in `core/ports.ts`, which is the wrong level: a caller holding a
 * `GraphNode` then has to find the definition and guard the unregistered case itself, which is
 * the triple `nodePorts` exists to absorb.
 */
export function nodePort(
  node: GraphNode,
  side: 'input' | 'output',
  portId: string,
): ResolvedPort | undefined {
  return nodePorts(node, side).find((port) => port.id === portId)
}

const NO_PORTS: readonly ResolvedPort[] = []

export function setNodeParam(
  graph: CodaGraph,
  id: string,
  paramId: string,
  value: ParamValues[string],
): CodaGraph {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) return graph
  return updateNode(graph, id, { params: { ...node.params, [paramId]: value } })
}

/**
 * Drop edges landing on ports `node` no longer has.
 *
 * A param can change a node's *port set* — see `PortGroupDef` — so lowering a comparison node's
 * dataset count from three to two leaves an edge pointing at `dataset3`, which is a socket that
 * is no longer drawn. Nothing downstream would report it: `inferGraph` and the scheduler both
 * walk the node's ports and look edges *up* by port key, so an edge on an id nobody asks about
 * is simply never read. It would sit in the file, survive a save/load round trip, and reappear
 * as a wire the moment the count went back up — carrying whatever it was wired to before.
 *
 * Here rather than in the store so the pruning is part of the same graph transform as the param
 * change, which is what makes the two undo as one step. `pruneGroups` is the precedent: a
 * mutation is responsible for the derived structure it invalidates.
 *
 * Returns the graph itself when there is nothing to do, which is every node without groups —
 * so `setNodeParam` pays one registry lookup and one boolean for the overwhelming majority.
 */
function pruneDanglingEdges(graph: CodaGraph, nodeId: string): CodaGraph {
  const node = graph.nodes.find((n) => n.id === nodeId)
  if (!node) return graph
  const def = getNodeDef(node.type)
  if (!def || !hasPortGroups(def)) return graph

  const ins = new Set(inputPorts(def, node.params).map((p) => p.id))
  const outs = new Set(outputPorts(def, node.params).map((p) => p.id))
  const kept = graph.edges.filter(
    (e) =>
      (e.target !== nodeId || ins.has(e.targetHandle)) &&
      (e.source !== nodeId || outs.has(e.sourceHandle)),
  )
  return kept.length === graph.edges.length ? graph : { ...graph, edges: kept }
}

export function removeNodes(graph: CodaGraph, ids: readonly string[]): CodaGraph {
  const dead = new Set(ids)
  // Both prunes, and both keep identity when they change nothing — see `pruneGroups`. A cell
  // naming a deleted node is the dashboard's version of a frame drawn around cards that are
  // no longer there, and it is worse: the cell is a mount site, so it would draw a header for
  // a node that cannot be found.
  return pruneDashboard(
    pruneGroups(
      pruneCaptions({
        ...graph,
        nodes: graph.nodes.filter((n) => !dead.has(n.id)),
        edges: graph.edges.filter((e) => !dead.has(e.source) && !dead.has(e.target)),
      }),
    ),
  )
}

/**
 * The same frame with a narrowed membership, and its promoted params narrowed to match.
 *
 * `exposed` may only ever name a member (`validExposed` refuses the rest on load and
 * `toggleExposedParam` at the edit), so every route that takes a card *out* of a frame has to
 * take its controls with it — a frame drawing a control for a card it no longer contains is the
 * same lie as a membership naming a node nobody can see. Written once here rather than at each
 * of them: `pruneGroups` below and `createGroup`'s exclusivity move both call it, and the
 * "delete the key rather than store an empty array" dance exists in one place.
 *
 * In `graph.ts` rather than beside the rest of the group edits because `pruneGroups` is here —
 * `groups.ts` imports this file, so the dependency cannot run the other way.
 */
export function withMembers(group: GraphGroup, nodeIds: string[]): GraphGroup {
  const members = new Set(nodeIds)
  const exposed = group.exposed?.filter((e) => members.has(e.node))
  const next: GraphGroup = { ...group, nodeIds }
  if (exposed?.length) next.exposed = exposed
  else delete next.exposed
  return next
}

/**
 * Drop every `captionOf` naming a card that is not in the graph (or the note itself). The note
 * keeps its text: the sentence is the author's, and it is an ordinary note from then on.
 *
 * `alive` is for a caller that already holds the node ids (`deserializeGraph`). Returns the graph
 * unchanged by identity when no caption needed dropping, as `pruneGroups` does.
 */
export function pruneCaptions(
  graph: CodaGraph,
  alive: { has(id: string): boolean } = new Set(graph.nodes.map((n) => n.id)),
): CodaGraph {
  let changed = false
  const nodes = graph.nodes.map((n) => {
    if (!n.captionOf || (n.captionOf !== n.id && alive.has(n.captionOf))) return n
    changed = true
    return withoutCaption(n)
  })
  return changed ? { ...graph, nodes } : graph
}

/** The node minus its `captionOf`, deleted rather than left `undefined` in a saved file. */
export function withoutCaption({ captionOf: _gone, ...rest }: GraphNode): GraphNode {
  return rest
}

/**
 * Drop group members that are not in the graph, and groups that are left with none.
 *
 * Here rather than in the store, and called from `removeNodes` rather than beside each caller,
 * because deletion arrives by four routes — the menu, the palette, React Flow's Delete key and
 * an assistant plan — and a membership list naming a node nobody can see is invisible until the
 * frame is dragged and moves fewer cards than it drew around.
 *
 * Returns the graph **unchanged by identity** when nothing needed pruning, which is what lets
 * the store's `commit` skip an undo step for a delete that touched no group.
 */
export function pruneGroups(graph: CodaGraph): CodaGraph {
  if (!graph.groups?.length) return graph
  const alive = new Set(graph.nodes.map((n) => n.id))
  let changed = false
  const groups: GraphGroup[] = []
  for (const group of graph.groups) {
    const nodeIds = group.nodeIds.filter((id) => alive.has(id))
    if (nodeIds.length === group.nodeIds.length) {
      groups.push(group)
      continue
    }
    changed = true
    // A promoted param outlives its card the same way a membership does, and worse: the frame
    // would draw a control writing to a node id nothing can look up. `withMembers` is the one
    // place that narrows both, so a dead member cannot take a live control with it and a fifth
    // route into a group cannot forget the second half.
    if (nodeIds.length > 0) groups.push(withMembers(group, nodeIds))
  }
  if (!changed) return graph
  const next = { ...graph }
  // Deleted rather than set to `undefined`: a graph nobody has grouped anything in must not
  // grow a key, so that a file round trips through a load and a save byte-identically.
  if (groups.length) next.groups = groups
  else delete next.groups
  return next
}

/**
 * Add an edge, replacing any existing edge on the same *input* port. Input ports take a
 * single connection (Blender/ComfyUI behaviour) which keeps evaluation unambiguous.
 */
export function addEdge(
  graph: CodaGraph,
  edge: Omit<GraphEdge, 'id'> & { id?: string },
): CodaGraph {
  const id = edge.id ?? newId('e')
  const kept = graph.edges.filter(
    (e) => !(e.target === edge.target && e.targetHandle === edge.targetHandle),
  )
  return { ...graph, edges: [...kept, { ...edge, id }] }
}

export function removeEdges(graph: CodaGraph, ids: readonly string[]): CodaGraph {
  const dead = new Set(ids)
  return { ...graph, edges: graph.edges.filter((e) => !dead.has(e.id)) }
}

/**
 * Move one end of an existing link.
 *
 * **The edge keeps its id**, which is the whole reason this is not a delete followed by an add.
 * A rewire is one link changing where it lands, and React Flow keys its elements by id — a
 * fresh id would remount the wire mid-gesture, dropping the reconnect drag it is part of.
 *
 * The old edge is removed *before* the add, and that ordering is load-bearing too: `addEdge`
 * evicts whatever already occupies the destination input, which is not necessarily the edge
 * being moved, so adding first would leave two edges sharing one id.
 *
 * Validity is the caller's business — see `checkConnection`, which the store runs first.
 */
export function reconnectEdge(
  graph: CodaGraph,
  edgeId: string,
  next: Omit<GraphEdge, 'id'>,
): CodaGraph {
  return addEdge(removeEdges(graph, [edgeId]), { ...next, id: edgeId })
}

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

/**
 * A graph — or a fragment of one carrying fields of its own, like a marker — as document text: the
 * one place graph JSON is written, so every writer spells a node the same way. Each node goes out
 * as `documentNode` spells it (a placeholder as the node it stands in for) with its long id
 * lists compacted (`compactIds.ts`). Indented unless `compact`, because a file is read by people.
 *
 * `serializeGraph`, a clipboard fragment and a recipe file all end here. `fragmentBody` does not
 * compact, being also an in-memory form a recipe keeps, where every reader expects a `string[]`.
 */
export function graphText<D extends { readonly nodes: readonly GraphNode[] }>(
  doc: D,
  compact = false,
): string {
  const out = { ...doc, nodes: doc.nodes.map(writtenNode) }
  return compact ? JSON.stringify(out) : JSON.stringify(out, null, 2)
}

function writtenNode(node: GraphNode): GraphNode {
  const written = documentNode(node)
  // Only params declared as id lists: a list of column names or a rename map somebody typed is
  // text a person reads in the file, whatever its entries happen to end in. A node this build does
  // not have declares nothing, and is written as it was read.
  const ids = getNodeDef(written.type)?.params?.filter((p) => p.kind === 'ids')
  if (!ids?.length) return written
  const params = compactParams(written.params, new Set(ids.map((p) => p.id)))
  return params === written.params ? written : { ...written, params }
}

/**
 * The document as JSON.
 *
 * Indented by default, because a `.coda.json` is a file people read and diff. `compact` is for
 * the share link, where the indentation is dead weight — and where the obvious spelling,
 * `JSON.stringify(JSON.parse(serializeGraph(g)))`, walks the whole document three times and
 * holds a throwaway copy of it to undo work this function had just done.
 *
 * A placeholder for a node this build does not have is written back as **the node it stands
 * in for** (`documentNode`), so a file passing through an older build comes out able to run
 * again in the build that made it — `graphText`'s, as for every writer of graph JSON.
 */
export function serializeGraph(graph: CodaGraph, options: { compact?: boolean } = {}): string {
  // The dashboard is written in its stored form, which is not the in-memory one.
  const out: Omit<CodaGraph, 'dashboard'> & { dashboard?: unknown } = {
    ...graph,
    version: GRAPH_FORMAT_VERSION,
    meta: { ...graph.meta, modifiedAt: new Date().toISOString() },
    // Overwritten in place rather than spread after, so the key keeps the position it had —
    // a dashboard that does not use tabs must round trip byte-identically. See `storedDashboard`.
    ...(graph.dashboard ? { dashboard: storedDashboard(graph.dashboard) } : {}),
  }
  return graphText(out, options.compact)
}

/**
 * A stored card size, or undefined.
 *
 * Checked rather than trusted: a zero or negative size collapses the node to nothing on the
 * canvas with no way to grab it again, which is unrecoverable from the UI.
 */
function validSize(raw: unknown): { width: number; height: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { width, height } = raw as { width?: unknown; height?: unknown }
  const w = Number(width)
  const h = Number(height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  return { width: w, height: h }
}

/**
 * Stored hints, with anything malformed dropped.
 *
 * The same lenient-but-checked pass `validSize` and `validGroups` give the rest of the file, and
 * the two checks here are the ones that matter for a document somebody was mailed. A **tone is a
 * name off `CALLOUT_TONES`** and an unknown one falls back to the default rather than reaching a
 * stylesheet — the note on the constant says why that is a safety property and not a theming
 * convenience. And an **empty hint is dropped**, because a box with nothing in it is a bar across
 * a card with a × on it and no way to tell what it was for.
 *
 * Capped at `MAX_HINTS`, which is the one thing here that is a refusal rather than a repair: the
 * stack is docked to a card's edge and a file claiming forty of them papers the canvas around a
 * node with boxes the reader has to dismiss one at a time. Silent, like a dropped group
 * membership — the document still means what it said, minus decoration.
 */
export const MAX_HINTS = 4

/**
 * Replace one node's hints — the edit behind the node menu's **Add Hint…** and the box's ✎.
 *
 * **Through `validHints`, the loader's own pass**, so a hint written in the app obeys exactly the
 * rules a hint arriving in a mailed file does: an empty one is dropped, an unknown tone never
 * reaches a stylesheet, and the stack stops at `MAX_HINTS`. A second set of rules here is how the
 * editor comes to save something the next load silently throws away.
 *
 * No hints left means **no field**, deleted rather than left as `[]`, for the reason `size` and
 * `captionOf` stay out of a saved file: the key would carry no decision. And a list that says what
 * the node already says returns the graph **by identity**, so `commit` records no undo step for a
 * Save that changed nothing.
 */
export function setNodeHints(
  graph: CodaGraph,
  id: string,
  hints: readonly NodeHint[],
): CodaGraph {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) return graph
  const kept = validHints(hints)
  if (sameHints(kept, node.hints ?? [])) return graph
  const nodes = graph.nodes.map((n) => {
    if (n.id !== id) return n
    const { hints: _old, ...rest } = n
    return kept.length ? { ...rest, hints: kept } : rest
  })
  return { ...graph, nodes }
}

/**
 * Set one node's cache lifetime, or clear it with `undefined` — the edit behind **Cache
 * lifetime**.
 *
 * Through `validCachePolicy`, the loader's own pass, for `setNodeHints`' reason. Clearing deletes
 * the field rather than leaving it `undefined`, and a choice the node already holds returns the
 * graph **by identity**, so `commit` records no undo step for picking the ticked row.
 */
export function setNodeCachePolicy(
  graph: CodaGraph,
  id: string,
  policy: CachePolicy | undefined,
): CodaGraph {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node) return graph
  const kept = validCachePolicy(policy)
  if (kept?.maxAgeMs === node.cache?.maxAgeMs) return graph
  const nodes = graph.nodes.map((n) => {
    if (n.id !== id) return n
    const { cache: _old, ...rest } = n
    return kept ? { ...rest, cache: kept } : rest
  })
  return { ...graph, nodes }
}

function validHints(raw: unknown): NodeHint[] {
  if (!Array.isArray(raw)) return []
  const hints: NodeHint[] = []
  for (const h of raw) {
    if (!h || typeof h !== 'object') continue
    const { text, tone, side } = h as Record<string, unknown>
    if (typeof text !== 'string' || !text.trim()) continue
    const named = CALLOUT_TONES.find((t) => t === tone)
    const docked = HINT_SIDES.find((s) => s === side)
    hints.push(normalHint({ text, tone: named, side: docked }))
    if (hints.length === MAX_HINTS) break
  }
  return hints
}

/**
 * A stored `meta` block, with anything malformed dropped.
 *
 * `meta` used to be a name and two timestamps that nothing did anything with but display, so
 * passing it through whole was harmless. It is not any more: `meta.gist` names a gist that
 * `updateGist` will PATCH with the user's token, and a `.coda.json` is a file people mail each
 * other. So it goes through the same lenient-but-checked pass `validSize` gives a card size —
 * known keys kept when they are the right shape, everything else dropped rather than trusted.
 */
function validMeta(raw: unknown): CodaGraph['meta'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { name, description, createdAt, modifiedAt, gist, shortcut } = raw as Record<
    string,
    unknown
  >
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const id = typeof gist === 'object' && gist ? (gist as Record<string, unknown>) : undefined
  const gistId = text(id?.['id'])
  const gistOwner = text(id?.['owner'])
  return {
    ...(text(name) !== undefined ? { name: text(name) } : {}),
    ...(text(description) !== undefined ? { description: text(description) } : {}),
    ...(text(createdAt) !== undefined ? { createdAt: text(createdAt) } : {}),
    ...(text(modifiedAt) !== undefined ? { modifiedAt: text(modifiedAt) } : {}),
    ...(gistId ? { gist: { id: gistId, ...(gistOwner ? { owner: gistOwner } : {}) } } : {}),
    ...(text(shortcut) ? { shortcut: text(shortcut) } : {}),
  }
}

export interface LoadResult {
  graph: CodaGraph
  /** Non-fatal problems: unknown node types, dropped edges, version drift. */
  warnings: string[]
}

/**
 * A recorded port id resolved against the ports a node actually has: kept where it matches, else
 * rewritten from a port's **former** id (`PortGroupDef.formerIds`, for a fixed pair that has since
 * become a repeat) — only after the live ids have all missed, so a former id that some *other*
 * port now spells live can never shadow it. Undefined when neither names a port.
 *
 * The one place a rename is followed. Exported for `core/recipes.ts`, whose slot wires name ports
 * the way an edge does; a second copy is where one of the two would stop following them.
 */
export function resolvePort(ports: readonly ResolvedPort[], id: string): string | undefined {
  if (ports.some((p) => p.id === id)) return id
  return ports.find((p) => p.formerId === id)?.id
}

/**
 * One end of a stored edge resolved against the ports the node actually has.
 *
 * Returns the port id to use, or undefined when the edge names a socket that is not there. A
 * stored handle goes through `resolvePort`; a **missing** one falls back to the node's sole port
 * where it has exactly one, and only then to the historical default — a file old enough to omit
 * handles predates any node with two ports on a side, so "the only port" is what it meant.
 */
function healHandle(
  ports: readonly ResolvedPort[],
  stored: string | undefined,
  legacy: string,
): string | undefined {
  if (typeof stored === 'string') return resolvePort(ports, stored)
  if (ports.length === 1) return ports[0]!.id
  return ports.some((p) => p.id === legacy) ? legacy : undefined
}

/**
 * Why an edge could not be attached to a port, in words a user can act on.
 *
 * Two different failures reach the same branch and they read as one if the stored handle is
 * simply interpolated: a handle naming a port that is not there, and **no handle recorded at
 * all** on a node with no single port to heal to. The second printed `no output "undefined"`,
 * which describes nothing and is surfaced verbatim by the Zoo's graph validator.
 */
function droppedHandle(
  side: 'output' | 'input',
  nodeType: string,
  nodeId: string,
  stored: string | undefined,
  ports: readonly { id: string }[],
): string {
  const where = `Dropped edge ${side === 'output' ? 'from' : 'into'} ${nodeType} (${nodeId})`
  if (typeof stored === 'string') return `${where}: the node has no ${side} "${stored}".`
  const has = ports.length === 0 ? `the node has no ${side}s` : `the node has ${ports.length}`
  return `${where}: the file does not say which ${side} the wire uses, and ${has}.`
}

/**
 * A stored node's params, with any rename followed and any `absentMeans` filled in.
 *
 * The one place "this document predates that control" is turned into a value. It is deliberately
 * **not** a general backfill of declared defaults: `findNeuronsRows.ts` records why a load-time
 * migration is the wrong tool for the ordinary case — `addNode` and `defaultParams` never come
 * through here, so it would reach saved files and miss every starter graph, fixture and test that
 * builds a node by hand, leaving two populations that behave differently.
 *
 * Reading an absent param as its default needs no pass at all: `withDefaults` does it where every
 * context is built, which reaches saved files and hand-built nodes alike.
 *
 * What it is for is the narrow case where absent and the default are *different answers*. Then
 * absence is not a value waiting to be filled in, it is a fact about when the document was
 * written, and something has to record it before the graph reaches a card — because `ParamField`
 * renders an absent param as its default and would otherwise draw a control that disagrees with
 * the query beneath it. See `ParamBase.absentMeans`.
 *
 * `formerId` is the other half and runs **first**, because the two answer the same question in
 * order: a value stored under the old id is a value, so `absentMeans` must not have already
 * decided this param was absent. It is the param-side twin of `PortGroupDef.formerIds`, and the
 * pair is why neither half of a renamed node needs a migration table in here.
 *
 * Lenient like everything else here: an unknown type has already become a placeholder by the time
 * this runs (and is never passed here), and a param the definition no longer declares survives untouched — a *renamed* one being
 * the exception, since a rename moves its value rather than leaving a second copy behind.
 */
function storedParams(raw: unknown, type: string): ParamValues {
  const params = expandParams({ ...(raw && typeof raw === 'object' ? raw : {}) })
  for (const param of getNodeDef(type)?.params ?? []) {
    // A value already under the new id wins: this document was written by a build that had it.
    if (param.formerId !== undefined && !(param.id in params) && param.formerId in params) {
      params[param.id] = params[param.formerId]!
      delete params[param.formerId]
    }
    if (param.absentMeans !== undefined && !(param.id in params)) {
      params[param.id] = param.absentMeans
    }
  }
  return params
}

/**
 * The ports each stored node of an unknown type needs, keyed by node id: the handles the file's
 * edges name on it, in the order they first appear. A handle an old file left out is recorded as
 * the historical default, which is what `healHandle` will resolve that edge to.
 *
 * Only unknown types appear, so "is this node a placeholder?" is membership here.
 */
function unknownNodePorts(
  nodes: readonly (Partial<GraphNode> | null | undefined)[],
  edges: readonly (Partial<GraphEdge> | null | undefined)[],
): Map<string, { inputs: Set<string>; outputs: Set<string> }> {
  const ports = new Map<string, { inputs: Set<string>; outputs: Set<string> }>()
  for (const n of nodes) {
    if (!n || typeof n.id !== 'string' || typeof n.type !== 'string') continue
    if (!getNodeDef(n.type)) ports.set(n.id, { inputs: new Set(), outputs: new Set() })
  }
  if (ports.size === 0) return ports
  // A `Set` keeps first-seen order, which is the order the placeholder's sockets draw in.
  for (const e of edges) {
    if (!e || typeof e.source !== 'string' || typeof e.target !== 'string') continue
    ports
      .get(e.source)
      ?.outputs.add(typeof e.sourceHandle === 'string' ? e.sourceHandle : 'out')
    ports.get(e.target)?.inputs.add(typeof e.targetHandle === 'string' ? e.targetHandle : 'in')
  }
  return ports
}

/**
 * Parse and repair a graph file. Deliberately lenient: nothing short of a file that is not a
 * graph at all fails the whole load.
 *
 * **A node of a type this build does not have is kept, as a placeholder** (`core/missing.ts`),
 * with a warning. It used to be dropped, which lost work in silence: open a file made by a newer
 * build, save it, and those cards and every wire into them were gone from the file. The
 * placeholder carries the stored type and params, and the ports its wires name — which is why
 * the edges are read for its handles before any node is built — and the writers spell it back as
 * the original.
 *
 * A stored `core.missing` node (one some writer failed to spell back) is restored to its original
 * first, so a node whose type this build *does* have loads as that node whichever way it was
 * written.
 */
export function deserializeGraph(json: string): LoadResult {
  const warnings: string[] = []
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (err) {
    throw new Error(`Not valid JSON: ${(err as Error).message}`)
  }
  if (!raw || typeof raw !== 'object') throw new Error('Graph file must be a JSON object')

  const obj = raw as Partial<CodaGraph>
  if (!Array.isArray(obj.nodes) || !Array.isArray(obj.edges)) {
    throw new Error('Graph file must contain "nodes" and "edges" arrays')
  }
  if (typeof obj.version === 'number' && obj.version > GRAPH_FORMAT_VERSION) {
    warnings.push(
      `This file uses format v${obj.version}, which is newer than this build of Coda (v${GRAPH_FORMAT_VERSION}). Some nodes may not load.`,
    )
  }

  // A stored placeholder back to its original, then a renamed type to its live id — in that
  // order, so a placeholder of a since-renamed type lands as the renamed node.
  const stored = obj.nodes.map((n) => {
    if (!n || typeof n !== 'object') return n
    const node = documentNode(n)
    const live = typeof node.type === 'string' ? currentType(node.type) : undefined
    return live && live !== node.type ? { ...node, type: live } : node
  })
  const placeholderPorts = unknownNodePorts(stored, obj.edges)

  const nodes: GraphNode[] = []
  for (const n of stored) {
    if (!n || typeof n.id !== 'string' || typeof n.type !== 'string') {
      warnings.push('Dropped a node that has no id or type.')
      continue
    }
    const ports = placeholderPorts.get(n.id)
    if (ports)
      warnings.push(
        `Node type "${n.type}" (${n.id}) is not in this build of Coda. It was kept as a placeholder.`,
      )
    // Both hoisted: each validator allocates, and the `...(f(x) ? { k: f(x) } : {})` shape pays
    // for it twice per node on every load and every paste.
    const size = validSize(n.size)
    const hints = validHints(n.hints)
    const cache = validCachePolicy(n.cache)
    nodes.push({
      id: n.id,
      type: ports ? MISSING_TYPE : n.type,
      position: {
        x: Number(n.position?.x) || 0,
        y: Number(n.position?.y) || 0,
      },
      params: ports
        ? placeholderParams(n, [...ports.inputs], [...ports.outputs])
        : storedParams(n.params, n.type),
      ...(n.title ? { title: n.title } : {}),
      ...(n.collapsed ? { collapsed: true } : {}),
      ...(n.paramsCollapsed ? { paramsCollapsed: true } : {}),
      ...(n.disabled ? { disabled: true } : {}),
      ...(size ? { size } : {}),
      ...(hints.length ? { hints } : {}),
      ...(cache ? { cache } : {}),
      // Only on a note, and only a string; whether the card it names is here is asked by
      // `pruneCaptions` below, once every node is known.
      ...(typeof n.captionOf === 'string' && getNodeDef(n.type)?.annotation
        ? { captionOf: n.captionOf }
        : {}),
    })
  }

  const alive = new Map(nodes.map((n) => [n.id, n]))
  const edges: GraphEdge[] = []
  for (const e of obj.edges) {
    if (!e || typeof e.source !== 'string' || typeof e.target !== 'string') continue
    const from = alive.get(e.source)
    const to = alive.get(e.target)
    if (!from || !to) {
      warnings.push(
        `Dropped edge ${e.source} → ${e.target} because one of its ends is missing.`,
      )
      continue
    }
    /*
     * Both handles are resolved against the node's *actual* ports rather than trusted.
     *
     * A port set can be a function of the node's params (`PortGroupDef`), so a file written by a
     * build whose `max` was higher — or edited by hand — can name a socket this node does not
     * have. Such an edge is invisible and inert: every walk looks edges up *by* port key, so
     * nothing ever asks for it, and it would sit in the document being re-saved forever and
     * reappear as a live wire if the count later rose. Dropping it with a warning is the same
     * call the missing-endpoint branch above already makes.
     *
     * The `?? 'out'` / `?? 'in'` fallbacks were load-bearing for old files that omitted the
     * handle, and were also wrong for every node whose single port is called something else. A
     * node with exactly one port on that side now heals to *that* port, which is what those
     * defaults were reaching for.
     */
    const outs = outputPorts(getNodeDef(from.type)!, from.params)
    const ins = inputPorts(getNodeDef(to.type)!, to.params)
    const sourceHandle = healHandle(outs, e.sourceHandle, 'out')
    const targetHandle = healHandle(ins, e.targetHandle, 'in')
    if (!sourceHandle) {
      warnings.push(droppedHandle('output', from.type, e.source, e.sourceHandle, outs))
      continue
    }
    if (!targetHandle) {
      warnings.push(droppedHandle('input', to.type, e.target, e.targetHandle, ins))
      continue
    }
    edges.push({
      id: typeof e.id === 'string' ? e.id : newId('e'),
      source: e.source,
      sourceHandle,
      target: e.target,
      targetHandle,
    })
  }

  const groups = validGroups(obj.groups, alive)
  // The whole map, not its keys: a cell's eligibility depends on the node's *type*.
  const dashboard = validDashboard(obj.dashboard, alive)

  return {
    // A caption naming a card this file does not hold is an ordinary note — silently, like a
    // group member that is not there: nothing is lost but a relation to something already gone.
    graph: pruneCaptions(
      {
        version: GRAPH_FORMAT_VERSION,
        nodes,
        edges,
        ...(groups.length ? { groups } : {}),
        ...(dashboard ? { dashboard } : {}),
        ...(obj.viewport ? { viewport: obj.viewport } : {}),
        ...(validMeta(obj.meta) ? { meta: validMeta(obj.meta) } : {}),
      },
      alive,
    ),
    warnings,
  }
}

/**
 * Stored group frames, with anything malformed dropped.
 *
 * The same lenient-but-checked pass `validSize` and `validMeta` give the rest of the file, and
 * for the same three reasons here. A member id whose node was dropped as an unknown type would
 * make a frame that draws around fewer cards than it moves. A colour is a *name* off
 * `GROUP_COLORS` and an unknown one falls back to the default rather than reaching a stylesheet
 * — see the note there. And a group with no members left is not a frame, it is a rectangle of
 * nothing, so it goes.
 *
 * Silent rather than warned about, unlike a dropped node: the document still means what it said,
 * minus decoration, and a warning per stale membership on a file somebody was sent would bury
 * the warnings that are about their data.
 */
function validGroups(raw: unknown, alive: ReadonlyMap<string, GraphNode>): GraphGroup[] {
  if (!Array.isArray(raw)) return []
  const groups: GraphGroup[] = []
  const claimed = new Set<string>()
  for (const g of raw) {
    if (!g || typeof g !== 'object') continue
    const { id, nodeIds, title, color, filled, dashed, collapsed, exposed } = g as Record<
      string,
      unknown
    >
    if (typeof id !== 'string' || !Array.isArray(nodeIds)) continue
    // A node in two groups cannot be drawn honestly by either — first one wins, as
    // `createGroup` would have done.
    const members = nodeIds.filter(
      (n): n is string => typeof n === 'string' && alive.has(n) && !claimed.has(n),
    )
    if (members.length === 0) continue
    for (const n of members) claimed.add(n)
    const named = GROUP_COLORS.find((c) => c === color)
    const controls = validExposed(exposed, members, alive)
    groups.push({
      id,
      nodeIds: members,
      ...(typeof title === 'string' && title ? { title } : {}),
      ...(named ? { color: named } : {}),
      ...(filled === true ? { filled: true } : {}),
      ...(dashed === true ? { dashed: true } : {}),
      ...(collapsed === true ? { collapsed: true } : {}),
      ...(controls.length ? { exposed: controls } : {}),
    })
  }
  return groups
}

/**
 * The promoted params a file may keep: a member of *this* group, and a param its type declares.
 *
 * Three checks, and each is a way a control could otherwise be drawn for something that is not
 * there. A node outside the group would put a card's control on a box that does not contain it
 * — and since a node belongs to at most one group, "member of this one" is a question with an
 * answer. A param id this build has never heard of (a file written by a newer one, or a param
 * since renamed) would draw a row with no control in it. And a duplicate would draw the same
 * control twice, which is two editors racing on one value.
 *
 * Silent, like a dropped membership: the document still means what it said, minus decoration.
 * `visibleIf` is deliberately **not** asked here — it is a function of the node's current params
 * and answers differently a keystroke later, so it belongs to the render (`collapsedView`), not
 * to the file.
 */
function validExposed(
  raw: unknown,
  members: readonly string[],
  alive: ReadonlyMap<string, GraphNode>,
): ExposedParam[] {
  if (!Array.isArray(raw)) return []
  const inGroup = new Set(members)
  const seen = new Set<string>()
  const kept: ExposedParam[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const { node, param } = entry as Record<string, unknown>
    if (typeof node !== 'string' || typeof param !== 'string') continue
    if (!inGroup.has(node) || seen.has(`${node}\u0000${param}`)) continue
    const type = alive.get(node)?.type
    const def = type ? getNodeDef(type) : undefined
    // A placeholder declares no params, but the build that has its type may — and one at its
    // default is not in the stored params either. Kept unchecked; `exposedControls` draws nothing
    // for it here, and the file keeps saying what it said.
    if (type !== MISSING_TYPE && !def?.params?.some((p) => p.id === param)) continue
    seen.add(`${node}\u0000${param}`)
    kept.push({ node, param })
  }
  return kept
}
