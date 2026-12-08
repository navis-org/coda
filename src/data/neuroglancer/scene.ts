/**
 * Neuroglancer scenes: read the one a dataset publishes, point it at a set of segments, and
 * turn it back into a URL.
 *
 * This knows nothing about neuPrint. A neuroglancer state is an artefact of the *dataset* —
 * FlyWire and CAVE publish them too — so it sits beside `precomputed/` rather than inside
 * `neuprint/`, and the neuPrint half is one endpoint call in `neuprint/nglayers.ts`.
 *
 * **A published scene is edited, never rebuilt.** The curated camera, the ROI meshes, the
 * synapse layers and the EM volume are the entire reason to reuse it; a hand-rolled state
 * would be a segmentation layer floating in space. Only what has to change is changed.
 *
 * The states are not uniform, which is why this is a module and not a template. Checked
 * against the live endpoint:
 *
 *   hemibrain:v1.2.1  `{ layers }` and nothing else — no dimensions, position or layout
 *   hemibrain:v1.1    `{ layers, badlayers }` — `badlayers` is neuPrint Explorer bookkeeping
 *   manc:v1.2.3       full state, 11 layers, `layout: "3d"`, `showSlices: false`
 *   optic-lobe:v1.1   full state, 17 layers
 *   male-cns:v0.9     full state, 38 layers, 38 kB of JSON before a single neuron is added
 *
 * Two consequences worth keeping. Datasets that publish no camera need `layout` and
 * `showSlices` supplied, or neuroglancer opens hemibrain in 4-panel with EM planes cutting
 * through the neurons. And male-CNS is the reason `layers: 'segmentation'` exists: 38 kB of
 * curated context is worth having until you want to paste the link somewhere.
 */

import type { SegmentPlacement } from '../source'
import { isSegmentId } from '../../core/ids'
import { uniqueName } from '../../core/types'
import { stableStringify } from '../../core/hash'
import type { NgCamera } from '../../core/values'

/** A neuroglancer viewer state. Opaque apart from the handful of keys touched here. */
export type NgScene = Readonly<Record<string, unknown>>

interface NgLayer {
  type?: string
  name?: string
  [key: string]: unknown
}

/**
 * Neuroglancer `dimensions` from a nanometre-per-voxel triple, or undefined unless all three are
 * finite and positive — a wrong scale silently misplaces everything, so none is guessed.
 *
 * Divided, not multiplied by 1e-9: `45 * 1e-9` is 4.5000000000000006e-8 in float64 and that
 * artefact would be serialised into the URL verbatim. `45 / 1e9` is exactly 4.5e-8. Same for 50;
 * 16, 4, 40 and 8 are unaffected either way, which is why it survived the first reading.
 */
