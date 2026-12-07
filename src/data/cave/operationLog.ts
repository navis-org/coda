/**
 * A chunkedgraph's operations log: who made each proofreading edit, and when.
 *
 * Two routes, both needing only `view`, measured on FlyWire public 2026-12-07:
 *
 * - **One neuron's history**: `GET …/root/{root}/tabular_change_log?filtered=true`; the
 *   chunkedgraph adds `user_name` and `user_affiliation` itself. The edits are those that shaped
 *   the root as it is (`filtered`) — which is what "this neuron's edits" means.
 * - **Every edit in a window**: `GET …/operation_details?operation_ids=[…]`, caveclient's
 *   `get_operation_details`. Operation ids are handed out in sequence and an id with no operation
 *   is left out of the answer rather than refused, so the log is read by asking for runs of ids.
 *   `tabular_change_log_recent` would answer a window in one request, but needs `admin_view`,
 *   which an ordinary proofreader's token was refused on FlyWire production and public, FANC,
 *   MICrONS public and the Aedes brain.
 *
 * **One request per neuron, because the batch route cannot be sent from a browser.** caveclient's
 * `get_tabular_change_log` calls `tabular_change_log_many`, which is a GET carrying a JSON body,
 * and `fetch` refuses a body on a GET. One neuron alone answered in 1.5–3 s; twelve at four in
 * flight took 127 s, single requests anywhere from 2 to 65 s — so `NEURON_LOG_SECONDS` prices the
 * wall time per neuron at that concurrency.
 *
 * **`operation_details` is bounded by the request's size, not by a count of ids.** The server
 * answers 502 once the URL and headers together pass about 4 KB, the URL counting more than once
 * (a 1,604-character URL passed and a 1,754 one failed; with 2 KB of extra headers a 903 one
 * failed). So a batch is as many ids as fit `URL_CHARS`, leaving room for a browser's own
 * headers: 110 seven-digit ids. One batch answers in about 0.5 s and 380 KB (every record carries
 * its edges and click points), and four in flight read 24 batches in 3.1 s. FlyWire's log is
 * 3.2 M ids, so all of it is about an hour and 10 GB; a month is about a minute.
 *
 * **Timestamps rise with the id** — no pair out of order among 154 ids spread over the whole of
 * FlyWire's log, nor among 1,042 consecutive ones — so a window is found by sampling ids, not by
 * reading from the start (`seek`). About 5% of ids have no operation, and an id sampled into such
 * a gap only says nothing.
 *
 * `operation_details` names nobody: `user` is an id, looked up on the login service
 * (`editorsById`, `permissions.ts`), which answers name, lab and **email** — the email is never kept.
 *
 * The per-neuron route answers a pandas `DataFrame.to_json()`: `{column: {rowIndex: value}}`. A
 * root id inside a record is wider than a double holds, and `parseCaveJson` quotes it before the
 * parser sees it (invariant 8).
 */

import type { NeuronId } from '../../core/ids'
import { errorMessage } from '../../core/errors'
import { LruMap } from '../../core/lruMap'
import { mapWithConcurrency } from '../concurrency'
import { memoPromise, untilAborted } from '../memoPromise'
import type { CaveRequestOptions } from './client'
import { caveGet, sharedRequestOptions } from './client'
import type { GrapheneSource } from './graphene'
import { tableUrl } from './graphene'
import { sliced } from '../../core/slice'
import { parseTime } from '../../core/time'
import type { Editor } from './permissions'
import { editorsById, resetEditors } from './permissions'

/** One proofreading edit, as either route reports it. */
export interface Edit {
  readonly operationId: number
  /** When the edit was made, in epoch ms (UTC). */
  readonly timestamp: number
  /** Text, as the chunkedgraph sends it; `null` where it names nobody, like the name beside it. */
  readonly userId: string | null
  /**
   * The per-neuron route answers these itself; the whole log's are looked up after the read
   * (`nameEditors`), which writes them in place rather than copying millions of rows.
   */
  userName: string | null
  affiliation: string | null
  readonly isMerge: boolean
  /** The root whose history this edit was read from; `null` on the whole-log route. */
  readonly neuron: NeuronId | null
  /**
   * The roots the edit retired and made, comma-separated — joined once here, since the table is
   * the only reader. The whole log records only the roots made.
   */
  readonly before: string | null
  readonly after: string | null
}

/** Which edits to keep, in epoch ms: `from` inclusive, `to` exclusive, either open. */
export interface EditWindow {
  readonly from?: number | undefined
  readonly to?: number | undefined
}

