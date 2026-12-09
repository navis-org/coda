/**
 * Review Orphans' card (`seam:reviewOrphans`, `docs/seam-deorphan-plan.md`, phase 3): one row
 * per orphan, its chain of merges, and Accept / Reject / Unsure on the whole chain.
 *
 * Lean beside Proofread Merges' card, whose list styles, verdict names, keys, filter fields and
 * row menu it borrows: a de-orphaning is judged a chain at a time (D4), so there is no tip grain
 * and no extend. What a row holds:
 *
 * - the chain's score and its weakest link, the parent and its size;
 * - `‹ ›` to page through the orphan's other chains, each to a different parent;
 * - a button per link, which puts the Neuroglancer card's camera on that merge — E steps through
 *   them;
 * - the three verdicts. Q, W, Y judge the row under the cursor and move on (G moves on alone),
 *   through the keys Proofread Merges uses (`useReviewKeys`);
 * - where the search is on the orphan now, which piece and how many of its ends are done; an
 *   orphan the search has not reached reads `queued`.
 *
 * `Min score`, `Verdict` and `Sort by` decide which rows are listed and in what order
 * (`arrangeRows`). Their fields are drawn on the canvas card only, as Proofread Merges' are:
 * expanded, pinned or in a dashboard cell they are the panel's, behind the cell's ⚙ (the node's
 * `filter` group). Submit and the counts read every orphan, listed or not. A right-click on a
 * row copies its ids.
 *
 * A press — a verdict and the move after it — is one `setParams`, so one undo step; a filter
 * field writes its own param. The rows are memoised by what they draw (`OrphanRowView`,
 * `sameRowProps`): a hover in Neuroglancer, or the search saying its progress once a second, redraws
 * the row or two it is about, not the list.
 */

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { NodeBodyProps } from '../nodes/nodeBodies'
import { edgeInto, feedsFrom, referrerOf } from '../../core/graph'
import { countStrings, groupBy } from '../../core/collections'
import type { TableValue } from '../../core/values'
import { isDatasetValue, isTableValue } from '../../core/values'
import { errorMessage } from '../../core/errors'
import { getNodeDef } from '../../core/registry'
import { ContextMenu } from '../menu/ContextMenu'
import { copyText } from '../export'
import { cardParams } from '../params/paramGroups'
import { CardFields, FilterFoldButton, useFilterFold } from './CardFilters'
import { caveScopeOf } from '../../nodes/lib/caveParams'
import { getToken, subscribeTokens } from '../../data/cave/credentials'
import { MERGE_RECORD_PARAM, decodeRecord, recordRoots } from '../../packs/seam/mergeRecord'
import type { OrphanSubmit } from '../../packs/seam/orphanSubmit'
import { orphanSubmit, submitStanding } from '../../packs/seam/orphanSubmit'
import type { ChainNow } from '../../packs/seam/orphanFollow'
import {
  FOLLOWED_PARAM,
  affectedBy,
  brokenLabel,
  brokenMessage,
  chainNow,
  chainNowAt,
  decodeFollowed,
  encodeFollowed,
  followReading,
  foundKey,
  unreadAnchors,
} from '../../packs/seam/orphanFollow'
import { readRoots } from '../../packs/seam/followEdit'
import type { RootEdit } from '../../data/cave/rootEdits'
import { onEdit } from '../../data/cave/rootEdits'
import type { CaveScope } from '../../nodes/lib/caveParams'
import type { SubmitPressAt, SubmitRequest } from './mergeSession'
import {
  liveParams,
  pressSubmit,
  submitStateOf,
  useSubmitState,
  verdictsHeld,
} from './mergeSession'
import { SubmitButton } from './SubmitControls'
import { VerdictSharing } from './VerdictSharing'
import { flushVerdicts, readSharing } from '../../data/verdictLog'
import type { EndLists } from '../../packs/seam/orphanVerdicts'
import { clearedRecords, verdictRecords } from '../../packs/seam/orphanVerdicts'
import type { VerdictInput } from '../../packs/seam/verdictRecord'
import { queueRecords } from '../../packs/seam/verdictRecord'
import { useGraphStore } from '../../store/graphStore'
import type { ReviewKey } from '../../data/neuroglancer/frameMessage'
import type { Chain } from '../../packs/seam/chains'
import { bestChainEstimate, chainPath } from '../../packs/seam/chains'
import { candidateLists, estimateLabel } from '../../packs/seam/reviewQueue'
import type { LinkContact } from '../../packs/seam/parentTables'
import type { ChainVerdict, OrphanRow } from '../../packs/seam/orphanReview'
import {
  CHAIN_VERDICTS,
  REJECTED_PORT,
  arrangeRows,
  rowFiltersOf,
  orphanOf,
  decodeChainVerdicts,
  encodeChainVerdicts,
  freshChains,
  nextToJudge,
  orphanRows,
  rejectedText,
  unfoundVerdicts,
  cursorRow,
  shownChain,
  nextLink,
  stepOn,
  withChainVerdict,
} from '../../packs/seam/orphanReview'
import { pathKey } from '../../packs/seam/pieces'
import { formatNumber, plural } from '../../style/format'
import { UnfoundVerdicts } from './UnfoundVerdicts'
import { useEditedSince, useRecheckInView } from './useEditedSince'
import { sequentialColor } from '../../style/colors'
import { useLatest } from '../useLatest'
import { useThemeMode } from '../useThemeMode'
import { useHoveredSegment } from '../viewers/segmentHover'
import { useReviewKeys } from './reviewKeys'
import { VERDICT_LABEL, keyOf } from './VerdictButtons'
import { shortcutKeys } from '../shortcuts'

/** How long a failed read of new chains' anchors waits before it is asked again. */
const RETRY_UNREAD_MS = 60_000

const ALL_JUDGED = 'Every orphan with a chain has a verdict.'
const ALL_LISTED_JUDGED =
  'Every listed orphan with a chain has a verdict. The filters hide others.'
const NO_OTHER_LISTED = 'No other orphan is listed under this Verdict filter.'

/** An id short enough for a row: its last six digits, the whole id in the title. */
const shortId = (id: string) => (id.length > 9 ? `…${id.slice(-6)}` : id)

/** What a row can ask of the card, stable across renders. */
interface RowActions {
  /** Put the cursor on the row's chain `path` (the best where absent), at link `step`. */
  go(index: number, path?: string, step?: number): void
  /** Give the chain `path` a verdict; a button's press, so the cursor stays (`judge` below). */
  judge(path: string, verdict: ChainVerdict): void
  /** Take back every reject on the orphan's chains, listed or passed over. */
  unreject(orphan: string): void
  menu(open: RowMenu): void
}

/** A row's menu: where on the screen, its orphan, and the ids of the chain it shows. */
interface RowMenu {
  readonly at: { readonly x: number; readonly y: number }
  readonly orphan: string
  readonly chain: readonly string[] | undefined
}

