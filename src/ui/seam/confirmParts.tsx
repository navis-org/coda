/**
 * What Submit's two confirm overlays share — Proofread Merges' list of pieces (`MergeConfirm`) and
 * Review Orphans' list of chains (`OrphanConfirm`): the words for a refusal and a merge's state,
 * the press that hands the merges on once, the foot with Merge, Stop and Close, and the scene of a
 * neuron with pieces about to join it.
 *
 * **Sends nothing, and imports nothing that can**: the overlays hand the ticked merges to
 * `onConfirm`, and the submit session (`mergeSession.ts`) sends them.
 */

import { useRef, useState } from 'react'

import type { NgScene } from '../../data/neuroglancer/scene'
import { buildScene, selectionLayerName, selfHostedViewer } from '../../data/neuroglancer/scene'
import { controlPartColor } from '../../nodes/output/neuroglancer'
import type { PlannedMerge, PlanRefusal } from '../../packs/seam/mergePlan'
import type { MergeProgress } from '../../packs/seam/mergeRecord'
import type { MergeLine } from '../../packs/seam/scene'
import { mergeLineLayer } from '../../packs/seam/scene'

export const REFUSAL_LABEL: Record<PlanRefusal, string> = {
  'already-merged': 'already merged',
  'merged-elsewhere': 'in another neuron',
  'split-off': 'split off',
  outdated: 'outdated',
  'neuron-outdated': 'neuron edited',
  'parent-refused': 'nothing to merge onto',
  joined: 'joined already',
  'takes-unaccepted': 'takes unaccepted pieces in',
  'same-root': 'same segment',
  'bad-id': 'bad id',
  'no-contact': 'no contact point',
  'gap-too-wide': 'too far apart',
  'bad-gap': 'bad gap',
  'outside-volume': 'outside the volume',
  'neuron-absent': 'neuron not there',
  'candidate-absent': 'piece not there',
  'too-far': 'too many chunks apart',
}

export const PROGRESS_LABEL: Record<MergeProgress['state'], string> = {
  waiting: '…',
  sending: 'sending',
  joined: '✓ joined',
  merged: '✓ merged',
  'already-merged': '✓ already',
  failed: '✗ failed',
  unknown: '? unknown',
  'not-sent': '— not sent',
}

/** Where a merge is part of the neuron already. */
export const MERGED: ReadonlySet<string> = new Set(['merged', 'already-merged'])

/** The viewer colours by the scene, not by a column. */
export const BY_SCENE = { mode: 'constant', column: undefined, constant: '0' } as const

/** The self-hosted viewer page, which does not change while the app runs. */
export const FRAME_VIEWER = selfHostedViewer()

/** The viewer's edits are turned into ticks at once, or ignored, so none is ever held. */
export const NO_EDITS_LIST: readonly string[] = []

export const IGNORE = () => {}

/**
 * Merge, pressed once: the button hands its merges on a single time, and the overlay is locked
 * from the press until the batch has finished.
 */
export function useConfirmPress(
  onConfirm: (merges: readonly PlannedMerge[]) => void | Promise<void>,
  progress: ReadonlyMap<string, MergeProgress> | undefined,
  running: boolean,
) {
  /*
   * A ref as well as state, because a double click can land twice before React redraws, and the
   * second would read the old state.
   */
  const pressed = useRef(false)
  const [sent, setSent] = useState(false)
  const [failed, setFailed] = useState<string>()
  const started = sent || running || progress !== undefined
  /*
   * Between Merge and the parent setting `running`, the merges are already on their way, and
   * closing then would unmount the overlay — and possibly the card — from under them.
   */
  const locked = running || (sent && progress === undefined)
  const confirm = (merges: readonly PlannedMerge[]) => {
    if (pressed.current) return
    pressed.current = true
    setSent(true)
    setFailed(undefined)
    const unlock = (error: unknown) => {
      pressed.current = false
      setSent(false)
      setFailed(error instanceof Error ? error.message : String(error))
    }
    try {
      void Promise.resolve(onConfirm(merges)).catch(unlock)
    } catch (error) {
      unlock(error)
    }
  }
  return { started, locked, failed, confirm }
}

/** The overlay's foot: Merge until pressed, then Stop while it runs, and Cancel or Close. */
export function ConfirmFoot({
  label,
  disabled,
  press,
  progress,
  running,
  stopping,
  onGo,
  onStop,
  onClose,
}: {
  readonly label: string
  readonly disabled: boolean
  readonly press: ReturnType<typeof useConfirmPress>
  readonly progress: ReadonlyMap<string, MergeProgress> | undefined
  readonly running: boolean
  readonly stopping: boolean
  readonly onGo: () => void
  readonly onStop?: (() => void) | undefined
  readonly onClose: () => void
}) {
  const { started, locked, failed } = press
  return (
    <footer className="merge-confirm__foot">
      {!started && (
        <button
          type="button"
          className="btn btn--primary merge-confirm__go"
          disabled={disabled}
          // A click or Space; never Enter, which a reader can press without meaning to.
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault()
          }}
          onClick={onGo}
        >
          {label}
        </button>
      )}
      {failed && <p className="merge-confirm__failed">Not started: {failed}</p>}
      {running ? (
        <button
          type="button"
          className="btn"
          onClick={onStop}
          disabled={!onStop || stopping}
          title={
            stopping ? undefined : 'Send nothing more; the merges already out are waited for.'
          }
        >
          {stopLabel(progress, stopping)}
        </button>
      ) : (
        <button type="button" className="btn" onClick={onClose} disabled={locked}>
          {started ? 'Close' : 'Cancel'}
        </button>
      )}
    </footer>
  )
}