const within = (timestamp: number, window: EditWindow): boolean =>
  (window.from === undefined || timestamp >= window.from) &&
  (window.to === undefined || timestamp < window.to)

/** How many neurons' histories are read at once — the four streams measured above. */
const NEURON_LOG_STREAMS = 4

/**
 * Wall-clock seconds per neuron at `NEURON_LOG_STREAMS` in flight: 127 s for twelve on FlyWire
 * public (2026-12-07). What a run's wait warning is priced from.
 */
export const NEURON_LOG_SECONDS = 10.6

/** A pandas frame in its default JSON orientation: `{column: {rowIndex: value}}`. */
type Frame = Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>

/**
 * The rows of one neuron's change-log frame, unordered — the table sorts once, by time. The row
 * index is read off `operation_id`, which every row carries.
 */
function editsOfFrame(frame: Frame, neuron: NeuronId): Edit[] {
  const ids = frame.operation_id ?? {}
  const cell = (column: string, row: string): unknown => frame[column]?.[row]
  const edits: Edit[] = []
  for (const row of Object.keys(ids)) {
    const operationId = Number(ids[row])
    const timestamp = epochMs(cell('timestamp', row))
    if (!Number.isFinite(operationId)) continue
    if (timestamp === undefined) throw unreadableTime(operationId, cell('timestamp', row))
    edits.push({
      operationId,
      timestamp,
      userId: textOrNull(cell('user_id', row)),
      userName: textOrNull(cell('user_name', row)),
      affiliation: textOrNull(cell('user_affiliation', row)),
      isMerge: cell('is_merge', row) === true,
      neuron,
      before: idList(cell('before_root_ids', row)),
      after: idList(cell('after_root_ids', row)),
    })
  }
  return edits
}

/**
 * Epoch ms. A number is already ms (the per-neuron frame); a string is `operation_details`'
 * Python spelling, `2019-07-02 20:50:38.934000+00:00`, which `parseTime` reads.
 */
function epochMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return typeof value === 'string' ? parseTime(value) : undefined
}

/**
 * A record whose time this cannot read. Thrown, not skipped: a deployment that spells its times
 * another way would otherwise read as an empty log — the index finding nothing — with no word why.
 */
function unreadableTime(operationId: number, value: unknown): Error {
  return new Error(
    `Operation ${operationId}'s time, ${JSON.stringify(value)}, is not one Coda can read, so the ` +
      'operations log cannot be placed in time.',
  )
}

function textOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = String(value)
  return text === '' || text === 'unknown' ? null : text
}

function idList(value: unknown): string | null {
  return Array.isArray(value) ? value.map(String).join(', ') : null
}

/**
 * A root's history, kept for the session. **A root id's past cannot change** — any edit to the
 * neuron retires the id and mints a new one — so an answer is never stale, and growing a neuron
 * set by one costs one request rather than the whole set again. 2,000 neurons is over five hours
 * of reading at `NEURON_LOG_SECONDS`, and a heavily edited neuron holds thousands of edits, so the
 * bound is on memory rather than on any set somebody would wait for.
 */
const neuronLogs = new LruMap<string, Promise<Edit[]>>(2_000)
/*
 * **Not dropped by Clear Cache or a "Don't cache" lifetime**, by decision: what those exist to
 * replace is data that may have moved, and a history cannot. What a re-run does need to do is ask
 * again for the neurons that *failed*, and it does — a failure is never memoised (`keep:
 * 'resolved'`). Dropping the lot would re-read hundreds of neurons, at ten seconds each, to
 * recover three.
 */

const logKey = (graphene: GrapheneSource, root: NeuronId) =>
  `${graphene.server}|${graphene.table}|${root}`

/** How many of `roots` have no history held for the session yet — what a read will cost. */
export function unreadRoots(graphene: GrapheneSource, roots: readonly NeuronId[]): number {
  return roots.filter((root) => neuronLogs.get(logKey(graphene, root)) === undefined).length
}

/** One neuron's filtered edit history. */
function neuronEdits(
  graphene: GrapheneSource,
  root: NeuronId,
  options: CaveRequestOptions,
): Promise<Edit[]> {
  const url = tableUrl(
    graphene,
    `root/${encodeURIComponent(root)}/tabular_change_log?filtered=true`,
  )
  // Shared options: a memoised request carries nobody's Cancel (`sharedRequestOptions`).
  return memoPromise(
    neuronLogs,
    logKey(graphene, root),
    async () => editsOfFrame(await caveGet<Frame>(url, sharedRequestOptions(options)), root),
    { keep: 'resolved' },
  )
}

