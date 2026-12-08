/**
 * Scene editing, against the shapes the live endpoint actually returns.
 *
 * The states are not uniform and the differences are load-bearing, so the fixtures here are
 * trimmed copies of real ones rather than an idealised template: hemibrain publishes bare
 * `{ layers }`, manc publishes a full curated camera, male-CNS publishes thirty-odd layers of
 * which exactly one holds neurons. Every test below pins something that would fail silently —
 * a scene that renders, just not the one anyone asked for.
 */

import { describe, expect, it } from 'vitest'

import type { NgScene } from './scene'
import {
  decodeSavedView,
  encodeSavedView,
  isAltDigit,
  FRAME_KEYS_MESSAGE,
  isFrameHoverMessage,
  isFrameKeysMessage,
  isFrameSetViewMessage,
  eyeCheckKeyOf,
  isPickKey,
  reviewKeyOf,
} from './frameMessage'
import {
  buildScene,
  layerSourceUrl,
  proxiedViewer,
  ownedLayerNames,
  spliceSegments,
  parseSceneUrl,
  patchUrl,
  sceneIdentity,
  layerPanelPatch,
  withLayerPanel,
  scenePatchUrl,
  sceneUrl,
  segmentationLayerIndex,
  viewerKind,
  splitSceneUrl,
  selfHostedViewer,
  inPlaceChanges,
  selectionLayerName,
  layerListing,
  segmentEntry,
  sceneUrlBase,
  viewerBaseFor,
} from './scene'

/** Layers with each source read as its URL, the spelling a link changes when the bounds are off. */
function withSourceUrls<L extends { source?: unknown }>(
  layers: L[],
): Array<L & { source?: string }> {
  return layers.map((l) => ({ ...l, source: layerSourceUrl(l.source) }))
}

/** hemibrain:v1.2.1, trimmed. No dimensions, no position, no layout — this is the whole state. */
const HEMIBRAIN: NgScene = {
  layers: [
    {
      type: 'image',
      source: 'precomputed://gs://neuroglancer-janelia-flyem-hemibrain/emdata/clahe_yz/jpeg',
      name: 'hemibrain:v1.2.1-grayscalejpeg',
    },
    {
      type: 'segmentation',
      source: 'precomputed://gs://neuroglancer-janelia-flyem-hemibrain/v1.2/segmentation',
      name: 'hemibrain:v1.2.1',
    },
    {
      type: 'annotation',
      source: 'precomputed://gs://neuroglancer-janelia-flyem-hemibrain/v1.2/synapses',
      name: 'hemibrain:v1.2.1-synapses',
    },
  ],
}

/** manc:v1.2.3, trimmed to the keys that matter. Note the pre-existing `segmentColors`. */
const MANC: NgScene = {
  title: 'manc-v1.2.3-neuprint-layers',
  dimensions: { x: [8e-9, 'm'], y: [8e-9, 'm'], z: [8e-9, 'm'] },
  position: [23741.26953125, 29306.5546875, 43705.33984375],
  projectionScale: 91364.04452716278,
  showSlices: false,
  layout: '3d',
  selectedLayer: { flex: 1.49, size: 426, visible: true, layer: 'manc:v1.2.3' },
  layers: [
    { type: 'image', name: 'em', source: { url: 'precomputed://gs://flyem-vnc/jpeg' } },
    {
      type: 'segmentation',
      name: 'manc:v1.2.3',
      source: [{ url: 'precomputed://gs://manc-seg-v1p2/manc-seg-v1.2' }],
      tab: 'segments',
      segments: [],
      segmentColors: { '33946': '#808080' },
    },
    {
      type: 'segmentation',
      name: 'neuropils',
      source: { url: 'precomputed://gs://roi/roi-202208' },
    },
    { type: 'annotation', name: 'presyn', source: 'precomputed://gs://manc-seg-v1p2/synapses' },
  ],
}

describe('finding the layer that holds neurons', () => {
  it('picks the layer named after the dataset, not the first segmentation layer', () => {
    // male-CNS ships thirty segmentation layers — ROI shells, nuclei, cross-dataset mesh
    // overlays. Writing neuron ids into `brain-shell` displays nothing, with nothing to blame.
    const scene: NgScene = {
      layers: [
        {
          type: 'segmentation',
          name: 'brain-neuropil-shell',
          source: 'precomputed://gs://b/shells',
        },
        {
          type: 'segmentation',
          name: 'male-cns:v0.9',
          source: 'precomputed://gs://b/segmentation',
        },
        { type: 'segmentation', name: 'nuclei', source: 'precomputed://gs://b/nuclei' },
      ],
    }
    expect(segmentationLayerIndex(scene, 'male-cns:v0.9')).toBe(1)
  })

  it('matches on the dataset family, so a version bump does not orphan the layer', () => {
    // The graph carries `manc:v1.2.3`; a state built for the family still has to match.
    expect(segmentationLayerIndex(MANC, 'manc:v1.2.4')).toBe(1)
  })

  it('falls back to the first segmentation layer rather than dropping every neuron', () => {
    const scene: NgScene = {
      layers: [
        { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
        { type: 'segmentation', name: 'something-else', source: 'precomputed://gs://b/seg' },
      ],
    }
    expect(segmentationLayerIndex(scene, 'unknown:v1')).toBe(1)
  })

  it('reports -1 when there is no segmentation layer at all', () => {
    expect(segmentationLayerIndex({ layers: [{ type: 'image', name: 'em' }] }, 'x')).toBe(-1)
    expect(segmentationLayerIndex({}, 'x')).toBe(-1)
  })
})

describe('pointing a scene at segments', () => {
  const layersOf = (scene: NgScene) => scene['layers'] as Array<Record<string, unknown>>

  it('writes ids as strings into the dataset layer and leaves the others alone', () => {
    // Neuroglancer keys segments by string; numeric ids would round-trip as numbers and be
    // ignored, which looks exactly like a dataset with no meshes.
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [10001, 10002] })
    expect(layersOf(scene)[1]!['segments']).toEqual(['10001', '10002'])
    expect(layersOf(scene)[2]!['segments']).toBeUndefined()
  })

  /*
   * The chokepoint test, and the reason the filter is here rather than in the node.
   *
   * An id `parseUint64` cannot read is not a dropped id — it throws out of the layer's own
   * restore, so neuroglancer deletes the layer before it was initialised and leaves behind a
   * hover subscription that throws for the life of the document. `out.neuroglancer` filters
   * first so it can count and warn, but `NeuroglancerProfileFrame` is the other caller and it
   * hands over whatever `idText` read off a profile row — which by design applies no grammar.
   */
  it('drops an id the viewer could not parse, whichever caller supplied it', () => {
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      // A label from a relabelled table, a signed and a zero-padded id — both legal *transport*
      // ids per `core/ids.ts` and neither a segment id — and a wide cell as `String` prints it.
      segments: [10001, 'LC4', '-1', '007', '1e+21', 10002],
    })
    expect(layersOf(scene)[1]!['segments']).toEqual(['10001', '10002'])
  })

  it('drops a segmentColors key on the same rule, since the same parser reads it', () => {
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      segmentColors: { '1': '#3987e5', LC4: '#ff0000' },
    })
    expect(layersOf(scene)[1]!['segmentColors']).toEqual({ '1': '#3987e5' })
  })

  it('clears the colours the dataset shipped instead of leaving a stray one behind', () => {
    // manc publishes `segmentColors: {33946: '#808080'}`. Merging would leave one neuron
    // grey for reasons nobody could trace back to a param.
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1, 2],
      segmentColors: { '1': '#3987e5' },
    })
    expect(layersOf(scene)[1]!['segmentColors']).toEqual({ '1': '#3987e5' })

    const flat = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      segmentDefaultColor: '#3987e5',
    })
    expect(flat['layers'] && layersOf(flat)[1]!['segmentColors']).toEqual({})
    expect(layersOf(flat)[1]!['segmentDefaultColor']).toBe('#3987e5')
  })

  it('does not mutate the published scene, which is cached and shared', () => {
    const before = JSON.stringify(MANC)
    buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [7],
      segmentColors: { '7': '#fff' },
    })
    expect(JSON.stringify(MANC)).toBe(before)
  })

  it('keeps the curated camera and every context layer by default', () => {
    // The whole reason to reuse a published scene rather than build one: position,
    // projectionScale, the EM volume, the ROI meshes and the synapse layers.
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    expect(scene['position']).toEqual(MANC['position'])
    expect(scene['projectionScale']).toBe(MANC['projectionScale'])
    expect(scene['dimensions']).toEqual(MANC['dimensions'])
    expect(layersOf(scene)).toHaveLength(4)
  })

  it('can strip back to the neuron layer alone', () => {
    // male-CNS publishes 38 kB of state before a single neuron id is added. Worth having
    // until you want to paste the link somewhere.
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      layers: 'segmentation',
    })
    expect(layersOf(scene)).toHaveLength(1)
    expect(layersOf(scene)[0]!['name']).toBe('manc:v1.2.3')
  })
})

