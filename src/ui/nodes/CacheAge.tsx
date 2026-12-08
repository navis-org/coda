/**
 * How old the data behind a node's result is, and the control that replaces it.
 *
 * `cached 3d ago ⟳`, in the card's foot, on any node declaring `dataCache`. The age is the whole
 * point: an annotation base is somebody's spreadsheet, edited daily, and `loadCachedTable` keeps
 * a copy for a month — so a node can sit there green, answering in milliseconds, on a table
 * nobody has re-read since. Nothing on the card said so, and nothing could: a cache hit and a
 * fresh read are indistinguishable from the rows.
 *
 * **It is the affordance rather than a badge.** What somebody wants on reading "3d" is a fresher
 * copy, and a passive marker means finding Clear Cache in a menu and then pressing Run — two
 * gestures away from the thing that prompted it. So the whole clause is the button: it clears the
 * node's data cache and runs it.
 *
 * **Shown whenever there is an age, not only when it is large.** A line that appears only when
 * something is wrong is a line nobody learns to look at — the rule that keeps geometry units
 * printed when they are the expected ones, and the matched half of `unmatchedLabels` on screen.
 * A fresh read reads `cached 0s ago`, which is exactly as informative as it sounds and is what
 * makes the number believable the day it says `28d`.
 */

import { type ReactNode, useEffect, useState } from 'react'

import type { CachePolicy } from '../../core/cachePolicy'
import { cacheExpired, cacheLifetimeLabel } from '../../core/cachePolicy'
import { formatAge } from '../../style/format'

/** How often the label re-reads the clock. A minute, since the unit never changes faster. */
const TICK_MS = 60_000

export interface CacheAgeProps {
  /** Epoch ms the data was read from a server, or undefined when the node did not report one. */
  fetchedAt: number | undefined
  /** Clear this node's data cache and run it again. */
  onRefresh: () => void
  /**
   * What to say when there is no age — by default, nothing at all.
   *
   * A node reports a fetch only after it has run, so on the nodes this started with "no age"
   * means "not yet run" and the footer already says so in words. A dataset card is the other
   * case: the cache it speaks for is filled by *other* cards, so its empty state is a fact
   * about the dataset rather than about the run, and `no cache` is the answer.
   *
   * Deliberately not a button. Everything else here is an affordance because somebody reading
   * an age wants a fresher copy; nobody reading `no cache` on a card they have just dropped
   * onto the canvas wants a 26 MB download, and a ⟳ an inch from the pointer is how they would
   * get one by accident.
   */
  empty?: string
  /** Extra detail for the title, appended to what the age already says. */
  title?: string
  /**
   * The node's own cache lifetime (`GraphNode.cache`), which changes the words: `fetched` under
   * **Don't cache**, since nothing was kept, and `expired` once the data is older than allowed.
   *
   * `expired` is worked out here from the minute tick rather than read from the run state, so it
   * appears the minute the data lapses — the scheduler's own timer turns the badge stale, and
   * the two agree without either waiting on the other.
   */
  policy?: CachePolicy
  /** A right-click on the label — where the cache lifetime is chosen. Absent, the browser's. */
  onMenu?: (at: { x: number; y: number }) => void
}

