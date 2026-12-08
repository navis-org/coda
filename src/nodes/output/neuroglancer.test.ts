/**
 * The Neuroglancer node: what ends up in the link.
 *
 * The link *is* the output, so the things worth pinning are the ones that would otherwise
 * produce a scene that loads fine and shows the wrong thing — segments on the wrong layer,
 * colours that disagree with the 3D view, a stale link surviving a restyle.
 */

import { NoNeuronListError } from '../../data/source'
import { beforeAll, describe, expect, it } from 'vitest'

import { addEdge, addNode, emptyGraph } from '../../core/graph'
import type { EvalContext, NodeDefinition, ParamValues } from '../../core/node'
import { defaultParams, findParam, makeInferContext, resolveColumn } from '../../core/node'
import { ID_COLUMN_NAME } from '../../core/ids'
import { requireNodeDef } from '../../core/registry'
import { Scheduler } from '../../core/scheduler'
import type { CodaType } from '../../core/types'
import { T, column, tableSchema } from '../../core/types'
import type { DatasetValue, TableValue, Value } from '../../core/values'
import { asString, makeTable, num, tableFromRows } from '../../core/values'
import type { NgScene } from '../../data/neuroglancer/scene'
import { parseSceneUrl, layerSourceUrl } from '../../data/neuroglancer/scene'
import { MockSource } from '../../data/mock/MockSource'
import { carriedSceneDataset, carriedSceneSource } from '../../data/neuroglancer/carriedScene'
import type { DataSource } from '../../data/source'
import { CANONICAL_SCHEMAS, registerSource, requireSource } from '../../data/source'
import { resolveColor } from '../../style/encoding'
import { readColorSpec } from '../lib/encodingParams'
import { FOCUS_GREEN } from '../../style/colors'
import {
  controlFocusNm,
  controlPartColor,
  frameFraming,
  frameTarget,
  CONTROL_FRAME_NM,
} from './neuroglancer'
import '../index'

const NEURON_SCHEMA = tableSchema(
  column('neuronId', 'i64'),
  column('type', 'str'),
  column('size', 'i64', 'voxels'),
)

