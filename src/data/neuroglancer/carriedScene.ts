/**
 * The source behind a dataset that is only a neuroglancer scene somebody wrote, carried on the
 * value (`DatasetValue.viewerScene`) — an Eye Check item (`packs/seam/eyeCheck.ts`).
 *
 * One shared source for every such dataset, since it has nothing of its own to say: the scene is
 * on the value, so `out.neuroglancer` reads it there and never asks this source for one. What the
 * source is for is the registry — every node resolves `dataset.sourceId` — and its capabilities,
 * which are all false but `viewerScene`, so a carried scene wired into Find Neurons or Meshes is
 * refused in a sentence rather than answered with nothing. `findNeurons` says there is no neuron
 * list (`NoNeuronListError`), which the Neuroglancer card already reads as "an id is all there is".
 *
 * Registered on first use, as `precomputedSourceFor` registers a bucket: no entry in
 * `builtins.ts`, and safe to call from `inferOutputs` (it constructs an object and nothing else).
 */

import type {
  AdjacencyMatrix,
  CarriedScene,
  DatasetValue,
  NgCamera,
  TableValue,
} from '../../core/values'
import type { DataSource, DatasetInfo, SourceCapabilities } from '../source'
import {
  ID_ONLY_SCHEMAS,
  NO_CAPABILITIES,
  NoNeuronListError,
  getSource,
  registerSource,
} from '../source'
import type { NgScene } from './scene'

/**
 * Where a carried scene's Link opens: Spelunker, CAVE's build of neuroglancer, which reads a
 * `graphene://middleauth+` segmentation as well as every precomputed source. The default, the
 * neuroglancer demo, refuses the middleauth sources most checks are drawn from (an Aedes check is).
 */
const CARRIED_SCENE_VIEWER = 'https://spelunker.cave-explorer.org'

/** The one carried-scene source's id. */
export const CARRIED_SCENE_SOURCE = 'carried-scene'

const CAPABILITIES: SourceCapabilities = { ...NO_CAPABILITIES, viewerScene: true }

/** One sentence for every question a scene cannot answer. */
const NOTHING_BUT_A_SCENE =
  'This dataset is a neuroglancer scene and nothing more: it has no neurons or connectivity to ask about.'

class CarriedSceneSource implements DataSource {
  readonly id = CARRIED_SCENE_SOURCE
  readonly label = 'Neuroglancer scene'
  readonly capabilities = CAPABILITIES
  readonly schemas = ID_ONLY_SCHEMAS
  /** One answer per id, the same object every time: peeks are read from selectors and inference. */
  private readonly infos = new Map<string, DatasetInfo>()

  listDatasets(): Promise<DatasetInfo[]> {
    return Promise.resolve([])
  }

  peekDatasets(): DatasetInfo[] {
    return []
  }

  /** Any id: the dataset is whatever scene the value carries, and nothing here lists them. */
  peekDataset(datasetId: string): DatasetInfo {
    let info = this.infos.get(datasetId)
    if (!info) {
      info = {
        id: datasetId,
        label: 'Neuroglancer scene',
        viewerSite: CARRIED_SCENE_VIEWER,
        rois: [],
        statuses: [],
      }
      this.infos.set(datasetId, info)
    }
    return info
  }

  findNeurons(): Promise<TableValue> {
    return Promise.reject(new NoNeuronListError(NOTHING_BUT_A_SCENE))
  }

  fetchConnectivity(): Promise<TableValue> {
    return Promise.reject(new Error(NOTHING_BUT_A_SCENE))
  }

  fetchAdjacency(): Promise<AdjacencyMatrix> {
    return Promise.reject(new Error(NOTHING_BUT_A_SCENE))
  }

  /** Never the one shown: `out.neuroglancer` reads the scene off the value. */
  fetchViewerScene(): Promise<NgScene | undefined> {
    return Promise.resolve(undefined)
  }
}

/** The carried-scene source, registering it the first time it is asked for. */
export function carriedSceneSource(): DataSource {
  return getSource(CARRIED_SCENE_SOURCE) ?? registerSource(new CarriedSceneSource())
}

/**
 * A dataset that is this scene. `datasetId` names the thing the scene belongs to (an Eye Check's
 * fingerprint), so it is the same across that thing's items; `tags` say what the camera, its zoom
 * and the segments are for (`CarriedScene`).
 */
export function carriedSceneDataset(
  datasetId: string,
  label: string,
  state: NgScene,
  camera: NgCamera,
  tags: CarriedSceneTags,
): DatasetValue {
  carriedSceneSource()
  return {
    kind: 'dataset',
    sourceId: CARRIED_SCENE_SOURCE,
    datasetId,
    label,
    viewerScene: { state, camera, ...tags },
  }
}

/** What a carried scene's parts are for: the viewer acts when one changes. */
export type CarriedSceneTags = Pick<CarriedScene, 'cameraFor' | 'zoomFor' | 'selectionFor'>
