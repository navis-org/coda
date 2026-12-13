/**
 * Submit's confirm overlay — the plan beside the neuron as the merges will make it
 * (`docs/seam-merge-plan.md`, phase 4, for what was decided and why).
 *
 * **Sends nothing, and imports nothing that can**: Confirm hands the ticked merges to `onConfirm`,
 * and the submit session (`mergeSession.ts`) makes the confirmations and sends them, so only the
 * modules `importGraph.test.ts` names can reach the writer.
 *
 * **A tick changes only the segments**, which the viewer sets in place. The lines and the camera
 * are the whole plan's and never move: a change to the line layer is a full re-navigation that
 * rebuilds every layer and re-centres the camera, losing the view the reader was checking.
 */

import { useMemo, useState } from 'react'

import type { NgScene } from '../../data/neuroglancer/scene'
import { sceneUrl, sceneVoxelNm, viewerBaseFor } from '../../data/neuroglancer/scene'
import { decodeSelectionEdits } from '../../data/neuroglancer/selectionEdits'
import type { MergeProgress } from '../../packs/seam/mergeRecord'
import type { PlannedMerge, ReadyPlan } from '../../packs/seam/mergePlan'
import { tickedWith, withoutOrphans } from '../../packs/seam/mergePlan'
import { gapLabel, sizeLabel, sizeOf } from '../../packs/seam/reviewQueue'
import { Modal } from '../Modal'
import { NeuroglancerViewer } from '../viewers/NeuroglancerViewer'
import {
  BY_SCENE,
  ConfirmFoot,
  FRAME_VIEWER,
  IGNORE,
  MERGED,
  NO_EDITS_LIST,
  PROGRESS_LABEL,
  REFUSAL_LABEL,
  colorOf,
  drawnAs,
  frameOf,
  lineOf,
  neuronScene,
  useConfirmPress,
} from './confirmParts'

export interface MergeConfirmProps {
  readonly plan: ReadyPlan
  /** When the plan's checks ran, epoch ms. */
  readonly plannedAt: number
  /** The dataset's published scene, its id and viewer site — what the card's own viewer is built from. */
  readonly published: NgScene | undefined
  readonly datasetId: string
  readonly viewerSite: string | undefined
  /**
   * Points the neuron reaches, nm — its tips — so the view opens on the whole neuron with every
   * merge on it, rather than at the published zoom.
   */
  readonly extentNm?: readonly (readonly number[])[] | undefined
  /** Per candidate root, once the batch runs. */
  readonly progress?: ReadonlyMap<string, MergeProgress> | undefined
  readonly running?: boolean | undefined
  /** Stop was pressed: nothing more is sent, and the merges out are waited for. */
  readonly stopping?: boolean | undefined
  /** The neuron's root now, where the batch has moved it on from the plan's. */
  readonly neuronRoot?: string | undefined
  /**
   * Starts the batch. A throw or a rejected promise means it did not start: the overlay unlocks
   * and says why, so the reader can try again or close.
   */
  readonly onConfirm: (merges: readonly PlannedMerge[]) => void | Promise<void>
  readonly onStop?: (() => void) | undefined
  readonly onRecheck?: (() => void) | undefined
  readonly onClose: () => void
}

