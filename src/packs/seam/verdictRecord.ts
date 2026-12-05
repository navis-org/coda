/**
 * What a verdict on one of SEAM's suggestions holds, and which ones are worth sending — the SEAM
 * half of the verdict log. `src/data/verdictLog.ts` queues and sends; this decides what. The
 * fields are the server's `Record` (`transform_service/app/verdicts.py`), less what the log stamps
 * (id, moment, name, email) and what the server stamps (datastack, session, arrival).
 */

import type { NotEnqueued, VerdictTarget } from '../../data/verdictLog'
import { enqueueVerdict, enqueueVerdicts } from '../../data/verdictLog'
import type { Candidate, QueueTip, Verdict } from './reviewQueue'
import { MODEL_SOURCE_PREFIX, SET_SOURCE_PREFIX } from './suggestionTables'

/**
 * What a record says about one candidate: a press on the review card, `cleared` for a verdict
 * taken back — or one of two words that are no press:
 *
 * - `auto-accepted`: a piece Auto-extend accepted on SEAM's own cutoff and Submit merged without
 *   the reader judging it (user, 2026-11-18);
 * - `auto-rejected`: an unjudged candidate ranked above one the reader accepted at the same tip
 *   (`autoRejected`, user, 2026-12-02), sent with that accept and at its moment.
 *
 * Their own words, never `accept` or `reject`, so SEAM never takes an inference for a reader's
 * verdict. The server must know a word before Coda sends it (a 422 otherwise).
 */
export type VerdictWord = Verdict | 'cleared' | 'auto-accepted' | 'auto-rejected'

/** One verdict, as the card describes it. Ids are text throughout (invariant 8). */
export interface VerdictInput {
  /** Which `q`, cutoff and `r` these numbers are: the tip's `source` column. */
  readonly source: string
  /** The neuron the tip belongs to — its `seed`. */
  readonly neuron: string
  /** The root the tip is on: the neuron itself, or a piece accepted onto it. */
  readonly piece: string
  readonly end_uid: number
  readonly kind: string | null
  readonly x: number
  readonly y: number
  readonly z: number
  readonly candidate: string
  readonly rank: number
  readonly q: number | null
  readonly r: number | null
  readonly p_tip: number | null
  readonly conf: number | null
  readonly shown: boolean | null
  readonly organelle: boolean | null
  readonly verdict: VerdictWord
  /** The moment the candidate ids belong to, ISO 8601, where the card knows it. */
  readonly searched_at: string | null
  /** Coda's version. */
  readonly coda: string | null
  /**
   * Which review it came from, where it is not Proofread Merges': `orphan`, a link of a chain a
   * reader judged on Review Orphans (`orphanVerdicts.ts`). Absent on Proofread
   * Merges' records, so they still go to a server from before the field.
   */
  readonly context?: 'orphan'
}

/** The end a record is about: the tip's side of it. */
export interface RecordEnd {
  readonly source: string
  /** The neuron it goes into. */
  readonly neuron: string
  /** The root the end is on. */
  readonly piece: string
  readonly endUid: number
  readonly kind: string | null
  readonly nm: readonly number[]
  readonly q: number | null
  readonly r: number | null
  readonly pTip: number | null
}

/** The candidate a record is about. */
export interface RecordCandidate {
  readonly id: string
  readonly rank: number
  readonly conf: number | null
  readonly shown: boolean | null
  readonly organelle: boolean | null | undefined
}

/**
 * One record from an end and a candidate — **the one builder**, for Proofread Merges' tips
 * (`verdictInput`) and Review Orphans' links (`orphanVerdicts.ts`), so a field cannot mean one
 * thing in one and another in the other. `searched_at` is not known on either card and is left
 * empty: the candidate ids and the moment of the press say which segmentation they were.
 */
