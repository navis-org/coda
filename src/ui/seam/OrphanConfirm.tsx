/**
 * Review Orphans' confirm overlay (user, 2026-12-05): every accepted chain Submit may merge, one
 * row each, beside the chain picked in the list. A chain is merged whole or not at all — one tick
 * per row, and a chain with any piece the check refuses is listed with why, and not ticked.
 *
 * One Submit for every parent: the session plans each (`planNeurons`) and sends the ticked chains
 * in one batch (`prepareBatch`), all parents out of one pool of merges. Proofread Merges' overlay
 * lists pieces instead (`MergeConfirm`); the press, the foot and the scene are theirs together
 * (`confirmParts.tsx`).
 *
 * **Sends nothing, and imports nothing that can**: Merge hands the ticked chains' merges to
 * `onConfirm`, and the submit session (`mergeSession.ts`) makes and sends them.
 *
 * **The viewer shows the picked chain alone** — its parent drawn see-through, its pieces, its
 * merge lines — framed on that chain. A tick changes no scene; picking another row is a new scene
 * and a new camera, which is the point of picking it.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { NgScene } from '../../data/neuroglancer/scene'
import { sceneUrl, sceneVoxelNm, viewerBaseFor } from '../../data/neuroglancer/scene'
import { controlPartColor } from '../../nodes/output/neuroglancer'
import type { PlannedMerge, ReadyPlan } from '../../packs/seam/mergePlan'
import type { MergeProgress } from '../../packs/seam/mergeRecord'
import type { ChainNow } from '../../packs/seam/orphanFollow'
import type { OrphanMergeRow } from '../../packs/seam/orphanSubmit'
import {
  keptTicks,
  orphanMergeRows,
  tickRow,
  tickedMerges,
} from '../../packs/seam/orphanSubmit'
import { formatNumber, plural } from '../../style/format'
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
  frameOf,
  drawnAs,
  lineOf,
  neuronScene,
  useConfirmPress,
} from './confirmParts'

export interface OrphanConfirmProps {
  readonly plans: readonly ReadyPlan[]
  readonly chains: readonly ChainNow[]
  /** When the plans' checks ran, epoch ms. */
  readonly plannedAt: number
  readonly published: NgScene | undefined
  readonly datasetId: string
  readonly viewerSite: string | undefined
  /** Per piece, once the batch runs. */
  readonly progress?: ReadonlyMap<string, MergeProgress> | undefined
  readonly running?: boolean | undefined
  readonly stopping?: boolean | undefined
  /** Each parent's root now, by the root its plan reviewed: its plan's, or where the batch moved it. */
  readonly neuronRoots: ReadonlyMap<string, string>
  /** The parents whose check could not be made, with why: their chains are listed refused. */
  readonly failed?: ReadonlyMap<string, string> | undefined
  /** As `MergeConfirm`'s: a throw or a rejected promise means the batch did not start. */
  readonly onConfirm: (merges: readonly PlannedMerge[]) => void | Promise<void>
  readonly onStop?: (() => void) | undefined
  readonly onRecheck?: (() => void) | undefined
  readonly onClose: () => void
}

/** How many parents `rows` go into. */
const parentCount = (rows: readonly OrphanMergeRow[]) =>
  new Set(rows.map((one) => one.chain.parent)).size