export function nanometreDimensions(
  nm: readonly unknown[],
): Record<string, [number, string]> | undefined {
  if (nm.length !== 3) return undefined
  if (!nm.every((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
    return undefined
  }
  const [x, y, z] = nm as [number, number, number]
  return { x: [x / 1e9, 'm'], y: [y / 1e9, 'm'], z: [z / 1e9, 'm'] }
}

/**
 * The public instance to embed.
 *
 * Janelia's own Explorer links here, it sends neither `X-Frame-Options` nor a CSP
 * `frame-ancestors`, so it can be iframed — verified against the live response headers.
 */
export const DEFAULT_NEUROGLANCER_URL = 'https://neuroglancer-demo.appspot.com'

export type NgLayout = '3d' | '4panel' | 'xy-3d' | 'xy'

/** Layers to carry over from the published scene. */
export type NgLayerSet = 'all' | 'segmentation'

export interface SceneOptions {
  /** Dataset id, used to find the layer holding this dataset's neurons. */
  datasetId: string
  /** Segment (body) ids to display. */
  segments: readonly (number | string)[]
  /**
   * Per-segment `#rrggbb`. Omit for a single-colour scene and pass `segmentDefaultColor`
   * instead — a map repeating one colour 500 times is 15 kB of URL saying nothing.
   */
  segmentColors?: Readonly<Record<string, string>> | undefined
  segmentDefaultColor?: string | undefined
  layout?: NgLayout | undefined
  layers?: NgLayerSet | undefined
  /** Cross-section planes inside the 3D panel. Off unless asked for; they hide the meshes. */
  showSlices?: boolean | undefined
  /**
   * Layers to add to the published ones — what a `Neuroglancer Source` node contributes.
   *
   * **Appended, never merged in.** Order in this list is neuroglancer's draw and panel order, and
   * a published scene is somebody's curated arrangement; inserting into it would reorder theirs.
   * Added *after* `layers: 'segmentation'` has done its filtering, too: that option is about how
   * much of the *published* scene to carry, and a layer somebody wired up explicitly is not
   * published context to be trimmed.
   */
  extraLayers?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  /**
   * Where the source puts each segment — `DataSource.placeSegments`, for a scene of several
   * volumes; read for its `layer`. A segment without one, or naming a layer the scene does not
   * have, goes to the target layer as every segment otherwise does.
   */
  placements?: ReadonlyMap<string, SegmentPlacement> | undefined
  /** Segments listed but hidden, written `!id` — selected, not drawn. */
  hiddenSegments?: ReadonlySet<string> | undefined
  /**
   * The scene's own selections and colours are content, to keep and add to: a layer is written
   * only where segments are given for it, and never cleared. True for a scene somebody wrote
   * (`DatasetValue.viewerScene`); a published scene's target layer is always written, which is what
   * clears the preset selections and stray colours some publish (manc).
   */
  keepSceneSelections?: boolean | undefined
}

/**
 * Keys a published state carries that are not part of neuroglancer's own schema.
 *
 * `badlayers` is neuPrint Explorer's note-to-self about layers it knows are broken. Passing
 * it on is harmless in practice but it is not viewer state, and stripping it keeps the URL
 * honest about what it is.
 */
const NON_VIEWER_KEYS = ['badlayers']

export function layerList(scene: NgScene): NgLayer[] {
  const raw = scene['layers']
  if (!Array.isArray(raw)) return []
  return raw.filter((layer): layer is NgLayer => Boolean(layer) && typeof layer === 'object')
}

/**
 * Index of the layer holding the dataset's own neurons, as an index into `layerList`.
 *
 * Matched by name, exactly as the mesh-source resolver does: every state checked names that
 * layer after the dataset (`manc:v1.2.3`), and the *other* segmentation layers are ROI
 * shells, nuclei and cross-dataset mesh overlays — male-CNS ships thirty of them, and
 * writing neuron ids into `brain-shell` would display nothing with no visible cause.
 *
 * Falling back to the first segmentation layer keeps a differently-named state usable.
 * Returns -1 when the scene has no segmentation layer at all.
 */
export function segmentationLayerIndex(scene: NgScene, datasetId: string): number {
  const layers = layerList(scene)
  const family = datasetId.split(':')[0] ?? datasetId
  // Either flavour's type: a link written for the Seung-lab fork names a chunked-graph layer
  // `segmentation_with_graph`, and Coda's own frame is read back against that link.
  const isSegmentation = (layer: NgLayer) => SEGMENTATION_TYPES.has(String(layer.type))
  const named = layers.findIndex(
    (layer) =>
      isSegmentation(layer) && typeof layer.name === 'string' && layer.name.startsWith(family),
  )
  if (named >= 0) return named
  return layers.findIndex(isSegmentation)
}

/** The name of the layer `buildScene` writes a dataset's neurons into, where it has one. */
export function selectionLayerName(scene: NgScene, datasetId: string): string | undefined {
  const name = layerList(scene)[segmentationLayerIndex(scene, datasetId)]?.name
  return typeof name === 'string' ? name : undefined
}

/**
 * Point a published scene at a set of segments.
 *
 * Pure: the input scene is never mutated, since it is cached per dataset by the source and
 * shared by every node that asks for it.
 */
export function buildScene(published: NgScene | undefined, options: SceneOptions): NgScene {
  const base: NgScene = published ?? {}
  const layers = layerList(base)
  const target = segmentationLayerIndex(base, options.datasetId)
  /*
   * Filtered here rather than by each caller, because a caller that forgets does not lose an id
   * — it loses the viewer. See `isSegmentId` for what an unparseable one costs, and note that
   * `.map(String)` is itself one of the ways to make one: a wide `i64` cell prints `1e+21`.
   *
   * This is the chokepoint and there are two callers past it: `out.neuroglancer`, which filters
   * first so that it can *count* and say so, and `NeuroglancerProfileFrame`, which hands over
   * whatever `idText` read off a profile row — and `idText` applies no grammar by design, so a
   * relabelled table's `LC4` arrives here. Silent at this layer on purpose: `buildScene` is pure
   * and has no `ctx`, and only the node can explain a drop to somebody.
   */
  const segments = options.segments.map(String).filter(isSegmentId)

  // The layer each segment goes in: its own where the source placed it, the target otherwise.
  const indexByName = new Map<string, number>()
  layers.forEach((layer, index) => {
    if (layer.type === 'segmentation' && typeof layer.name === 'string') {
      if (!indexByName.has(layer.name)) indexByName.set(layer.name, index)
    }
  })
  const byLayer = new Map<number, string[]>()
  for (const segment of segments) {
    const named = options.placements?.get(segment)?.layer
    const index = (named !== undefined ? indexByName.get(named) : undefined) ?? target
    const list = byLayer.get(index)
    if (list) list.push(segment)
    else byLayer.set(index, [segment])
  }
  const colors = options.segmentColors
  const hide = options.hiddenSegments

  const keep = options.keepSceneSelections === true
  // Every id a scene somebody wrote already shows, in any layer: a given segment is not added again.
  const sceneIds = new Set(
    keep
      ? layers
          .filter((layer) => isSegmentationType(layer.type))
          .flatMap((layer) =>
            readableEntries(layer['segments']).map((e) => segmentEntry(e)!.id),
          )
      : [],
  )
  const decorated = layers.map((layer, index) => {
    // A scene somebody wrote has every segmentation layer read, so none passes unchecked.
    if (keep ? !isSegmentationType(layer.type) : index !== target && !byLayer.has(index)) {
      return layer
    }
    const own = byLayer.get(index) ?? []
    // Read only for segments that passed the grammar, so a colour keyed by an id neuroglancer could
    // not parse never reaches a layer.
    const ownColors =
      colors && Object.fromEntries(own.flatMap((id) => (colors[id] ? [[id, colors[id]]] : [])))
    const written = (ids: readonly string[]) =>
      ids.map((id) => (hide?.has(id) ? `${HIDDEN_PREFIX}${id}` : id))
    if (!keep) {
      return {
        ...layer,
        segments: written(own),
        // Explicitly cleared rather than left behind: manc publishes a `segmentColors` entry
        // for one body, which would otherwise survive as a stray colour nobody chose.
        segmentColors: ownColors ?? {},
        ...(options.segmentDefaultColor
          ? { segmentDefaultColor: options.segmentDefaultColor }
          : {}),
      }
    }
    /*
     * A scene somebody wrote keeps what its layer shows — the ids neuroglancer can read, as this
     * function's chokepoint asks of every id — and the given segments join it, an id it lists
     * hidden (`!id`) counting as there, in whichever layer. Its colours and hidden state win, a
     * Control wire's included; a given segment takes the card's colour,
     * or the card's default as a colour of its own, never as the layer's default, which would
     * recolour every segment the scene left uncoloured.
     */
    const kept = readableEntries(layer['segments'])
    const added = own.filter((id) => !sceneIds.has(id))
    if (added.length === 0 && !('segments' in layer) && !('segmentColors' in layer))
      return layer
    const addedColors = Object.fromEntries(
      added.flatMap((id) => {
        const colour = colors?.[id] ?? options.segmentDefaultColor
        return colour ? [[id, colour]] : []
      }),
    )
    return {
      ...layer,
      segments: [...kept, ...written(added)],
      segmentColors: { ...addedColors, ...readableColors(layer['segmentColors']) },
    }
  })

  /*
   * `neurons only`: a published scene keeps its neuron layer and the layers given segments. A
   * scene somebody wrote keeps every layer that is its content — segmentation and local points —
   * and drops only the rest (EM, remote annotations): its other layers are the question.
   */
  const kept =
    options.layers !== 'segmentation'
      ? decorated
      : options.keepSceneSelections
        ? decorated.filter(
            (layer) =>
              isSegmentationType(layer.type) ||
              (layer.type === 'annotation' && isLocalSource(layer['source'])),
          )
        : target >= 0
          ? decorated.filter((_, index) => index === target || byLayer.has(index))
          : decorated

  const scene: Record<string, unknown> = { ...base }
  for (const key of NON_VIEWER_KEYS) delete scene[key]

  scene['layers'] = [...kept, ...withUniqueNames(options.extraLayers ?? [], kept)]
  scene['layout'] =
    options.layout ?? (typeof base['layout'] === 'string' ? base['layout'] : '3d')
  scene['showSlices'] =
    options.showSlices ?? (typeof base['showSlices'] === 'boolean' ? base['showSlices'] : false)

  /*
   * Two defaults a published scene gets wrong for an *embedded* viewer, overridden rather than
   * offered as options because there is no version of these worth opting into.
   *
   * The axis lines are drawn through the middle of the volume and read as anatomy at a glance.
   * And MANC and male-CNS both publish `selectedLayer.visible: true`, which opens the layer
   * side panel over a third of a card already smaller than the browser window those states
   * were framed for.
   *
   * Neither is in `SCENE_PATCH_KEYS`, and that is the point: they are *opening* defaults, so a
   * later update merges without slamming shut a panel the user has since opened.
   */
  scene['showAxisLines'] = false
  const selected = base['selectedLayer']
  if (selected && typeof selected === 'object') {
    // Keep the panel's width and which layer it points at; only force it shut.
    scene['selectedLayer'] = { ...(selected as Record<string, unknown>), visible: false }
  }

  return scene
}

/**
 * The scene with neuroglancer's layer bar — the strip of layer chips along the top — shown or
 * hidden.
 *
 * Which one is a fact about the *embed*, not the scene: hidden unless the caller asks for it.
 * Hence not a `buildScene` option — the scene is also the link ↗ and ⧉ hand out, and whoever opens
 * that in a tab of its own has the room. So `NeuroglancerViewer` applies this to what it points the
 * *frame* at and nothing else, and a loaded frame whose setting changes is flipped with
 * `layerPanelPatch`.
 *
 * Shown means the key is *removed*, not set to true: a full navigation resets first, so absent is
 * neuroglancer's own default, and an untouched scene comes back as itself. That matters for a resumed
 * state, which carries whatever the frame was last sent.
 *
 * `showLayerPanel` is the only entry `uiControlVisibility` has in the viewer state (the other
 * `show*` controls are constructor options). Checked against the deployed bundles: the demo
 * deployment and spelunker restore it as state; `ngl.flywire.ai` has the control only as a
 * constructor option, so there the key is ignored and the bar stays. That is the whole of the
 * degrade — an unknown top-level key is skipped, not refused.
 */
export function withLayerPanel(scene: NgScene, shown: boolean): NgScene {
  const { uiControlVisibility: ui, ...rest } = scene
  if (shown && ui === undefined) return scene
  const others = ui && typeof ui === 'object' && !Array.isArray(ui) ? { ...ui } : {}
  if (!shown) return { ...rest, uiControlVisibility: { ...others, showLayerPanel: false } }
  delete (others as Record<string, unknown>)['showLayerPanel']
  return Object.keys(others).length > 0 ? { ...rest, uiControlVisibility: others } : rest
}

/**
 * The layer bar's setting as `#!+` patch content. Explicit either way, unlike `withLayerPanel`: a
 * merge leaves an absent key alone, so omitting it would keep a hidden bar hidden after it is
 * asked for.
 */
export function layerPanelPatch(shown: boolean): NgScene {
  return { uiControlVisibility: { showLayerPanel: shown } }
}

/**
 * Extra layers renamed where they would collide with something already in the scene.
 *
 * Neuroglancer keys layers by name and a duplicate is not a merge — the second one wins and the
 * first becomes unreachable, silently. Names here are whatever somebody typed on a node card, so
 * a scene that already publishes `segmentation` and a datasource left on its default is not an
 * unusual case; it is the first one anybody will hit.
 *
 * Suffixed rather than refused, because the name is a label rather than an identity: nothing
 * downstream looks a layer up by it except `ownedLayerNames`, which reads the name back off the
 * scene this produced.
 *
 * The suffixing itself is `uniqueName` from `core/types.ts`, which calls itself "the one statement
 * of Coda's collision rule" and records that the two hand-rolled copies before it had already
 * parted company on the case that matters. A third loop here would be the same bet again for the
 * sake of a space instead of an underscore.
 */
function withUniqueNames(
  extras: ReadonlyArray<Readonly<Record<string, unknown>>>,
  kept: readonly NgLayer[],
): Array<Record<string, unknown>> {
  const taken = new Set(
    kept.map((layer) => layer.name).filter((name): name is string => typeof name === 'string'),
  )
  return extras.map((layer) => {
    const wanted = typeof layer['name'] === 'string' && layer['name'] ? layer['name'] : 'layer'
    return { ...layer, name: uniqueName(taken, wanted) }
  })
}

/**
 * A viewer URL for a scene.
 *
 * Neuroglancer reads its whole state from the fragment, which is why this needs no server
 * and no CORS: the bytes never leave the browser until the iframe navigates. The JSON is
 * percent-encoded because a raw state contains `#` (every colour) and `"`.
 *
 * This is the *replacing* form: neuroglancer calls `reset()` before restoring it, so it
 * discards the camera, the panel layout and every runtime tweak. Use `scenePatchUrl` for an
 * update to a viewer someone is already looking through.
 */
/**
 * Which deployment to open, given what somebody chose and what the dataset asks for.
 *
 * One resolver because there are two consumers and they had already drifted: `out.neuroglancer`
 * learned to prefer the dataset's own viewer and `NeuroglancerProfileFrame` did not, so the
 * Profile 3D tile on a CAVE dataset drew the EM volume with no segmentation in it — precisely
 * the failure `DatasetInfo.viewerSite` exists to prevent, on the other one of its two callers.
 *
 * Empty means the dataset's own, then the built-in default, which `sceneUrl` applies. A CAVE
 * segmentation is `graphene://middleauth+…`, which only a spelunker-flavoured viewer
 * authenticates. Where the *card* embeds instead — Coda's own copy, by default — is `frameTarget`.
 */
export function viewerBaseFor(
  chosen: string | undefined,
  viewerSite: string | undefined,
): string {
  return chosen?.trim() || viewerSite || ''
}

/**
 * Coda's own copy of neuroglancer (`neuroglancer.html`, beside the page this runs in), or
 * undefined where there is no page — the MCP server, a Node script, a test.
 *
 * The only deployment whose frame reports back: the neurons somebody double-clicks reach
 * `Selected` only from here, which is why the card embeds it by default (`frameTarget`). It is
 * Spelunker, so `viewerKind` reads it as spelunker-flavoured and a CAVE segmentation gets the
 * `middleauth+` prefix it needs.
 */
export function selfHostedViewer(): string | undefined {
  if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return undefined
  return new URL(SELF_HOSTED_PAGE, location.href).href
}

const SELF_HOSTED_PAGE = './neuroglancer.html'

/**
 * Which flavour of neuroglancer a deployment is, because they disagree about one prefix.
 *
 * `middleauth+` on a graphene source is **not** universal, which is what this used to assume.
 * It is spelunker's, and caveclient says so in a fork nothing in the transcription noticed:
 * `output_map` routes `"neuroglancer"` to `format_graphene` (plain) and
 * `"cave-explorer"`/`"spelunker"` to `format_verbose_graphene` (prefixed), and
 * `build_neuroglancer_url` sets `auth_text = ""` for `seunglab` against `"middleauth+"` for the
 * rest. A seunglab-flavoured viewer runs its own login and **refuses** the prefix; a spelunker
 * one needs it or the segmentation layer is present and empty.
 *
 * caveclient decides by fetching `<viewer>/version.json` — 404 on a seunglab fork, 200 on the
 * others. Coda cannot: measured against both deployments, **that endpoint sends no
 * `Access-Control-*` headers at all**, so a browser can never read it. Hence a table, which is
 * also what makes the answer synchronous everywhere it is needed.
 *
 * Unknown is read as spelunker, deliberately: the seunglab fork is a small enumerable set of
 * lab deployments, where anything built on google's neuroglancer since is the other one — and
 * `out.neuroglancer`'s `Viewer type` is the escape hatch for a host this table has not met.
 */
export type ViewerKind = 'spelunker' | 'seunglab'

/**
 * Deployments running the Seung-lab fork, **measured rather than assumed** — each 404s on
 * `version.json`, which is caveclient's own test:
 *
 *   ngl.flywire.ai             404  seunglab
 *   neuroglancer.neuvue.io     404  seunglab   (caveclient's own `fallback_ngl_url`)
 *   neuroglancer.bossdb.io     404  seunglab
 *   spelunker.cave-explorer.org 200 spelunker
 *   ngl.cave-explorer.org      200  spelunker
 *   ngl.microns-explorer.org   200  spelunker
 *   neuroglancer-demo.appspot.com 200 spelunker  (`DEFAULT_NEUROGLANCER_URL`)
 *
 * `ngl.cave-explorer.org` is on that list for a reason: it was guessed into the seunglab set on
 * the strength of its name and is not one. The names do not tell you.
 *
 * `ngl.flywire.ai` is the entry that matters — it is `flywire_fafb_public`'s published
 * `viewer_site`, so it is what a FlyWire Neuroglancer node opens with nothing configured.
 */
export const SEUNGLAB_HOSTS: ReadonlySet<string> = new Set([
  'ngl.flywire.ai',
  'neuroglancer.neuvue.io',
  'neuroglancer.bossdb.io',
])

/**
 * Ask this about the deployment somebody chose, never about a same-origin proxy path — `/ng` is
 * a path on *this* origin and names no deployment at all. `NeuroglancerViewer` is the one caller
 * that rewrites a base for proxying, and it passes the kind of the base it started from rather
 * than of the path it produced.
 */
export function viewerKind(viewerBase: string | undefined): ViewerKind {
  let host: string
  try {
    host = new URL(viewerRoot(viewerBase)).hostname
  } catch {
    return 'spelunker'
  }
  return SEUNGLAB_HOSTS.has(host) ? 'seunglab' : 'spelunker'
}

/**
 * A graphene source carrying the prefix this viewer wants, and not the one it does not.
 *
 * Normalising rather than only adding, so the answer does not depend on what the source
 * happened to arrive as: a published state somebody hand-wrote, or a datastack that names its
 * segmentation with the prefix already on it, both come out right. Only `graphene://` is
 * touched — caveclient prefixes `precomputed://` sources only for the annotation and
 * segment-property URLs CAVE serves itself, and neither appears in a scene built here.
 */
function grapheneFor(source: string, kind: ViewerKind): string {
  const rest = source.slice(GRAPHENE.length).replace(/^middleauth\+/, '')
  return kind === 'seunglab' ? `${GRAPHENE}${rest}` : `${GRAPHENE}middleauth+${rest}`
}

const GRAPHENE = 'graphene://'

/**
 * What a segmentation layer is *called*, which the two flavours also disagree about.
 *
 * The Seung-lab fork has a layer type of its own for a chunked-graph source —
 * `segmentation_with_graph`, carrying the proofreading tools a plain segmentation has no use
 * for — and it warns when it is handed a graphene source under the plain name:
 *
 *     The layer specification for graphene://… is deprecated.
 *     Key 'layerType' must be 'segmentation_with_graph'. Please reload this page.
 *
 * That banner sits along the bottom of the viewer and only a **document reload** clears it, so
 * on a node card it costs a real share of the drawing until somebody reloads the whole app.
 *
 * `nglui` is the reference and its rule is the source scheme rather than the datastack:
 * `_smart_add_segmentation_layer` builds a `ChunkedgraphSegmentationLayer` (which is
 * `type="segmentation_with_graph"`) for a `graphene://` source and a plain `SegmentationLayer`
 * for `precomputed://`. Mainline knows no such type, and nglui 4.x — which targets spelunker
 * only — emits `segmentation` throughout, so this normalises **both** ways for the reason the
 * prefix does: a scene parsed back out of a seunglab URL and re-sent to a spelunker viewer
 * would otherwise carry a layer type that viewer cannot construct.
 */
const GRAPHENE_LAYER_TYPE: Readonly<Record<ViewerKind, string>> = {
  seunglab: 'segmentation_with_graph',
  spelunker: 'segmentation',
}

/** `nglui`'s own `SEGMENTATION_LAYER_TYPES`: the two names one layer can be going under. */
const SEGMENTATION_TYPES: ReadonlySet<string> = new Set(Object.values(GRAPHENE_LAYER_TYPE))

/** Whether a layer `type` is a segmentation layer, in either flavour's spelling. */
export const isSegmentationType = (type: unknown): boolean =>
  SEGMENTATION_TYPES.has(String(type))

/**
 * The scene as this particular viewer needs it.
 *
 * Applied here rather than where the scene is built, because the prefix is a fact about the
 * **viewer** and the scene is assembled before anybody has chosen one — `caveScene` runs inside
 * `fetchViewerScene`, which a `DataSource` answers with no idea which deployment the node will
 * open. Both URL builders funnel through it so the two cannot drift, which is the reason
 * `viewerBaseFor` exists one function up.
 */
function sceneForViewer(scene: NgScene, kind: ViewerKind): NgScene {
  const layers = scene.layers
  if (!Array.isArray(layers)) return scene
  return {
    ...scene,
    layers: layers.map((layer) => layerForViewer(layer as NgLayer, kind)),
  }
}

/**
 * One layer as this viewer needs it, in one pass: a graphene source's prefix and layer type, then
 * the volume's bounding box off.
 *
 * **The graphene half** reads the source whichever spelling it arrives in — a scene re-sent from a
 * link already carries `{ url, … }` — and settles a bare URL. Only a graphene layer:
 * `precomputed://` is prefixed by caveclient for the annotation and segment-property URLs CAVE
 * serves itself, neither of which a scene built here carries, and the layer *type* is a fact about
 * a chunked-graph source specifically.
 *
 * **The bounds half** writes `bounds: false` explicitly on every source of an image or segmentation
 * layer, not only where a state said `true`: a bare URL, or a `{ url }` with no subsources, gets
 * neuroglancer's default subsources, and `bounds` is among them (measured: hemibrain's segmentation
 * draws the box as a bare URL and does not with `bounds: false`). So a bare URL becomes
 * `{ url, subsources: { bounds: false } }`, every other default left on. **Not for the Seung-lab
 * fork**, whose older format is not known to take the object spelling — it gets the bare URL — and
 * not for annotation or other layers, which have no such subsource.
 */
function layerForViewer(layer: NgLayer, kind: ViewerKind): NgLayer {
  let out = layer
  const url = Array.isArray(layer.source) ? undefined : layerSourceUrl(layer.source)
  if (url?.startsWith(GRAPHENE)) {
    out = {
      ...layer,
      // Settled to the bare URL; the bounds half below spells it as an object where it may.
      source: grapheneFor(url, kind),
      // Left alone unless it is already a segmentation under one of its two names — an image
      // layer is not turned into one by having a source this recognises.
      type: SEGMENTATION_TYPES.has(String(layer.type)) ? GRAPHENE_LAYER_TYPE[kind] : layer.type,
    }
  }
  if (kind === 'seunglab' || !BOUNDED_TYPES.has(String(out.type)) || !('source' in out))
    return out
  return { ...out, source: boundsOff(out.source) }
}

/** The layer types whose sources carry a `bounds` subsource: a volume's. */
const BOUNDED_TYPES: ReadonlySet<string> = new Set(['image', ...SEGMENTATION_TYPES])

/**
 * Every URL a layer source names, whichever spelling: a bare URL, `{ url, subsources }` (the form a
 * link takes once the bounds are off), or a list of either. `nglayers.ts` reads published layers
 * through it too.
 */
export function layerSourceUrls(source: unknown): string[] {
  return (Array.isArray(source) ? source : [source]).flatMap((item) => {
    const url = typeof item === 'string' ? item : (item as { url?: unknown } | null)?.url
    return typeof url === 'string' && url ? [url] : []
  })
}

/** The first URL a layer source names. */
export function layerSourceUrl(source: unknown): string | undefined {
  return layerSourceUrls(source)[0]
}

function boundsOff(source: unknown): unknown {
  if (Array.isArray(source)) return source.map(boundsOff)
  if (typeof source === 'string') return { url: source, subsources: { bounds: false } }
  if (!source || typeof source !== 'object') return source
  const given = (source as { subsources?: unknown }).subsources
  const subsources = given && typeof given === 'object' ? given : {}
  return { ...source, subsources: { ...subsources, bounds: false } }
}

export function sceneUrl(
  viewerBase: string | undefined,
  scene: NgScene,
  kind: ViewerKind = viewerKind(viewerBase),
): string {
  const state = sceneForViewer(scene, kind)
  return `${fragmentBase(viewerBase)}#!${encodeURIComponent(JSON.stringify(state))}`
}

/**
 * What a scene fragment is appended to: the root with a `/` after it, unless the viewer is a
 * *page* (`…/neuroglancer.html`, Coda's own copy). `…/neuroglancer.html/` names nothing, and a
 * server with an SPA fallback answers it with whatever app it serves — here, Coda itself, which
 * then reads the fragment as one of its own share links.
 */
function fragmentBase(viewerBase: string | undefined): string {
  const root = viewerRoot(viewerBase)
  return /\/[^/]+\.html?$/i.test(root) ? root : `${root}/`
}

/** Viewer instance a URL is built against, normalised: no trailing slash, no fragment. */
function viewerRoot(viewerBase: string | undefined): string {
  return (viewerBase?.trim() || DEFAULT_NEUROGLANCER_URL)
    .replace(/#.*$/, '')
    .replace(/\/+$/, '')
}

/**
 * The keys an update is allowed to carry — deliberately just the one.
 *
 * Everything else in a scene belongs to whoever is looking through the viewer, and a merge
 * leaves absent keys alone, so the shorter this list is the more of their session survives an
 * edit upstream. It is also a *stability* budget, not only a courtesy one.
 *
 * `layout` used to be here and was removed after a report of neuroglancer erroring under rapid
 * updates — a cascade of "can't access property 'generation' of undefined" ending in
 * `Error restoring property "layout"`, which names this exact key. Restoring `layers` tears
 * down and rebuilds every layer, and restoring `layout` in the same pass rebuilds the panels
 * that hold references to them; doing both while the user is interacting is asking the two to
 * race. Sending only `layers` takes the named property out of the update path entirely.
 *
 * The cost is that `layout` and `showSlices` now fall into `sceneIdentity`, so changing either
 * re-navigates instead of merging and the camera returns to the published framing. That is the
 * right trade: they are structural, they change rarely, and a selection change — the thing that
 * happens constantly — is what has to stay cheap.
 */
export const SCENE_PATCH_KEYS = ['layers'] as const

/**
 * An update for a viewer that is already open, as neuroglancer's `#!+` merge form.
 *
 * The plain `#!` form resets first, so changing a selection threw away the framing someone
 * had just set up — the complaint this exists to answer. `#!+` restores *over* the current
 * state instead: keys it does not mention keep their live values. Verified against the
 * deployed viewer, camera included.
 *
 * **`layers` must be the whole list.** The merge is per top-level key, not per layer: a patch
 * naming only the segmentation layer deletes the EM volume and every ROI mesh beside it.
 * Confirmed the hard way — it is the one thing about this that looks like it should work.
 *
 * The corollary is what a patch *cannot* preserve: per-layer state the viewer owns, like a
 * visibility toggle or a randomised colour seed, is rebuilt from what is sent here.
 */
export function scenePatchUrl(
  viewerBase: string | undefined,
  scene: NgScene,
  kind: ViewerKind = viewerKind(viewerBase),
  /** Keys sent verbatim beside the owned ones — `layerPanelPatch`, riding along with a selection. */
  extra?: NgScene,
): string {
  // Through the same rewrite as a full navigation: `layers` is the one key a patch carries, so
  // it carries the sources, and a merge sending the wrong prefix breaks the segmentation exactly
  // as a navigation would.
  const state = sceneForViewer(scene, kind)
  const patch: Record<string, unknown> = {}
  for (const key of SCENE_PATCH_KEYS) {
    if (state[key] !== undefined) patch[key] = state[key]
  }
  return patchUrl(viewerBase, { ...patch, ...extra })
}

/** A `#!+` merge URL carrying exactly `patch` — no key picking, no source rewrite. */
export function patchUrl(viewerBase: string | undefined, patch: NgScene): string {
  return `${fragmentBase(viewerBase)}#!+${encodeURIComponent(JSON.stringify(patch))}`
}

/**
 * Nanometres per unit of a scene's global coordinate space, from its own `dimensions`.
 *
 * Undefined unless all three axes are present and in metres — the only unit these scenes use,
 * and the one a guess would silently get wrong by a factor of a thousand.
 *
 * What it is for: neuroglancer's camera `position` is in the global space's units, and every
 * caller who wants to point a camera has nanometres — a contact point, a window centre, a
 * synapse. A scene that declares no dimensions converts nothing, because a camera at the wrong
 * scale looks exactly like a camera at the right one somewhere else.
 */
export function sceneVoxelNm(scene: NgScene): [number, number, number] | undefined {
  const dimensions = scene['dimensions']
  if (!dimensions || typeof dimensions !== 'object') return undefined
  const read = (axis: string): number | undefined => {
    const entry = (dimensions as Record<string, unknown>)[axis]
    if (!Array.isArray(entry) || entry.length !== 2) return undefined
    const [size, unit] = entry as [unknown, unknown]
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return undefined
    return unit === 'm' ? size * 1e9 : undefined
  }
  const [x, y, z] = [read('x'), read('y'), read('z')]
  return x !== undefined && y !== undefined && z !== undefined ? [x, y, z] : undefined
}

/**
 * The part of a scene a patch cannot change, as a comparable string.
 *
 * Two scenes with the same identity describe the same *place* — same dataset, same published
 * camera — so an update between them can be merged. A different identity means the viewer is
 * being pointed somewhere else, where keeping the old framing would leave you staring at
 * empty space next to the volume you asked for.
 */
export function sceneIdentity(scene: NgScene): string {
  const rest: Record<string, unknown> = {}
  const skip = new Set<string>(SCENE_PATCH_KEYS)
  for (const key of Object.keys(scene).sort()) {
    if (!skip.has(key)) rest[key] = scene[key]
  }
  return JSON.stringify(rest)
}

/**
 * The keys a state's camera lives in (`NgCamera`): where it looks and how far out. A strict subset
 * of the frame's saved view (`VIEW_KEYS` in `frameMessage.ts`), which also keeps the layout,
 * orientations and depths: those stay in a scene `withoutCamera` returns, so a scene that changes
 * them still navigates.
 */
const CAMERA_KEYS = ['position', 'projectionScale', 'crossSectionScale'] as const

/** A finite number above zero. */
export const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

/** A state's camera, the keys it has that are readable. */
export function sceneCamera(scene: NgScene): NgCamera {
  const position = scene['position']
  return {
    ...(isNumberList(position) && position.length > 0 ? { position } : {}),
    ...(isPositive(scene['projectionScale'])
      ? { projectionScale: scene['projectionScale'] }
      : {}),
    ...(isPositive(scene['crossSectionScale'])
      ? { crossSectionScale: scene['crossSectionScale'] }
      : {}),
  }
}

/**
 * A state with its camera taken out, for a card that moves the camera itself
 * (`coda:ng-set-view`): a camera is part of `sceneIdentity`, so one left in makes every move a
 * navigation that rebuilds every layer.
 */
export function withoutCamera(scene: NgScene): NgScene {
  const rest: Record<string, unknown> = { ...scene }
  for (const key of CAMERA_KEYS) delete rest[key]
  return rest
}

/** A list of finite numbers, of `length` where one is asked. */
export function isNumberList(value: unknown, length?: number): value is number[] {
  return (
    Array.isArray(value) &&
    (length === undefined || value.length === length) &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  )
}

/**
 * Same-origin prefixes that proxy a viewer instance, and the reason this module cares about
 * hosting at all.
 *
 * Neuroglancer frames fine cross-origin — this is not a CORS workaround. It is the difference
 * between *replacing* the embed's state and *editing* it: a cross-origin frame's
 * `location.hash` cannot be read, so an update can only overwrite the layer list, taking the
 * user's hidden layers and their own added layers with it. Same-origin, the live state can be
 * read, our segments spliced into it, and everything else left exactly as they left it.
 *
 * A prefix has to exist on the server side too — see the `/ng` rule in `vite.config.ts`.
 */
const VIEWER_PROXIES: ReadonlyArray<{ origin: string; prefix: string }> = [
  { origin: DEFAULT_NEUROGLANCER_URL, prefix: '/ng' },
]

/** The same-origin path serving a viewer, when one is configured. */
export function proxiedViewer(viewerBase: string | undefined): string | undefined {
  const root = viewerRoot(viewerBase)
  return VIEWER_PROXIES.find((p) => p.origin === root)?.prefix
}

/** Layer keys that carry a selection. Copied as a set, so a mode change cannot leave a stray. */
const SEGMENT_FIELDS = ['segments', 'segmentColors', 'segmentDefaultColor'] as const

/** One layer's selection, as `SEGMENT_FIELDS` spell it in a scene. */
export interface LayerSelection {
  name: string
  segments: string[]
  segmentColors: Record<string, string>
  segmentDefaultColor?: string
}

/** One local annotation layer's contents, as the frame takes them in place. */
export interface LayerAnnotations {
  name: string
  annotations: unknown[]
}

/** What `inPlaceChanges` found. */
export interface InPlaceChanges {
  /** Segmentation layers whose segments or colours changed. */
  segments: LayerSelection[]
  /** Local annotation layers whose annotations changed. */
  annotations: LayerAnnotations[]
  /** `before` with those set — what the frame shows once they are. */
  scene: NgScene
  /** Whether that is `next`, so nothing is left for a navigation. */
  whole: boolean
}

/** Layer keys that carry a local annotation layer's contents. */
const ANNOTATION_FIELDS = ['annotations'] as const

/**
 * What of a new scene can be set in the frame in place (`FrameSegmentsMessage`), rather than
 * restored, which tears every layer down — and so waits for the pointer to leave and reloads every
 * mesh. Two kinds of change go in place: a segmentation layer's segments and colours, and a local
 * annotation layer's annotations. Undefined where none can: another scene (`sceneIdentity`), or two
 * layers of one name, since the frame finds a layer by its name.
 *
 * **`whole`** says whether that is all that changed. Asked of every layer and every key, so a
 * change to anything else — a layer added, removed or moved, a shader, a layout, a camera — is
 * never applied this way. When it is not whole, a navigation follows for the rest, and what can go
 * in place still goes ahead of it: Proofread Merges under Auto-extend changed its points and
 * its pieces in one update, and the new green piece waited on the navigation (user, 2026-11-18).
 * Both now go in place, so that update is whole.
 */
export function inPlaceChanges(before: NgScene, next: NgScene): InPlaceChanges | undefined {
  if (sceneIdentity(before) !== sceneIdentity(next)) return undefined
  const was = layerList(before)
  const now = layerList(next)
  const byName = new Map(now.map((layer) => [layer.name, layer]))
  if (byName.size !== now.length || new Set(was.map((l) => l.name)).size !== was.length) {
    return undefined
  }
  let whole = was.length === now.length && was.every((a, i) => a.name === now[i]!.name)
  const segments: LayerSelection[] = []
  const annotations: LayerAnnotations[] = []
  const layers = was.map((a): NgLayer => {
    const b = byName.get(a.name)
    if (!b || typeof b.name !== 'string') {
      whole = false
      return a
    }
    const fields = inPlaceFields(b)
    if (stableStringify(without(a, fields)) !== stableStringify(without(b, fields))) {
      whole = false
      return a
    }
    if (fields === SEGMENT_FIELDS) {
      if (sameSelection(a, b)) return a
      segments.push(selectionOf(b.name, b))
    } else if (fields === ANNOTATION_FIELDS) {
      if (stableStringify(a['annotations']) === stableStringify(b['annotations'])) return a
      const list = b['annotations']
      annotations.push({ name: b.name, annotations: Array.isArray(list) ? [...list] : [] })
    } else {
      return a
    }
    const moved: Record<string, unknown> = without(a, fields)
    for (const key of fields) if (key in b) moved[key] = b[key]
    return moved as NgLayer
  })
  return { segments, annotations, scene: { ...before, layers }, whole }
}

/** The keys of a layer that can be set in place, by its kind; none for any other layer. */
function inPlaceFields(layer: NgLayer): readonly string[] {
  if (SEGMENTATION_TYPES.has(String(layer.type))) return SEGMENT_FIELDS
  if (layer.type === 'annotation' && isLocalSource(layer['source'])) return ANNOTATION_FIELDS
  return []
}

/** A layer source that is `local://annotations`, written alone or as `{ url }`. */
export function isLocalSource(source: unknown): boolean {
  const url = source && typeof source === 'object' ? (source as { url?: unknown }).url : source
  return url === 'local://annotations'
}

/** Every segmentation layer's selection, as the frame takes it: the scene's segments, whole. */
export function segmentSelections(scene: NgScene): LayerSelection[] {
  return layerList(scene).flatMap((layer) =>
    typeof layer.name === 'string' && inPlaceFields(layer) === SEGMENT_FIELDS
      ? [selectionOf(layer.name, layer)]
      : [],
  )
}

/** A layer's selection as the frame takes it (`FrameSegmentsMessage`). */
function selectionOf(name: string, layer: NgLayer): LayerSelection {
  return {
    name,
    segments: stringList(layer['segments']),
    segmentColors: colorMap(layer['segmentColors']),
    ...(typeof layer['segmentDefaultColor'] === 'string'
      ? { segmentDefaultColor: layer['segmentDefaultColor'] }
      : {}),
  }
}

function without(layer: NgLayer, fields: readonly string[]): Record<string, unknown> {
  const rest: Record<string, unknown> = {}
  for (const key of Object.keys(layer)) if (!fields.includes(key)) rest[key] = layer[key]
  return rest
}

/** Element by element rather than serialised: a selection can be tens of thousands of ids. */
function sameSelection(a: NgLayer, b: NgLayer): boolean {
  if (a['segmentDefaultColor'] !== b['segmentDefaultColor']) return false
  const as = stringList(a['segments'])
  const bs = stringList(b['segments'])
  if (as.length !== bs.length || as.some((id, i) => id !== bs[i])) return false
  const ac = colorMap(a['segmentColors'])
  const bc = colorMap(b['segmentColors'])
  const keys = Object.keys(bc)
  return Object.keys(ac).length === keys.length && keys.every((id) => ac[id] === bc[id])
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map(String) : []
}

/** A layer's own `segments` entries neuroglancer can read: text, `id` or `!id`. */
function readableEntries(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === 'string' && !!segmentEntry(entry))
    : []
}

/** A layer's own `segmentColors`, keyed by ids neuroglancer can read. */
function readableColors(raw: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(colorMap(raw)).filter(
      ([id, colour]) => isSegmentId(id) && typeof colour === 'string',
    ),
  )
}

function colorMap(raw: unknown): Record<string, string> {
  return raw && typeof raw === 'object' ? { ...(raw as Record<string, string>) } : {}
}

/** Neuroglancer's spelling of a segment listed but hidden: `!id`. */
const HIDDEN_PREFIX = '!'

/**
 * One entry of a layer's `segments` list as an id and whether it is drawn, or undefined for
 * anything that is not a segment id — one unparseable id costs the viewer. The one reader of the
 * `!id` grammar, for the card and for the frame alike.
 */
export function segmentEntry(entry: unknown): { id: string; visible: boolean } | undefined {
  const text = String(entry)
  const visible = !text.startsWith(HIDDEN_PREFIX)
  const id = visible ? text : text.slice(HIDDEN_PREFIX.length)
  return isSegmentId(id) ? { id, visible } : undefined
}

/**
 * The segments a named layer lists, which of those it draws, and which it hides (a chip un-ticked,
 * or a neuron double-clicked out); undefined where the scene has no such layer.
 */
export function layerListing(
  scene: NgScene,
  name: string,
): { listed: string[]; shown: string[]; hidden: string[] } | undefined {
  const layer = layerList(scene).find((l) => l.name === name)
  if (!layer) return undefined
  const listing = { listed: [] as string[], shown: [] as string[], hidden: [] as string[] }
  for (const raw of Array.isArray(layer['segments']) ? layer['segments'] : []) {
    const entry = segmentEntry(raw)
    if (!entry) continue
    listing.listed.push(entry.id)
    ;(entry.visible ? listing.shown : listing.hidden).push(entry.id)
  }
  return listing
}

/**
 * The layers **this app wrote** into a scene it built.
 *
 * It cannot be recovered from the scene alone, and that is the whole of why this takes arguments.
 * The obvious test — "carries a `segments` array" — is what the code did, and it is wrong against
 * the real states: **male-CNS publishes sixteen layers with a preset `segments` array**, MANC
 * eight and optic-lobe seven, none of them ours. Reading those as ours means `spliceSegments`
 * copies our copy of a shell layer over the live one (reverting a selection the user made in it),
 * and — worse — a user who deletes any one of the sixteen makes the splice bail to the merge tier,
 * which throws away every layer edit they have made. Silently, and for a layer that has nothing to
 * do with us.
 *
 * `buildScene` knows the answer exactly: the dataset's own segmentation layer, found by
 * `segmentationLayerIndex`, and the `extraLayers` it appended to the end. So the caller supplies
 * what it knows — the dataset id and how many extras it sent — and this applies the same two
 * rules. The single-layer version was correct in practice only because the published layers
 * carrying `segments` happen to come *after* the dataset's own on both real states; that is not a
 * property anybody guaranteed.
 */
export function ownedLayerNames(
  scene: NgScene,
  datasetId: string,
  extraCount: number,
): string[] {
  const layers = layerList(scene)
  const extrasAt = layers.length - Math.max(0, extraCount)
  const names: string[] = []

  const target = segmentationLayerIndex(scene, datasetId)
  // Guarded against `target` landing inside the extras: an extra layer named after the dataset
  // family would otherwise be counted twice and the real one not at all.
  if (target >= 0 && target < extrasAt) {
    const name = layers[target]?.name
    if (typeof name === 'string') names.push(name)
  }
  for (let at = extrasAt; at < layers.length; at++) {
    const name = layers[at]?.name
    if (typeof name === 'string') names.push(name)
  }
  return names
}

/**
 * Put this app's layers into a state the *viewer* currently holds.
 *
 * The answer to "why can't we just change the segments and leave everything else alone" —
 * because a merge's finest granularity is a top-level key, and `layers` is one key, so writing
 * it replaces the whole list. Starting from the live state instead means the list we write back
 * already contains the user's hidden layers, their added layers and their ordering; only our own
 * layers' selections differ.
 *
 * `owned` names them — see `ownedLayerNames` for why it cannot be worked out from `next`. Each is
 * matched to the live layer of the same name and only `SEGMENT_FIELDS` are copied, so a layer the
 * user has since restyled keeps their opacity and their shader.
 *
 * Resolves undefined when **any** of them is missing from the live state — the user deleted one,
 * or a datasource node was wired up after the frame loaded, so the list itself has changed rather
 * than a selection within it. Re-adding a layer somebody removed would be a worse answer than
 * starting over, and the caller already has a better tier to fall back to: the merge form sends
 * our whole layer list, which is exactly what a changed list needs.
 */
export function spliceSegments(
  live: NgScene,
  next: NgScene,
  owned: readonly string[],
): NgScene | undefined {
  if (owned.length === 0) return undefined
  const ours = new Map<string, NgLayer>()
  for (const layer of layerList(next)) {
    if (typeof layer.name === 'string' && owned.includes(layer.name))
      ours.set(layer.name, layer)
  }
  if (ours.size !== owned.length) return undefined

  let matched = 0
  const layers = layerList(live).map((layer) => {
    const source = typeof layer.name === 'string' ? ours.get(layer.name) : undefined
    if (!source) return layer
    matched++
    const patched: Record<string, unknown> = { ...layer }
    for (const key of SEGMENT_FIELDS) {
      if (key in source) patched[key] = source[key]
      else delete patched[key]
    }
    return patched
  })
  return matched === ours.size ? { ...live, layers } : undefined
}

/** Split a viewer URL back into the instance it points at and the scene it carries. */
export function splitSceneUrl(url: string): { base: string; scene: NgScene } | undefined {
  const base = sceneUrlBase(url)
  const scene = parseSceneUrl(url)
  return base !== undefined && scene ? { base, scene } : undefined
}

/** The instance a viewer URL points at, without parsing the scene it carries. */
export function sceneUrlBase(url: string): string | undefined {
  const at = url.indexOf('#!')
  return at === -1 ? undefined : url.slice(0, at).replace(/\/+$/, '')
}

/** Read a scene back out of a viewer URL. The inverse of `sceneUrl`; used by tests. */
export function parseSceneUrl(url: string): NgScene | undefined {
  const at = url.indexOf('#!')
  if (at === -1) return undefined
  // `#!+` is the merge form; the payload after the marker is the same JSON either way.
  const body = url.slice(at + 2).replace(/^\+/, '')
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(body))
    return parsed && typeof parsed === 'object' ? (parsed as NgScene) : undefined
  } catch {
    return undefined
  }
}