export function MergeConfirm({
  plan,
  plannedAt,
  published,
  datasetId,
  viewerSite,
  extentNm,
  progress,
  running = false,
  stopping = false,
  neuronRoot = plan.currentRoot,
  onConfirm,
  onStop,
  onRecheck,
  onClose,
}: MergeConfirmProps) {
  /*
   * What is ticked, with the plan it was ticked on. A new plan (Re-check) keeps the ticks that
   * still apply; **a piece new to it starts unticked**, since the reader has not looked at it.
   */
  const [chosen, setChosen] = useState(() => ({
    plan,
    ids: new Set(plan.merges.map((merge) => merge.candidateRoot)) as ReadonlySet<string>,
  }))
  let ids = chosen.ids
  if (chosen.plan !== plan) {
    // …and a piece whose parent is new to the plan, and so unticked, goes with it.
    ids = withoutOrphans(
      plan.merges,
      new Set(plan.merges.map((m) => m.candidateRoot).filter((id) => chosen.ids.has(id))),
    )
    setChosen({ plan, ids })
  }
  const ticked = useMemo(
    () => plan.merges.filter((merge) => ids.has(merge.candidateRoot)),
    [plan, ids],
  )
  const press = useConfirmPress(onConfirm, progress, running)
  const { started, locked } = press
  const setTicked = (change: (next: Set<string>) => void) =>
    setChosen((held) => {
      const next = new Set(held.ids)
      change(next)
      // Unchanged, the same object: a viewer report that moves no tick must not rebuild the scene.
      const same = next.size === held.ids.size && [...next].every((id) => held.ids.has(id))
      return same ? held : { plan: held.plan, ids: next }
    })
  /*
   * A piece accepted on a piece is merged onto it (`tickedWith`): unticking one unticks what was
   * accepted beyond it, and ticking one ticks the pieces between it and the neuron.
   */
  const replaceWith = (next: Set<string>, ids: ReadonlySet<string>) => {
    next.clear()
    for (const id of ids) next.add(id)
  }
  const toggle = (candidateRoot: string) =>
    setTicked((next) => {
      replaceWith(next, tickedWith(plan.merges, next, candidateRoot, !next.has(candidateRoot)))
    })
  // A piece hidden or shown in the viewer is unticked or ticked: the view and the list agree.
  const fromViewer = (edits: string[]) => {
    if (started) return
    const { added, removed, hidden } = decodeSelectionEdits(edits)
    setTicked((next) => {
      // Shown: ticked, with every piece it waits for — which the scene then shows too.
      let ids: ReadonlySet<string> = next
      // The viewer reports segments, which a moved piece is drawn as (`drawnAs`).
      for (const merge of plan.merges) {
        if (added.has(drawnAs(merge))) {
          ids = tickedWith(plan.merges, ids, merge.candidateRoot, true)
        }
      }
      // Hidden wins over shown in one report, and takes what waits for it along.
      const kept = new Set(ids)
      for (const merge of plan.merges) {
        const drawn = drawnAs(merge)
        if (removed.has(drawn) || hidden.has(drawn)) kept.delete(merge.candidateRoot)
      }
      replaceWith(next, withoutOrphans(plan.merges, kept))
    })
  }

  // A piece already merged is part of the neuron's new root, and leaves the view as its own.
  const shown = useMemo(
    () =>
      ticked.filter((merge) => !MERGED.has(progress?.get(merge.candidateRoot)?.state ?? '')),
    [ticked, progress],
  )
  // The URL is rebuilt only when the scene is, not on every render.
  const url = useMemo(
    () =>
      published
        ? sceneUrl(
            viewerBaseFor('', viewerSite),
            mergeScene(published, datasetId, neuronRoot, plan.merges, shown),
          )
        : undefined,
    [published, datasetId, viewerSite, neuronRoot, plan, shown],
  )
  // The whole neuron, framed once: a tick must not move the camera.
  const framing = useMemo(() => {
    const voxel = published ? sceneVoxelNm(published) : undefined
    const points = [
      ...(extentNm ?? []),
      ...plan.merges.flatMap((merge) => [merge.neuron.positionNm, merge.candidate.positionNm]),
    ]
    return voxel && points.length > 0 ? frameOf(points, voxel) : undefined
  }, [published, plan, extentNm])

  const label =
    `Merge ${ticked.length} piece${ticked.length === 1 ? '' : 's'} into ${neuronRoot} ` +
    `on ${plan.datastack}`

  return (
    <Modal
      className="overlay__panel merge-confirm"
      label="Confirm merges"
      portal
      backdrop={false}
      // While merges are on their way, Escape is still taken — by nothing — so it cannot reach a
      // surface underneath and close the card from under the batch.
      onClose={locked ? IGNORE : onClose}
    >
      <div className="merge-confirm__body">
        <section className="merge-confirm__plan">
          <header className="merge-confirm__head">
            <h2>Merges into {neuronRoot}</h2>
            <p>
              {plan.datastack} · checked at {new Date(plannedAt).toLocaleTimeString()}
              {autoCount(plan)}
              {onRecheck && !started && (
                <button type="button" className="btn btn--ghost" onClick={onRecheck}>
                  Re-check
                </button>
              )}
            </p>
          </header>

          <ol className="merge-confirm__list">
            {plan.merges.map((merge) => (
              <MergeRow
                key={merge.candidateRoot}
                merge={merge}
                ticked={ids.has(merge.candidateRoot)}
                locked={started}
                progress={progress?.get(merge.candidateRoot)}
                onToggle={() => toggle(merge.candidateRoot)}
              />
            ))}
          </ol>
          {plan.merges.length === 0 && (
            <p className="merge-confirm__empty">Nothing can be merged — see why below.</p>
          )}

          {plan.rejected.length > 0 && (
            <details className="merge-confirm__refused" open={plan.merges.length === 0}>
              <summary>{plan.rejected.length} not merged</summary>
              <ul>
                {plan.rejected.map((refused) => (
                  <li key={refused.candidateRoot}>
                    <span className="merge-confirm__id">{refused.candidateRoot}</span>
                    <span className="merge-confirm__reason">
                      {REFUSAL_LABEL[refused.reason]}
                    </span>
                    <span className="merge-confirm__why">{refused.message}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <ConfirmFoot
            label={label}
            disabled={ticked.length === 0}
            press={press}
            progress={progress}
            running={running}
            stopping={stopping}
            onGo={() => press.confirm(ticked)}
            onStop={onStop}
            onClose={onClose}
          />
        </section>

        <section className="merge-confirm__viewer" aria-label="The neuron after the merges">
          {url ? (
            <NeuroglancerViewer
              url={url}
              frameViewer={FRAME_VIEWER}
              focus={framing?.focus}
              focusWidth={framing?.width}
              color={BY_SCENE}
              datasetId={datasetId}
              // The neuron's layer and the merge lines: ours, so a re-navigation replaces them.
              extraLayers={2}
              selectionEdits={NO_EDITS_LIST}
              onSelectionEdits={fromViewer}
              summary={`${shown.length} of ${plan.merges.length} pieces shown`}
              compact
            />
          ) : (
            <p className="merge-confirm__empty">No viewer for this dataset.</p>
          )}
        </section>
      </div>
    </Modal>
  )
}

/** How many of the plan's merges Auto-extend accepted, said beside when it was checked. */
function autoCount(plan: ReadyPlan): string {
  const count = plan.merges.filter((merge) => merge.auto).length
  return count === 0 ? '' : ` · ${count} accepted by Auto-extend`
}

function MergeRow({
  merge,
  ticked,
  locked,
  progress,
  onToggle,
}: {
  merge: PlannedMerge
  ticked: boolean
  locked: boolean
  progress: MergeProgress | undefined
  onToggle: () => void
}) {
  const { candidate } = merge.used
  const drawn = drawnAs(merge)
  return (
    <li className="merge-confirm__row" data-ticked={ticked ? 'yes' : 'no'}>
      <label>
        <input type="checkbox" checked={ticked} disabled={locked} onChange={onToggle} />
        <span className="legend__swatch" style={{ background: colorOf(merge) }} />
        <span
          className="merge-confirm__id"
          title={
            drawn === merge.candidateRoot
              ? undefined
              : `Accepted as ${merge.candidateRoot}, which has been edited since: this is the segment it is part of now, and what is merged.`
          }
        >
          {drawn}
        </span>
      </label>
      <span className="merge-confirm__facts">
        {[
          merge.auto ? 'auto' : '',
          drawn === merge.candidateRoot ? '' : `was ${merge.candidateRoot}`,
          `tip ${merge.used.endUid}`,
          // Made onto a piece that is merged first — or, where the merge point is on the neuron
          // itself, sent only after the piece it hangs on.
          merge.needs !== undefined ? `onto ${merge.needs}` : '',
          merge.parent !== undefined && merge.parent !== merge.needs
            ? `after ${merge.parent}`
            : '',
          `rank ${candidate.rank}`,
          sizeLabel(sizeOf(candidate)),
          gapLabel(candidate.minDistUm),
          merge.rows.length > 1 ? `accepted at ${merge.rows.length} tips` : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {merge.joinsNeuron && (
        <span className="merge-confirm__joins">joins two reviewed neurons</span>
      )}
      {progress && (
        <span
          className="merge-confirm__progress"
          data-state={progress.state}
          title={progress.message}
        >
          {PROGRESS_LABEL[progress.state]}
        </span>
      )}
    </li>
  )
}

/**
 * The neuron and the shown pieces, and a line for every merge in the plan (`neuronScene`).
 *
 * Every layer is the plan's, never the ticks': only segment lists change between two scenes — a
 * tick in the pieces' layer, a merge in the neuron's — so the viewer sets them in place
 * (`inPlaceChanges`) and the camera stays where the reader put it.
 */
function mergeScene(
  published: NgScene,
  datasetId: string,
  neuronRoot: string,
  all: readonly PlannedMerge[],
  shown: readonly PlannedMerge[],
): NgScene {
  return neuronScene(
    published,
    datasetId,
    neuronRoot,
    new Map(shown.map((merge) => [drawnAs(merge), colorOf(merge)])),
    all.map(lineOf),
  )
}