export function OrphanConfirm({
  plans,
  chains,
  plannedAt,
  published,
  datasetId,
  viewerSite,
  progress,
  running = false,
  stopping = false,
  neuronRoots,
  failed,
  onConfirm,
  onStop,
  onRecheck,
  onClose,
}: OrphanConfirmProps) {
  const rows = useMemo(() => orphanMergeRows(chains, plans, failed), [chains, plans, failed])
  /*
   * What is ticked, with the rows it was ticked on. A new check (Re-check) keeps the ticks of the
   * chains still ready; **a chain new to it starts unticked**, since the reader has not looked.
   */
  const [chosen, setChosen] = useState(() => ({
    rows,
    keys: keptTicks(rows, new Set(rows.map((row) => row.key))) as ReadonlySet<string>,
  }))
  let keys = chosen.keys
  if (chosen.rows !== rows) {
    keys = keptTicks(rows, chosen.keys)
    setChosen({ rows, keys })
  }
  const merges = useMemo(() => tickedMerges(rows, keys), [rows, keys])
  // `keys` holds ready rows only: they start so, a check keeps them so, and only they tick.
  const tickedRows = rows.filter((row) => keys.has(row.key))
  const press = useConfirmPress(onConfirm, progress, running)
  const { started, locked } = press
  // Stable, so a row redraws only when what it shows changes (`ChainRow` is memoised).
  const toggle = useCallback(
    (key: string) =>
      setChosen((held) => ({
        rows: held.rows,
        keys: tickRow(held.rows, held.keys, key, !held.keys.has(key)),
      })),
    [],
  )

  const [picked, setPicked] = useState<string>()
  const at = Math.max(
    0,
    rows.findIndex((row) => row.key === picked),
  )
  const row = rows[at]
  const pick = (index: number) => {
    const to = rows[Math.max(0, Math.min(rows.length - 1, index))]
    if (to) setPicked(to.key)
  }

  const refused = rows.filter((one) => one.state === 'refused').length
  const datastack = plans[0]?.datastack ?? ''
  // A parent that could not be checked has no root of the plan's: its own id, as the chain has it.
  const neuronRoot = row ? (neuronRoots.get(row.chain.parent) ?? row.chain.parent) : undefined
  /*
   * The picked chain's pieces still to go into the parent, as text: its planned merges, and a
   * refused chain's refused piece — never one the plan found in already, under a retired root. The
   * scene is rebuilt when they change, not on every merge of every other chain the batch reports.
   */
  const unmerged = row
    ? [
        ...row.merges.map((merge) => merge.candidateRoot),
        ...(row.state === 'refused' && row.piece !== row.chain.parent ? [row.piece] : []),
      ]
        .filter((id) => !MERGED.has(progress?.get(id)?.state ?? ''))
        .join(',')
    : ''

  // The picked chain: its pieces not yet in the parent, and its merges' lines.
  const scene = useMemo(() => {
    if (!published || !row || !neuronRoot) return undefined
    // Coloured as `MergeConfirm` colours them, so each piece and its line agree.
    const left = new Set(unmerged.split(','))
    const shown = new Map(
      row.merges
        .filter((merge) => left.has(merge.candidateRoot))
        .map((merge) => [drawnAs(merge), colorOf(merge)]),
    )
    // A refused chain's refused piece, which has no merge planned, is shown all the same.
    for (const id of left) if (id && !shown.has(id)) shown.set(id, controlPartColor('accepted'))
    return sceneUrl(
      viewerBaseFor('', viewerSite),
      neuronScene(published, datasetId, neuronRoot, shown, row.merges.map(lineOf)),
    )
  }, [published, row, neuronRoot, unmerged, viewerSite, datasetId])
  // Framed on the picked chain: its merges and its contacts.
  const framing = useMemo(() => {
    const voxel = published ? sceneVoxelNm(published) : undefined
    if (!voxel || !row) return undefined
    const points = [
      ...row.merges.flatMap((merge) => [merge.neuron.positionNm, merge.candidate.positionNm]),
      ...row.chain.links.flatMap((link) =>
        link.refs.flatMap((ref) => (ref.contactNm ? [ref.contactNm] : [])),
      ),
    ]
    return points.length > 0 ? frameOf(points, voxel) : undefined
  }, [published, row])

  const label =
    `Merge ${plural(tickedRows.length, 'chain')} (${plural(merges.length, 'piece')}) into ` +
    `${plural(parentCount(tickedRows), 'parent')} on ${datastack}`

  return (
    <Modal
      className="overlay__panel merge-confirm"
      label="Confirm merges"
      portal
      backdrop={false}
      onClose={locked ? IGNORE : onClose}
    >
      <div className="merge-confirm__body">
        <section className="merge-confirm__plan">
          <header className="merge-confirm__head">
            <h2>
              {plural(rows.length, 'accepted chain')} into {plural(parentCount(rows), 'parent')}
            </h2>
            <p>
              {datastack} · checked at {new Date(plannedAt).toLocaleTimeString()}
              {refused > 0 ? ` · ${formatNumber(refused)} cannot be merged` : ''}
              {onRecheck && !started && (
                <button type="button" className="btn btn--ghost" onClick={onRecheck}>
                  Re-check
                </button>
              )}
            </p>
          </header>

          <ol
            className="merge-confirm__list"
            aria-label="Accepted chains"
            tabIndex={0}
            onKeyDown={(event) => {
              const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
              if (step === 0) return
              event.preventDefault()
              pick(at + step)
            }}
          >
            {rows.map((one, index) => {
              const done = rowProgress(one, progress, running)
              return (
                <ChainRow
                  key={one.key}
                  row={one}
                  current={index === at}
                  ticked={keys.has(one.key)}
                  locked={started}
                  doneState={done?.state}
                  doneLabel={done?.label}
                  doneMessage={done?.message}
                  onPick={setPicked}
                  onToggle={toggle}
                />
              )
            })}
          </ol>
          {rows.length === 0 && (
            <p className="merge-confirm__empty">Nothing is left to merge: every chain is in.</p>
          )}

          <ConfirmFoot
            label={label}
            disabled={merges.length === 0}
            press={press}
            progress={progress}
            running={running}
            stopping={stopping}
            onGo={() => press.confirm(merges)}
            onStop={onStop}
            onClose={onClose}
          />
        </section>

        <section className="merge-confirm__viewer" aria-label="The chain picked in the list">
          {scene ? (
            <NeuroglancerViewer
              url={scene}
              frameViewer={FRAME_VIEWER}
              focus={framing?.focus}
              focusWidth={framing?.width}
              color={BY_SCENE}
              datasetId={datasetId}
              extraLayers={2}
              selectionEdits={NO_EDITS_LIST}
              onSelectionEdits={IGNORE}
              summary={row ? `${row.chain.orphan} into ${neuronRoot}` : undefined}
              compact
            />
          ) : (
            <p className="merge-confirm__empty">
              {row ? 'No viewer for this dataset.' : 'No chain to show.'}
            </p>
          )}
        </section>
      </div>
    </Modal>
  )
}

