/**
 * Review Orphans' card (`seam:reviewOrphans`, `docs/seam-deorphan-plan.md`, phase 3): one row
 * per orphan, its chain of merges, and Accept / Reject / Unsure on the whole chain.
 *
 * Lean beside Proofread Merges' card, whose list styles, verdict names and keys it borrows: a
 * de-orphaning is judged a chain at a time (D4), so there is no tip grain, no extend, no filter.
 * What a row holds:
 *
 * - the chain's score and its weakest link, the parent and its size;
 * - `‹ ›` to page through the orphan's other chains, each to a different parent;
 * - a button per link, which puts the Neuroglancer card's camera on that merge;
 * - the three verdicts. Q, W, Y judge the row under the cursor and move on (G moves on alone),
 *   through the keys Proofread Merges uses (`useReviewKeys`).
 *
 * Every write is one `setParams`, so a press — a verdict and the move after it — is one undo
 * step. The rows are memoised (`OrphanRowView`): a hover in Neuroglancer redraws the row or two
 * whose piece it is, not the list.
 */

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { NodeBodyProps } from '../nodes/nodeBodies'
import { edgeInto, feedsFrom, referrerOf } from '../../core/graph'
import { countStrings } from '../../core/collections'
import { isDatasetValue, isTableValue } from '../../core/values'
import { caveScopeOf } from '../../nodes/lib/caveParams'
import { getToken, subscribeTokens } from '../../data/cave/credentials'
import { MERGE_RECORD_PARAM, decodeRecord } from '../../packs/seam/mergeRecord'
import type { OrphanSubmit, ParentStanding } from '../../packs/seam/orphanSubmit'
import { orphanSubmit, submitStanding } from '../../packs/seam/orphanSubmit'
import type { SubmitPressAt, SubmitRequest } from './mergeSession'
import { pressSubmit, submitStateOf, useSubmitState, verdictsHeld } from './mergeSession'
import { SubmitButton } from './SubmitControls'
import { useGraphStore } from '../../store/graphStore'
import type { ReviewKey } from '../../data/neuroglancer/frameMessage'
import type { Chain } from '../../packs/seam/chains'
import { chainPath } from '../../packs/seam/chains'
import type { LinkContact } from '../../packs/seam/parentTables'
import type { ChainVerdict, OrphanRow } from '../../packs/seam/orphanReview'
import {
  CHAIN_VERDICTS,
  REJECTED_PORT,
  decodeChainVerdicts,
  encodeChainVerdicts,
  nextToJudge,
  orphanRows,
  rejectedText,
  cursorRow,
  shownChain,
  stepOn,
  withChainVerdict,
} from '../../packs/seam/orphanReview'
import { pathKey } from '../../packs/seam/pieces'
import { formatNumber, plural } from '../../style/format'
import { useLatest } from '../useLatest'
import { useHoveredSegment } from '../viewers/segmentHover'
import { useReviewKeys } from './reviewKeys'
import { VERDICT_LABEL, keyOf } from './VerdictButtons'
import { shortcutKeys } from '../shortcuts'

const ALL_JUDGED = 'Every orphan with a chain has a verdict.'

/** An id short enough for a row: its last six digits, the whole id in the title. */
const shortId = (id: string) => (id.length > 9 ? `…${id.slice(-6)}` : id)

/** What a row can ask of the card, stable across renders. */
interface RowActions {
  /** Put the cursor on the row's chain `path` (the best where absent), at link `step`. */
  go(index: number, path?: string, step?: number): void
  /** Give the chain `path` a verdict; a button's press, so the cursor stays. */
  judge(path: string, verdict: ChainVerdict): void
  /** Take back every reject on the orphan's chains, listed or passed over. */
  unreject(orphan: string): void
}