describe('a scene somebody wrote, carried on the dataset', () => {
  const layersOf = (scene: NgScene) => scene['layers'] as Array<Record<string, unknown>>
  /** Two filled layers and an empty one, as an Eye Check item's scene arrives. */
  const CARRIED: NgScene = {
    layout: 'xy-3d',
    prefetch: false,
    layers: [
      { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
      {
        type: 'segmentation',
        name: 'orphan',
        source: 'graphene://x',
        segments: ['11'],
        segmentColors: { '11': '#f97316' },
      },
      { type: 'segmentation', name: 'target', source: 'graphene://x', segments: ['22'] },
      {
        type: 'segmentation',
        name: 'piece',
        source: 'graphene://x',
        segments: [],
        ignoreNullVisibleSet: false,
      },
    ],
  }

  it('keeps every selection as written when no segments are given', () => {
    const scene = buildScene(CARRIED, {
      datasetId: 'eye:1',
      segments: [],
      keepSceneSelections: true,
    })
    expect(layersOf(scene).map((l) => l['segments'])).toEqual([undefined, ['11'], ['22'], []])
    expect(layersOf(scene)[1]!['segmentColors']).toEqual({ '11': '#f97316' })
    expect(layersOf(scene)[3]!['ignoreNullVisibleSet']).toBe(false)
    expect(scene['prefetch']).toBe(false)
  })

  it('adds given segments to the target layer rather than replacing what it shows', () => {
    const scene = buildScene(CARRIED, {
      datasetId: 'eye:1',
      segments: ['33', '11'],
      segmentColors: { '33': '#00ff00' },
      keepSceneSelections: true,
    })
    expect(layersOf(scene)[1]).toMatchObject({
      segments: ['11', '33'],
      segmentColors: { '11': '#f97316', '33': '#00ff00' },
    })
  })

  it('keeps only ids neuroglancer can read, and counts a hidden one as there', () => {
    const scene = buildScene(
      {
        layers: [
          {
            type: 'segmentation',
            name: 'orphan',
            segments: [648518346974762900, 'LC4', '!22', '11'],
            segmentColors: { LC4: '#000000', '11': '#f97316' },
          },
        ],
      },
      { datasetId: 'eye:1', segments: ['22', '33'], keepSceneSelections: true },
    )
    expect(layersOf(scene)[0]).toMatchObject({
      segments: ['!22', '11', '33'],
      segmentColors: { '11': '#f97316' },
    })
  })

  it('adds nothing the scene shows in another layer, and checks the ids of every layer', () => {
    const scene = buildScene(
      {
        layers: [
          { type: 'segmentation', name: 'orphan', segments: ['11'] },
          { type: 'segmentation', name: 'target', segments: ['22', 'LC4'] },
        ],
      },
      { datasetId: 'eye:1', segments: ['22'], keepSceneSelections: true },
    )
    expect(layersOf(scene).map((l) => l['segments'])).toEqual([['11'], ['22']])
  })

  it('lets the scene’s colours win, and gives an added segment the default as its own colour', () => {
    const scene = buildScene(CARRIED, {
      datasetId: 'eye:1',
      segments: ['11', '44'],
      segmentColors: { '11': '#000000' },
      segmentDefaultColor: '#123456',
      keepSceneSelections: true,
    })
    const orphan = layersOf(scene)[1]!
    expect(orphan['segmentColors']).toEqual({ '11': '#f97316', '44': '#123456' })
    expect(orphan).not.toHaveProperty('segmentDefaultColor')
  })

  it('keeps every content layer under “neurons only”, dropping the EM', () => {
    const withPoints: NgScene = {
      ...CARRIED,
      layers: [
        ...(CARRIED['layers'] as unknown[]),
        {
          type: 'annotation',
          name: 'contact',
          source: { url: 'local://annotations' },
          annotations: [],
        },
      ],
    }
    const scene = buildScene(withPoints, {
      datasetId: 'eye:1',
      segments: [],
      layers: 'segmentation',
      keepSceneSelections: true,
    })
    expect(layersOf(scene).map((l) => l['name'])).toEqual([
      'orphan',
      'target',
      'piece',
      'contact',
    ])
  })

  it('still clears a published scene’s preset selection, which is what the option changes', () => {
    const scene = buildScene(CARRIED, { datasetId: 'eye:1', segments: [] })
    expect(layersOf(scene)[1]).toMatchObject({ segments: [], segmentColors: {} })
  })
})

describe('the Eye Check keys', () => {
  const chord = (
    code: string,
    mods: Partial<Record<'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey', boolean>> = {},
  ) => ({
    code,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    ...mods,
  })
  it('reads the answer letters by code and the actions by name, bare only', () => {
    expect(eyeCheckKeyOf(chord('KeyQ'))).toEqual({ choice: 'KeyQ' })
    expect(eyeCheckKeyOf(chord('KeyG'))).toEqual({ choice: 'KeyG' })
    expect(eyeCheckKeyOf(chord('KeyJ'))).toEqual({ action: 'next' })
    expect(eyeCheckKeyOf(chord('Enter'))).toEqual({ action: 'note' })
    // Shift with a letter is a neuroglancer tool; E is its rotation.
    expect(eyeCheckKeyOf(chord('KeyQ', { shiftKey: true }))).toBeUndefined()
    expect(eyeCheckKeyOf(chord('KeyE'))).toBeUndefined()
  })
  it('is claimed only by a keys message that says so', () => {
    expect(
      isFrameKeysMessage({ type: FRAME_KEYS_MESSAGE, altDigits: false, eyeCheck: true }),
    ).toBe(true)
    expect(
      isFrameKeysMessage({ type: FRAME_KEYS_MESSAGE, altDigits: false, eyeCheck: 'yes' }),
    ).toBe(false)
  })
})

describe('the camera message', () => {
  const message = { type: 'coda:ng-set-view', position: [1, 2, 3] }
  it('takes neuroglancer’s own scales, and refuses ones it could not apply', () => {
    expect(
      isFrameSetViewMessage({ ...message, projectionScale: 10000, crossSectionScale: 2 }),
    ).toBe(true)
    expect(isFrameSetViewMessage({ ...message, projectionScale: 0 })).toBe(false)
    expect(isFrameSetViewMessage({ ...message, crossSectionScale: Number.NaN })).toBe(false)
    expect(isFrameSetViewMessage({ ...message, position: [] })).toBe(false)
    expect(isFrameSetViewMessage({ ...message, position: [1, Number.POSITIVE_INFINITY] })).toBe(
      false,
    )
  })
})

describe('defaults a published scene gets wrong for an embed', () => {
  it('turns the axis lines off, whatever the dataset published', () => {
    // Drawn through the middle of the volume, and at a glance they read as anatomy.
    expect(buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })['showAxisLines']).toBe(
      false,
    )
    expect(
      buildScene(HEMIBRAIN, { datasetId: 'hemibrain:v1.2.1', segments: [] })['showAxisLines'],
    ).toBe(false)
  })

  it('closes the layer side panel, keeping the rest of what the panel declared', () => {
    // MANC and male-CNS both publish `visible: true`, which opens a panel over a third of a
    // card that is already smaller than the browser window those states were framed for.
    const panel = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })['selectedLayer']
    expect(panel).toEqual({ flex: 1.49, size: 426, visible: false, layer: 'manc:v1.2.3' })
  })

  it('does not invent a panel for a dataset that publishes none', () => {
    // hemibrain has no `selectedLayer`, and neuroglancer's own default is closed already.
    const scene = buildScene(HEMIBRAIN, { datasetId: 'hemibrain:v1.2.1', segments: [1] })
    expect(scene['selectedLayer']).toBeUndefined()
  })

  it('leaves both out of a patch, so they are opening defaults and not a policy', () => {
    // Re-sending them on every update would slam shut a panel the user had just opened, and
    // undo their axis lines, each time anything upstream changed.
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    const patch = parseSceneUrl(scenePatchUrl(undefined, scene))!
    expect(patch['showAxisLines']).toBeUndefined()
    expect(patch['selectedLayer']).toBeUndefined()
  })

  it('does not mutate the published scene while overriding it', () => {
    const before = JSON.stringify(MANC)
    buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    expect(JSON.stringify(MANC)).toBe(before)
  })
})