/** One chain's row; memoised, so a merge reported for another chain does not redraw it. */
const ChainRow = memo(function ChainRow({
  row,
  current,
  ticked,
  locked,
  doneState,
  doneLabel,
  doneMessage,
  onPick,
  onToggle,
}: {
  row: OrphanMergeRow
  current: boolean
  ticked: boolean
  locked: boolean
  /** Where the batch is with it (`rowProgress`), apart, so the props compare by value. */
  doneState: MergeProgress['state'] | undefined
  doneLabel: string | undefined
  doneMessage: string | undefined
  onPick: (key: string) => void
  onToggle: (key: string) => void
}) {
  const { chain } = row
  const pieces = chain.path.length - 1
  // The picked row kept in sight as the arrow keys walk a list longer than the panel.
  const self = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (current) self.current?.scrollIntoView?.({ block: 'nearest' })
  }, [current])
  return (
    <li
      ref={self}
      className="merge-confirm__row"
      data-ticked={ticked ? 'yes' : 'no'}
      data-current={current ? 'yes' : 'no'}
      data-state={row.state}
      onClick={() => onPick(row.key)}
    >
      <label onClick={(event) => event.stopPropagation()}>
        <input
          type="checkbox"
          checked={ticked}
          disabled={locked || row.state !== 'ready'}
          onChange={() => {
            onToggle(row.key)
            onPick(row.key)
          }}
        />
        <span className="merge-confirm__id">{chain.orphan}</span>
      </label>
      <span className="merge-confirm__facts">
        {[
          `into ${chain.parent}`,
          plural(pieces, 'piece'),
          `score ${chain.score.toFixed(2)}`,
        ].join(' · ')}
      </span>
      {row.state === 'refused' && (
        <span className="merge-confirm__joins" title={row.message}>
          {row.plan === undefined
            ? 'parent not checked'
            : `${refusalLabel(row.reason)}${row.piece === chain.orphan ? '' : ` at ${row.piece}`}`}
          : {row.message}
        </span>
      )}
      {doneLabel && (
        <span className="merge-confirm__progress" data-state={doneState} title={doneMessage}>
          {doneLabel}
        </span>
      )}
    </li>
  )
})

/**
 * A refused row's reason, in words.
 */
function refusalLabel(reason: OrphanRefusedReason): string {
  return reason ? ORPHAN_REFUSAL_LABEL[reason] : 'not planned'
}

/** Every reason a row can be refused for, a label each: one missing is a type error. */
const ORPHAN_REFUSAL_LABEL: Record<NonNullable<OrphanRefusedReason>, string> = {
  ...REFUSAL_LABEL,
  'joins-neuron': 'joins two neurons',
  broken: 'broken by an edit',
}

type OrphanRefusedReason = Extract<OrphanMergeRow, { state: 'refused' }>['reason']

/**
 * Where the batch has got to with one chain, from its pieces' states: undefined where none of them
 * is in the batch (not ticked, or not yet started).
 */
export function rowProgress(
  row: OrphanMergeRow,
  progress: ReadonlyMap<string, MergeProgress> | undefined,
  /** Whether the batch is still sending: a piece left `joined` once it has ended never went in. */
  running: boolean,
): { state: MergeProgress['state']; label: string; message?: string | undefined } | undefined {
  const states = row.merges
    .map((merge) => progress?.get(merge.candidateRoot))
    .filter((one) => one !== undefined)
  if (states.length === 0) return undefined
  const merged = states.filter((one) => MERGED.has(one.state)).length
  const first = (state: MergeProgress['state']) => states.find((one) => one.state === state)
  const worst = first('failed') ?? first('unknown')
  if (worst)
    return { state: worst.state, label: PROGRESS_LABEL[worst.state], message: worst.message }
  if (merged === row.merges.length) return { state: 'merged', label: PROGRESS_LABEL.merged }
  const of = `${formatNumber(merged)} of ${formatNumber(row.merges.length)}`
  const moving =
    running && states.some((one) => ['waiting', 'sending', 'joined'].includes(one.state))
  if (moving) return { state: 'sending', label: `merging, ${of} in` }
  const notSent = first('not-sent')
  return { state: 'not-sent', label: `${of} in, the rest not sent`, message: notSent?.message }
}