/** manc's real published shape, trimmed: an EM layer, the neuron layer, an ROI layer. */
const PUBLISHED: NgScene = {
  position: [1, 2, 3],
  projectionScale: 91364,
  layout: '3d',
  layers: [
    { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
    { type: 'segmentation', name: 'manc:v1.2.3', source: 'precomputed://gs://b/seg' },
    { type: 'segmentation', name: 'neuropils', source: 'precomputed://gs://b/roi' },
  ],
}

const DATASET_INFO = { id: 'manc:v1.2.3', label: 'manc v1.2.3', rois: [], statuses: [] }

const DATASET: DatasetValue = {
  kind: 'dataset',
  sourceId: 'stub',
  datasetId: 'manc:v1.2.3',
  label: 'manc v1.2.3',
}

function neurons(rows: Array<{ neuronId: number; type: string; size?: number }>): TableValue {
  return tableFromRows(
    NEURON_SCHEMA,
    rows.map((r) => ({ neuronId: r.neuronId, type: r.type, size: r.size ?? 100 })),
    'neurons',
  )
}

/**
 * A source that publishes a scene and nothing else — this node needs no other capability.
 *
 * `null` means "asked, there isn't one", which is a different answer from the default and has
 * to be spelled differently: passing `undefined` would just re-select the default parameter.
 */
function stubSource(scene: NgScene | null = PUBLISHED, id = 'stub'): DataSource {
  return {
    id,
    label: 'Stub',
    capabilities: {
      rawQuery: false,
      skeletons: false,
      meshes: false,
      synapses: false,
      neuronIndex: false,
      viewerScene: scene !== null,
    },
    // Required of every source; `Selected` reads the neuron schema when no table is wired.
    schemas: CANONICAL_SCHEMAS,
    fetchViewerScene: () => Promise.resolve(scene ?? undefined),
    // Enough of a listing for the generic dataset node to resolve an id, which is all the
    // scheduler-level test below needs from it.
    listDatasets: () => Promise.resolve([DATASET_INFO]),
    peekDatasets: () => [DATASET_INFO],
    peekDataset: () => DATASET_INFO,
  } as unknown as DataSource
}

/**
 * An EvalContext by hand, rather than a graph and a Scheduler.
 *
 * `column` has to resolve exactly as the scheduler's does — infer, evaluate and the cache key
 * all read through it — so it is wired through the same `resolveColumn`.
 */
function evalContext(
  def: NodeDefinition,
  params: ParamValues,
  table: TableValue | undefined,
  source: DataSource,
  said: string[] = [],
  extra: Record<string, Value | undefined> = {},
): EvalContext {
  const inputs: Record<string, Value | undefined> = {
    dataset: DATASET,
    neurons: table,
    ...extra,
  }
  const types: Record<string, CodaType | undefined> = {
    dataset: T.dataset('stub', 'manc:v1.2.3'),
    // Undefined, not an empty type: an unconnected port has no type at all, which is what
    // makes the column params resolve to nothing.
    neurons: table ? T.neurons(table.schema) : undefined,
  }
  return {
    params,
    refresh: false,
    reportFetched: () => undefined,
    warn: (message) => said.push(message),
    publish: () => undefined,
    input: (portId) => inputs[portId],
    inputKey: (portId) => (inputs[portId] ? `${portId}-key` : undefined),
    column: (paramId) => {
      const p = findParam(def, paramId)
      return p && p.kind === 'column' ? resolveColumn(p, params, types) : undefined
    },
    columns: () => [],
    inputPorts: () => [],
    outputPorts: () => [],
    resolveSource: () => source,
    signal: new AbortController().signal,
    progress: () => {},
  }
}

const def = () => requireNodeDef('out.neuroglancer')

/** `null` means the port is unconnected — `undefined` would just re-select the default. */
async function sceneFrom(
  overrides: Record<string, unknown> = {},
  table: TableValue | null = neurons([
    { neuronId: 10001, type: 'DNa02' },
    { neuronId: 10002, type: 'DNa02' },
    { neuronId: 10003, type: 'DNp01' },
  ]),
  source = stubSource(),
  said: string[] = [],
  extra: Record<string, Value | undefined> = {},
): Promise<{ url: string; scene: NgScene }> {
  const d = def()
  const params = { ...defaultParams(d), ...overrides } as ParamValues
  const out = await d.evaluate(evalContext(d, params, table ?? undefined, source, said, extra))
  const url = asString(out['url'])
  const scene = parseSceneUrl(url)
  if (!scene) throw new Error(`no scene in ${url.slice(0, 80)}`)
  return { url, scene }
}

const layersOf = (scene: NgScene) => scene['layers'] as Array<Record<string, unknown>>

beforeAll(() => {
  // Registration is a module side effect of `../index`; fail loudly rather than mysteriously.
  expect(def().type).toBe('out.neuroglancer')
  // `validate` reads capabilities out of the *registry*, so an unregistered source would be
  // assumed capable and the edit-time warning would silently never fire.
  registerSource(stubSource(PUBLISHED))
  registerSource(stubSource(null, 'sceneless'))
  // For the scheduler check below, which needs a real dataset node to feed the port.
  registerSource(new MockSource({ latencyMs: 0 }))
})

describe('the scene it builds', () => {
  it('puts the neuron ids on the dataset layer and keeps the published camera', () => {
    return sceneFrom().then(({ scene }) => {
      expect(layersOf(scene)[1]!['segments']).toEqual(['10001', '10002', '10003'])
      expect(layersOf(scene)[2]!['segments']).toBeUndefined()
      expect(scene['position']).toEqual([1, 2, 3])
      expect(scene['projectionScale']).toBe(91364)
    })
  })

  it('deduplicates repeated ids', async () => {
    // A join upstream can easily produce one row per partner, i.e. the same neuron many times.
    const { scene } = await sceneFrom(
      {},
      neurons([
        { neuronId: 7, type: 'A' },
        { neuronId: 7, type: 'A' },
        { neuronId: 8, type: 'B' },
      ]),
    )
    expect(layersOf(scene)[1]!['segments']).toEqual(['7', '8'])
  })
})

describe('a scene carried on the dataset (an Eye Check item)', () => {
  const STATE: NgScene = {
    dimensions: { x: [1.6e-8, 'm'], y: [1.6e-8, 'm'], z: [4.5e-8, 'm'] },
    layout: 'xy-3d',
    prefetch: false,
    layers: [
      { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
      {
        type: 'segmentation',
        name: 'orphan',
        source: 'precomputed://gs://b/seg',
        segments: ['648518346974762954'],
        segmentColors: { '648518346974762954': '#f97316' },
      },
      { type: 'segmentation', name: 'piece', source: 'precomputed://gs://b/seg', segments: [] },
    ],
  }
  const carried = () =>
    carriedSceneDataset(
      'eye:abc',
      'dense eye',
      STATE,
      { position: [5, 6, 7], projectionScale: 900 },
      { cameraFor: 'e01#0', zoomFor: 'e01#0', selectionFor: 'e01#0' },
    )

  it('frames the camera once its own run’s link arrives, points included', async () => {
    const withPoints = carriedSceneDataset(
      'eye:abc',
      'dense eye',
      {
        ...STATE,
        layers: [
          ...(STATE['layers'] as unknown[]),
          {
            type: 'annotation',
            name: 'ends',
            source: 'local://annotations',
            annotations: [{ type: 'point', id: 'p', point: [1, 2, 3] }],
          },
        ],
      },
      { position: [5, 6, 7], projectionScale: 900 },
      { cameraFor: 'e01#0', zoomFor: 'e01#0', selectionFor: 'e01#0' },
    )
    const { url } = await sceneFrom({}, null, carriedSceneSource(), [], { dataset: withPoints })
    expect(frameFraming(undefined, withPoints, url)).toMatchObject({ focusFor: 'e01#0' })
  })

  it('shows the scene as written, its camera kept out of the link', async () => {
    const said: string[] = []
    const { scene } = await sceneFrom({}, null, carriedSceneSource(), said, {
      dataset: carried(),
    })
    expect(layersOf(scene).map((l) => l['name'])).toEqual(['em', 'orphan', 'piece'])
    expect(layersOf(scene)[1]).toMatchObject({
      segments: ['648518346974762954'],
      segmentColors: { '648518346974762954': '#f97316' },
    })
    expect(layersOf(scene)[2]!['segments']).toEqual([])
    expect(scene['prefetch']).toBe(false)
    expect(scene).not.toHaveProperty('position')
    expect(scene).not.toHaveProperty('projectionScale')
    expect(said).toEqual([])
  })

  /** Edits stored on the card (from before, or pasted in with a graph) would follow every item. */
  it('applies no stored double-click edit to a carried scene', async () => {
    const { scene } = await sceneFrom(
      { selectionEdits: ['-648518346974762954', '+12345'] },
      null,
      carriedSceneSource(),
      [],
      { dataset: carried() },
    )
    expect(layersOf(scene)[1]!['segments']).toEqual(['648518346974762954'])
    expect(JSON.stringify(scene)).not.toContain('12345')
  })

  it('adds wired neurons to what the scene shows rather than replacing it', async () => {
    const { scene } = await sceneFrom(
      {},
      neurons([{ neuronId: 10001, type: 'A' }]),
      carriedSceneSource(),
      [],
      { dataset: carried() },
    )
    expect(layersOf(scene)[1]!['segments']).toEqual(['648518346974762954', '10001'])
  })
})

describe('with no neurons', () => {
  it('still builds the published scene, just with nothing selected', async () => {
    // A dataset alone is a legitimate thing to look at: the published state already frames
    // the volume with its EM and ROI meshes.
    const { scene } = await sceneFrom({}, null)
    expect(layersOf(scene)[1]!['segments']).toEqual([])
    expect(scene['position']).toEqual([1, 2, 3])
    expect(layersOf(scene)).toHaveLength(3)
  })

  it('treats an empty neuron table the same way', async () => {
    // What an untouched Explore selection produces, and what a starter graph opens in.
    const { scene } = await sceneFrom({}, neurons([]))
    expect(layersOf(scene)[1]!['segments']).toEqual([])
  })

  it('runs to a scene with only a Dataset wired, through the real scheduler', async () => {
    /*
     * The symptom, at the level it was reported. With the port required, the scheduler marked
     * the node `blocked`, never called evaluate, and the card sat behind "No result yet"
     * however valid the dataset was. A port-flag assertion alone would not have caught that —
     * this drives the scheduler and checks it actually produced a link.
     */
    let graph = addNode(emptyGraph('ngl'), {
      id: 'ds',
      type: 'neuron.dataset',
      position: { x: 0, y: 0 },
      params: {
        ...defaultParams(requireNodeDef('neuron.dataset')),
        source: 'stub',
        dataset: 'manc:v1.2.3',
      },
    })
    graph = addNode(graph, {
      id: 'ngl',
      type: 'out.neuroglancer',
      position: { x: 300, y: 0 },
      params: defaultParams(def()),
    })
    graph = addEdge(graph, {
      source: 'ds',
      sourceHandle: 'dataset',
      target: 'ngl',
      targetHandle: 'dataset',
    })

    const scheduler = new Scheduler({ resolveSource: (id) => requireSource(id) })
    const summary = await scheduler.run(graph, { mode: 'full' })

    expect(summary.failed).toEqual([])
    expect(scheduler.info('ngl').state).toBe('ok')
    const scene = parseSceneUrl(asString(scheduler.output('ngl', 'url')))
    expect(scene && layersOf(scene)[1]!['segments']).toEqual([])
  })

  it('still refuses something that is connected but is not a table', async () => {
    const d = def()
    const params = defaultParams(d)
    const ctx = evalContext(d, params, undefined, stubSource())
    const wrong = { ...ctx, input: (port: string) => (port === 'dataset' ? DATASET : num(1)) }
    await expect(d.evaluate(wrong)).rejects.toThrow(/not a table/)
  })
})

describe('colour', () => {
  it('sends no colours at all by default, letting neuroglancer hash them', async () => {
    /*
     * The mode that suits what this node emits. Coda's palette caps at eight slots and folds
     * the rest into one achromatic bucket — right for a chart legend, wrong for a scene, where
     * past the eighth type every remaining neuron is the same grey. Neuroglancer gives every
     * segment a distinct colour of its own, and it is the shortest link there is: no colour
     * data travels.
     */
    const { scene } = await sceneFrom()
    const layer = layersOf(scene)[1]!
    // Empty rather than absent, and that is `buildScene` doing its job: it writes an empty map
    // to clear the stray `segmentColors` manc publishes for one body, which would otherwise
    // survive as a colour nobody chose.
    expect(layer['segmentColors']).toEqual({})
    expect(layer['segmentDefaultColor']).toBeUndefined()
    // The segments themselves still travel — this is about colour, not about content.
    expect(layer['segments']).toBeTruthy()
  })

  it('starts on a label column, not on neuronId, once a data-driven mode is picked', async () => {
    // `neuronId` is the first compatible column, and a categorical encoding over it caps at
    // eight slots plus grey — so unrelated neurons share a hue and read as a group. The column
    // is only reached once somebody switches off the default mode, which is what this asserts.
    const { scene } = await sceneFrom({ segmentColorMode: 'categorical' })
    const colors = layersOf(scene)[1]!['segmentColors'] as Record<string, string>
    // 10001 and 10002 are both DNa02; 10003 is not.
    expect(colors['10001']).toBe(colors['10002'])
    expect(colors['10001']).not.toBe(colors['10003'])
  })

  it('agrees with what the 3D view would draw for the same column', async () => {
    // The point of borrowing `resolveColor` rather than mapping hues here: one neuron, one
    // colour, whichever viewer is looking at it.
    const table = neurons([
      { neuronId: 1, type: 'DNa02' },
      { neuronId: 2, type: 'DNa02' },
      { neuronId: 3, type: 'DNp01' },
    ])
    const { scene } = await sceneFrom(
      { segmentColorMode: 'categorical', segmentColorBy: 'type' },
      table,
    )
    const colors = layersOf(scene)[1]!['segmentColors'] as Record<string, string>

    const d = def()
    const params = {
      ...defaultParams(d),
      segmentColorMode: 'categorical',
      segmentColorBy: 'type',
    }
    const spec = readColorSpec('segment', params, () => 'type')
    const expected = resolveColor(table, spec, 'dark')
    expect(colors['1']).toBe(expected.at(0))
    expect(colors['3']).toBe(expected.at(2))
    // Same category, same colour; different category, different colour.
    expect(colors['1']).toBe(colors['2'])
    expect(colors['1']).not.toBe(colors['3'])
  })

  it('sends no colours at all in "default" mode, leaving neuroglancer to hash them', async () => {
    // The shortest possible link, and neuroglancer's own per-segment colours are genuinely
    // useful — so this has to mean "say nothing", not "say grey".
    const { scene } = await sceneFrom({ segmentColorMode: 'default' })
    const layer = layersOf(scene)[1]!
    expect(layer['segmentDefaultColor']).toBeUndefined()
    expect(layer['segmentColors']).toEqual({})
    expect(layer['segments']).toEqual(['10001', '10002', '10003'])
  })

  it('makes a shorter link in "default" mode than in a data-driven one', async () => {
    const plain = await sceneFrom({ segmentColorMode: 'default' })
    const byType = await sceneFrom({ segmentColorMode: 'categorical', segmentColorBy: 'type' })
    expect(plain.url.length).toBeLessThan(byType.url.length)
  })

  it('uses one default colour rather than a map when the colour is constant', async () => {
    // A map repeating one value costs ~40 bytes a neuron to say nothing.
    const { scene } = await sceneFrom({ segmentColorMode: 'constant', segmentColor: '1' })
    const layer = layersOf(scene)[1]!
    expect(layer['segmentColors']).toEqual({})
    expect(String(layer['segmentDefaultColor'])).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe('guard rails', () => {
  it('says so above the threshold, blames the right cost, and still builds the scene', async () => {
    // Not a fetch limit — nothing is downloaded here. Saying so is what stops this being read
    // as the morphology nodes' threshold. And it is a link that fails at the far end if it
    // fails at all, which is why this node of all of them has no business refusing.
    const many = neurons(Array.from({ length: 6 }, (_, i) => ({ neuronId: i + 1, type: 'A' })))
    const said: string[] = []
    const { scene } = await sceneFrom({ limit: 5 }, many, stubSource(), said)
    expect(said.join(' ')).toMatch(/6 neurons is past this node's Warn above \(5\)/)
    expect(said.join(' ')).toMatch(/Nothing is downloaded/)
    expect(layersOf(scene)[1]!['segments']).toHaveLength(6)
  })

  it('says so when the dataset publishes no scene', async () => {
    const table = neurons([{ neuronId: 1, type: 'A' }])
    await expect(sceneFrom({}, table, stubSource(null))).rejects.toThrow(
      /publishes no neuroglancer scene/,
    )
  })

  /**
   * Ids the viewer cannot parse, which is the one bad value here that is not merely a bad value.
   *
   * `parseUint64` throws inside `SegmentationUserLayer.restoreState`, so neuroglancer deletes
   * the layer *before* it finished initialising — and never disposes the hover subscription
   * that layer registered while it was being constructed. From then on every mouse movement in
   * the embed throws `can't access property "generation" of undefined`, for the life of the
   * document and long after the scene that caused it has gone. So one unusable cell does not
   * cost one neuron; it costs the viewer.
   */
  it('leaves out an id neuroglancer cannot read, and says how many', async () => {
    const messy = tableFromRows(
      tableSchema(column('neuronId', 'str'), column('type', 'str')),
      [
        { neuronId: '10001', type: 'A' },
        // A label in the id column: what a mis-set Relabel or an upload leaves behind.
        { neuronId: 'LC4', type: 'A' },
        // Signed and zero-padded are both fine as *transport* ids — `core/ids.ts` allows them
        // deliberately — and neither is a segment id. That gap is why `isSegmentId` exists.
        { neuronId: '-1', type: 'A' },
        { neuronId: '007', type: 'A' },
        // One past 2⁶⁴ − 1: the grammar passes it, and neuroglancer's `parseUint64` still throws.
        { neuronId: '18446744073709551616', type: 'A' },
        { neuronId: '  ', type: 'A' },
        { neuronId: '10002', type: 'A' },
      ],
      'neurons',
    )
    const said: string[] = []
    const { scene } = await sceneFrom({}, messy, stubSource(), said)

    expect(layersOf(scene)[1]!['segments']).toEqual(['10001', '10002'])
    expect(said.join(' ')).toMatch(/5 of 7 rows/)
    expect(said.join(' ')).toMatch(/only accepts ids that are plain whole numbers/)
  })

  it('refuses a wide id rather than printing a different neuron', async () => {
    // Invariant 8, at the one seam that used to spell it `String(cell)`: a CAVE root id past
    // `Number.MAX_SAFE_INTEGER` has already lost the digits that identified the neuron, and
    // `String` prints `1e+21` — which is both a wrong id and one the viewer chokes on.
    const wide = neurons([{ neuronId: 1e21, type: 'A' }])
    const said: string[] = []
    const { scene } = await sceneFrom({}, wide, stubSource(), said)
    expect(layersOf(scene)[1]!['segments']).toEqual([])
    expect(said.join(' ')).toMatch(/1 of 1 rows/)
  })

  it('warns at edit time rather than waiting for a run', () => {
    const issues =
      def().validate?.(
        makeInferContext(def(), defaultParams(def()), {
          dataset: T.dataset('sceneless', 'whatever:v1'),
        }),
      ) ?? []
    expect(issues.join(' ')).toMatch(/publishes no neuroglancer scene/)
  })
})

describe('the node on the canvas', () => {
  it('opens big enough to be a viewer', () => {
    // Without this it inherits the 360px preview width and a 210px preview cap, which is a
    // letterbox rather than something you can navigate a brain in.
    const size = def().defaultSize
    expect(size?.width).toBeGreaterThanOrEqual(360)
    expect(size?.height).toBeGreaterThanOrEqual(320)
  })

  it('keeps every control out of the node body', () => {
    // All params advanced, i.e. inspector-only: a row of pickers over the embed would take a
    // tenth of the space someone opened this node for.
    const inBody = (def().params ?? []).filter((p) => !p.advanced)
    expect(inBody.map((p) => p.id)).toEqual([])
  })
})

describe('provenance', () => {
  it('marks presentational exactly what cannot reach the URL', () => {
    // Marking a colour param presentational would keep a link showing colours nobody chose:
    // the node would stay `ok` while the URL still carried the old palette. `uiScale` is the
    // other side of the same rule — it scales the iframe and cannot change a byte of output —
    // and so is `showLayerBar`, written only into what the frame is pointed at.
    // `Viewer type` and `Viewer` too, now that they choose only what the *card* embeds: the link
    // is the datastack's whatever they say, so changing them must not re-run anything.
    const presentational = (def().params ?? []).filter((p) => p.presentational).map((p) => p.id)
    expect(presentational).toEqual(['uiScale', 'showLayerBar', 'view', 'viewerType', 'viewer'])
  })

  it('does not let the interface scale change the link', async () => {
    const wide = await sceneFrom({ uiScale: 0.5 })
    const narrow = await sceneFrom({ uiScale: 1.25 })
    expect(wide.url).toBe(narrow.url)
  })

  it('does not let the layer bar change the link', async () => {
    const shown = await sceneFrom({ showLayerBar: true })
    const hidden = await sceneFrom({ showLayerBar: false })
    expect(shown.url).toBe(hidden.url)
  })

  it('changes the link when the colour column changes', async () => {
    const table = neurons([
      { neuronId: 1, type: 'A', size: 10 },
      { neuronId: 2, type: 'B', size: 20 },
    ])
    const byType = await sceneFrom(
      { segmentColorMode: 'categorical', segmentColorBy: 'type' },
      table,
    )
    const bySize = await sceneFrom(
      { segmentColorMode: 'sequential', segmentColorBy: 'size' },
      table,
    )
    expect(byType.url).not.toBe(bySize.url)
  })

  it('drops the published context layers on request, which is what shortens the link', async () => {
    const all = await sceneFrom({ layers: 'all' })
    const only = await sceneFrom({ layers: 'segmentation' })
    expect(layersOf(only.scene)).toHaveLength(1)
    expect(only.url.length).toBeLessThan(all.url.length)
  })
})

/**
 * The prefix a CAVE segmentation needs depends on which neuroglancer opens it, and getting it
 * wrong breaks the layer in both directions: a seunglab fork refuses the source outright, a
 * spelunker build shows the layer empty.
 *
 * Worth having at the *node* level as well as in `scene.test.ts`, because what decides it here
 * is a chain of three — the `Viewer` param, then the dataset's own `viewer_site`, then the
 * built-in default — and only this surface puts all three together. The FlyWire case is the
 * middle link, which is exactly the one with no explicit control behind it.
 */
describe('which viewer the segmentation is authenticated for', () => {
  const GRAPHENE = 'graphene://https://prodv1.flywire-daf.com/segmentation/table/fly_v31'
  const CAVE_SCENE: NgScene = {
    layers: [
      { type: 'image', name: 'EM', source: 'precomputed://gs://flywire_em/v1' },
      { type: 'segmentation', name: 'manc:v1.2.3', source: GRAPHENE },
    ],
  }

  /** A source whose dataset names a particular deployment, as a CAVE datastack's info does. */
  function sourceWithViewer(viewerSite: string): DataSource {
    const info = { ...DATASET_INFO, viewerSite }
    return {
      ...stubSource(CAVE_SCENE),
      listDatasets: () => Promise.resolve([info]),
      peekDatasets: () => [info],
      peekDataset: () => info,
    } as unknown as DataSource
  }

  // By source rather than by type: the layer's *type* is one of the things this rewrites, so a
  // helper keyed on it would report "no segmentation layer" for the case that changed it.
  const grapheneLayer = (scene: NgScene): Record<string, unknown> =>
    layersOf(scene).find((l) => String(layerSourceUrl(l['source'])).startsWith('graphene://'))!
  const segmentationSource = (scene: NgScene): string =>
    String(layerSourceUrl(grapheneLayer(scene)['source']))

  it('sends no middleauth+ to the deployment FlyWire itself names', async () => {
    /*
     * `flywire_fafb_public` publishes `https://ngl.flywire.ai/` as its `viewer_site`, so this
     * is the path taken with *nothing* configured — the default, not an exotic setting. It
     * used to send the prefix, which that viewer refuses.
     */
    const { scene } = await sceneFrom(
      {},
      undefined,
      sourceWithViewer('https://ngl.flywire.ai/'),
    )
    expect(segmentationSource(scene)).toBe(GRAPHENE)
  })

  it('sends it to a spelunker deployment, where the layer is otherwise empty', async () => {
    const { scene } = await sceneFrom(
      {},
      undefined,
      sourceWithViewer('https://spelunker.cave-explorer.org/'),
    )
    expect(segmentationSource(scene)).toBe(
      'graphene://middleauth+https://prodv1.flywire-daf.com/segmentation/table/fly_v31',
    )
  })

  it('links the datastack’s viewer whatever the card embeds', async () => {
    // `Viewer` and `Viewer type` choose the card's frame; a link opens the same thing for anyone.
    const { url, scene } = await sceneFrom(
      { viewerType: 'seunglab', viewer: 'https://ngl.flywire.ai/' },
      undefined,
      sourceWithViewer('https://spelunker.cave-explorer.org/'),
    )
    expect(url.startsWith('https://spelunker.cave-explorer.org/#!')).toBe(true)
    expect(segmentationSource(scene)).toContain('middleauth+')
  })

  it('names the graphene layer the way the chosen viewer expects', async () => {
    /*
     * The Seung-lab fork warns when a graphene source arrives under the plain `segmentation`
     * name, and only a document reload clears the banner — which on a card is a real share of
     * the drawing. `nglui` keys the rule on the source scheme, not on the datastack.
     */
    const fly = await sceneFrom({}, undefined, sourceWithViewer('https://ngl.flywire.ai/'))
    expect(grapheneLayer(fly.scene)['type']).toBe('segmentation_with_graph')

    const spel = await sceneFrom(
      {},
      undefined,
      sourceWithViewer('https://spelunker.cave-explorer.org/'),
    )
    expect(grapheneLayer(spel.scene)['type']).toBe('segmentation')
  })

  it('still puts the segments on that layer, whatever it is called', async () => {
    // `segmentationLayerIndex` matches `type === 'segmentation'` and runs inside `buildScene`,
    // before the rewrite. Getting that order wrong would leave a scene with no selection in it.
    const fly = await sceneFrom({}, undefined, sourceWithViewer('https://ngl.flywire.ai/'))
    expect(grapheneLayer(fly.scene)['segments']).toEqual(['10001', '10002', '10003'])
  })
})

describe('what the card embeds', () => {
  const with_ = (extra: ParamValues) => frameTarget({ ...defaultParams(def()), ...extra })

  it('is Coda’s own neuroglancer by default, while the link stays the dataset’s viewer', async () => {
    const { url } = await sceneFrom()
    expect(url.includes('neuroglancer.html')).toBe(false)
    expect(with_({})).toEqual({ use: 'own' })
  })

  it('is the dataset’s viewer, or a custom deployment in the format chosen', () => {
    expect(with_({ viewerType: 'dataset' })).toEqual({ use: 'link' })
    expect(with_({ viewerType: 'seunglab', viewer: ' https://ngl.flywire.ai ' })).toEqual({
      use: 'custom',
      base: 'https://ngl.flywire.ai',
      flavour: 'seunglab',
    })
    // A custom choice with no URL yet: the dataset's viewer in that format, and a warning.
    expect(with_({ viewerType: 'spelunker' })).toEqual({
      use: 'link',
      flavour: 'spelunker',
      pending: true,
    })
    const d = def()
    const lines = d.validate!(
      makeInferContext(d, { ...defaultParams(d), viewerType: 'spelunker' }, {}),
    )
    expect(lines.join(' ')).toMatch(/Enter the custom deployment/)
  })

  it('keeps a graph saved before the choice existed doing what it did', () => {
    // The retired `auto`: a typed Viewer, in a format read off its host; otherwise Coda's own.
    expect(with_({ viewerType: 'auto' })).toEqual({ use: 'own' })
    expect(with_({ viewerType: 'auto', viewer: 'https://x.org' })).toEqual({
      use: 'custom',
      base: 'https://x.org',
    })
    // `Seung-lab` with no Viewer embedded the dataset's viewer, in that format — and still does.
    expect(with_({ viewerType: 'seunglab' })).toEqual({
      use: 'link',
      flavour: 'seunglab',
      pending: true,
    })
    // And a stored card with no key at all predates the control, which was `auto`.
    expect(findParam(def(), 'viewerType')?.absentMeans).toBe('auto')
  })

  it('shows Viewer only where a custom deployment is chosen', () => {
    const viewer = findParam(def(), 'viewer')!
    expect(viewer.visibleIf?.({ viewerType: 'coda' })).toBe(false)
    expect(viewer.visibleIf?.({ viewerType: 'dataset' })).toBe(false)
    expect(viewer.visibleIf?.({ viewerType: 'seunglab' })).toBe(true)
    expect(viewer.visibleIf?.({ viewerType: 'auto', viewer: 'https://x.org' })).toBe(true)
  })
})

describe('extra layers', () => {
  const SHELL = {
    type: 'segmentation',
    name: 'brain shell',
    source: 'precomputed://gs://b/shell',
  }

  /** The scene the node emits, with a layer set on the Extra layers socket. */
  async function sceneWithExtras(
    items: ReadonlyArray<Record<string, unknown>>,
    params: ParamValues = {},
  ): Promise<NgScene> {
    const d = def()
    const ctx = evalContext(d, { ...defaultParams(d), ...params }, undefined, stubSource())
    const withLayers: EvalContext = {
      ...ctx,
      input: (port: string) =>
        port === 'layers' ? ({ kind: 'layers', items } as Value) : ctx.input(port),
    }
    const out = await d.evaluate(withLayers)
    const scene = parseSceneUrl(asString(out['url']))
    if (!scene) throw new Error('no scene in the emitted URL')
    return scene
  }

  it('adds them after everything the dataset publishes', async () => {
    const scene = await sceneWithExtras([SHELL])
    expect(layersOf(scene).map((l) => l['name'])).toEqual([
      'em',
      'manc:v1.2.3',
      'neuropils',
      'brain shell',
    ])
  })

  it('keeps them when the published layers are trimmed to the neurons', async () => {
    // `Layers: neurons only` is about how much of the *dataset's* scene to carry. A layer wired
    // up on purpose is not published context to trim, and dropping it would make the two
    // controls interact in a way neither one's label mentions.
    const scene = await sceneWithExtras([SHELL], { layers: 'segmentation' })
    expect(layersOf(scene).map((l) => l['name'])).toEqual(['manc:v1.2.3', 'brain shell'])
  })

  it('carries the layer’s own settings into the link verbatim', async () => {
    const scene = await sceneWithExtras([{ ...SHELL, objectAlpha: 0.3, segments: ['12345'] }])
    const shell = layersOf(scene).find((l) => l['name'] === 'brain shell')!
    expect(shell['objectAlpha']).toBe(0.3)
    expect(shell['segments']).toEqual(['12345'])
  })

  it('leaves the neuron selection on the dataset’s own layer', async () => {
    // The pairing that matters: an extra segmentation layer carries `segments` of its own, and
    // the two sets must not be confused for one another at either end of the round trip.
    const scene = await sceneWithExtras([{ ...SHELL, segments: ['99'] }])
    const layers = layersOf(scene)
    expect(layers[1]!['name']).toBe('manc:v1.2.3')
    expect(layers[1]!['segments']).toEqual([])
    expect(layers[3]!['segments']).toEqual(['99'])
  })

  it('refuses something connected to the socket that is not a layer set', async () => {
    const d = def()
    const ctx = evalContext(d, defaultParams(d), undefined, stubSource())
    const wrong: EvalContext = {
      ...ctx,
      input: (port: string) => (port === 'layers' ? num(1) : ctx.input(port)),
    }
    await expect(d.evaluate(wrong)).rejects.toThrow(/not a layer set/)
  })
})

describe('neurons changed inside the viewer', () => {
  /** Ids are text, as every source publishes them (invariant 8). */
  const STR_SCHEMA = tableSchema(column('neuronId', 'str'), column('type', 'str'))
  const input = (ids: string[]) =>
    tableFromRows(
      STR_SCHEMA,
      ids.map((neuronId) => ({ neuronId, type: `T${neuronId}` })),
      'neurons',
    )

  /** A source that knows some neurons by id, and counts how often it was asked. */
  function lookupSource(known: Record<string, string>, fail: boolean | Error = false) {
    const asked: string[][] = []
    const source = {
      ...stubSource(),
      findNeurons: (req: { neuronIds?: readonly string[] }) => {
        asked.push([...(req.neuronIds ?? [])])
        if (fail) return Promise.reject(fail === true ? new Error('server said no.') : fail)
        const ids = (req.neuronIds ?? []).filter((id) => id in known)
        return Promise.resolve(
          tableFromRows(
            STR_SCHEMA,
            ids.map((neuronId) => ({ neuronId, type: known[neuronId]! })),
            'neurons',
          ),
        )
      },
    } as unknown as DataSource
    return { source, asked }
  }

  async function run(
    table: TableValue | undefined,
    selectionEdits: string[],
    source: DataSource,
    said: string[] = [],
    extra: ParamValues = {},
    refresh = false,
  ) {
    const d = def()
    const params = { ...defaultParams(d), ...extra, selectionEdits } as ParamValues
    const out = await d.evaluate({ ...evalContext(d, params, table, source, said), refresh })
    return {
      scene: parseSceneUrl(asString(out['url']))!,
      selected: out['selected'] as TableValue,
    }
  }

  it('applies them to the scene on top of the input', async () => {
    const { source } = lookupSource({})
    const { scene } = await run(input(['101', '102', '103']), ['+900', '-102'], source)
    expect(layersOf(scene)[1]!['segments']).toEqual(['101', '103', '900'])
  })

  it('emits what the scene shows, keeping the input’s rows and looking up the added ones', async () => {
    const { source, asked } = lookupSource({ '911': 'LC4' })
    const said: string[] = []
    const { selected } = await run(
      input(['111', '112']),
      ['+911', '+912', '-112'],
      source,
      said,
    )
    expect(selected.schema).toEqual(STR_SCHEMA)
    expect(selected.data['neuronId']).toEqual(['111', '911', '912'])
    // The input's own row, the dataset's row, and an id the dataset does not list.
    expect(selected.data['type']).toEqual(['T111', 'LC4', null])
    // Only the ids the input did not already describe are asked about.
    expect(asked).toEqual([['911', '912']])
    expect(said.join(' ')).toMatch(/1 neuron added in the viewer is not in the dataset/)
  })

  it('asks nothing when nothing was added, and nothing again for the same additions', async () => {
    const { source, asked } = lookupSource({ '921': 'A' })
    await run(input(['120']), ['-120'], source)
    expect(asked).toEqual([])
    // A restyle re-runs this cheap node; it must not re-query.
    await run(input(['120']), ['+921'], source)
    await run(input(['120']), ['+921'], source)
    expect(asked).toEqual([['921']])
  })

  it('says nothing where the dataset lists no neurons: a bare id is all it has', async () => {
    const { source } = lookupSource({}, new NoNeuronListError('lists no neurons.'))
    const said: string[] = []
    const { selected } = await run(input(['140']), ['+941'], source, said)
    expect(selected.data['neuronId']).toEqual(['140', '941'])
    expect(said).toEqual([])
  })

  it('keeps the link and an id-only row when the lookup fails, and asks again when invalidated', async () => {
    const { source, asked } = lookupSource({}, true)
    const said: string[] = []
    const { scene, selected } = await run(input(['130']), ['+931'], source, said)
    expect(layersOf(scene)[1]!['segments']).toEqual(['130', '931'])
    expect(selected.data['neuronId']).toEqual(['130', '931'])
    expect(said.join(' ')).toMatch(
      /Could not look up the 1 neuron .*server said no\. Use Invalidate Results/,
    )
    // Replayed rather than asked again: this node is cheap, and an upstream keystroke re-runs it.
    const again: string[] = []
    await run(input(['130', '131']), ['+931'], source, again)
    expect(asked).toHaveLength(1)
    expect(again.join(' ')).toMatch(/Could not look up/)
    // But a failure has not answered "none": Invalidate Results asks again at once.
    await run(input(['130']), ['+931'], source, [], {}, true)
    expect(asked).toHaveLength(2)
  })

  it('answers an id once when its first request was evicted and a neighbour kept it alive', async () => {
    // The lookup cache is an LRU of 1024 ids. 971 and 972 are looked up together, and filling the
    // cache evicts one of them alone, so the next run holds the first request through the other
    // and asks for the evicted one again — an id both requests can answer.
    const known = { '971': 'A', '972': 'B' }
    const { source } = lookupSource(known)
    await run(input(['150']), ['+971', '+972'], source)
    const filler = Array.from({ length: 1023 }, (_, i) => `+${980000 + i}`)
    await run(input(['150']), ['+971', ...filler], source)
    const { selected } = await run(input(['150']), ['+971', '+972'], source)
    expect(selected.data['neuronId']).toEqual(['150', '971', '972'])
  })

  it('lets a cancel end the run rather than warn that the lookup failed', async () => {
    const aborted = new AbortController()
    const source = {
      ...stubSource(),
      findNeurons: () => {
        aborted.abort()
        return Promise.reject(new Error('aborted'))
      },
    } as unknown as DataSource
    const d = def()
    const said: string[] = []
    const ctx = {
      ...evalContext(
        d,
        { ...defaultParams(d), selectionEdits: ['+991'] },
        input(['190']),
        source,
        said,
      ),
      signal: aborted.signal,
    }
    await expect(d.evaluate(ctx)).rejects.toThrow()
    expect(said.join(' ')).not.toMatch(/Could not look up/)
  })

  it('emits the added neurons with the dataset’s columns when no table is wired', async () => {
    const { source } = lookupSource({ '941': 'B' })
    const { scene, selected } = await run(undefined, ['+941'], source)
    expect(layersOf(scene)[1]!['segments']).toEqual(['941'])
    expect(selected.data['neuronId']).toEqual(['941'])
  })

  it('asks only for neurons nobody has looked up, however the added set moves', async () => {
    const { source, asked } = lookupSource({ '951': 'A', '952': 'B' })
    await run(input(['150']), ['+951'], source)
    await run(input(['150']), ['+951', '+952'], source)
    // An upstream edit taking 951 into the input and out again changes which ids are "added".
    await run(input(['150', '951']), ['+951', '+952'], source)
    const { selected } = await run(input(['150']), ['+951', '+952'], source)
    expect(asked).toEqual([['951'], ['952']])
    expect(selected.data['type']).toEqual(['T150', 'A', 'B'])
  })

  it('emits the same rows with and without an unrelated edit', async () => {
    // With no edit the input passes through; with one the rows are filtered. A row with no id, or
    // a plain table on this neurons port, must come out the same both ways.
    const { source } = lookupSource({})
    const blank = tableFromRows(
      STR_SCHEMA,
      [
        { neuronId: '160', type: 'A' },
        { neuronId: null, type: 'B' },
        { neuronId: '161', type: 'C' },
      ],
      'table',
    )
    const plain = await run(blank, [], source)
    const edited = await run(blank, ['-999'], source)
    expect(plain.selected.kind).toBe('neurons')
    expect(plain.selected.data['neuronId']).toEqual(['160', '161'])
    expect(edited.selected.data).toEqual(plain.selected.data)
    // And where nothing is dropped, the input itself — no copy per restyle.
    const whole = input(['162', '163'])
    expect((await run(whole, [], source)).selected).toBe(whole)
  })

  it('keeps a constant colour when the first neuron was added in the viewer', async () => {
    const { source } = lookupSource({})
    const { scene } = await run(input([]), ['+970'], source, [], {
      segmentColorMode: 'constant',
    })
    const layer = layersOf(scene)[1]!
    expect(layer['segments']).toEqual(['970'])
    expect(typeof layer['segmentDefaultColor']).toBe('string')
  })

  it('drops a hidden neuron by default, and lists it hidden with a visible column on request', async () => {
    const { source } = lookupSource({})
    const removed = await run(input(['180', '181']), ['~181'], source)
    // Default: the stored hidden note is ignored — hiding a neuron removes it, which the viewer
    // writes as `-181`; nothing here is hidden.
    expect(layersOf(removed.scene)[1]!['segments']).toEqual(['180', '181'])
    expect(removed.selected.schema.columns.map((c) => c.name)).not.toContain('visible')

    const keep = { hiddenNeurons: 'keep' }
    const { scene, selected } = await run(input(['180', '181']), ['~181'], source, [], keep)
    expect(layersOf(scene)[1]!['segments']).toEqual(['180', '!181'])
    expect(selected.data['neuronId']).toEqual(['180', '181'])
    expect(selected.data['visible']).toEqual([true, false])
    // And declared before a run.
    const d = def()
    const types = makeInferContext(
      d,
      { ...defaultParams(d), ...keep },
      {
        dataset: T.dataset('stub', 'manc:v1.2.3'),
        neurons: T.neurons(STR_SCHEMA),
      },
    )
    const declared = d.inferOutputs!(types)['selected']
    expect(declared?.kind === 'neurons' && declared.schema?.columns.map((c) => c.name)).toEqual(
      ['neuronId', 'type', 'visible'],
    )
  })

  it('declares Selected with the input’s schema, before anything has run', () => {
    const d = def()
    const types = makeInferContext(d, defaultParams(d), {
      dataset: T.dataset('stub', 'manc:v1.2.3'),
      neurons: T.neurons(STR_SCHEMA),
    })
    const out = d.inferOutputs!(types)
    expect(out['selected']).toEqual(T.neurons(STR_SCHEMA))
  })
})

/**
 * The `Control` port: a card driving this one.
 *
 * Both halves are here because only one of them is in the scene. The **segments** are: a
 * controller's ids reach the viewer through the scene like any others, which is why they can be
 * tested from `evaluate`. The **camera** is not, on purpose — a scene whose `position` changed
 * is a scene pointed somewhere else and re-navigates, tearing every layer down — so it travels
 * beside the scene as `focus` and all that can be checked here is the position being read off
 * the right row.
 */
describe('a card driving the scene', () => {
  const control = (rows: { id: string; part: string; at?: number }[]) =>
    makeTable(
      tableSchema(
        column(ID_COLUMN_NAME, 'str'),
        column('part', 'str'),
        column('x', 'f64'),
        column('y', 'f64'),
        column('z', 'f64'),
      ),
      {
        [ID_COLUMN_NAME]: rows.map((r) => r.id),
        part: rows.map((r) => r.part),
        x: rows.map((r) => r.at ?? 100),
        y: rows.map((r) => (r.at ?? 100) * 2),
        z: rows.map((r) => (r.at ?? 100) * 3),
      },
      'neurons',
    )

  it('adds the controller’s ids to the scene, without dropping what was there', async () => {
    const { scene } = await sceneFrom(
      {},
      neurons([{ neuronId: 10001, type: 'DNa02' }]),
      stubSource(),
      [],
      {
        control: control([
          { id: '10001', part: 'neuron' },
          { id: '20002', part: 'candidate' },
        ]),
      },
    )
    const segments = layersOf(scene).flatMap((l) => (l['segments'] as string[]) ?? [])
    expect(segments).toContain('10001')
    expect(segments).toContain('20002')
  })

  /** The pair is one question — does the second belong to the first — and one colour hides it. */
  it('colours the neuron and the candidate apart', async () => {
    const { scene } = await sceneFrom(
      {},
      neurons([{ neuronId: 10001, type: 'DNa02' }]),
      stubSource(),
      [],
      {
        control: control([
          { id: '10001', part: 'neuron' },
          { id: '20002', part: 'candidate' },
        ]),
      },
    )
    const colors = layersOf(scene)
      .map((l) => l['segmentColors'] as Record<string, string> | undefined)
      .find(Boolean)!
    expect(colors['10001']).toBeTruthy()
    expect(colors['20002']).toBeTruthy()
    expect(colors['10001']).not.toBe(colors['20002'])
  })

  /** A piece already accepted is a third thing, and takes a third hue. */
  it('colours an accepted piece apart from the neuron and the candidate', async () => {
    const { scene } = await sceneFrom({}, undefined, stubSource(), [], {
      control: control([
        { id: '10001', part: 'neuron' },
        { id: '20002', part: 'candidate' },
        { id: '30003', part: 'accepted' },
      ]),
    })
    const colors = layersOf(scene)
      .map((l) => l['segmentColors'] as Record<string, string> | undefined)
      .find(Boolean)!
    expect(new Set([colors['10001'], colors['20002'], colors['30003']]).size).toBe(3)
    expect(colors['30003']).toBe(controlPartColor('accepted'))
  })

  /** The accepted piece in hand, among other green ones: the same green, a lighter step. */
  it('colours an accepted piece in focus apart from the other accepted ones', async () => {
    const { scene } = await sceneFrom({}, undefined, stubSource(), [], {
      control: control([
        { id: '10001', part: 'neuron' },
        { id: '30003', part: 'accepted' },
        { id: '40004', part: 'focus' },
      ]),
    })
    const colors = layersOf(scene)
      .map((l) => l['segmentColors'] as Record<string, string> | undefined)
      .find(Boolean)!
    expect(colors['40004']).toBe(FOCUS_GREEN)
    expect(colors['40004']).not.toBe(colors['30003'])
  })

  /** The camera reads the first row, so sorting the table cannot move it somewhere else. */
  it('reads the camera off the first row, in nanometres', () => {
    expect(
      controlFocusNm(
        control([
          { id: '1', part: 'neuron', at: 7 },
          { id: '2', part: 'candidate', at: 999 },
        ]),
      ),
    ).toEqual([7, 14, 21])
  })

  it('points no camera where the table carries no position', () => {
    const bare = makeTable(
      tableSchema(column(ID_COLUMN_NAME, 'str')),
      { [ID_COLUMN_NAME]: ['1'] },
      'neurons',
    )
    expect(controlFocusNm(bare)).toBeUndefined()
    expect(controlFocusNm(undefined)).toBeUndefined()
  })
})

describe('where the frame looks', () => {
  /** 16 × 16 × 45 nm voxels, as the link's `dimensions` say. */
  const LINK = `https://ng.example.org/#!${encodeURIComponent(
    JSON.stringify({
      dimensions: { x: [1.6e-8, 'm'], y: [1.6e-8, 'm'], z: [4.5e-8, 'm'] },
      layers: [],
    }),
  )}`
  const camera = { position: [5, 6, 7], projectionScale: 900, crossSectionScale: 2 }
  const carried = carriedSceneDataset('eye:abc', 'dense eye', { layers: [] }, camera, {
    cameraFor: 'e01#0',
    zoomFor: 'e01#0',
    selectionFor: 'e01#0',
  })
  const point = makeTable(
    tableSchema(
      column(ID_COLUMN_NAME, 'str'),
      column('x', 'f64'),
      column('y', 'f64'),
      column('z', 'f64'),
    ),
    { [ID_COLUMN_NAME]: ['1'], x: [160], y: [320], z: [450] },
    'neurons',
  )

  it('sends a carried scene’s camera as it is, in its own units and scales', () => {
    expect(frameFraming(undefined, carried, LINK)).toEqual({
      focus: [5, 6, 7],
      focusScales: camera,
      focusFor: 'e01#0',
      focusZoomFor: 'e01#0',
      selectionFor: 'e01#0',
    })
  })

  it('converts a Control point from nanometres, and lets it win over a carried camera', () => {
    const framing = { focus: [10, 20, 10], focusWidth: CONTROL_FRAME_NM / 45 }
    expect(frameFraming(point, undefined, LINK)).toEqual(framing)
    // The carried scene's segments keep their tag: the Control point frames, it keeps no picks.
    expect(frameFraming(point, carried, LINK)).toEqual({ ...framing, selectionFor: 'e01#0' })
  })

  it('falls back to the carried camera where a Control point cannot be converted', () => {
    const unitless = `https://ng.example.org/#!${encodeURIComponent(JSON.stringify({ layers: [] }))}`
    expect(frameFraming(point, carried, unitless)).toEqual({
      focus: [5, 6, 7],
      focusScales: camera,
      focusFor: 'e01#0',
      focusZoomFor: 'e01#0',
      selectionFor: 'e01#0',
    })
  })

  it('says what a carried camera is for, so an equal one for another item is sent again', () => {
    const forItem = carriedSceneDataset('eye:abc', 'x', { layers: [] }, camera, {
      cameraFor: 'e05',
      zoomFor: 'e05',
      selectionFor: 'e05',
    })
    expect(frameFraming(undefined, forItem, LINK)).toMatchObject({ focusFor: 'e05' })
  })

  it('holds a carried camera until the link shows its scene', () => {
    const state = {
      layers: [{ type: 'segmentation', name: 'orphan', segments: ['648518346974762954'] }],
    }
    const next = carriedSceneDataset('eye:abc', 'x', state, camera, {
      cameraFor: 'e04',
      zoomFor: 'e04',
      selectionFor: 'e04',
    })
    const linkOf = (segments: string[]) =>
      `https://ng.example.org/#!${encodeURIComponent(
        JSON.stringify({ layers: [{ type: 'segmentation', name: 'orphan', segments }] }),
      )}`
    // The node has not run for this item yet: its link still shows the last one.
    expect(frameFraming(undefined, next, linkOf(['11']))).toEqual({})
    expect(frameFraming(undefined, next, linkOf(['648518346974762954', '11']))).toMatchObject({
      focus: [5, 6, 7],
      focusFor: 'e04',
    })
  })

  it('holds a points-only item’s camera until the link carries its points', () => {
    const points = (at: number[]) => ({
      type: 'annotation',
      name: 'ends',
      source: 'local://annotations',
      annotations: [{ type: 'point', id: 'p', point: at }],
    })
    const next = carriedSceneDataset('eye:abc', 'x', { layers: [points([1, 2, 3])] }, camera, {
      cameraFor: 'e06',
      zoomFor: 'e06',
      selectionFor: 'e06',
    })
    const linkOf = (at: number[]) =>
      `https://ng.example.org/#!${encodeURIComponent(JSON.stringify({ layers: [points(at)] }))}`
    expect(frameFraming(undefined, next, linkOf([9, 9, 9]))).toEqual({})
    expect(frameFraming(undefined, next, linkOf([1, 2, 3]))).toMatchObject({ focusFor: 'e06' })
  })

  it('points nowhere with neither, or a camera with no position, but tags its segments', () => {
    expect(frameFraming(undefined, DATASET, LINK)).toEqual({})
    const zoomOnly = carriedSceneDataset(
      'eye:abc',
      'x',
      { layers: [] },
      { projectionScale: 900 },
      { cameraFor: 'e01#0', zoomFor: 'e01#0', selectionFor: 'e01#0' },
    )
    expect(frameFraming(undefined, zoomOnly, LINK)).toEqual({ selectionFor: 'e01#0' })
  })
})