describe("the layer bar, which is the surface's choice", () => {
  const MANC_SCENE = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })

  it('turns the bar off and keeps whatever else the state said about the controls', () => {
    const scene = withLayerPanel(
      { ...MANC, uiControlVisibility: { showLocation: false, showLayerPanel: true } },
      false,
    )
    expect(scene['uiControlVisibility']).toEqual({ showLocation: false, showLayerPanel: false })
  })

  it('supplies the key for a state that published none', () => {
    const scene = withLayerPanel(
      buildScene(HEMIBRAIN, { datasetId: 'hemibrain:v1.2.1', segments: [1] }),
      false,
    )
    expect(scene['uiControlVisibility']).toEqual({ showLayerPanel: false })
  })

  it('shows it by removing the key, so an untouched scene comes back as itself', () => {
    // A full navigation resets first, so absent is neuroglancer's own default.
    expect(withLayerPanel(MANC_SCENE, true)).toBe(MANC_SCENE)
  })

  it('shows it again on a state resumed from a card that hid it', () => {
    const fromCard = withLayerPanel(MANC_SCENE, false)
    expect(withLayerPanel(fromCard, true)['uiControlVisibility']).toBeUndefined()
    expect(
      withLayerPanel(
        { ...fromCard, uiControlVisibility: { showLayerPanel: false, x: 1 } },
        true,
      )['uiControlVisibility'],
    ).toEqual({ x: 1 })
  })

  it('is not a buildScene default, because the scene is also the link opened in a tab', () => {
    // Whoever opens the scene outside the embed has the room, and wants the bar back.
    expect(MANC_SCENE['uiControlVisibility']).toBeUndefined()
  })

  it('stays out of a selection patch unless it is sent on purpose', () => {
    const scene = withLayerPanel(MANC_SCENE, false)
    expect(
      parseSceneUrl(scenePatchUrl(undefined, scene))!['uiControlVisibility'],
    ).toBeUndefined()
    const sent = parseSceneUrl(
      scenePatchUrl(undefined, scene, undefined, layerPanelPatch(true)),
    )!
    expect(sent['uiControlVisibility']).toEqual({ showLayerPanel: true })
    expect(sent['layers']).toBeDefined()
  })

  it('does not mutate the scene it is handed', () => {
    const scene = { ...MANC, uiControlVisibility: { showLayerPanel: false, x: 1 } }
    const before = JSON.stringify(scene)
    withLayerPanel(scene, true)
    withLayerPanel(scene, false)
    expect(JSON.stringify(scene)).toBe(before)
  })
})

describe('the keys a bare scene has to be given', () => {
  it('supplies a 3D layout and no section planes when the dataset publishes none', () => {
    // hemibrain publishes `{ layers }` and nothing else. Neuroglancer's own defaults open it
    // in 4-panel with EM planes cutting through the neurons you came to look at.
    const scene = buildScene(HEMIBRAIN, { datasetId: 'hemibrain:v1.2.1', segments: [1] })
    expect(scene['layout']).toBe('3d')
    expect(scene['showSlices']).toBe(false)
  })

  it('lets the caller override what the dataset published', () => {
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      layout: '4panel',
      showSlices: true,
    })
    expect(scene['layout']).toBe('4panel')
    expect(scene['showSlices']).toBe(true)
  })

  it('strips neuPrint Explorer bookkeeping that is not viewer state', () => {
    // hemibrain:v1.1 carries `badlayers`, a note about layers the Explorer knows are broken.
    const scene = buildScene(
      { ...HEMIBRAIN, badlayers: ['x'] },
      {
        datasetId: 'hemibrain:v1.1',
        segments: [1],
      },
    )
    expect(scene['badlayers']).toBeUndefined()
  })

  it('survives a dataset with no published scene at all', () => {
    const scene = buildScene(undefined, { datasetId: 'x:v1', segments: [1] })
    expect(scene['layers']).toEqual([])
    expect(scene['layout']).toBe('3d')
  })
})

describe('updating a viewer someone is already looking through', () => {
  it('carries only what this app owns, so the camera survives the merge', () => {
    // Neuroglancer resets before restoring a plain `#!`, which threw away the framing on
    // every upstream edit. `#!+` restores *over* the live state, and keys it does not
    // mention keep their current values — so the camera must not be mentioned.
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1, 2] })
    const patch = parseSceneUrl(scenePatchUrl(undefined, scene))!
    expect(Object.keys(patch)).toEqual(['layers'])
    expect(patch['position']).toBeUndefined()
    expect(patch['projectionScale']).toBeUndefined()
  })

  it('uses the merge marker, not the replacing one', () => {
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    expect(scenePatchUrl(undefined, scene)).toContain('/#!+')
    expect(sceneUrl(undefined, scene)).not.toContain('#!+')
  })

  it('sends the whole layer list, because the merge is per key and not per layer', () => {
    // A patch naming only the segmentation layer deletes the EM volume and every ROI mesh
    // beside it — verified against the deployed viewer, and the one thing here that looks
    // like it ought to work the other way.
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    const patch = parseSceneUrl(scenePatchUrl(undefined, scene))!
    expect((patch['layers'] as unknown[]).length).toBe(4)
  })

  it('reads a patch URL back, so a round-trip does not depend on which form it took', () => {
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [7] })
    const split = splitSceneUrl(scenePatchUrl('https://ng.example.org/', scene))
    expect(split?.base).toBe('https://ng.example.org')
    expect((split?.scene['layers'] as unknown[]).length).toBe(4)
  })
})