/** Where the card remembers whether its filter fields are folded (`useFilterFold`). */
const FILTERS_KEY = 'coda.seam.orphans.filters'

/** How far the search of a row's orphan has got, in words: the piece, and its ends where known. */
function progressText(searching: NonNullable<OrphanRow['searching']>): string {
  const ends =
    searching.endsTotal === undefined
      ? 'finding its ends'
      : `${formatNumber(searching.endsDone)} of ${plural(searching.endsTotal, 'end')}`
  return `piece ${formatNumber(searching.piece)} · ${ends}`
}

export function OrphanBody({ node, ctx, inputValues, compact, setParam }: NodeBodyProps) {
  const def = getNodeDef(node.type)
  const [folded, fold] = useFilterFold(FILTERS_KEY, node.id)
  const [rowMenu, setRowMenu] = useState<RowMenu>()
  const mode = useThemeMode()
  /*
   * Whether the node feeding `Chains` is running: a row's progress is drawn only then. The
   * progress is part of a published partial. A cancelled or failed run drops its partial, but a
   * retired one (a param of the search changed mid-run, the re-run not started) leaves it
   * standing, and its rows would read "searching" with a moving bar until Run was pressed.
   */
  const searchRunning = useGraphStore((s) => {
    // Up the wires from `Chains`: a Filter Table in between is never itself running, while
    // the search above it is. A boolean, so the selector allocates nothing it returns.
    // This card is not asked: its `Rejected` is wired back into the search, by reference, and
    // through it the walk would reach everything above this card's other inputs too.
    const seen = new Set<string>([node.id])
    const ask = [edgeInto(s.graph, node.id, 'chains')?.source]
    for (let id = ask.pop(); id !== undefined; id = ask.pop()) {
      if (seen.has(id)) continue
      seen.add(id)
      if (s.nodeInfo(id).state === 'running') return true
      for (const edge of s.graph.edges) if (edge.target === id) ask.push(edge.source)
    }
    return false
  })
  const chains = inputValues?.['chains']
  const links = inputValues?.['links']
  const candidatesIn = inputValues?.['candidates']
  const candidates = isTableValue(candidatesIn) ? candidatesIn : undefined
  /** Every orphan of `Chains`: what Submit and the counts read, whatever is listed. */
  const allRows = useMemo(
    () => (isTableValue(chains) && isTableValue(links) ? orphanRows(chains, links) : []),
    [chains, links],
  )
  const verdictsText = node.params['verdicts']
  const verdicts = useMemo(() => decodeChainVerdicts(verdictsText), [verdictsText])
  const { minScore, verdictFilter, sortBy } = rowFiltersOf(node.params)
  const cursorOrphan = String(node.params['orphan'])
  /** The rows listed: those the filters pass, in the order asked for (`arrangeRows`). */
  const rows = useMemo(
    // The cursor's own row stays listed whatever the filters say (`arrangeRows`' `pinned`).
    () => arrangeRows(allRows, verdicts, { minScore, verdictFilter, sortBy }, cursorOrphan),
    [allRows, verdicts, minScore, verdictFilter, sortBy, cursorOrphan],
  )
  const setParams = useGraphStore((s) => s.setParams)
  const setNotice = useGraphStore((s) => s.setNotice)
  // Primitives, so the selectors allocate nothing (invariant 7).
  const searchId = useGraphStore((s) => referrerOf(s.graph, node.id, REJECTED_PORT))
  const drives = useGraphStore((s) => feedsFrom(s.graph, node.id, 'current'))
  const wired = useGraphStore((s) => edgeInto(s.graph, node.id, 'chains') !== undefined)
  const hovered = useHoveredSegment()

  /*
   * **Submit, every parent at once** (user, 2026-12-05): the accepted chains turned around into the
   * queue Proofread Merges' Submit plans (`orphanSubmit`), one plan per parent with merges left,
   * one batch for all, and an overlay with a row per chain (`OrphanConfirm`). The session, batch
   * and record are Proofread Merges' own (`mergeSession.ts`).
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
  /** The chains the reader has had in view on this card, this session (`lookedAtOf`). */
  const card = `${docId}|${node.id}`
  const lookedAt = useSyncExternalStore(onLooked, () => lookedAtOf(card))
  const submitting = useSubmitState(docId, node.id)
  const recordText = node.params[MERGE_RECORD_PARAM.id]
  const record = useMemo(() => decodeRecord(recordText), [recordText])
  const followedText = node.params[FOLLOWED_PARAM.id]
  const followed = useMemo(() => decodeFollowed(followedText), [followedText])
  /*
   * **Roots edited since the chains were found** (`rootCurrency`, reads only;
   * `docs/seam-orphan-sets-plan.md`): a published set is made days before it is reviewed, so
   * every root on a listed chain is asked whether it is current, and a chain through one that is
   * not is broken as `edited` — tagged on its row, refused by Submit. Never a root this card's
   * own merges retired (`recordRoots`) or an edit this tab followed (`followed.retired`): those
   * are read through the record and the readings. Asked of each chain as it stands now
   * (`chainNow`), so a root an edit was followed onto is asked about in turn. A parent somebody
   * else edited is followed rather than refused (below).
   */
  const ownRoots = useMemo(() => recordRoots(record, scope), [record, scope])
  const askAbout = useMemo(() => {
    const ids = new Set<string>()
    for (const row of allRows) {
      for (const each of row.chains) {
        for (const id of chainNow(each, followed).path) {
          if (!ownRoots.has(id) && !followed.retired.has(id)) ids.add(id)
        }
      }
    }
    return [...ids]
  }, [allRows, ownRoots, followed])
  const edited = useEditedSince(scope, signedIn, askAbout)
  /**
   * Each chain an edit changed, as it stands now (`chainNowAt`): read once per tables, readings
   * and answers. Rebuilt at every publish, so a row compares its `now` by what it draws (`sameNow`).
   */
  const nowOf = useMemo(() => {
    const out = new Map<Chain<LinkContact>, ChainNow>()
    for (const row of allRows) {
      for (const each of row.chains) {
        const now = chainNowAt(each, followed, edited)
        if (now !== each) out.set(each, now)
      }
    }
    return out
  }, [allRows, followed, edited])
  const submit = useMemo(
    () => orphanSubmit(allRows, verdicts, followed, edited),
    [allRows, verdicts, followed, edited],
  )
  const {
    standings,
    merged: mergedPaths,
    locked,
  } = useMemo(() => submitStanding(submit, record, scope), [submit, record, scope])
  /** The parents with merges left: one Submit merges into all of them (user, 2026-12-05). */
  const waiting = useMemo(
    () => new Set(standings.filter((one) => one.left > 0).map((one) => one.parent)),
    [standings],
  )
  /** The chains that Submit would list: accepted, not held back, not merged, to such a parent. */
  const toSubmit = useMemo(
    () => submittable(submit, waiting).filter((one) => !mergedPaths.has(foundKey(one))),
    [submit, waiting, mergedPaths],
  )
  const press = orphanPress(
    { docId, nodeId: node.id, sourceId, datasetId, signedIn, submitting },
    allRows,
    submit,
    standings.length,
    mergedPaths.size,
    waiting,
    edited,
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
  // A row standing in for a cursor the filters took off the list starts at its first merge.
  const step = stepOn(
    chain,
    row?.orphan === node.params['orphan'] ? Number(node.params['step']) : 1,
  )

  // The chain in view is looked at: a pulsing `›` asks only after chains not yet seen.
  const inView = row && chain ? pathKey(chain) : undefined
  useEffect(() => {
    if (inView !== undefined) markLooked(card, inView)
  }, [card, inView])
  // Its roots asked again as the reader comes to it: an edit made since shows before Submit.
  useRecheckInView(
    scope,
    signedIn,
    chain
      ? chainNow(chain, followed)
          .path.filter((id) => !ownRoots.has(id) && !followed.retired.has(id))
          .join(' ')
      : '',
  )

  /** The cursor on row `index`'s chain `path` (its best where absent), at link `link`. */
  const cursorOf = (index: number, path?: string, link = 1) => {
    const target = rows[index]!
    const first = target.chains[0]
    return { orphan: target.orphan, chain: path ?? (first ? pathKey(first) : ''), step: link }
  }
  /**
   * A second pass over one verdict (`Verdict` = accepted, rejected or unsure): every listed row
   * has a verdict already, so "the next one to judge" would never be found.
   */
  const secondPass = verdictFilter !== 'any' && verdictFilter !== 'none'
  /** Whether the row at `index` passes the filters once the verdicts are `judged`. */
  const staysListed = (index: number, judged: ReadonlyMap<string, ChainVerdict>) =>
    arrangeRows([rows[index]!], judged, { minScore, verdictFilter, sortBy }).length > 0
  /**
   * The cursor on the next orphan after `from`, or nothing and a notice at the end: the next with
   * no verdict — or, on a second pass, the next row that is still listed under `judged`.
   */
  const advance = (from: number, judged: ReadonlyMap<string, ChainVerdict>) => {
    if (secondPass) {
      for (let k = 1; k < rows.length; k++) {
        const to = (from + k) % rows.length
        if (!staysListed(to, judged)) continue
        // On the chain that carries the verdict the pass is over, not the orphan's best.
        const carries = rows[to]!.chains.find(
          (each) => judged.get(pathKey(each)) === verdictFilter,
        )
        return cursorOf(to, carries && pathKey(carries))
      }
      setNotice(NO_OTHER_LISTED)
      return {}
    }
    const to = nextToJudge(rows, judged, from, lookedAt)
    if (to === undefined) {
      setNotice(rows.length === allRows.length ? ALL_JUDGED : ALL_LISTED_JUDGED)
      return {}
    }
    // Back to a row for chains it has not shown since a reject: on the first of them.
    const fresh = freshChains(rows[to]!, judged, lookedAt)[0]
    return cursorOf(to, fresh && pathKey(fresh))
  }
  /**
   * `moveOn` for a key; a button leaves the cursor where it is. A verdict that takes the row out
   * of a `Verdict` pass does not move it either: the cursor's row stays listed until the cursor
   * leaves it (`arrangeRows`' `pinned`).
   */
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
    sendPresses(verdicts, next)
  }

  /** Find Parent Neurons' `Candidates` by end (`candidateLists`), read once per table, at a press. */
  const endLists = useRef<{ table: TableValue; lists: EndLists }>(undefined)
  const listsNow = (): EndLists | undefined => {
    if (!candidates) return undefined
    if (endLists.current?.table !== candidates) {
      endLists.current = { table: candidates, lists: candidateLists(candidates) }
    }
    return endLists.current.lists
  }

  /**
   * **And to SEAM, where the reader opted in** (`verdictLog.ts`), on the press as on Proofread
   * Merges (user, 2026-12-05): a press, never the param, so an undo or a loaded workflow sends
   * nothing of its own.
   *
   * **By pair, not by chain.** The server keeps the latest record per `neuron` (the orphan) and
   * `candidate`, and two chains of one orphan can name the same pair — one accepting a piece another
   * ranks above, a one-link reject on a candidate an accept auto-rejects. So a press works out what
   * each orphan it touches should say now, over all its chains (a reader's word over an inferred
   * `auto-rejected`), and sends only the difference from what was sent (`SENT`): a changed word,
   * or `cleared` where nothing stands any more. Every orphan with something sent is read again, so
   * an accept a later press finds undone, or one whose auto-rejects another accept now takes in,
   * is put right then.
   */
  const sendPresses = (
    before: ReadonlyMap<string, ChainVerdict>,
    after: ReadonlyMap<string, ChainVerdict>,
  ) => {
    if (!scope || !readSharing().on) return
    const sent = SENT.get(card) ?? new Map<string, VerdictInput>()
    const orphanOf = (path: string) => chainPath(path)?.[0]
    const touched = new Set(
      [...new Set([...before.keys(), ...after.keys()])]
        .filter((path) => before.get(path) !== after.get(path))
        .map(orphanOf)
        .filter((id) => id !== undefined),
    )
    for (const record of sent.values()) touched.add(record.neuron)
    if (touched.size === 0) return
    // The chain of a path: as listed, or as last seen — a rejected one not found again leaves the list.
    const chainAt = (path: string) => {
      const listed = allRows
        .find((one) => one.orphan === orphanOf(path))
        ?.chains.find((each) => pathKey(each) === path)
      if (listed) SEEN.set(`${card}|${path}`, listed)
      return listed ?? SEEN.get(`${card}|${path}`)
    }
    // What goes into a parent with the accepts as they now stand: never auto-rejected.
    const goingIn = new Set(
      [...after].flatMap(([path, verdict]) =>
        verdict === 'accept' ? (chainPath(path) ?? []) : [],
      ),
    )
    const lists = listsNow()
    const wanted = new Map<string, VerdictInput>()
    for (const [path, verdict] of after) {
      if (!touched.has(orphanOf(path) ?? '')) continue
      const chain = chainAt(path)
      if (!chain) continue
      for (const record of verdictRecords(chain, verdict, lists, goingIn, __APP_VERSION__)) {
        const pair = pairOf(record)
        const held = wanted.get(pair)
        if (!held || (held.verdict === 'auto-rejected' && record.verdict !== 'auto-rejected')) {
          wanted.set(pair, record)
        }
      }
    }
    const records: VerdictInput[] = []
    for (const [pair, record] of sent) {
      if (touched.has(record.neuron) && !wanted.has(pair)) {
        records.push(...clearedRecords([record]))
      }
    }
    for (const [pair, record] of wanted) {
      if (sent.get(pair)?.verdict !== record.verdict) records.push(record)
    }
    // Kept only where queued: what the log never had is never taken back.
    if (records.length === 0 || !queueRecords(scope, records)) return
    for (const record of records) {
      if (record.verdict === 'cleared') sent.delete(pairOf(record))
      else sent.set(pairOf(record), record)
    }
    SENT.set(card, sent)
    void flushVerdicts()
  }

  /*
   * **The rejects reach the search here, whatever set them** — a press, a key, an undo. Once the
   * search is not running (a reject moves its key, which mid-run would stop it and start the walk
   * again), `sent` takes the rejects (`Rejected` reads it). **The search runs as auto-run says**
   * (user, 2026-12-07): the write is an edit like any other, so with auto-run on the next full
   * pass re-runs it, and with auto-run off it goes stale until Run — several rejects, one run.
   * `sent` is unrecorded, so this write is no undo step of its own.
   */
  const rejects = useMemo(() => rejectedText(verdicts), [verdicts])
  const sent = String(node.params['sent'])
  const searching = useGraphStore(
    (s) => searchId !== undefined && s.nodeInfo(searchId).state === 'running',
  )
  const setNodeParam = useGraphStore((s) => s.setParam)
  useEffect(() => {
    if (rejects === sent || searching) return
    setNodeParam(node.id, 'sent', rejects)
  }, [rejects, sent, searching, node.id, setNodeParam])

  /*
   * **Following an edit announced in this tab** (`orphanFollow.ts`, user 2026-12-06): a split from
   * the `K` gallery, certain, or one a Neuroglancer card read off its frame, suggested. Either way
   * the anchors of the chains holding a retired root are read, and the readings decide — a
   * suggested edit that did not happen moves nothing, and nothing is written. Never a root this
   * card's own merges retired (`recordRoots`), never a chain Submit has merged any of (`locked`).
   *
   * - **One at a time, in order** (`queue`): each works out what to read from the param as the
   *   last one left it, so an Undo pressed while the split's read is out finds what the split did.
   * - **Held while a Submit holds the card** (`held`) — its plan was made on the roots as they
   *   were — or while signed out, and followed once that ends. A read that comes back under a
   *   Submit is held again.
   * - **Chains published since** (a resumed or re-run search, still at the orphan's moment) carry
   *   the retired ids too: their anchors are read with no announcement, and a failed read is
   *   asked again after `RETRY_UNREAD_MS` (`asked`).
   */
  const asked = useRef(new Map<string, number>())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const held = useRef<RootEdit[]>([])
  const enqueue = (task: () => Promise<void>) => {
    queue.current = queue.current.then(task, task)
  }
  /** Whether a follow may write now: no Submit holds the card, and the Dataset is the one read. */
  const mayWrite = (read: CaveScope) => {
    const at = following.current
    return (
      at.submitting === 'none' &&
      at.scope?.deployment === read.deployment &&
      at.scope.datastack === read.datastack
    )
  }
  /**
   * Read `read`, add the readings and `retire` to the param as the store holds it now, and write it
   * where that changes it (`followReading`) — or answer `false`, writing nothing, where the read
   * failed or a Submit took the card meanwhile.
   */
  const followRead = async (
    retire: readonly string[],
    read: readonly string[],
    certain: boolean,
    /** A read nobody asked for (a parent followed in the background): a failure is not said. */
    quiet = false,
  ): Promise<boolean> => {
    if (!scope) return false
    // A certain edit of pieces the tables give no supervoxels for still lands: it breaks them.
    if (read.length === 0 && (retire.length === 0 || !certain)) return true
    const answer =
      read.length > 0
        ? await readRoots(scope.datastack, read, { deployment: scope.deployment, quiet: true })
        : ({ ok: true, roots: new Map() } as const)
    if (!answer.ok) {
      if (!quiet) setNotice(answer.message)
      return false
    }
    if (!mayWrite(scope)) return false
    const text = liveParams(node.id)[FOLLOWED_PARAM.id]
    const chains = following.current.allRows.flatMap((one) => one.chains)
    const { next, changed, broken } = followReading(
      chains,
      decodeFollowed(text),
      retire,
      answer.roots,
      certain,
    )
    if (!next) return true
    const written = encodeFollowed(next)
    if (written !== text) setNodeParam(node.id, FOLLOWED_PARAM.id, written)
    if (changed > 0) {
      setNotice(
        `Followed the edit: ${plural(changed, 'chain')} changed` +
          (broken > 0 ? `, ${formatNumber(broken)} broken by it.` : '.'),
      )
    }
    return true
  }
  /** Follow one announced edit, at its turn in `queue`; held where it cannot be now. */
  const follow = async (edit: RootEdit) => {
    const at = following.current
    if (!at.scope || edit.deployment !== at.scope.deployment) return
    if (edit.datastack !== at.scope.datastack) return
    if (!at.signedIn || at.submitting !== 'none') {
      held.current.push(edit)
      return
    }
    const chains = at.allRows
      .flatMap((one) => one.chains)
      .filter((one) => !at.locked.has(pathKey(one)))
    const { retire, read } = affectedBy(
      chains,
      decodeFollowed(liveParams(node.id)[FOLLOWED_PARAM.id]),
      edit.roots,
      recordRoots(at.record, at.scope),
    )
    const done = await at.followRead(retire, read, edit.certain)
    // Taken by a Submit while the read was out: followed again once it ends.
    if (!done && following.current.submitting !== 'none') held.current.push(edit)
  }
  const following = useLatest({
    allRows,
    scope,
    signedIn,
    submitting,
    locked,
    record,
    followRead,
    follow,
    enqueue,
  })
  useEffect(
    () =>
      onEdit((edit) => {
        const at = following.current
        at.enqueue(() => following.current.follow(edit))
      }),
    [following],
  )
  // The edits held while a Submit had the card, or while signed out: followed now, in order.
  useEffect(() => {
    if (submitting !== 'none' || !signedIn || held.current.length === 0) return
    const edits = held.current
    held.current = []
    for (const edit of edits) following.current.enqueue(() => following.current.follow(edit))
  }, [submitting, signedIn, following])
  // Another Dataset is another chunkedgraph: what was asked of the last one is asked again.
  useEffect(() => {
    asked.current = new Map()
    parentsAsked.current = new Map()
    return () => clearTimeout(parentRetryTimer.current)
  }, [scope])
  /*
   * **A parent somebody else edited is followed, not refused** (user, 2026-12-09;
   * `docs/seam-task-split-plan.md`). Proofreaders splitting one set share parents, and one's merge
   * gives the parent a new root under everybody else's chains. Followed as a suggested edit of
   * the parent's root: its anchors are read, and where the root they are under now still holds
   * the chain's contact the chain runs into it — the parent grew — and Submit merges there; a
   * split that parted the contacts breaks the chain as any followed edit does.
   *
   * Asked of roots that are some chain's parent; once followed, a root is retired for every chain
   * (`chainNow`), one it is a middle piece of included. A root that is no chain's parent stays
   * `edited`. A read that fails, or that a Submit took the card from, is asked again after
   * `RETRY_UNREAD_MS` (`parentsAsked`, by when it was last asked).
   */
  const parentsAsked = useRef(new Map<string, number>())
  const parentRetryTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [parentRetry, setParentRetry] = useState(0)
  useEffect(() => {
    if (!scope || !signedIn || submitting !== 'none') return
    const now = Date.now()
    const gone = new Set<string>()
    for (const row of allRows) {
      for (const each of row.chains) {
        if (locked.has(pathKey(each))) continue
        const { parent } = nowOf.get(each) ?? each
        const last = parentsAsked.current.get(parent) ?? -Infinity
        if (edited(parent) && now - last > RETRY_UNREAD_MS) gone.add(parent)
      }
    }
    if (gone.size === 0) return
    for (const id of gone) parentsAsked.current.set(id, now)
    following.current.enqueue(async () => {
      const at = following.current
      // As `follow`: never under a Submit, and only signed in. Asked again once that ends.
      const ready = at.signedIn && at.submitting === 'none'
      const { retire, read } = affectedBy(
        at.allRows.flatMap((one) => one.chains).filter((one) => !at.locked.has(pathKey(one))),
        decodeFollowed(liveParams(node.id)[FOLLOWED_PARAM.id]),
        [...gone],
        recordRoots(at.record, at.scope),
      )
      if (ready && (await at.followRead(retire, read, false, true))) {
        for (const id of gone) parentsAsked.current.set(id, Infinity)
        return
      }
      if (!ready) {
        // The effect asks again when the Submit ends or the sign-in comes back.
        for (const id of gone) parentsAsked.current.delete(id)
        return
      }
      // A failed read, asked again in a minute: the timer forgets the parents, so the next pass
      // asks whatever the clock says.
      clearTimeout(parentRetryTimer.current)
      parentRetryTimer.current = setTimeout(() => {
        for (const id of gone) parentsAsked.current.delete(id)
        setParentRetry((n) => n + 1)
      }, RETRY_UNREAD_MS)
    })
  }, [
    edited,
    allRows,
    nowOf,
    scope,
    signedIn,
    submitting,
    locked,
    following,
    node.id,
    parentRetry,
  ])
  useEffect(() => {
    // As the listener: not under a Submit, and never a chain Submit has merged any of.
    if (!scope || !signedIn || submitting !== 'none') return
    const now = Date.now()
    const read = unreadAnchors(
      allRows.flatMap((one) => one.chains.filter((each) => !locked.has(pathKey(each)))),
      followed,
    ).filter((sv) => now - (asked.current.get(sv) ?? -Infinity) > RETRY_UNREAD_MS)
    if (read.length === 0) return
    for (const sv of read) asked.current.set(sv, now)
    following.current.enqueue(async () => {
      await following.current.followRead([], read, true)
    })
  }, [allRows, followed, scope, signedIn, submitting, locked, following])

  /** Take back every reject on `orphan`'s chains, as one undo step. */
  const takeBackRejects = (orphan: string) =>
    dropVerdicts(
      [...verdicts]
        .filter(([path, verdict]) => verdict === 'reject' && orphanOf(path) === orphan)
        .map(([path]) => path),
    )
  /**
   * Take `paths`' verdicts back, with `also` in the same edit — one undo step — and say so to
   * SEAM where shared. False where a Submit holds the verdicts, and nothing was written.
   */
  const dropVerdicts = (
    paths: readonly string[],
    also: Readonly<Record<string, string | number>> = {},
  ): boolean => {
    if (heldBySubmit()) return false
    const next = new Map(verdicts)
    for (const path of paths) next.delete(path)
    setParams(node.id, { verdicts: encodeChainVerdicts(next), ...also })
    sendPresses(verdicts, next)
    return true
  }

  /*
   * **Clear verdicts** (user, 2026-12-07): every verdict, rejects included, and the cursor, as one
   * undo step — asked in place first, as Proofread Merges' Start over is. What stays: the merge
   * record (real edits), the accepts of chains Submit has merged any of (`locked`, which the card
   * already refuses to change one at a time), and the edits followed, which say what the
   * segmentation is, not what was judged. The chains looked at this session are forgotten too.
   */
  const [askingClear, setAskingClear] = useState(false)
  const kept = [...verdicts.keys()].filter((path) => locked.has(path)).length
  const clearable = verdicts.size - kept
  const clearVerdicts = () => {
    setAskingClear(false)
    const gone = [...verdicts.keys()].filter((path) => !locked.has(path))
    if (dropVerdicts(gone, { orphan: '', chain: '', step: 1 })) forgetLooked(card)
  }

  /*
   * **Verdicts on chains the search no longer finds** (`unfoundVerdicts`,
   * `docs/seam-live-default-plan.md`): searched at the present after a reload, a chain through a
   * root somebody edited comes back with other ids, and its accept names nothing. Said in the
   * foot, and cleared on their own as one undo step.
   */
  const unfound = useMemo(
    () => unfoundVerdicts(allRows, verdicts, locked),
    [allRows, verdicts, locked],
  )

  // The rows get one stable set of callbacks, which reach this render's state through a ref.
  const actions = useLatest<RowActions>({
    go: (index, path, link) => setParams(node.id, cursorOf(index, path, link)),
    judge: (path, verdict) => judge(at, path, verdict, false),
    menu: setRowMenu,
    unreject: takeBackRejects,
  })
  const stable = useMemo<RowActions>(
    () => ({
      go: (...args) => actions.current.go(...args),
      judge: (...args) => actions.current.judge(...args),
      unreject: (...args) => actions.current.unreject(...args),
      menu: (...args) => actions.current.menu(...args),
    }),
    [actions],
  )

  useReviewKeys(
    node.id,
    (key: ReviewKey) => {
      if (!row) return
      const path = chain && pathKey(chain)
      // E: the camera on the chain's next link, the row staying where it is.
      if (key === 'link') {
        const to = nextLink(chain, step)
        if (to === undefined) setNotice('This chain has no other link to go to.')
        else setParams(node.id, cursorOf(at, path, to))
        return
      }
      if (key !== 'accept' && key !== 'reject' && key !== 'unsure' && key !== 'skip') {
        const keys = [
          ...CHAIN_VERDICTS.map(keyOf),
          shortcutKeys('review-skip'),
          shortcutKeys('review-link'),
        ].join(', ')
        setNotice(
          `Review Orphans takes ${keys}: accept, reject, unsure, move on and next link.`,
        )
        return
      }
      /*
       * A row standing in for a cursor that names no listed orphan (none picked yet, or a filter
       * took it away) is the *first listed*, and while the search runs that changes with every
       * chain published under a sort or a filter. So a verdict key there only picks the row: the
       * next press judges what the reader has then seen, not whatever arrived on top.
       */
      if (key !== 'skip' && searchRunning && row.orphan !== node.params['orphan']) {
        setParams(node.id, cursorOf(at))
        setNotice('Picked the first listed orphan. Press again to judge it.')
        return
      }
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
    const hasOpen = (one: OrphanRow) =>
      one.chains.some((each) => verdicts.get(pathKey(each)) !== 'reject')
    // Of every orphan, whatever the filters list: these say where the work stands. The chains'
    // verdicts only: one on a path `Chains` no longer holds applies to nothing.
    const said = countStrings(
      allRows.flatMap((one) => one.chains.map((each) => verdicts.get(pathKey(each)))),
    )
    return {
      accepted: said.get('accept') ?? 0,
      // Every reject: a rejected chain the search has passed over is listed no more.
      rejected: countStrings(verdicts.values()).get('reject') ?? 0,
      unsure: said.get('unsure') ?? 0,
      // A row with its best chain can be judged already: only one with no chain yet is waited for.
      // A rejected chain kept on the row is no chain to judge.
      waiting: allRows.filter((one) => one.searched === null && !hasOpen(one)).length,
      more: allRows.filter((one) => one.searched === null && hasOpen(one)).length,
      none: allRows.filter((one) => one.searched !== null && !hasOpen(one)).length,
    }
  }, [verdicts, allRows])
  /** Each orphan's rejected chains, by path: one pass, not every verdict asked of every row. */
  const rejectedOf = useMemo(
    () =>
      groupBy(
        [...verdicts].flatMap(([path, verdict]) => (verdict === 'reject' ? path : [])),
        orphanOf,
      ),
    [verdicts],
  )
  const copy = (text: string) =>
    void copyText(text).catch((error: unknown) => setNotice(errorMessage(error)))
  const fields = cardParams(def, node.params)

  if (allRows.length === 0) {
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
      {/* On the card only: on the other surfaces the same params are the panel's. */}
      {compact && !folded && (
        <CardFields fields={fields} node={node} ctx={ctx} setParam={setParam} />
      )}
      {rows.length === 0 && (
        <div className="list-body__foot list-body__foot--empty">
          {`No orphan passes the filters. ${plural(allRows.length, 'orphan')} in all.`}
        </div>
      )}
      <div className="review-list-frame">
        <ol className="review-list nowheel">
          {rows.map((one, index) => {
            const on = index === at
            const shown = on ? chain : one.chains[0]
            const path = shown && pathKey(shown)
            // As it stands after the edits followed: drawn so, judged as found.
            const now = shown && (nowOf.get(shown) ?? shown)
            const accepted = one.chains.find((each) => verdicts.get(pathKey(each)) === 'accept')
            const fresh = freshChains(one, verdicts, lookedAt).map(pathKey).join('\n')
            // Rejected, and no longer among the chains listed: the search did not find it again.
            const passedOver = (rejectedOf.get(one.orphan) ?? [])
              .filter((each) => !one.chains.some((chain) => pathKey(chain) === each))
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
                fresh={fresh}
                allRejected={one.chains.every(
                  (each) => verdicts.get(pathKey(each)) === 'reject',
                )}
                merged={
                  path === undefined || !locked.has(path)
                    ? undefined
                    : mergedPaths.has(path)
                      ? 'all'
                      : 'part'
                }
                sharedParent={now ? (submit.perParent.get(now.parent) ?? 0) : 0}
                now={now !== shown ? now : undefined}
                hovered={hovered !== undefined && now?.path.includes(hovered) === true}
                live={searchRunning}
                mode={mode}
                actions={stable}
              />
            )
          })}
        </ol>
      </div>
      {rowMenu && (
        // In a portal: on a canvas card the list sits inside React Flow's transformed viewport,
        // where `position: fixed` would be relative to the card.
        <ContextMenu at={rowMenu.at} onClose={() => setRowMenu(undefined)} portal>
          <div className="context-menu__caption">{rowMenu.orphan}</div>
          <button
            type="button"
            className="context-menu__item"
            title="Put this orphan's id on the clipboard"
            onClick={() => {
              copy(rowMenu.orphan)
              setRowMenu(undefined)
            }}
          >
            Copy orphan ID
          </button>
          {rowMenu.chain && (
            <button
              type="button"
              className="context-menu__item"
              title="Put every id of the chain shown on the clipboard: the orphan, the pieces between and the parent, separated by commas"
              onClick={() => {
                copy(rowMenu.chain!.join(', '))
                setRowMenu(undefined)
              }}
            >
              Copy all {rowMenu.chain.length} IDs of the chain
            </button>
          )}
        </ContextMenu>
      )}
      <div className="list-body__foot">
        <VerdictSharing datastack={scope?.datastack} />
        {compact && <FilterFoldButton folded={folded} fold={fold} />}
        <span>
          {[
            rows.length === allRows.length
              ? plural(allRows.length, 'orphan')
              : `${formatNumber(rows.length)} of ${plural(allRows.length, 'orphan')}`,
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
          help="Merge the accepted chains into their parents. Everything is checked and listed, one row per chain, before anything is sent."
          idle={toSubmit.length > 0 ? `Submit ${plural(toSubmit.length, 'chain')}` : 'Submit'}
        />
        {!drives && (
          <span className="review-body__ask">
            Wire Current into a Neuroglancer card to see the chain you are on.
          </span>
        )}
        {askingClear ? (
          <>
            <span className="review-body__ask">{clearQuestion(clearable, kept)}</span>
            <button
              type="button"
              className="btn review-body__clear"
              data-tone="danger"
              onClick={clearVerdicts}
            >
              Clear
            </button>
            <button
              type="button"
              className="btn review-body__cancel"
              onClick={() => setAskingClear(false)}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn review-body__start-over"
            disabled={clearable === 0}
            title={
              clearable > 0
                ? 'Clear every verdict, rejects included, and start the review over. Chains Submit has merged keep their accept, and the merge record stays. Ctrl+Z brings the verdicts back.'
                : 'Nothing to clear: no verdict is stored that Submit has not merged.'
            }
            onClick={() => setAskingClear(true)}
          >
            Clear verdicts
          </button>
        )}
        <UnfoundVerdicts
          count={unfound.length}
          on="chains"
          title="Clear the accepts and unsures on chains this search did not find again, usually because a root on them was edited since. With Help improve on, each one already sent is taken back. Ctrl+Z brings them back."
          onClear={() => dropVerdicts(unfound)}
        />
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
  /** The orphan's rejected chains the search did not find again, one path a line; '' for none. */
  readonly passedOver: string
  /** The chains still to look at after a reject (`freshChains`), one path a line; '' for none. */
  readonly fresh: string
  /** Every chain the row lists is rejected. */
  readonly allRejected: boolean
  /** How much of the shown chain Submit has merged into its parent, where any. */
  readonly merged: 'all' | 'part' | undefined
  /** The shown chain as it stands after the edits followed (`nowOf`), where an edit changed it. */
  readonly now: ChainNow | undefined
  readonly hovered: boolean
  /** Whether the search is running: only then is a row's progress live (`searchRunning`). */
  readonly live: boolean
  /** The theme, which the merge buttons' weakness ramp runs light-to-dark by. */
  readonly mode: 'light' | 'dark'
  readonly actions: RowActions
}

/**
 * Whether two readings of one orphan's row draw the same: the card's rows are rebuilt from the
 * tables at every publish, a second apart while the search says its progress, and all but the
 * two or three being searched are unchanged. **Every field `OrphanRowView` draws is compared
 * here or in `sameChain`**: one left out is a row that silently stays as it was.
 */
function sameRow(a: OrphanRow, b: OrphanRow): boolean {
  return (
    a.orphan === b.orphan &&
    a.searched === b.searched &&
    a.reason === b.reason &&
    a.searching?.piece === b.searching?.piece &&
    a.searching?.endsDone === b.searching?.endsDone &&
    a.searching?.endsTotal === b.searching?.endsTotal &&
    a.chains.length === b.chains.length &&
    a.chains.every((chain, at) => sameChain(chain, b.chains[at]))
  )
}

/** Whether two readings of a chain are one chain as a row draws it: its path, score and parent. */
function sameChain(
  a: Chain<LinkContact> | undefined,
  b: Chain<LinkContact> | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b
  const into = (chain: Chain<LinkContact>) => chain.links.at(-1)?.refs[0]
  return (
    a.score === b.score &&
    a.weakest === b.weakest &&
    pathKey(a) === pathKey(b) &&
    into(a)?.l2Chunks === into(b)?.l2Chunks &&
    into(a)?.nucleus === into(b)?.nucleus &&
    a.links.every(
      (link, at) =>
        link.conf === b.links[at]?.conf &&
        // Whether the link has a place to go to: its button is disabled without one.
        !link.refs[0]?.contactNm === !b.links[at]?.refs[0]?.contactNm,
    )
  )
}

/** Whether two followed readings of a chain draw the same: their ids, and why it is broken. */
function sameNow(a: ChainNow | undefined, b: ChainNow | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return (
    pathKey(a) === pathKey(b) &&
    a.broken?.piece === b.broken?.piece &&
    a.broken?.reason === b.broken?.reason
  )
}

/**
 * Whether a row draws the same for two sets of props: the row and its chain by what they hold
 * (`sameRow`), since both are rebuilt from the tables at every publish; the rest by identity.
 */
function sameRowProps(a: OrphanRowProps, b: OrphanRowProps): boolean {
  for (const key of Object.keys(a) as (keyof OrphanRowProps)[]) {
    if (key === 'row' || key === 'shown' || key === 'now') continue
    if (a[key] !== b[key]) return false
  }
  return sameRow(a.row, b.row) && sameChain(a.shown, b.shown) && sameNow(a.now, b.now)
}

/** One orphan's row. Memoised by what it draws (`sameRowProps`); `actions` is stable. */
const OrphanRowView = memo(function OrphanRowView(props: OrphanRowProps) {
  const { index, row, shown, on, step, said, actions } = props
  const path = shown && pathKey(shown)
  const which = shown ? row.chains.indexOf(shown) : -1
  // The parent's size as the search read it: none for a parent an edit followed, which it is not.
  const into =
    props.now && props.now.parent !== shown?.parent ? undefined : shown?.links.at(-1)?.refs[0]
  // Fitted on best chains alone, so an orphan's other chains carry none: nor a rejected chain
  // listed first, nor the first listed where a better one was rejected and not found again.
  const estimate =
    shown && which === 0 && said !== 'reject' && !props.passedOver
      ? bestChainEstimate(shown.score)
      : undefined
  // Where the search stands on this orphan: on it now, still to come, or over.
  const searching = props.live ? row.searching : undefined
  const waiting = !searching && row.searched === null
  const search = searching && `searching ${progressText(searching)}`
  const fresh = props.fresh ? props.fresh.split('\n') : []
  /**
   * Where `›` goes: while it pulses, the next chain still to look at (after the one shown on the
   * cursor's row, else the first); otherwise the next chain.
   */
  const after = on ? row.chains.slice(which + 1).map(pathKey) : []
  const nextPath = after.find((one) => fresh.includes(one)) ?? fresh[0] ?? after[0]
  const nowIds = (props.now ?? shown)?.path
  /*
   * Every chain listed is rejected and the search is over: say so, as a row with none does. A
   * search says so in `reason`; a published set (Load Parent Neurons) searches no further, so
   * there it is every listed chain rejected.
   */
  const onlyRejected =
    row.searched === true &&
    said === 'reject' &&
    (row.reason !== undefined || props.allRejected)
  return (
    <li
      className="review-row"
      data-row
      data-current={on ? 'yes' : 'no'}
      data-verdict={said ?? 'none'}
      data-hovered={props.hovered ? 'yes' : undefined}
      // The row with its merge buttons under it: it grows to hold them (`editor.css`).
      data-links={on && shown ? 'yes' : undefined}
      onContextMenu={(event) => {
        // Stopped, or the card's own menu opens over this one: React Flow's `onNodeContextMenu`
        // listens on the node wrapper the list sits inside.
        event.preventDefault()
        event.stopPropagation()
        actions.menu({
          at: { x: event.clientX, y: event.clientY },
          orphan: row.orphan,
          chain: nowIds,
        })
      }}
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
        {estimate !== undefined && (
          <span
            className="review-row__estimate"
            title="A rounded estimate of how often a best chain with this score was right, on 61 proofread Aedes orphans. A label only: the list sorts and filters on the score."
          >
            {estimateLabel(estimate)}
          </span>
        )}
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
            onClick={(event) => {
              // Not a pick of the row as well: the click would bubble to the id's own handler,
              // and put the cursor back on a row this may just have taken off the list.
              event.stopPropagation()
              actions.unreject(row.orphan)
            }}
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
        {props.now?.broken ? (
          <span className="review-row__outdated" title={brokenMessage(props.now.broken)}>
            {brokenLabel(props.now.broken)}
          </span>
        ) : (
          props.now && (
            <span
              className="review-row__followed"
              title={`Followed an edit. Now: ${props.now.path.join(' → ')}\nAs found: ${shown?.path.join(' → ') ?? ''}`}
            >
              followed an edit
            </span>
          )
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
        {searching && (
          <progress
            className="review-row__progress"
            aria-label="Ends searched of this piece"
            // No value while the piece's ends are being found: the bar then runs back and forth.
            value={searching.endsTotal === undefined ? undefined : searching.endsDone}
            max={searching.endsTotal}
          />
        )}
        {shown
          ? [
              `into ${shortId((props.now ?? shown).parent)}`,
              into?.l2Chunks != null
                ? `${formatNumber(into.l2Chunks)} chunks${into.nucleus ? ', nucleus' : ''}`
                : undefined,
              plural(shown.links.length, 'merge'),
              `weakest ${shown.weakest.toFixed(2)}`,
              props.sharedParent > 1 ? `${props.sharedParent} accepted into it` : undefined,
              row.chains.length > 1 ? `chain ${which + 1} of ${row.chains.length}` : undefined,
              // The best chain is final; the search for its alternatives is under way or to come.
              // The chain shown was rejected, and the search is finding the next best.
              said === 'reject' && (waiting || searching)
                ? `rejected — looking for the next best${search ? ` (${search})` : ''}`
                : waiting
                  ? 'other chains still to come'
                  : onlyRejected
                    ? `no other chain${row.reason ? ` (${row.reason})` : ''}`
                    : search && `other chains: ${search}`,
            ]
              .filter(Boolean)
              .join(' · ')
          : waiting
            ? 'queued'
            : (search ?? row.reason ?? 'no chain')}
      </span>
      {shown && path && (
        <div className="review-row__acts">
          <button
            type="button"
            className="review-row__page"
            disabled={!on || which <= 0}
            onClick={() => actions.go(index, pathKey(row.chains[which - 1]!))}
            aria-label="Previous chain"
            title="The orphan's better chain"
          >
            ‹
          </button>
          <button
            type="button"
            className="review-row__page"
            disabled={nextPath === undefined}
            data-fresh={fresh.length > 0 ? 'yes' : undefined}
            onClick={() => nextPath && actions.go(index, nextPath)}
            aria-label="Next chain"
            title={
              fresh.length > 0
                ? 'Chains you have not looked at since the reject. Accept one, or look at each, to stop this pulsing.'
                : "The orphan's next chain"
            }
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
              /*
               * Outlined by how weak the link is (user, 2026-12-05): the red ramp over
               * `1 − conf`, so the chain's weak link stands out most and a sure one fades into
               * the row. The validated ramp, not a colour picked by eye (`style/colors.ts`), run
               * by the theme: it goes the other way on a light card.
               */
              style={{ borderColor: sequentialColor(1 - link.conf, props.mode, 'red') }}
              title={`Merge ${k + 1}: ${link.from} → ${link.to}, conf ${link.conf.toFixed(3)}. The stronger the outline, the weaker the link. ${shortcutKeys('review-link')} steps through them.`}
            >
              {k + 1}
            </button>
          ))}
        </span>
      )}
    </li>
  )
}, sameRowProps)

/** A record's pair as the server keys it: the latest record per `neuron` and `candidate` stands. */
const pairOf = (record: VerdictInput) => `${record.neuron}|${record.candidate}`

/**
 * Per card (`docId|nodeId`), the last word sent to SEAM's log for each pair (`pairOf`) this
 * session: what a press sends the difference from. Not kept across a reload, after which a
 * take-back of what was sent before sends nothing.
 */
const SENT = new Map<string, Map<string, VerdictInput>>()

/**
 * Per card and chain (`docId|nodeId|path`), the chain as last listed: a rejected one the search
 * does not find again leaves the list.
 */
const SEEN = new Map<string, Chain<LinkContact>>()

/**
 * Per card (`docId|nodeId`), the chains the reader has had in view, by path, this session only
 * (user, 2026-12-05). Each mark replaces the set: it is the snapshot read (invariant 7).
 */
const LOOKED = new Map<string, ReadonlySet<string>>()
const lookedWatchers = new Set<() => void>()
const NONE_LOOKED: ReadonlySet<string> = new Set()
const lookedAtOf = (card: string): ReadonlySet<string> => LOOKED.get(card) ?? NONE_LOOKED
function onLooked(watcher: () => void): () => void {
  lookedWatchers.add(watcher)
  return () => lookedWatchers.delete(watcher)
}
function markLooked(card: string, path: string): void {
  const held = lookedAtOf(card)
  if (held.has(path)) return
  LOOKED.set(card, new Set([...held, path]))
  lookedWatchers.forEach((watcher) => watcher())
}

/** What Clear verdicts asks: how many go, how many merged chains keep theirs. */
function clearQuestion(clearable: number, kept: number): string {
  const keeps =
    kept === 0
      ? ''
      : kept === 1
        ? ' 1 merged chain keeps its accept.'
        : ` ${formatNumber(kept)} merged chains keep theirs.`
  return `Clear ${plural(clearable, 'verdict')}?${keeps} The merge record stays.`
}

/** Forget the chains looked at on one card, as a reload does. */
function forgetLooked(card: string): void {
  if (!LOOKED.delete(card)) return
  lookedWatchers.forEach((watcher) => watcher())
}

/** Test-only: forget what was sent and looked at, as a reload does. */
export function resetSentRecords(): void {
  SENT.clear()
  SEEN.clear()
  LOOKED.clear()
}

/**
 * The accepted chains Submit may merge: those not held back for joining two parents, to a parent
 * in `parents` — those with merges left. What the overlay lists (`SubmitRequest.stateOf`); the
 * button counts these less the ones its record shows merged.
 */
function submittable(submit: OrphanSubmit, parents: ReadonlySet<string>): ChainNow[] {
  return submit.accepted.filter(
    (one) => parents.has(one.parent) && !submit.conflicting.has(foundKey(one)),
  )
}

/**
 * What pressing Submit would do: open a session for every parent with merges left, or
 * nothing, for the reason given — through the gate both review cards share (`pressSubmit`), with
 * this card's own word in the middle.
 */
function orphanPress(
  at: SubmitPressAt,
  rows: readonly OrphanRow[],
  submit: OrphanSubmit,
  parents: number,
  merged: number,
  waiting: ReadonlySet<string>,
  edited: (id: string) => boolean,
): { blocked: string } | { request: SubmitRequest } {
  if (waiting.size === 0) {
    const joinsTwo = 'joins two parents. Reject one of each pair to submit'
    const broken = submit.accepted.filter((one) => one.broken).length
    const why =
      parents > 0
        ? submit.conflicting.size > 0
          ? `Every other accepted chain ${joinsTwo} it.`
          : merged + submit.conflicting.size === submit.accepted.length
            ? 'Every accepted chain is merged.'
            : 'Nothing left to submit: the accepted pieces not in their parent were split off, or merged into another neuron.'
        : submit.accepted.length === 0
          ? 'Accept a chain to submit it.'
          : submit.accepted.every((one) => one.broken)
            ? 'Every accepted chain was broken by an edit, or edited since it was found. Reject it to look for another.'
            : submit.conflicting.size === submit.accepted.length
              ? `Every accepted chain ${joinsTwo}.`
              : submit.conflicting.size + broken === submit.accepted.length
                ? 'Every accepted chain joins two parents, was broken by an edit or was edited since. Reject those to submit.'
                : 'No accepted chain has a contact to merge at. Search the orphans again, or load a newer set.'
    return pressSubmit(at, why)
  }
  return pressSubmit(at, {
    queue: submit.queue,
    reviewedRoots: [...waiting],
    overlay: 'chains',
    // The verdicts read live at every plan, the queue and the chains built from them in one
    // reading; the rows are those on the card, and the parents those at the press.
    stateOf: (params) => {
      const now = orphanSubmit(
        rows,
        decodeChainVerdicts(params['verdicts']),
        decodeFollowed(params[FOLLOWED_PARAM.id]),
        edited,
      )
      const chains = submittable(now, waiting)
      return { queue: now.queue, verdicts: now.verdicts, chains }
    },
  })
}