export function OrphanBody({ node, inputValues }: NodeBodyProps) {
  const chains = inputValues?.['chains']
  const links = inputValues?.['links']
  const rows = useMemo(
    () => (isTableValue(chains) && isTableValue(links) ? orphanRows(chains, links) : []),
    [chains, links],
  )
  const verdictsText = node.params['verdicts']
  const verdicts = useMemo(() => decodeChainVerdicts(verdictsText), [verdictsText])
  const setParams = useGraphStore((s) => s.setParams)
  const setNotice = useGraphStore((s) => s.setNotice)
  // Primitives, so the selectors allocate nothing (invariant 7).
  const searchId = useGraphStore((s) => referrerOf(s.graph, node.id, REJECTED_PORT))
  const runNode = useGraphStore((s) => s.runNode)
  const drives = useGraphStore((s) => feedsFrom(s.graph, node.id, 'current'))
  const wired = useGraphStore((s) => edgeInto(s.graph, node.id, 'chains') !== undefined)
  const hovered = useHoveredSegment()

  /*
   * **Submit, one parent at a time** (user, 2026-11-30): the accepted chains turned around into the
   * queue Proofread Merges' Submit plans (`orphanSubmit`), for the first parent with merges left.
   * Its plan, batch, record and overlay are Proofread Merges' own (`mergeSession.ts`).
   */
  const dataset = inputValues?.['dataset']
  const sourceId = isDatasetValue(dataset) ? dataset.sourceId : undefined
  const datasetId = isDatasetValue(dataset) ? dataset.datasetId : undefined
  const scope = useMemo(
    () => (sourceId && datasetId ? caveScopeOf({ sourceId, datasetId }) : undefined),
    [sourceId, datasetId],
  )
  const deployment = scope?.deployment
  // Followed, so a sign-in in the Sources panel lifts the reason at once.
  const signedIn = useSyncExternalStore(
    subscribeTokens,
    () => deployment !== undefined && getToken(deployment) !== undefined,
  )
  const docId = useGraphStore((s) => s.activeTabId)
  const submitting = useSubmitState(docId, node.id)
  const recordText = node.params[MERGE_RECORD_PARAM.id]
  const record = useMemo(() => decodeRecord(recordText), [recordText])
  const submit = useMemo(() => orphanSubmit(rows, verdicts), [rows, verdicts])
  const {
    standings,
    merged: mergedPaths,
    locked,
  } = useMemo(() => submitStanding(submit, record, scope), [submit, record, scope])
  /*
   * The parents with merges left, the next first: those no session has been shown for, then the
   * rest by how long ago. A parent its Submit left pieces in (unticked, or refused) goes to the back
   * rather than holding the button, so it cannot stop the parents after it. Kept per card outside
   * the component (`TRIED`), so every surface it is drawn on agrees.
   */
  const cardKey = `${docId}|${node.id}`
  const [tried, setTried] = useState<readonly string[]>(() => TRIED.get(cardKey) ?? [])
  const waiting = useMemo(
    () =>
      standings
        .filter((one) => one.left > 0)
        .map((one) => ({ one, at: tried.indexOf(one.parent) }))
        .sort((a, b) => a.at - b.at)
        .map(({ one }) => one),
    [standings, tried],
  )
  const pressed = waiting[0]?.parent
  const wasSubmitting = useRef(submitting)
  const sessionFor = useRef<string | undefined>(undefined)
  useEffect(() => {
    const from = wasSubmitting.current
    wasSubmitting.current = submitting
    // The press: the parent it planned. A check cancelled before the overlay moves nothing.
    if (from === 'none' && submitting === 'planning') sessionFor.current = pressed
    if (submitting !== 'none') return
    const parent = sessionFor.current
    sessionFor.current = undefined
    if (parent === undefined || from === 'planning' || from === 'other') return
    // Idempotent, so the same card drawn twice moves it once.
    const now = [...(TRIED.get(cardKey) ?? []).filter((id) => id !== parent), parent]
    TRIED.set(cardKey, now)
    setTried(now)
  }, [submitting, pressed, cardKey])
  const press = orphanPress(
    { docId, nodeId: node.id, sourceId, datasetId, signedIn, submitting },
    rows,
    submit,
    standings.length,
    mergedPaths.size,
    waiting[0],
  )
  /** Whether a Submit holds the verdicts now (`verdictsHeld`), saying why on the status bar. */
  const heldBySubmit = (): boolean => {
    const held = verdictsHeld(submitStateOf(useGraphStore.getState().activeTabId, node.id))
    if (held) setNotice(held)
    return held !== undefined
  }

  const at = cursorRow(rows, String(node.params['orphan']))
  const row = rows[at]
  const chain = shownChain(row, String(node.params['chain']))
  const step = stepOn(chain, Number(node.params['step']))

  /** The cursor on row `index`'s chain `path` (its best where absent), at link `link`. */
  const cursorOf = (index: number, path?: string, link = 1) => {
    const target = rows[index]!
    const first = target.chains[0]
    return { orphan: target.orphan, chain: path ?? (first ? pathKey(first) : ''), step: link }
  }
  /** The cursor on the next orphan to judge after `from`, or nothing and a notice at the end. */
  const advance = (from: number, judged: ReadonlyMap<string, ChainVerdict>) => {
    const to = nextToJudge(rows, judged, from)
    if (to !== undefined) return cursorOf(to)
    setNotice(ALL_JUDGED)
    return {}
  }
  const judge = (index: number, path: string, verdict: ChainVerdict, moveOn: boolean) => {
    if (heldBySubmit()) return
    // A merged chain's verdict is what was merged — all of it, or part (`locked`).
    if (locked.has(path)) {
      setNotice('Submit has merged this chain; its verdict can no longer be changed.')
      return
    }
    // Accepting another chain of the orphan would take the merged chain's accept off.
    const orphan = chainPath(path)?.[0]
    if (verdict === 'accept' && [...locked].some((one) => chainPath(one)?.[0] === orphan)) {
      setNotice('Submit has merged another chain of this orphan; this one cannot be accepted.')
      return
    }
    const next = withChainVerdict(verdicts, path, verdict)
    setParams(node.id, {
      verdicts: encodeChainVerdicts(next),
      ...(moveOn ? advance(index, next) : {}),
    })
  }

  /*
   * **The rejects reach the search here, whatever set them** — a press, a key, an undo. Once the
   * search is not running (a reject moves its key, which mid-run would stop it and start the walk
   * again), `sent` takes the rejects (`Rejected` reads it) and the search runs, as Proofread
   * Merges' Extend runs its own: it is `expensive`, and would otherwise only go stale. `sent` is
   * unrecorded, so this write is no undo step of its own.
   */
  const rejects = useMemo(() => rejectedText(verdicts), [verdicts])
  const sent = String(node.params['sent'])
  const searching = useGraphStore(
    (s) => searchId !== undefined && s.nodeInfo(searchId).state === 'running',
  )
  const setParam = useGraphStore((s) => s.setParam)
  useEffect(() => {
    if (rejects === sent || searching) return
    setParam(node.id, 'sent', rejects)
    if (searchId !== undefined) void runNode(searchId)
  }, [rejects, sent, searching, searchId, node.id, setParam, runNode])

  // The rows get one stable pair of callbacks, which reach this render's state through a ref.
  const actions = useLatest<RowActions>({
    go: (index, path, link) => setParams(node.id, cursorOf(index, path, link)),
    judge: (path, verdict) => judge(at, path, verdict, false),
    unreject: (orphan) => {
      if (heldBySubmit()) return
      const next = new Map(verdicts)
      for (const [path, verdict] of verdicts) {
        if (verdict === 'reject' && path.startsWith(`${orphan}/`)) next.delete(path)
      }
      setParams(node.id, { verdicts: encodeChainVerdicts(next) })
    },
  })
  const stable = useMemo<RowActions>(
    () => ({
      go: (...args) => actions.current.go(...args),
      judge: (...args) => actions.current.judge(...args),
      unreject: (...args) => actions.current.unreject(...args),
    }),
    [actions],
  )

  useReviewKeys(
    node.id,
    (key: ReviewKey) => {
      if (!row) return
      if (key !== 'accept' && key !== 'reject' && key !== 'unsure' && key !== 'skip') {
        const keys = [...CHAIN_VERDICTS.map(keyOf), shortcutKeys('review-skip')].join(', ')
        setNotice(`Review Orphans takes ${keys}: accept, reject, unsure and move on.`)
        return
      }
      const path = chain && pathKey(chain)
      // G moves on; so does a key on a chain that has its verdict already — a key never clears one.
      if (key === 'skip' || !path || verdicts.get(path) === key) {
        setParams(node.id, advance(at, verdicts))
        return
      }
      judge(at, path, key, true)
    },
    rows.length > 0,
  )

  const counts = useMemo(() => {
    // The listed chains' verdicts only: one on a path no longer listed applies to nothing.
    const said = countStrings(
      rows.flatMap((one) => one.chains.map((each) => verdicts.get(pathKey(each)))),
    )
    return {
      accepted: said.get('accept') ?? 0,
      // Every reject: a rejected chain the search has passed over is listed no more.
      rejected: countStrings(verdicts.values()).get('reject') ?? 0,
      unsure: said.get('unsure') ?? 0,
      // A row with its best chain can be judged already: only one with no chain yet is waited for.
      waiting: rows.filter((one) => one.searched === null && one.chains.length === 0).length,
      more: rows.filter((one) => one.searched === null && one.chains.length > 0).length,
      none: rows.filter((one) => one.searched !== null && one.chains.length === 0).length,
    }
  }, [verdicts, rows])

  if (rows.length === 0) {
    return (
      <div className="review-body nodrag">
        <div className="list-body__foot list-body__foot--empty">
          {wired
            ? 'No orphans yet: run Find Parent Neurons to list them.'
            : 'Wire Chains and Links from a Find Parent Neurons node.'}
        </div>
      </div>
    )
  }

  return (
    <div className="review-body nodrag">
      <div className="review-list-frame">
        <ol className="review-list nowheel">
          {rows.map((one, index) => {
            const on = index === at
            const shown = on ? chain : one.chains[0]
            const path = shown && pathKey(shown)
            const accepted = one.chains.find((each) => verdicts.get(pathKey(each)) === 'accept')
            const listed = new Set(one.chains.map((each) => pathKey(each)))
            const passedOver = [...verdicts]
              .filter(
                ([each, verdict]) =>
                  verdict === 'reject' &&
                  each.startsWith(`${one.orphan}/`) &&
                  !listed.has(each),
              )
              .map(([each]) => each)
              .join('\n')
            return (
              <OrphanRowView
                key={one.orphan}
                index={index}
                row={one}
                shown={shown}
                on={on}
                step={on ? step : 1}
                said={path ? verdicts.get(path) : undefined}
                otherAccepted={accepted && accepted !== shown ? pathKey(accepted) : undefined}
                conflicting={path !== undefined && submit.conflicting.has(path)}
                passedOver={passedOver}
                merged={
                  path === undefined || !locked.has(path)
                    ? undefined
                    : mergedPaths.has(path)
                      ? 'all'
                      : 'part'
                }
                sharedParent={shown ? (submit.perParent.get(shown.parent) ?? 0) : 0}
                hovered={hovered !== undefined && shown?.path.includes(hovered) === true}
                actions={stable}
              />
            )
          })}
        </ol>
      </div>
      <div className="list-body__foot">
        <span>
          {[
            plural(rows.length, 'orphan'),
            `${formatNumber(counts.accepted)} accepted`,
            counts.rejected > 0 ? `${formatNumber(counts.rejected)} rejected` : undefined,
            counts.unsure > 0 ? `${formatNumber(counts.unsure)} unsure` : undefined,
            counts.none > 0 ? `${formatNumber(counts.none)} with no chain` : undefined,
            counts.waiting > 0
              ? `still searching — ${formatNumber(counts.waiting)} to go`
              : counts.more > 0
                ? `searching for other chains — ${formatNumber(counts.more)} to go`
                : undefined,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <SubmitButton
          docId={docId}
          nodeId={node.id}
          press={press}
          submitting={submitting}
          help="Merge the accepted chains into this parent. Everything is checked and listed before anything is sent; the other parents follow, one Submit each."
          idle={
            waiting[0]
              ? `Submit ${plural(waiting[0].left, 'piece')} into ${shortId(waiting[0].parent)}` +
                (waiting.length > 1 ? ` (${plural(waiting.length - 1, 'parent')} after)` : '')
              : 'Submit'
          }
        />
        {!drives && (
          <span className="review-body__ask">
            Wire Current into a Neuroglancer card to see the chain you are on.
          </span>
        )}
        {counts.rejected > 0 && searchId === undefined && (
          <span className="review-body__ask">
            Wire Rejected back into Find Parent Neurons’ Review so a rejected chain makes way
            for the next best.
          </span>
        )}
      </div>
    </div>
  )
}

interface OrphanRowProps {
  readonly index: number
  readonly row: OrphanRow
  /** The chain the row shows: the cursor's on the current row, else the best. */
  readonly shown: Chain<LinkContact> | undefined
  readonly on: boolean
  /** The link the camera is on, on the current row. */
  readonly step: number
  readonly said: ChainVerdict | undefined
  /** Another of the orphan's chains, accepted, where it is not the one shown. */
  readonly otherAccepted: string | undefined
  /** The shown chain is accepted and would join two parents with another accepted chain. */
  readonly conflicting: boolean
  /** How many accepted chains reach the shown chain's parent. */
  readonly sharedParent: number
  /** The orphan's rejected chains the search passes over, one path a line; '' for none. */
  readonly passedOver: string
  /** How much of the shown chain Submit has merged into its parent, where any. */
  readonly merged: 'all' | 'part' | undefined
  readonly hovered: boolean
  readonly actions: RowActions
}

/** One orphan's row. Memoised: its props are what it draws, and `actions` is stable. */
const OrphanRowView = memo(function OrphanRowView(props: OrphanRowProps) {
  const { index, row, shown, on, step, said, actions } = props
  const path = shown && pathKey(shown)
  const which = shown ? row.chains.indexOf(shown) : -1
  const into = shown?.links.at(-1)?.refs[0]
  return (
    <li
      className="review-row"
      data-row
      data-current={on ? 'yes' : 'no'}
      data-verdict={said ?? 'none'}
      data-hovered={props.hovered ? 'yes' : undefined}
    >
      <button
        type="button"
        className="review-row__pick"
        onClick={() => actions.go(index, path)}
        aria-label={`Show orphan ${row.orphan}`}
        title={`Show orphan ${row.orphan}`}
      />
      <span className="review-row__score" title="The chain's score: its links' conf multiplied">
        <span>{shown ? shown.score.toFixed(3) : '—'}</span>
      </span>
      <span
        className="review-row__id"
        title={row.orphan}
        onClick={() => actions.go(index, path)}
      >
        {row.orphan}
        {props.otherAccepted && (
          <span className="review-row__followed" title={`Accepted: ${props.otherAccepted}`}>
            another chain accepted
          </span>
        )}
        {props.passedOver && (
          <button
            type="button"
            className="review-row__page"
            onClick={() => actions.unreject(row.orphan)}
            title={`Rejected, and passed over by the search:\n${props.passedOver}\nClick to take the rejects back.`}
          >
            ↺ {props.passedOver.split('\n').length} rejected
          </button>
        )}
        {props.merged && (
          <span
            className="review-row__merged"
            title={
              props.merged === 'all'
                ? 'Submit merged this chain into its parent.'
                : 'Submit merged part of this chain. Press Submit again to finish it.'
            }
          >
            {props.merged === 'all' ? '✓ merged' : 'part merged'}
          </span>
        )}
        {props.conflicting && (
          <span
            className="review-row__outdated"
            title="This accepted chain shares a piece with an accepted chain to another parent. Submit will merge neither; reject one."
          >
            joins two parents
          </span>
        )}
      </span>
      <span className="review-row__facts">
        {shown
          ? [
              `into ${shortId(shown.parent)}`,
              into?.l2Chunks != null
                ? `${formatNumber(into.l2Chunks)} chunks${into.nucleus ? ', nucleus' : ''}`
                : undefined,
              plural(shown.links.length, 'merge'),
              `weakest ${shown.weakest.toFixed(2)}`,
              props.sharedParent > 1 ? `${props.sharedParent} accepted into it` : undefined,
              row.chains.length > 1 ? `chain ${which + 1} of ${row.chains.length}` : undefined,
              // The best chain is final; the search for its alternatives is still to come.
              row.searched === null ? 'other chains still to come' : undefined,
            ]
              .filter(Boolean)
              .join(' · ')
          : row.searched === null
            ? 'still searching'
            : (row.reason ?? 'no chain')}
      </span>
      {shown && path && (
        <div className="review-row__acts">
          <button
            type="button"
            className="review-row__page"
            disabled={!on || which <= 0}
            onClick={() => actions.go(index, pathKey(row.chains[which - 1]!))}
            aria-label="Previous chain"
            title="The orphan's better chain, to another parent"
          >
            ‹
          </button>
          <button
            type="button"
            className="review-row__page"
            disabled={!on || which >= row.chains.length - 1}
            onClick={() => actions.go(index, pathKey(row.chains[which + 1]!))}
            aria-label="Next chain"
            title="The orphan's next chain, to another parent"
          >
            ›
          </button>
          {CHAIN_VERDICTS.map((verdict) => (
            <button
              key={verdict}
              type="button"
              className="review-row__verdict"
              data-verdict={verdict}
              aria-pressed={said === verdict}
              disabled={props.merged !== undefined}
              onClick={() => actions.judge(path, verdict)}
              title={
                said === verdict
                  ? `${VERDICT_LABEL[verdict]}: press again to clear it.`
                  : `${VERDICT_LABEL[verdict]} the whole chain. Key: ${keyOf(verdict)}.`
              }
            >
              {VERDICT_LABEL[verdict]}
            </button>
          ))}
        </div>
      )}
      {on && shown && (
        <span className="review-row__links" aria-label="Merges in this chain">
          {shown.links.map((link, k) => (
            <button
              key={k}
              type="button"
              className="review-row__link"
              aria-pressed={step === k + 1}
              disabled={!link.refs[0]?.contactNm}
              onClick={() => actions.go(index, path, k + 1)}
              title={`Merge ${k + 1}: ${link.from} → ${link.to}, conf ${link.conf.toFixed(3)}`}
            >
              {k + 1}
            </button>
          ))}
        </span>
      )}
    </li>
  )
})

/**
 * Per card (`docId|nodeId`), the parents a Submit session has been shown for this session, the
 * longest ago first: the order the button offers the parents with merges left in.
 */
const TRIED = new Map<string, readonly string[]>()

/**
 * What pressing Submit would do: open a session for the next parent with merges left, or
 * nothing, for the reason given — through the gate both review cards share (`pressSubmit`), with
 * this card's own word in the middle.
 */
function orphanPress(
  at: SubmitPressAt,
  rows: readonly OrphanRow[],
  submit: OrphanSubmit,
  parents: number,
  merged: number,
  next: ParentStanding | undefined,
): { blocked: string } | { request: SubmitRequest } {
  if (!next) {
    const joinsTwo = 'joins two parents. Reject one of each pair to submit'
    const why =
      parents > 0
        ? submit.conflicting.size > 0
          ? `Every other accepted chain ${joinsTwo} it.`
          : merged + submit.conflicting.size === submit.accepted.length
            ? 'Every accepted chain is merged.'
            : 'Nothing left to submit: the accepted pieces not in their parent were split off, or merged into another neuron.'
        : submit.accepted.length === 0
          ? 'Accept a chain to submit it.'
          : submit.conflicting.size === submit.accepted.length
            ? `Every accepted chain ${joinsTwo}.`
            : 'No accepted chain has a contact to merge at. Run Find Parent Neurons again.'
    return pressSubmit(at, why)
  }
  return pressSubmit(at, {
    queue: submit.queue,
    reviewedRoot: next.parent,
    // The verdicts read live at every plan, the queue built from them with its accepts in one
    // reading; the chains are those on the card when Submit was pressed.
    stateOf: (params) => {
      const now = orphanSubmit(rows, decodeChainVerdicts(params['verdicts']))
      return { queue: now.queue, verdicts: now.verdicts }
    },
  })
}