describe('layers added on top of what a dataset publishes', () => {
  const SHELL = {
    type: 'segmentation',
    name: 'brain shell',
    source: 'precomputed://gs://b/shell',
  }

  it('appends them after the published ones, so a curated order is not reordered', () => {
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      extraLayers: [SHELL],
    })
    const names = (scene['layers'] as Array<Record<string, unknown>>).map((l) => l['name'])
    expect(names[names.length - 1]).toBe('brain shell')
    expect(names.slice(0, -1)).toEqual(
      (MANC['layers'] as Array<Record<string, unknown>>).map((l) => l['name']),
    )
  })

  it('keeps them when the published layers are trimmed to the neurons', () => {
    // `layers: 'segmentation'` is about how much of the *dataset's* scene to carry — 38 kB of
    // context on male-CNS. A layer somebody wired up is not published context to trim.
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      layers: 'segmentation',
      extraLayers: [SHELL],
    })
    expect((scene['layers'] as Array<Record<string, unknown>>).map((l) => l['name'])).toEqual([
      'manc:v1.2.3',
      'brain shell',
    ])
  })

  it('renames one that collides, because a duplicate name is not a merge', () => {
    // Neuroglancer keys layers by name and the second one wins — the first becomes unreachable,
    // silently. A datasource left on its default name beside a scene that publishes the same one
    // is the first case anybody will hit.
    const scene = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      extraLayers: [
        { ...SHELL, name: 'manc:v1.2.3' },
        { ...SHELL, name: 'manc:v1.2.3' },
      ],
    })
    const names = (scene['layers'] as Array<Record<string, unknown>>).map((l) => l['name'])
    // `_2` rather than a space: the suffixing is `uniqueName` from `core/types.ts`, which is the
    // one statement of Coda's collision rule, and a second loop here for the sake of a separator
    // is the bet its own comment records losing twice.
    expect(names.filter((n) => String(n).startsWith('manc:v1.2.3'))).toEqual([
      'manc:v1.2.3',
      'manc:v1.2.3_2',
      'manc:v1.2.3_3',
    ])
  })

  it('does not let an extra layer catch the neuron selection', () => {
    /*
     * The failure the splice was generalised to prevent. `segmentationLayerIndex` answers -1 for
     * a published scene with no segmentation in it, so nothing of the published scene carries
     * `segments` — and the old rule, "our layer is the first one with a segments array", then
     * picked the *extra* layer and wrote the user's neurons into whatever it was displaying.
     */
    const imageOnly: NgScene = {
      layers: [{ type: 'image', name: 'em', source: 'precomputed://gs://b/em' }],
    }
    const next = buildScene(imageOnly, {
      datasetId: 'nothing:v1',
      segments: [7, 8],
      extraLayers: [{ ...SHELL, segments: ['99'] }],
    })
    const live: NgScene = {
      layers: [
        { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
        { type: 'segmentation', name: 'brain shell', source: 'precomputed://gs://b/shell' },
      ],
    }
    const layers = spliceSegments(live, next, ownedLayerNames(next, 'nothing:v1', 1))![
      'layers'
    ] as Array<Record<string, unknown>>
    expect(layers[1]!['segments']).toEqual(['99'])
  })

  it('splices every layer of ours, not just the first', () => {
    const next = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [7],
      extraLayers: [{ ...SHELL, name: 'mine', segments: ['42'] }],
    })
    const live: NgScene = {
      layers: [
        { type: 'segmentation', name: 'manc:v1.2.3', source: 'x', segments: ['1'] },
        { type: 'segmentation', name: 'mine', source: 'y', segments: ['1'], objectAlpha: 0.2 },
      ],
    }
    const layers = spliceSegments(live, next, ownedLayerNames(next, 'manc:v1.2.3', 1))![
      'layers'
    ] as Array<Record<string, unknown>>
    expect(layers[0]!['segments']).toEqual(['7'])
    expect(layers[1]!['segments']).toEqual(['42'])
    // Only the segment fields are copied, so a layer the user restyled keeps their styling.
    expect(layers[1]!['objectAlpha']).toBe(0.2)
  })

  it('declines when a layer of ours is not in the live state at all', () => {
    // A datasource wired up after the frame loaded: the *list* has changed rather than a
    // selection within it, and the caller's next tier down sends the whole list, which is
    // exactly what that needs. Re-adding it here would also re-add one the user deleted.
    const next = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [7],
      extraLayers: [{ ...SHELL, segments: ['42'] }],
    })
    const live: NgScene = {
      layers: [{ type: 'segmentation', name: 'manc:v1.2.3', source: 'x', segments: ['1'] }],
    }
    expect(spliceSegments(live, next, ownedLayerNames(next, 'manc:v1.2.3', 1))).toBeUndefined()
  })
})

describe('which layers are ours', () => {
  /**
   * male-CNS's real shape, trimmed: the dataset's own layer, then published shells that carry a
   * preset `segments` array of their own. Sixteen of male-CNS's thirty-eight do; MANC has eight
   * and optic-lobe seven.
   */
  const PRESET: NgScene = {
    layers: [
      { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
      { type: 'segmentation', name: 'male-cns:v0.9', source: 'precomputed://gs://b/seg' },
      {
        type: 'segmentation',
        name: 'brain-neuropil-shell',
        source: 'precomputed://gs://b/shell',
        segments: ['1', '2', '3'],
      },
      {
        type: 'segmentation',
        name: 'brain-neuropils',
        source: 'precomputed://gs://b/np',
        segments: ['7'],
      },
    ],
  }

  it('does not claim a published layer that ships its own selection', () => {
    // The failure this exists to prevent: "every layer with a `segments` array" is sixteen layers
    // on male-CNS, none of them ours. Claiming them means our copy of a shell overwrites the
    // user's live one — and deleting any of the sixteen bails the splice, throwing away every
    // layer edit they made.
    const scene = buildScene(PRESET, { datasetId: 'male-cns:v0.9', segments: [42] })
    expect(ownedLayerNames(scene, 'male-cns:v0.9', 0)).toEqual(['male-cns:v0.9'])
  })

  it('claims the extras it appended, and only those', () => {
    const scene = buildScene(PRESET, {
      datasetId: 'male-cns:v0.9',
      segments: [42],
      extraLayers: [{ type: 'segmentation', name: 'mine', source: 'precomputed://gs://b/x' }],
    })
    expect(ownedLayerNames(scene, 'male-cns:v0.9', 1)).toEqual(['male-cns:v0.9', 'mine'])
  })

  it('claims only the extras when the published scene has no segmentation of its own', () => {
    const imageOnly: NgScene = { layers: [{ type: 'image', name: 'em', source: 'x' }] }
    const scene = buildScene(imageOnly, {
      datasetId: 'nothing:v1',
      segments: [1],
      extraLayers: [{ type: 'segmentation', name: 'mine', source: 'y', segments: ['9'] }],
    })
    expect(ownedLayerNames(scene, 'nothing:v1', 1)).toEqual(['mine'])
  })

  it('leaves a published preset alone through a whole splice', () => {
    const next = buildScene(PRESET, { datasetId: 'male-cns:v0.9', segments: [42] })
    const live: NgScene = {
      layers: [
        { type: 'image', name: 'em', source: 'x' },
        { type: 'segmentation', name: 'male-cns:v0.9', source: 'y', segments: ['1'] },
        // The user has been at it: a different selection in a shell layer, which is theirs.
        { type: 'segmentation', name: 'brain-neuropil-shell', source: 'z', segments: ['5'] },
      ],
    }
    const merged = spliceSegments(live, next, ownedLayerNames(next, 'male-cns:v0.9', 0))!
    const layers = merged['layers'] as Array<Record<string, unknown>>
    expect(layers[1]!['segments']).toEqual(['42'])
    expect(layers[2]!['segments']).toEqual(['5'])
  })

  it('does not bail because the user deleted a published layer that was never ours', () => {
    // The silent half: the old rule would have counted `brain-neuropil-shell` as ours, found it
    // missing, and dropped the whole splice to the merge tier — losing every layer edit.
    const next = buildScene(PRESET, { datasetId: 'male-cns:v0.9', segments: [42] })
    const live: NgScene = {
      layers: [{ type: 'segmentation', name: 'male-cns:v0.9', source: 'y', segments: ['1'] }],
    }
    expect(spliceSegments(live, next, ownedLayerNames(next, 'male-cns:v0.9', 0))).toBeDefined()
  })
})

describe('editing the selection inside a state the viewer already holds', () => {
  /** What the viewer is showing after the user has been at it: a hidden layer, one of theirs. */
  const LIVE: NgScene = {
    position: [16000, 24000, 19000],
    projectionScale: 4321,
    layout: '3d',
    layers: [
      { type: 'image', name: 'em', source: 'precomputed://gs://b/em', visible: false },
      {
        type: 'segmentation',
        name: 'manc:v1.2.3',
        source: 'precomputed://gs://b/seg',
        segments: ['1'],
        segmentColors: { '1': '#3987e5' },
      },
      { type: 'segmentation', name: 'mine', source: 'precomputed://gs://b/rois' },
    ],
  }

  it('changes the selection and nothing else', () => {
    // The answer to "why can't we just change the segments": we can, but only by starting from
    // what the viewer holds. A merge sends *our* layer list, which is why it took theirs away.
    const next = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [7, 8],
      segmentColors: { '7': '#d95926', '8': '#199e70' },
    })
    const merged = spliceSegments(LIVE, next, ownedLayerNames(next, 'manc:v1.2.3', 0))!
    const layers = merged['layers'] as Array<Record<string, unknown>>

    expect(layers.map((l) => l['name'])).toEqual(['em', 'manc:v1.2.3', 'mine'])
    expect(layers[0]!['visible']).toBe(false)
    expect(layers[1]!['segments']).toEqual(['7', '8'])
    expect(layers[1]!['segmentColors']).toEqual({ '7': '#d95926', '8': '#199e70' })
    expect(merged['position']).toEqual([16000, 24000, 19000])
    expect(merged['projectionScale']).toBe(4321)
  })

  it('clears a colour field the new selection no longer sets', () => {
    // Switching to "neuroglancer's own" leaves no colour keys; a copy that only assigns would
    // leave the previous palette behind, pinned to ids that are no longer shown.
    const live: NgScene = {
      layers: [
        {
          type: 'segmentation',
          name: 'manc:v1.2.3',
          segments: ['1'],
          segmentDefaultColor: '#fff',
        },
      ],
    }
    const next = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [2] })
    const layers = spliceSegments(live, next, ownedLayerNames(next, 'manc:v1.2.3', 0))![
      'layers'
    ] as Array<Record<string, unknown>>
    expect(layers[0]!['segmentDefaultColor']).toBeUndefined()
    expect(layers[0]!['segments']).toEqual(['2'])
  })

  it('does not mutate the state it was handed', () => {
    const before = JSON.stringify(LIVE)
    spliceSegments(LIVE, buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [9] }), [
      'manc:v1.2.3',
    ])
    expect(JSON.stringify(LIVE)).toBe(before)
  })

  it('declines when the user has removed the layer', () => {
    // Re-adding a layer someone deleted is a worse answer than starting the scene over.
    const live: NgScene = { layers: [{ type: 'image', name: 'em' }] }
    const next = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    expect(spliceSegments(live, next, ownedLayerNames(next, 'manc:v1.2.3', 1))).toBeUndefined()
  })
})