/**
 * Many neurons' histories inside `window`, `NEURON_LOG_STREAMS` at a time. A neuron that fails is
 * listed in `failed` rather than failing the rest (`mapWithConcurrency`); every one failing throws
 * the first error.
 */
export async function neuronsEdits(
  graphene: GrapheneSource,
  roots: readonly NeuronId[],
  window: EditWindow,
  options: CaveRequestOptions,
  onNeuron?: (done: number) => void,
): Promise<{
  edits: Edit[]
  failed: NeuronId[]
  firstFailure?: { root: NeuronId; message: string }
}> {
  let done = 0
  let firstFailure: { root: NeuronId; message: string } | undefined
  const answers = await mapWithConcurrency(roots, NEURON_LOG_STREAMS, (root) =>
    untilAborted(neuronEdits(graphene, root, options), options.signal)
      .catch((error: unknown) => {
        firstFailure ??= { root, message: errorMessage(error) }
        throw error
      })
      .finally(() => onNeuron?.(++done)),
  )
  const edits: Edit[] = []
  const failed: NeuronId[] = []
  answers.forEach((answer, i) => {
    if (!answer) failed.push(roots[i]!)
    else for (const edit of answer) if (within(edit.timestamp, window)) edits.push(edit)
  })
  return { edits, failed, ...(firstFailure ? { firstFailure } : {}) }
}

/** How many characters of URL one `operation_details` batch may take — see the header. */
const URL_CHARS = 1_000

/** Batches in flight on the whole log: four, as measured above, on a shared production server. */
const OPS_STREAMS = 4

/** Wall-clock seconds per batch at `OPS_STREAMS` in flight: 24 batches in 3.1 s (2026-12-07). */
export const OPS_BATCH_SECONDS = 0.13

/**
 * The index's spacing in ids: FlyWire's 3.2 M ids are 640 samples, twelve requests (three rounds
 * of four, the last finding nothing; measured). Coarse on purpose — `seek` narrows a bracket by a
 * batch's width a round, so 5,000 is one more round.
 */
const INDEX_STRIDE = 5_000

function opsUrl(graphene: GrapheneSource, ids: readonly number[]): string {
  return tableUrl(graphene, `operation_details?operation_ids=%5B${ids.join(',')}%5D`)
}

/** How many ids no wider than `widest` fit one request's `URL_CHARS`, one comma each. */
function batchSize(graphene: GrapheneSource, widest: number): number {
  const room = URL_CHARS - opsUrl(graphene, []).length
  return Math.max(1, Math.floor(room / (String(widest).length + 1)))
}

const range = (first: number, count: number) =>
  Array.from({ length: count }, (_, i) => first + i)

/** One `operation_details` record, as far as the table reads it. */
interface OperationRecord {
  readonly timestamp?: unknown
  readonly user?: unknown
  readonly roots?: unknown
  /** Present on a merge; a split has `removed_edges` instead. */
  readonly added_edges?: unknown
}

/**
 * The edits among `ids` — an id with no operation is simply not in the answer. Each record is cut
 * down to an `Edit` as it lands, so a batch's edges and click points (most of its 380 KB) are free
 * to go at once rather than held until the read ends.
 */
async function readOperations(
  graphene: GrapheneSource,
  ids: readonly number[],
  options: CaveRequestOptions,
): Promise<Edit[]> {
  if (ids.length === 0) return []
  const answer = await caveGet<Record<string, OperationRecord | null>>(
    opsUrl(graphene, ids),
    options,
  )
  const edits: Edit[] = []
  for (const [key, record] of Object.entries(answer)) {
    const operationId = Number(key)
    const timestamp = record ? epochMs(record.timestamp) : undefined
    if (!record || !Number.isFinite(operationId)) continue
    if (timestamp === undefined) throw unreadableTime(operationId, record.timestamp)
    edits.push({
      operationId,
      timestamp,
      userId: textOrNull(record.user),
      userName: null,
      affiliation: null,
      isMerge: record.added_edges !== undefined,
      neuron: null,
      before: null,
      after: idList(record.roots),
    })
  }
  return edits
}

/** A run of ids, made into a list only when it is asked for. */
interface Run {
  readonly from: number
  readonly count: number
}

/** What a read has kept so far, and what it could not read. */
interface Reading {
  readonly kept: Edit[]
  readonly window: EditWindow
  /** The session index, which learns each batch's last operation — so it follows the log's end. */
  readonly times: Map<number, number>
  unread: number
  firstError?: string
}