export function CacheAge({
  fetchedAt,
  onRefresh,
  empty,
  title,
  policy,
  onMenu,
}: CacheAgeProps) {
  /*
   * A counter rather than a stored age: the value is derived at render from `Date.now()`, so a
   * card mounted at any point shows the right number without waiting for the first tick, and
   * nothing has to be kept in step. Only running while there is something to say.
   */
  const [, tick] = useState(0)
  useEffect(() => {
    if (fetchedAt === undefined) return
    const id = setInterval(() => tick((n) => n + 1), TICK_MS)
    return () => clearInterval(id)
  }, [fetchedAt])

  if (fetchedAt === undefined) {
    if (empty === undefined) return null
    return (
      <span className="coda-node__cache coda-node__cache--empty" title={title}>
        {empty}
      </span>
    )
  }
  const now = Date.now()
  const age = formatAge(now - fetchedAt)
  const uncached = policy?.maxAgeMs === 0
  const expired = cacheExpired(fetchedAt, policy, now)
  const sentences = [
    `Data read ${age} ago${expired ? ', past this node’s cache lifetime' : ''}` +
      ` — click to fetch it again` +
      (onMenu ? ', right-click to choose how long it is kept.' : '.'),
    policy && `Cache lifetime: ${cacheLifetimeLabel(policy)}.`,
    title,
  ]
  return (
    <RefreshButton
      title={sentences.filter(Boolean).join(' ')}
      onRefresh={onRefresh}
      onMenu={onMenu}
      modifier={expired ? 'expired' : undefined}
    >
      {uncached ? 'fetched' : 'cached'} {age} ago{expired ? ' · expired' : ''}
    </RefreshButton>
  )
}

/**
 * `searched 3d ago ⟳`: how old the moments a node keeps in a run record are (`recordedSince`) —
 * the segmentation its runs go on reading. Drawn from the record, so it is there straight after a
 * reload, before anything has run; the ⟳ forgets the moments, so the next run reads the present.
 */
export function RecordAge({
  since,
  onRefresh,
  onMenu,
  fetchedAt,
  policy,
}: {
  /** The oldest moment the record holds that the next run goes on at, epoch ms. */
  since: number
  onRefresh: () => void
  onMenu?: (at: { x: number; y: number }) => void
  /** When the result's data was read, and how long it may be kept — the cache line's own facts. */
  fetchedAt?: number | undefined
  policy?: CachePolicy | undefined
}) {
  const [, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), TICK_MS)
    return () => clearInterval(id)
  }, [])
  const now = Date.now()
  const age = formatAge(now - since)
  const expired = cacheExpired(fetchedAt, policy, now)
  const sentences = [
    `The oldest moment kept is the segmentation as it stood ${age} ago.`,
    'Click to forget the moments: the next run searches as the segmentation is now, and verdicts ' +
      'on anything whose id changed since will not match' +
      (onMenu ? '; right-click to choose how long data is kept.' : '.'),
    expired && 'The data is past this node’s cache lifetime.',
    policy && `Cache lifetime: ${cacheLifetimeLabel(policy)}.`,
  ]
  return (
    <RefreshButton
      title={sentences.filter(Boolean).join(' ')}
      onRefresh={onRefresh}
      onMenu={onMenu}
      modifier={expired ? 'expired' : undefined}
    >
      searched {age} ago{expired ? ' · expired' : ''}
    </RefreshButton>
  )
}

/**
 * The clause as a button: its words and a ⟳. Exported for a foot control whose words are not an
 * age — Link Table's "read again" after a failed read, the one case where no age still wants the
 * button `empty` withholds on purpose.
 */
export function RefreshButton({
  title,
  onRefresh,
  onMenu,
  modifier,
  children,
}: {
  title: string
  onRefresh: () => void
  /** A right-click: opens this control's own menu rather than the card's. */
  onMenu?: (at: { x: number; y: number }) => void
  /** A `coda-node__cache--*` variant, e.g. `expired`. */
  modifier?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={`coda-node__cache nodrag${modifier ? ` coda-node__cache--${modifier}` : ''}`}
      // `nodrag` because the foot sits on a draggable card, and a control that pans the canvas
      // when you press it is not a control.
      title={title}
      onClick={(event) => {
        event.stopPropagation()
        onRefresh()
      }}
      // Stopped, or the card's own menu opens over this one: React Flow's `onNodeContextMenu`
      // listens on the node wrapper this button sits inside.
      onContextMenu={
        onMenu &&
        ((event) => {
          event.preventDefault()
          event.stopPropagation()
          onMenu({ x: event.clientX, y: event.clientY })
        })
      }
    >
      {children} <span aria-hidden="true">⟳</span>
    </button>
  )
}