describe('serving the viewer same-origin', () => {
  it('maps the default instance onto the configured proxy path', () => {
    // Reading the embed's state is only possible same-origin, and that is the whole reason the
    // proxy exists — neuroglancer frames fine cross-origin.
    expect(proxiedViewer(undefined)).toBe('/ng')
    expect(proxiedViewer('https://neuroglancer-demo.appspot.com/')).toBe('/ng')
  })

  it('has none for an instance someone named themselves', () => {
    // No proxy rule can exist for it, so that embed falls back to merging.
    expect(proxiedViewer('https://ng.example.org')).toBeUndefined()
  })
})

describe('when a merge is not safe', () => {
  it('reads the same identity for two selections of the same dataset', () => {
    const one = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    const two = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [2, 3] })
    // Only the layers differ, and those are what a patch carries — so this is mergeable.
    expect(sceneIdentity(one)).toBe(sceneIdentity(two))
  })

  it('reads a different identity when the layout changes', () => {
    /*
     * `layout` is deliberately not patchable. Restoring it in the same pass that rebuilds
     * every layer is what neuroglancer was reported erroring on, and the failure named this
     * exact property. Changing it re-navigates instead — which costs the camera, but only on
     * a structural change nobody makes mid-flow.
     */
    const threeD = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    const panels = buildScene(MANC, {
      datasetId: 'manc:v1.2.3',
      segments: [1],
      layout: '4panel',
    })
    expect(sceneIdentity(threeD)).not.toBe(sceneIdentity(panels))
  })

  it('reads a different identity for a different dataset', () => {
    // Merging into one would keep a camera framed on the old volume, which lands you in
    // empty space beside the one you asked for.
    const manc = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1] })
    const hemibrain = buildScene(HEMIBRAIN, { datasetId: 'hemibrain:v1.2.1', segments: [1] })
    expect(sceneIdentity(manc)).not.toBe(sceneIdentity(hemibrain))
  })

  it('does not depend on key order', () => {
    const a = buildScene({ ...MANC, title: 'x' }, { datasetId: 'manc:v1.2.3', segments: [1] })
    const reordered: Record<string, unknown> = {}
    for (const key of Object.keys(MANC).reverse())
      reordered[key] = (MANC as Record<string, unknown>)[key]
    const b = buildScene(
      { ...reordered, title: 'x' },
      { datasetId: 'manc:v1.2.3', segments: [1] },
    )
    expect(sceneIdentity(a)).toBe(sceneIdentity(b))
  })
})