/**
 * Where the batch has got to, on its Stop button: how many merges are decided. Several are out at
 * once (`MERGES_IN_FLIGHT`), so a stop waits for those, and nothing more is sent.
 */
function stopLabel(
  progress: ReadonlyMap<string, MergeProgress> | undefined,
  stopping: boolean,
): string {
  const states = [...(progress?.values() ?? [])]
  const decided = states.filter((p) => p.state !== 'waiting' && p.state !== 'sending').length
  const count = states.length === 0 ? '' : `, ${decided} of ${states.length} done`
  return stopping ? `Stopping${count}…` : `Merging${count}… (stop)`
}

/** A piece's colour: green, or orange where it is itself another reviewed neuron. */
/*
 * A piece that is itself another reviewed neuron takes the `candidate` hue: the overlay never shows
 * a candidate, and a fourth hue would have to be validated against the three, not picked.
 */
export const colorOf = (merge: PlannedMerge) =>
  controlPartColor(merge.joinsNeuron ? 'candidate' : 'accepted')

/**
 * The segment a planned merge's piece is drawn as: the root it is under now (`pieceRoot`) — the
 * one a split, a follow or an earlier merge moved it to — else its own. **Never the piece as
 * queued once it has moved**: neuroglancer still draws a retired root, as the whole segment it was
 * before the edit, so a piece split off another neuron showed that neuron (2026-12-12).
 */
export const drawnAs = (merge: PlannedMerge): string => merge.pieceRoot ?? merge.candidateRoot

/** A merge's line, from the neuron's point to the piece's, in the piece's colour. */
export const lineOf = (merge: PlannedMerge): MergeLine => ({
  id: merge.candidateRoot,
  segment: drawnAs(merge),
  fromNm: merge.neuron.positionNm,
  toNm: merge.candidate.positionNm,
  color: colorOf(merge),
  description: `merge ${merge.candidateRoot} into the neuron`,
})

/**
 * The neuron, the shown pieces, and the lines.
 *
 * **The neuron has a layer of its own, drawn see-through** (`NEURON_ALPHA`, user, 2026-11-16), so
 * the pieces about to join it stand out against it: a copy of the dataset's segmentation layer
 * holding the neuron alone. The pieces stay in the dataset's layer, which the lines are linked to
 * (`mergeLineLayer`) so neuroglancer draws a line only while its piece is shown.
 *
 * Between two scenes of one overlay, keep the lines and change only segment lists: the viewer sets
 * those in place (`inPlaceChanges`) and the camera stays where the reader put it.
 */
export function neuronScene(
  published: NgScene,
  datasetId: string,
  neuronRoot: string,
  shown: ReadonlyMap<string, string>,
  lines: readonly MergeLine[],
): NgScene {
  const pieces = {
    datasetId,
    segments: [...shown.keys()],
    segmentColors: Object.fromEntries(shown),
    layout: '3d',
    layers: 'all',
  } as const
  const selection = selectionLayerName(published, datasetId)
  // The dataset's own layer as the pieces have it: what the neuron's layer is a copy of.
  const own = (buildScene(published, pieces)['layers'] as Record<string, unknown>[]).find(
    (layer) => layer['name'] === selection,
  )
  const neuron = own && {
    ...own,
    name: NEURON_LAYER,
    segments: [neuronRoot],
    segmentColors: { [neuronRoot]: controlPartColor('neuron') },
    objectAlpha: NEURON_ALPHA,
  }
  // Always two extras (`extraLayers={2}`): without a segmentation layer to copy there is no scene
  // worth drawing, and an empty annotation layer keeps the count honest.
  return buildScene(published, {
    ...pieces,
    extraLayers: [
      neuron ?? mergeLineLayer([], NEURON_LAYER, undefined),
      mergeLineLayer(lines, 'merges', selection),
    ],
  })
}

/** The neuron's layer, and how see-through its mesh is drawn (user, 2026-11-16). */
const NEURON_LAYER = 'neuron'
const NEURON_ALPHA = 0.2

/** How much room around the neuron: its span, and a little more so its ends are not on the edge. */
const FRAME_MARGIN = 1.15
/** The least a view is framed to, nm: a neuron with one tip still opens on something visible. */
const MIN_FRAME_NM = 5_000

/**
 * The box around `points` (nm), as the camera takes it: its middle in the scene's voxel units, and
 * its widest span across the coarsest axis's units — the convention `ValuePreview` frames by.
 */
export function frameOf(
  points: readonly (readonly number[])[],
  voxelNm: readonly number[],
): { focus: number[]; width: number } {
  const axes = [0, 1, 2]
  const low = axes.map((a) => Math.min(...points.map((p) => p[a]!)))
  const high = axes.map((a) => Math.max(...points.map((p) => p[a]!)))
  const span = Math.max(MIN_FRAME_NM, ...axes.map((a) => high[a]! - low[a]!)) * FRAME_MARGIN
  return {
    focus: axes.map((a) => (low[a]! + high[a]!) / 2 / voxelNm[a]!),
    width: span / Math.max(...voxelNm),
  }
}