/**
 * A local annotation layer in nanometres, each annotation coloured by its own `color` property —
 * the one wrapper every annotation layer Coda builds shares (the SEAM pack's points and paths,
 * Bounding Box's box); only the marker and the annotations differ.
 *
 * The scale is written out rather than through `nanometreDimensions` above,
 * which takes a voxel-size triple and answers `undefined` for anything not finite and positive —
 * so reaching it costs a `!` on a call that cannot fail. The float trap that helper
 * exists for (`45 * 1e-9` serialising as 4.5000000000000006e-8) cannot bite at exactly 1 nm.
 *
 * The shader is not optional: neuroglancer's default calls `defaultColor()` and never looks at the
 * properties, so every annotation would draw in one colour with nothing on screen to notice.
 */
export function localAnnotationLayer(
  name: string,
  marker: string,
  annotations: readonly unknown[],
): Readonly<Record<string, unknown>> {
  return {
    type: 'annotation',
    name,
    source: {
      url: 'local://annotations',
      transform: { outputDimensions: { x: [1e-9, 'm'], y: [1e-9, 'm'], z: [1e-9, 'm'] } },
    },
    annotationProperties: [{ id: 'color', type: 'rgb', default: '#ffffff' }],
    shader: `void main() { setColor(prop_color()); ${marker} }`,
    annotations,
  }
}
