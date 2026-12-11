/**
 * One neuron in a real 3D scene, opened by clicking its Explore thumbnail.
 *
 * The hover preview rocks ±45° about one axis from pre-drawn frames, and it looks enough like a
 * 3D viewer that readers try to grab it — which takes the pointer off the tile and closes it. So
 * the tile itself is the way in: a click opens this, a modal with the same renderer the 3D View
 * node uses. `ExploreBody` holds which neuron is open, beside the row menu.
 *
 * **A mesh where the dataset has one, else the skeleton.** A mesh is the shape as segmented; a
 * skeleton is a tracing of it, and on CATMAID it is all there is. A mesh that fails or comes back
 * empty falls through to the skeleton and says why (`Neuron3D.note`) rather than drawing the
 * fallback as if it had been the plan.
 *
 * **Fetched through the Meshes node's seam** (`fetchMeshesFor`), **reduced automatically** under
 * the default triangle budget — this dialog's own choice, where the node's `Downsample` defaults
 * to full resolution: one neuron at as much detail as a scene can draw. **Drawn at the 3D View
 * node's defaults** (`viewer3dDefaultProps`), so a neuron looks here as it does put through the
 * node — neuroglancer's hash colour included.
 *
 * Nothing is kept: the renderer has no `viewerId`, so its root is private and released on close,
 * and the geometry lives in `data/geometryCache.ts`, which every backend's fetch already goes
 * through under a byte budget — `useNeuronMesh`'s reasoning for holding no cache of its own.
 */

import { useMemo } from 'react'

import type { MeshesValue, SkeletonsValue } from '../../core/values'
import { errorMessage } from '../../core/errors'
import { canFetchMeshes, canFetchSkeletons, fetchMeshesFor } from '../../data/source'
import type { DataSource, DatasetRequest } from '../../data/source'
import { DOWNSAMPLE_PARAM, meshDetailRequest } from '../../nodes/lib/meshDetailParams'
import { IssueText } from '../IssueText'
import { Modal } from '../Modal'
import { LazyViewer3D } from '../viewers/LazyViewers'
import { useSettledFetch } from '../viewers/useSettledFetch'
import { viewer3dDefaultProps } from '../viewers/viewer3dParams'
import { ViewerEmpty } from '../viewers/ViewerEmpty'

/** Whether a 3D view of this dataset could draw anything — the tile offers a click only if so. */
export function canView3D(
  source: DataSource | undefined,
  datasetId: string | undefined,
): boolean {
  return canFetchMeshes(source, datasetId) || canFetchSkeletons(source, datasetId)
}

interface Neuron3D {
  meshes?: MeshesValue
  skeletons?: SkeletonsValue
  /** Why this is not what was asked for first — a mesh that failed, drawn as a skeleton. */
  note?: string
}

/**
 * The mesh, else the skeleton. Exported for the test, which drives it against the mock source.
 *
 * An abort is rethrown, never taken as a failed mesh: closing the dialog mid-fetch must not
 * start the skeleton fetch on its way out.
 */
export async function loadNeuron3D(
  source: DataSource,
  dataset: DatasetRequest,
  neuronId: string,
  signal?: AbortSignal,
): Promise<Neuron3D> {
  // The dataset's annotation chain rides along, as on every geometry fetch: it is what the items'
  // attribute rows are labelled by.
  const request = { ...dataset, neuronIds: [neuronId], signal }
  let meshFailure: string | undefined
  if (canFetchMeshes(source, dataset.datasetId)) {
    try {
      const meshes = await fetchMeshesFor(source, {
        ...request,
        // 0 is `Downsample`'s automatic — see the header for why not the node's default of 1.
        ...meshDetailRequest({ [DOWNSAMPLE_PARAM]: 0 }),
      })
      if (meshes.items.some((item) => item.indices.length > 0)) return { meshes }
      meshFailure = 'this neuron has no mesh'
    } catch (error) {
      if (signal?.aborted) throw error
      meshFailure = `its mesh failed to load (${errorMessage(error)})`
    }
  }
  if (!canFetchSkeletons(source, dataset.datasetId)) {
    throw new Error(
      meshFailure
        ? `Nothing to draw: ${meshFailure}.`
        : 'This dataset publishes neither meshes nor skeletons.',
    )
  }
  // An empty mesh resolves rather than rejects, so the catch above is not the only way here.
  signal?.throwIfAborted()
  let skeletons: SkeletonsValue
  try {
    skeletons = await source.fetchSkeletons!(request)
  } catch (error) {
    if (signal?.aborted || !meshFailure) throw error
    throw new Error(
      `Nothing to draw: ${meshFailure}, and its skeleton failed too (${errorMessage(error)}).`,
    )
  }
  if (skeletons.items.length === 0) {
    throw new Error(
      `Nothing to draw: ${meshFailure ? `${meshFailure}, and ` : ''}it has no skeleton.`,
    )
  }
  return { skeletons, note: meshFailure && `Showing the skeleton: ${meshFailure}.` }
}

/** Nothing is pickable here, so the selection never changes — one array, not one per render. */
const NO_SELECTION: string[] = []

export interface Neuron3DDialogProps {
  source: DataSource
  /** The dataset and its annotation chain — `datasetRequest`'s shape. */
  dataset: DatasetRequest
  neuronId: string
  /** The row's name — its type, usually — for the header. */
  label: string
  onClose: () => void
}

export function Neuron3DDialog({
  source,
  dataset,
  neuronId,
  label,
  onClose,
}: Neuron3DDialogProps) {
  const state = useSettledFetch(`${source.id}|${dataset.datasetId}|${neuronId}`, (signal) =>
    loadNeuron3D(source, dataset, neuronId, signal),
  )
  const ready = state.status === 'ready' ? state.data : undefined
  const drawn = useMemo(viewer3dDefaultProps, [])

  return (
    <Modal
      className="overlay__panel neuron-3d"
      label={`${label} ${neuronId} in 3D`}
      onClose={onClose}
      // Opened from inside a node card as often as from the overlay: see `Modal`'s `portal`.
      portal
    >
      <div className="overlay__header">
        <div className="overlay__title">
          <strong>{label}</strong>
          <span>
            {neuronId}
            {ready && (ready.meshes ? ' · mesh' : ' · skeleton')}
          </span>
        </div>
        <button type="button" className="btn btn--ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="overlay__body">
        {ready ? (
          <LazyViewer3D
            meshes={ready.meshes}
            skeletons={ready.skeletons}
            {...drawn}
            selection={NO_SELECTION}
            baseName={`neuron-${neuronId}`}
          />
        ) : (
          <ViewerEmpty>
            {state.status === 'error' ? (
              <IssueText message={state.message} />
            ) : (
              'loading neuron…'
            )}
          </ViewerEmpty>
        )}
      </div>
      {ready?.note && (
        // Through `IssueText`: the note carries the mesh fetch's own message, which can name a
        // remedy — a sign-in, a terms-of-service page.
        <p className="neuron-3d__note">
          <IssueText message={ready.note} />
        </p>
      )}
    </Modal>
  )
}