/**
 * Read `runs`, `OPS_STREAMS` in flight, keeping each batch's edits inside the window as it lands. A
 * failed batch is counted and the rest kept; every batch failing throws (`mapWithConcurrency`).
 * Answers how many operations were found at all, and how many of them were at or after `to` —
 * what a read past the end of the index stops on.
 */
async function readRuns(
  graphene: GrapheneSource,
  runs: readonly Run[],
  reading: Reading,
  options: CaveRequestOptions,
  onBatch?: () => void,
): Promise<{ found: number; pastTo: number }> {
  const { kept, window } = reading
  let found = 0
  let pastTo = 0
  await mapWithConcurrency(runs, OPS_STREAMS, (run) =>
    readOperations(graphene, range(run.from, run.count), options)
      .then((edits) => {
        found += edits.length
        const newest = edits.at(-1)
        if (newest) reading.times.set(newest.operationId, newest.timestamp)
        for (const edit of edits) {
          if (window.to !== undefined && edit.timestamp >= window.to) pastTo++
          else if (within(edit.timestamp, window)) kept.push(edit)
        }
      })
      .catch((error: unknown) => {
        reading.unread += run.count
        reading.firstError ??= errorMessage(error)
        throw error
      })
      .finally(onBatch),
  )
  return { found, pastTo }
}

/**
 * What is known of a log's ids and times, kept for the session: an operation's time never
 * changes, and every `seek` adds what it sampled. Not the log's end — that moves with every edit,
 * and the read finds it each time (`editsBetween`).
 */
const indexes = new LruMap<string, Promise<Map<number, number>>>(16)

/**
 * Every `INDEX_STRIDE`th id, `OPS_STREAMS` requests a round, until a round finds no operation —
 * the log having ended somewhere in the round before. A sample request that fails only leaves its
 * ids out, which widens a bracket; every one in a round failing throws.
 */
async function buildIndex(
  graphene: GrapheneSource,
  options: CaveRequestOptions,
): Promise<Map<number, number>> {
  const times = new Map<number, number>()
  // Samples numbered on from 1 (`k * INDEX_STRIDE`); each request sized for the widest id it could
  // hold — `SAMPLES_MAX` more than where it starts, above any request's count of these ids.
  const SAMPLES_MAX = 200
  let next = 1
  for (;;) {
    const requests = range(0, OPS_STREAMS).map(() => {
      const count = batchSize(graphene, (next + SAMPLES_MAX) * INDEX_STRIDE)
      const ids = range(next, count).map((k) => k * INDEX_STRIDE)
      next += count
      return ids
    })
    const answers = await mapWithConcurrency(requests, OPS_STREAMS, (ids) =>
      readOperations(graphene, ids, options),
    )
    let found = 0
    for (const edit of answers.flatMap((answer) => answer ?? [])) {
      times.set(edit.operationId, edit.timestamp)
      found++
    }
    if (found === 0) return times
  }
}

function indexOf(
  graphene: GrapheneSource,
  options: CaveRequestOptions,
): Promise<Map<number, number>> {
  // Shared: a memoised build carries nobody's Cancel (`sharedRequestOptions`).
  return memoPromise(
    indexes,
    `${graphene.server}|${graphene.table}`,
    () => buildIndex(graphene, sharedRequestOptions(options)),
    { keep: 'resolved' },
  )
}

/**
 * Where `target` falls among the ids: `after` the last known id made before it (0 for none), and
 * `before` the first known one made at or after it — undefined where none is known, which is past
 * the end of what the index has seen. Narrowed until the two are one batch apart, sampling a
 * batch's worth of ids evenly between them each round and adding what it finds to `times`; a round
 * whose samples all fall in gaps stops, leaving a wider bracket that only costs reading more.
 */
async function seek(
  graphene: GrapheneSource,
  times: Map<number, number>,
  target: number,
  options: CaveRequestOptions,
): Promise<{ after: number; before: number | undefined }> {
  let after = 0
  let before: number | undefined
  const place = (id: number, at: number) => {
    if (at < target) after = Math.max(after, id)
    else if (before === undefined || id < before) before = id
  }
  for (const [id, at] of times) place(id, at)
  for (;;) {
    if (before === undefined) return { after, before }
    const size = batchSize(graphene, before)
    if (before - after <= size) return { after, before }
    const step = (before - after) / (size + 1)
    const found = await readOperations(
      graphene,
      range(1, size).map((i) => Math.round(after + step * i)),
      options,
    )
    if (found.length === 0) return { after, before }
    for (const edit of found) {
      times.set(edit.operationId, edit.timestamp)
      place(edit.operationId, edit.timestamp)
    }
  }
}