describe('the URL', () => {
  it('round-trips the scene through the fragment', () => {
    // The state never reaches a server: neuroglancer reads it out of the fragment, which is
    // why this needs no backend and no CORS.
    const scene = buildScene(MANC, { datasetId: 'manc:v1.2.3', segments: [1, 2] })
    const url = sceneUrl(undefined, scene)
    expect(url.startsWith('https://neuroglancer-demo.appspot.com/#!')).toBe(true)
    // Everything but the spelling of the sources, which the link turns into `{ url, subsources }`
    // to switch each volume layer's bounds off.
    const urls = (state: unknown) => {
      const { layers, ...rest } = state as { layers: Array<Record<string, unknown>> }
      return { ...rest, layers: withSourceUrls(layers) }
    }
    expect(urls(parseSceneUrl(url))).toEqual(urls(scene))
  })

  it('percent-encodes, because every colour in the state contains a #', () => {
    const url = sceneUrl(
      undefined,
      buildScene(MANC, {
        datasetId: 'manc:v1.2.3',
        segments: [1],
        segmentColors: { '1': '#3987e5' },
      }),
    )
    // Exactly one '#', the fragment marker. A raw '#' inside would truncate the state.
    expect(url.split('#')).toHaveLength(2)
    expect(parseSceneUrl(url)).toBeDefined()
  })

  it('normalises whatever shape the viewer base is given in', () => {
    const scene = buildScene(undefined, { datasetId: 'x', segments: [] })
    for (const base of [
      'https://ng.example.org',
      'https://ng.example.org/',
      'https://ng.example.org/#!{}',
    ]) {
      expect(sceneUrl(base, scene).startsWith('https://ng.example.org/#!')).toBe(true)
    }
    // A page rather than a host takes the fragment directly: `page.html/` names nothing.
    for (const base of ['https://coda.example.org/neuroglancer.html', '/neuroglancer.html/']) {
      const url = sceneUrl(base, scene)
      expect(url).toMatch(/neuroglancer\.html#!/)
      expect(splitSceneUrl(url)?.base).toBe(base.replace(/\/$/, ''))
    }
    expect(patchUrl('/neuroglancer.html', {})).toBe('/neuroglancer.html#!+%7B%7D')
    expect(sceneUrl('  ', scene).startsWith('https://neuroglancer-demo.appspot.com/#!')).toBe(
      true,
    )
  })

  it('returns nothing for a URL that carries no scene', () => {
    expect(parseSceneUrl('https://ng.example.org/')).toBeUndefined()
    expect(parseSceneUrl('https://ng.example.org/#!not-json')).toBeUndefined()
  })
})

/**
 * `middleauth+` is spelunker's, not neuroglancer's, and getting it backwards breaks a real
 * dataset either way round: on a seunglab fork the viewer refuses the source outright, and on a
 * spelunker one the segmentation layer is present and empty.
 *
 * The reference is `caveclient`'s `output_map`, which routes `"neuroglancer"` to
 * `format_graphene` and `"cave-explorer"`/`"spelunker"` to `format_verbose_graphene`. Its own
 * way of telling them apart — fetching `<viewer>/version.json` — is unavailable here: measured
 * against both deployments, that endpoint sends no `Access-Control-*` headers at all.
 */
describe('which flavour of neuroglancer a deployment is', () => {
  const CAVE: NgScene = {
    layers: [
      { type: 'image', name: 'EM', source: 'precomputed://gs://flywire_em/aligned/v1' },
      {
        type: 'segmentation',
        name: 'flywire_fafb_public',
        source: 'graphene://https://prodv1.flywire-daf.com/segmentation/table/fly_v31',
        segments: ['720575940628857210'],
      },
    ],
  }

  // A layer as a link carries it: the source read through `layerSourceUrl`, being a `{ url, subsources }`
  // once the bounds subsource is switched off.
  type Layer = { type?: string; source?: string }
  const stateIn = (url: string): Layer[] =>
    (
      JSON.parse(decodeURIComponent(url.split(/#!\+?/).pop()!)) as {
        layers: Array<{ type?: string; source?: unknown }>
      }
    ).layers.map((l) => withSourceUrls([l])[0]!)

  // Found by its *source*, not its type — the type is one of the things under test, and a
  // helper keyed on it reports "no segmentation layer" for the very case that changed it.
  const grapheneLayer = (url: string): Layer =>
    stateIn(url).find((l) => l.source?.startsWith('graphene://'))!
  const sourceIn = (url: string): string => grapheneLayer(url).source!

  it('reads flywire’s own deployment as seunglab, which is the case that was wrong', () => {
    // `flywire_fafb_public` publishes this as its `viewer_site`, so it is what a FlyWire
    // Neuroglancer node opens with nothing configured — the default path, not an exotic one.
    expect(viewerKind('https://ngl.flywire.ai/')).toBe('seunglab')
    expect(sourceIn(sceneUrl('https://ngl.flywire.ai/', CAVE))).toBe(
      'graphene://https://prodv1.flywire-daf.com/segmentation/table/fly_v31',
    )
  })

  it('prefixes for a spelunker deployment, where the layer is otherwise empty', () => {
    expect(viewerKind('https://spelunker.cave-explorer.org/')).toBe('spelunker')
    expect(sourceIn(sceneUrl('https://spelunker.cave-explorer.org/', CAVE))).toBe(
      'graphene://middleauth+https://prodv1.flywire-daf.com/segmentation/table/fly_v31',
    )
  })

  it('takes the kind it is given even when the base is a proxy path', () => {
    /*
     * A proxy prefix is a path on this origin and names no deployment, so `viewerKind` must not
     * be asked about one — `NeuroglancerViewer` passes the kind of the base it started from.
     * What is pinned here is that the third argument is honoured for such a base, which is the
     * whole of what that caller relies on.
     */
    const proxied = proxiedViewer(undefined)!
    expect(sourceIn(sceneUrl(proxied, CAVE, 'seunglab'))).not.toContain('middleauth')
    expect(sourceIn(sceneUrl(proxied, CAVE, 'spelunker'))).toContain('middleauth+')
  })

  it('normalises rather than only adding, so a prefixed source is not doubled', () => {
    const already: NgScene = {
      layers: [
        {
          type: 'segmentation',
          source: 'graphene://middleauth+https://prodv1.flywire-daf.com/segmentation/table/x',
        },
      ],
    }
    expect(sourceIn(sceneUrl('https://ngl.flywire.ai/', already))).toBe(
      'graphene://https://prodv1.flywire-daf.com/segmentation/table/x',
    )
    expect(sourceIn(sceneUrl('https://spelunker.cave-explorer.org/', already))).not.toContain(
      'middleauth+middleauth+',
    )
  })

  it('leaves a non-graphene source alone whichever viewer is asked for', () => {
    for (const viewer of ['https://ngl.flywire.ai/', 'https://spelunker.cave-explorer.org/']) {
      // caveclient prefixes `precomputed://` only for the annotation and segment-property URLs
      // CAVE serves itself, neither of which appears in a scene built here.
      expect(stateIn(sceneUrl(viewer, CAVE)).find((l) => l.type === 'image')!.source).toBe(
        'precomputed://gs://flywire_em/aligned/v1',
      )
    }
  })

  it('rewrites a patch too, since layers is the one key it carries', () => {
    /*
     * A merge sends the whole layer list, sources included, so it breaks the segmentation
     * exactly as a navigation would — and a merge is what every upstream edit lands as, so this
     * is the *common* path rather than the first-load one.
     *
     * Both directions, because either alone is vacuous: `CAVE`'s source is plain, so asserting
     * only that a seunglab patch lacks the prefix passes just as well when nothing was rewritten.
     */
    const patchLayer = (viewer: string): Layer => grapheneLayer(scenePatchUrl(viewer, CAVE))
    expect(patchLayer('https://spelunker.cave-explorer.org/').source).toContain('middleauth+')
    expect(patchLayer('https://ngl.flywire.ai/').source).not.toContain('middleauth')
    expect(patchLayer('https://ngl.flywire.ai/').type).toBe('segmentation_with_graph')
  })

  /**
   * The Seung-lab fork has a layer type of its own for a chunked-graph source and *warns* when
   * it is handed one under the plain name — a banner across the bottom of the viewer that only
   * a document reload clears, which on a node card is a real share of the drawing.
   *
   * `nglui`'s rule is the source scheme rather than the datastack:
   * `_smart_add_segmentation_layer` builds a `ChunkedgraphSegmentationLayer` for `graphene://`
   * and a plain `SegmentationLayer` for `precomputed://`.
   */
  it('names a graphene layer the way each viewer expects', () => {
    expect(grapheneLayer(sceneUrl('https://ngl.flywire.ai/', CAVE)).type).toBe(
      'segmentation_with_graph',
    )
    // Mainline knows no such type, and nglui 4.x — spelunker-only — emits `segmentation`.
    expect(grapheneLayer(sceneUrl('https://spelunker.cave-explorer.org/', CAVE)).type).toBe(
      'segmentation',
    )
  })

  it('normalises the type back, so a scene does not carry the other viewer’s name', () => {
    // The case that makes this a normalisation rather than a rename: a scene read back out of a
    // seunglab URL and re-sent to a spelunker viewer would otherwise carry a type it cannot
    // construct at all.
    const seunglab: NgScene = {
      layers: [
        {
          type: 'segmentation_with_graph',
          source: 'graphene://https://prodv1.flywire-daf.com/segmentation/table/fly_v31',
        },
      ],
    }
    expect(grapheneLayer(sceneUrl('https://spelunker.cave-explorer.org/', seunglab)).type).toBe(
      'segmentation',
    )
  })

  it('does not rename a layer that is not a segmentation', () => {
    // An image layer is not turned into one by having a source this recognises.
    const odd: NgScene = { layers: [{ type: 'image', source: 'graphene://https://h/p' }] }
    expect(grapheneLayer(sceneUrl('https://ngl.flywire.ai/', odd)).type).toBe('image')
  })

  it('takes an explicit kind over the deployment, which is the escape hatch', () => {
    expect(sourceIn(sceneUrl('https://ngl.flywire.ai/', CAVE, 'spelunker'))).toContain(
      'middleauth+',
    )
    expect(
      sourceIn(sceneUrl('https://spelunker.cave-explorer.org/', CAVE, 'seunglab')),
    ).not.toContain('middleauth')
  })

  it('reads an unknown deployment as spelunker', () => {
    // The seunglab fork is a small enumerable set of lab deployments; anything built on
    // google's neuroglancer since is the other one.
    expect(viewerKind('https://ng.example.org/')).toBe('spelunker')
    expect(viewerKind(undefined)).toBe('spelunker')
  })
})

describe('a scene of several volumes', () => {
  const twoVolumes: NgScene = {
    layers: [
      { type: 'segmentation', name: 'MCNS', source: 'precomputed://gs://mcns', segments: [] },
      { type: 'segmentation', name: 'BANC', source: 'precomputed://gs://banc', segments: [] },
      {
        type: 'segmentation',
        name: 'neuropil',
        source: 'precomputed://gs://shell',
        segments: ['1'],
      },
    ],
  }
  const layersOf = (scene: NgScene) => scene.layers as Record<string, unknown>[]

  it('puts a placed segment in its own layer and the rest in the target, colours with them', () => {
    const scene = buildScene(twoVolumes, {
      datasetId: 'scene',
      segments: ['10', '20', '30', '40'],
      placements: new Map([
        ['20', { layer: 'BANC' }],
        ['30', { layer: 'nowhere' }],
      ]),
      segmentColors: { '10': '#111111', '20': '#222222' },
    })
    expect(layersOf(scene).map((l) => [l.name, l.segments, l.segmentColors])).toEqual([
      ['MCNS', ['10', '30', '40'], { '10': '#111111' }],
      ['BANC', ['20'], { '20': '#222222' }],
      // Untouched: nothing was placed in it, and it is not the target.
      ['neuropil', ['1'], undefined],
    ])
  })

  it('keeps every layer a segment was placed in when only the segmentation is asked for', () => {
    const scene = buildScene(twoVolumes, {
      datasetId: 'scene',
      segments: ['20'],
      placements: new Map([['20', { layer: 'BANC' }]]),
      layers: 'segmentation',
    })
    expect(layersOf(scene).map((l) => l.name)).toEqual(['MCNS', 'BANC'])
  })
})

describe('bounding boxes', () => {
  const published: NgScene = {
    layers: [
      {
        type: 'segmentation',
        name: 'seg',
        source: {
          url: 'precomputed://gs://a',
          subsources: { default: true, bounds: true, mesh: true },
        },
        segments: [],
      },
      {
        type: 'image',
        name: 'em',
        source: [
          { url: 'precomputed://gs://b', subsources: { default: true } },
          'precomputed://gs://c',
        ],
      },
      { type: 'annotation', name: 'notes', source: 'local://annotations' },
      { type: 'segmentation', name: 'fw', source: 'graphene://https://cave/table/fw' },
    ],
  }
  const sentTo = (viewer: string) =>
    (
      parseSceneUrl(
        sceneUrl(viewer, buildScene(published, { datasetId: 'seg', segments: [] })),
      )!.layers as Record<string, unknown>[]
    ).map((l) => l.source)

  it('switches every volume source\u2019s bounds off in the link, bare URLs included', () => {
    expect(sentTo('https://spelunker.cave-explorer.org')).toEqual([
      { url: 'precomputed://gs://a', subsources: { default: true, bounds: false, mesh: true } },
      [
        { url: 'precomputed://gs://b', subsources: { default: true, bounds: false } },
        { url: 'precomputed://gs://c', subsources: { bounds: false } },
      ],
      // An annotation layer has no bounds subsource to switch off.
      'local://annotations',
      // After the graphene prefix is settled, which reads the source as a string.
      { url: 'graphene://middleauth+https://cave/table/fw', subsources: { bounds: false } },
    ])
  })

  it('leaves the Seung-lab fork its own source spelling', () => {
    expect(sentTo('https://ngl.flywire.ai')[3]).toBe('graphene://https://cave/table/fw')
  })
})

describe('which deployment opens', () => {
  const OWN = 'https://coda.example.org/neuroglancer.html'

  it('links the dataset’s own viewer, and lets a typed Viewer win over it', () => {
    // Coda's own copy is where the card *frames* a scene, never what the link names.
    expect(viewerBaseFor('', 'https://ngl.cave-explorer.org')).toBe(
      'https://ngl.cave-explorer.org',
    )
    expect(viewerBaseFor(' https://mine.org ', 'https://ngl.cave-explorer.org')).toBe(
      'https://mine.org',
    )
  })

  it('has no copy of its own where there is no page to serve one', () => {
    // The MCP server and Node scripts: nothing beside them serves `neuroglancer.html`.
    expect(selfHostedViewer()).toBeUndefined()
  })

  it('reads Coda’s own copy as mainline, so a CAVE source gets middleauth+', () => {
    expect(viewerKind(OWN)).toBe('spelunker')
  })
})

describe('what can be set in place', () => {
  const points = (n: number) => ({
    type: 'annotation',
    name: 'merge suggestions',
    source: { url: 'local://annotations', transform: {} },
    annotations: Array.from({ length: n }, (_, i) => ({ type: 'point', id: String(i) })),
  })
  const scene = (
    segments: string[],
    extra: Record<string, unknown> = {},
    more: Record<string, unknown>[] = [],
  ) => ({
    position: [1, 2, 3],
    layout: '3d',
    layers: [
      { type: 'image', name: 'em', source: 'precomputed://gs://b/em' },
      { type: 'segmentation', name: 'banc', source: 'graphene://x', segments, ...extra },
      ...more,
    ],
  })
  const restyle = (
    of: ReturnType<typeof scene>,
    name: string,
    change: Record<string, unknown>,
  ) => ({
    ...of,
    layers: of.layers.map((layer) => (layer.name === name ? { ...layer, ...change } : layer)),
  })

  it('names the layers whose segments or colours changed, and nothing else', () => {
    expect(inPlaceChanges(scene(['1']), scene(['1', '2']))).toMatchObject({
      segments: [{ name: 'banc', segments: ['1', '2'], segmentColors: {} }],
      annotations: [],
      whole: true,
    })
    expect(
      inPlaceChanges(
        scene(['1']),
        scene(['1'], { segmentColors: { '1': '#ff0000' }, segmentDefaultColor: '#00ff00' }),
      )?.segments,
    ).toEqual([
      {
        name: 'banc',
        segments: ['1'],
        segmentColors: { '1': '#ff0000' },
        segmentDefaultColor: '#00ff00',
      },
    ])
  })

  it('answers nothing to set, and whole, for the same scene', () => {
    expect(inPlaceChanges(scene(['1']), scene(['1']))).toMatchObject({
      segments: [],
      annotations: [],
      whole: true,
    })
  })

  it('names a local annotation layer whose annotations changed', () => {
    // Proofread Merges under Auto-extend: a piece taken, with the tips of the piece it was taken
    // on as new points, in one update — all of it in place.
    const changes = inPlaceChanges(
      scene(['1'], {}, [points(2)]),
      scene(['1', '2'], {}, [points(4)]),
    )
    expect(changes?.whole).toBe(true)
    expect(changes?.segments).toEqual([
      { name: 'banc', segments: ['1', '2'], segmentColors: {} },
    ])
    expect(changes?.annotations).toEqual([
      { name: 'merge suggestions', annotations: points(4).annotations },
    ])
  })

  it('names no annotation layer that is not local, or changed otherwise', () => {
    const remote = { ...points(1), source: 'precomputed://gs://b/synapses' }
    expect(
      inPlaceChanges(
        scene(['1'], {}, [remote]),
        scene(['1'], {}, [{ ...remote, annotations: [] }]),
      )?.whole,
    ).toBe(false)
    const reshaded = restyle(scene(['1'], {}, [points(2)]), 'merge suggestions', {
      shader: 'void main() {}',
      annotations: points(3).annotations,
    })
    const changes = inPlaceChanges(scene(['1'], {}, [points(2)]), reshaded)
    expect(changes?.whole).toBe(false)
    expect(changes?.annotations).toEqual([])
  })

  it('is not whole where anything else changes, and refuses another scene', () => {
    expect(
      inPlaceChanges(scene(['1']), { ...scene(['1', '2']), layout: '4panel' }),
    ).toBeUndefined()
    expect(
      inPlaceChanges(scene(['1']), { ...scene(['1']), position: [9, 9, 9] }),
    ).toBeUndefined()
    // Another key of the same layer.
    expect(inPlaceChanges(scene(['1']), scene(['2'], { objectAlpha: 0.5 }))?.whole).toBe(false)
    // A layer added, or renamed.
    const more = scene(['1'])
    expect(
      inPlaceChanges(scene(['1']), { ...more, layers: [...more.layers, { name: 'shell' }] })
        ?.whole,
    ).toBe(false)
    expect(
      inPlaceChanges(scene(['1']), {
        ...more,
        layers: [more.layers[0]!, { ...more.layers[1]!, name: 'other' }],
      })?.whole,
    ).toBe(false)
    // Two layers of one name: the frame could not tell which to set.
    const twice = scene(['1', '2'], {}, [{ type: 'segmentation', name: 'banc', segments: [] }])
    expect(inPlaceChanges(scene(['1']), twice)).toBeUndefined()
  })

  it('sends ahead of a navigation what can go in place, and says what the frame then shows', () => {
    const before = scene(['1'], {}, [points(2)])
    // A layer added beside the change: that part has to navigate.
    const next = scene(['1', '2'], {}, [
      points(4),
      { type: 'image', name: 'extra', source: 'x' },
    ])
    const ahead = inPlaceChanges(before, next)!
    expect(ahead.whole).toBe(false)
    expect(ahead.segments).toEqual([{ name: 'banc', segments: ['1', '2'], segmentColors: {} }])
    expect(ahead.annotations).toHaveLength(1)
    expect(ahead.scene).toEqual(scene(['1', '2'], {}, [points(4)]))
    // Once it is shown, only the added layer is left, and nothing more goes in place.
    const after = inPlaceChanges(ahead.scene, next)!
    expect(after.whole).toBe(false)
    expect([...after.segments, ...after.annotations]).toEqual([])
  })

  it('keeps a layer whose selection changed with another of its keys, for the navigation', () => {
    const next = restyle(scene(['1', '2']), 'banc', { objectAlpha: 0.5 })
    const changes = inPlaceChanges(scene(['1']), next)!
    expect(changes.segments).toEqual([])
    expect(changes.scene).toEqual(scene(['1']))
  })
})

describe('a listed but hidden segment', () => {
  const scene = {
    layers: [{ type: 'segmentation', name: 'banc', segments: ['10', '!11', 12, 'LC4', '!x'] }],
  }

  it('is listed, and hidden, and not shown', () => {
    expect(layerListing(scene, 'banc')).toEqual({
      listed: ['10', '11', '12'],
      shown: ['10', '12'],
      hidden: ['11'],
    })
    expect(segmentEntry('!11')).toEqual({ id: '11', visible: false })
    expect(segmentEntry('!x')).toBeUndefined()
    expect(layerListing(scene, 'gone')).toBeUndefined()
  })

  it('is written `!id` by the scene builder', () => {
    const built = buildScene(
      { layers: [{ type: 'segmentation', name: 'banc:v1', source: 'x' }] },
      { datasetId: 'banc:v1', segments: ['1', '2'], hiddenSegments: new Set(['2']) },
    )
    expect((built['layers'] as Array<Record<string, unknown>>)[0]!['segments']).toEqual([
      '1',
      '!2',
    ])
  })
})

describe('framing a link at another deployment', () => {
  it('rebuilds the scene for that deployment’s flavour', () => {
    // What the card does with a FlyWire link when it frames Coda's own copy.
    const link = sceneUrl('https://ngl.flywire.ai', {
      layers: [{ type: 'segmentation', name: 'fw', source: 'graphene://https://x/seg' }],
    })
    const framed = sceneUrl(
      'https://coda.example.org/neuroglancer.html',
      splitSceneUrl(link)!.scene,
    )
    const layer = (parseSceneUrl(framed)!['layers'] as Array<Record<string, unknown>>)[0]!
    // Mainline: a plain segmentation layer, and the prefix spelunker needs.
    expect(layer['type']).toBe('segmentation')
    expect(layerSourceUrl(layer['source'])).toBe('graphene://middleauth+https://x/seg')
  })

  it('reads the deployment off a link without parsing its scene', () => {
    expect(sceneUrlBase('https://x.org/a/#!{"layers":[]}')).toBe('https://x.org/a')
    expect(sceneUrlBase('https://x.org/a')).toBeUndefined()
  })
})

describe('a saved view', () => {
  it('round-trips with its dataset, and keeps only the view’s own keys', () => {
    const text = encodeSavedView('banc:v1', { position: [1, 2, 3], layout: '4panel' })
    expect(decodeSavedView(text)).toEqual({
      dataset: 'banc:v1',
      view: { position: [1, 2, 3], layout: '4panel' },
    })
    // A hand-edited file must not smuggle a scene in through the view.
    const smuggled = JSON.stringify({ dataset: 'x', view: { layers: [], position: [0, 0, 0] } })
    expect(decodeSavedView(smuggled)?.view).toEqual({ position: [0, 0, 0] })
  })

  it('reads anything else as no view', () => {
    expect(decodeSavedView('')).toBeUndefined()
    expect(decodeSavedView('{nope')).toBeUndefined()
    expect(decodeSavedView(JSON.stringify({ view: {} }))).toBeUndefined()
  })
})

describe('the dashboard tab keys', () => {
  const press = (
    code: string,
    mods: Partial<Record<'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey', boolean>> = {},
  ) =>
    isAltDigit({
      code,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      ...mods,
    })

  it('are ⌥ and a digit 1–9, and nothing else', () => {
    expect(press('Digit3', { altKey: true })).toBe(true)
    expect(press('Digit0', { altKey: true })).toBe(false)
    expect(press('Digit3')).toBe(false)
    expect(press('Digit3', { altKey: true, shiftKey: true })).toBe(false)
    expect(press('KeyA', { altKey: true })).toBe(false)
  })

  it('leave the hand-pick key alone, which is J and nothing else', () => {
    const pick = (
      code: string,
      mods: Partial<Record<'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey', boolean>> = {},
    ) =>
      isPickKey({
        code,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        ...mods,
      })
    expect(pick('KeyJ')).toBe(true)
    expect(pick('KeyJ', { shiftKey: true })).toBe(false)
    expect(pick('KeyJ', { metaKey: true })).toBe(false)
    expect(pick('KeyK')).toBe(false)
    expect(press('KeyJ', { altKey: true })).toBe(false)
  })

  /** `G` is also neuroglancer's multicut swap-group: the frame claims it only when told. */
  it('read which keys a card claims, the review keys among them', () => {
    const keys = (more: Record<string, unknown>) =>
      isFrameKeysMessage({ type: FRAME_KEYS_MESSAGE, altDigits: false, ...more })
    expect(keys({})).toBe(true)
    expect(keys({ findPath: true, review: true })).toBe(true)
    expect(keys({ review: false })).toBe(true)
    expect(keys({ review: 'yes' })).toBe(false)
    expect(keys({ findPath: 1 })).toBe(false)
  })

  /** The review card's keys (user, 2026-11-22): bare, by position, and nothing else. */
  it('read a review key bare, and no other', () => {
    const key = (code: string, mods: Partial<Record<'shiftKey' | 'ctrlKey', boolean>> = {}) =>
      reviewKeyOf({
        code,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        ...mods,
      })
    expect(
      ['KeyQ', 'KeyW', 'KeyT', 'KeyY', 'KeyU', 'KeyG', 'KeyE'].map((code) => key(code)),
    ).toEqual(['accept', 'reject', 'ends', 'unsure', 'ignore', 'skip', 'link'])
    // Shift with a letter is a neuroglancer tool; R, rotating, is left to it.
    expect(key('KeyQ', { shiftKey: true })).toBeUndefined()
    expect(key('KeyQ', { ctrlKey: true })).toBeUndefined()
    expect(key('KeyE', { shiftKey: true })).toBeUndefined()
    expect(key('KeyR')).toBeUndefined()
    expect(key('KeyJ')).toBeUndefined()
  })
})

describe('the hover report', () => {
  const report = (extra: Record<string, unknown>) => ({ type: 'coda:ng-hover', ...extra })

  it('takes a segment id or nothing, with a place in three finite numbers or none', () => {
    expect(isFrameHoverMessage(report({ segment: null }))).toBe(true)
    expect(isFrameHoverMessage(report({ segment: '720575940621522189' }))).toBe(true)
    expect(
      isFrameHoverMessage(report({ segment: '720575940621522189', positionNm: [1, 2, 3] })),
    ).toBe(true)
    expect(isFrameHoverMessage(report({ segment: '1', positionNm: [1, 2] }))).toBe(false)
    expect(isFrameHoverMessage(report({ segment: '1', positionNm: [1, 2, NaN] }))).toBe(false)
    expect(isFrameHoverMessage(report({ segment: 'x' }))).toBe(false)
  })
})

describe('a Seung-lab-flavoured scene', () => {
  const scene = {
    layers: [
      { type: 'segmentation', name: 'shell', source: 'x' },
      {
        type: 'segmentation_with_graph',
        name: 'flywire_fafb',
        source: 'graphene://y',
        segments: ['1'],
      },
    ],
  }

  it('still has its neuron layer found, and its selection set in place', () => {
    expect(selectionLayerName(scene, 'flywire_fafb:783')).toBe('flywire_fafb')
    const more = { layers: [scene.layers[0]!, { ...scene.layers[1]!, segments: ['1', '2'] }] }
    expect(inPlaceChanges(scene, more)).toMatchObject({
      segments: [{ name: 'flywire_fafb', segments: ['1', '2'], segmentColors: {} }],
      whole: true,
    })
  })
})