export function recordOf(
  end: RecordEnd,
  candidate: RecordCandidate,
  verdict: VerdictWord,
  coda: string | null,
  context?: 'orphan',
): VerdictInput {
  return {
    source: end.source,
    neuron: end.neuron,
    piece: end.piece,
    end_uid: end.endUid,
    kind: end.kind,
    x: end.nm[0]!,
    y: end.nm[1]!,
    z: end.nm[2]!,
    candidate: candidate.id,
    rank: candidate.rank,
    q: end.q,
    r: end.r,
    p_tip: end.pTip,
    conf: candidate.conf,
    shown: candidate.shown,
    // The organelle flag is only ever an explicit flag: absent is "not known", not "no".
    organelle: candidate.organelle === true ? true : null,
    verdict,
    searched_at: null,
    coda,
    ...(context ? { context } : {}),
  }
}

/** A listed candidate as a record says it; `shown` where the card's own is not the one to send. */
export function candidateOf(
  candidate: Candidate,
  shown: boolean | null = candidate.shown,
): RecordCandidate {
  return {
    id: candidate.candidateId,
    rank: candidate.rank,
    conf: candidate.conf ?? null,
    shown,
    organelle: candidate.organelle,
  }
}

/**
 * A row's verdict as a record: the tip's numbers (`q`, `r` and `p_tip` describe its first
 * candidate, whichever is judged), the judged candidate's own (`rank`, `conf`, `shown`, the
 * organelle flag), and the word.
 */
export function verdictInput(
  tip: QueueTip,
  candidate: Candidate,
  verdict: VerdictWord,
  coda: string | null,
): VerdictInput {
  return recordOf(
    {
      // No source for a hand pick, so `queueVerdict` never sends one: SEAM suggested nothing
      // there to judge (user, 2026-11-19), whichever press or merge it comes from.
      source: candidate.hand ? '' : (tip.source ?? ''),
      neuron: tip.seed,
      piece: tip.neuronId,
      endUid: tip.endUid,
      kind: tip.kind,
      nm: tip.tipNm,
      q: tip.q ?? null,
      r: tip.r ?? null,
      pTip: tip.pTip ?? null,
    },
    candidateOf(candidate),
    verdict,
    coda,
  )
}

/**
 * Whether a `source` is one a published set or a run of Find Merge Candidates wrote. `source` is a common
 * column name, and a table a reader folded onto the tips may carry its own, which Find Merge Candidates
 * keeps on the rows it did not search (`docs/seam-verdict-log-plan.md`).
 */
export function isSeamSource(source: unknown): source is string {
  return (
    typeof source === 'string' &&
    [SET_SOURCE_PREFIX, MODEL_SOURCE_PREFIX].some(
      (prefix) => source.startsWith(prefix) && LABEL.test(source.slice(prefix.length)),
    )
  )
}

/** What may follow the prefix: the server's own rule (`Record.source`), so it never refuses one. */
const LABEL = /^\S{1,200}$/

/** Why a verdict was not queued, where it was not. */
export type NotQueued = NotEnqueued | 'no source'

/**
 * Queue one verdict for the log, or say why not. `at` is the moment to stamp, where one press
 * sends several records that SEAM pairs by it (an accept and the rejects it implies).
 */
export function queueVerdict(
  target: VerdictTarget,
  input: VerdictInput,
  at?: string,
): NotQueued | undefined {
  if (!isSeamSource(input.source)) return 'no source'
  return enqueueVerdict(target, input, at)
}

/**
 * Queue every record at one moment (`at`, now), in one write (`enqueueVerdicts`): whether any was
 * queued, for the caller's flush. A record with no source of SEAM's is left out, as
 * `queueVerdict` leaves it.
 */
export function queueRecords(
  target: VerdictTarget,
  records: readonly VerdictInput[],
  at = new Date().toISOString(),
): boolean {
  const sendable = records.filter((record) => isSeamSource(record.source))
  return sendable.length > 0 && enqueueVerdicts(target, sendable, at) === undefined
}