export interface LogRead {
  readonly edits: Edit[]
  /** Ids in batches that failed, whose edits are missing from `edits`. */
  readonly unreadIds: number
  readonly firstError?: string
  /** Why editors are named by id only, where their names could not be looked up. */
  readonly unnamed?: string
}

/**
 * Every edit inside `window`; an open `to` means up to now.
 *
 * Found with the session's index and `seek`, then read in runs of ids. Where the window's end is
 * past anything the index has seen — always, for an open `to` — the read goes on past the last
 * id it knew, a round of `OPS_STREAMS` batches at a time, until a round finds no operation or
 * only operations after `to`. A batch that fails is counted in `unreadIds` and the rest kept.
 */
export async function editsBetween(
  graphene: GrapheneSource,
  window: EditWindow,
  options: CaveRequestOptions,
  report: {
    /** Requests known to be needed; the end of a log read up to now adds a few more. */
    planned?: (batches: number) => void
    progress?: (done: number, of: number) => void
  } = {},
): Promise<LogRead> {
  const times = await untilAborted(indexOf(graphene, options), options.signal)
  const [start, end] = await Promise.all([
    window.from === undefined ? { after: 0 } : seek(graphene, times, window.from, options),
    window.to === undefined ? { before: undefined } : seek(graphene, times, window.to, options),
  ])
  const first = start.after + 1
  let lastKnown = 0
  for (const id of times.keys()) lastKnown = Math.max(lastKnown, id)
  const last = end.before !== undefined ? end.before - 1 : Math.max(lastKnown, first - 1)
  const size = batchSize(graphene, last)
  const runs: Run[] = []
  for (let from = first; from <= last; from += size) {
    runs.push({ from, count: Math.min(size, last - from + 1) })
  }
  report.planned?.(runs.length)

  const reading: Reading = { kept: [], window, times, unread: 0 }
  let done = 0
  await readRuns(graphene, runs, reading, options, () => report.progress?.(++done, runs.length))

  if (end.before === undefined) {
    // Past the last id the index has seen: on, a round at a time, until the log or the window
    // ends. Each round sized for an id one digit wider than where it starts (never narrower than
    // the index's spacing), as it may cross a power of ten. How many rounds is not known, so the
    // bar stays where the planned read left it.
    for (let from = last + 1; ;) {
      const tail = batchSize(graphene, Math.max(from, INDEX_STRIDE) * 10)
      const round = range(0, OPS_STREAMS).map((r) => ({ from: from + r * tail, count: tail }))
      const { found, pastTo } = await readRuns(graphene, round, reading, options)
      if (found === 0 || (window.to !== undefined && pastTo === found)) break
      from += tail * OPS_STREAMS
    }
  }

  const unnamed = await nameEditors(graphene, reading.kept, options)
  return {
    edits: reading.kept,
    unreadIds: reading.unread,
    ...(reading.firstError ? { firstError: reading.firstError } : {}),
    ...(unnamed ? { unnamed } : {}),
  }
}

/**
 * Fill each edit's name and lab from its user id, in place (`editorsById`). Tolerated: a failure
 * leaves the names empty and answers why, for a warning.
 */
async function nameEditors(
  graphene: GrapheneSource,
  edits: Edit[],
  options: CaveRequestOptions,
): Promise<string | undefined> {
  const slicer = options.signal ? { signal: options.signal } : {}
  const ids = new Set<string>()
  await sliced(edits.length, slicer, (i) => {
    const id = edits[i]!.userId
    if (id !== null) ids.add(id)
  })
  if (ids.size === 0) return undefined
  let editors: Map<string, Editor | null>
  let partly: string | undefined
  try {
    const looked = await editorsById(graphene, ids, options)
    editors = looked.editors
    if (looked.unasked > 0) {
      partly = `${looked.unasked.toLocaleString()} of ${ids.size.toLocaleString()} editors: ${looked.firstError ?? 'no reason given'}`
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    return errorMessage(error)
  }
  await sliced(edits.length, slicer, (i) => {
    const edit = edits[i]!
    const editor = edit.userId === null ? null : editors.get(edit.userId)
    if (editor) {
      edit.userName = editor.name
      edit.affiliation = editor.affiliation
    }
  })
  return partly
}

/** For tests: forget every neuron's history, every log's index and every editor's name. */
export function resetOperationLog(): void {
  neuronLogs.clear()
  indexes.clear()
  resetEditors()
}
