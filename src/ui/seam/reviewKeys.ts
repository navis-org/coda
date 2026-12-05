/**
 * The review cards' keys (user, 2026-11-22): a verdict on the row under the cursor, then on to the
 * next row nobody has reviewed — `Q` Accept, `W` Reject, `T` Ends, `Y` Unsure, `U` Ignore — and `G`
 * to move on without one. Proofread Merges takes all six; Review Orphans, whose verdict is about a
 * chain, takes Q, W, Y and G, and `E` for the next link in the chain. Which keys, and why bare letters, is `REVIEW_KEY_CODES`'; where the
 * cursor goes, `nextToReview`'s; what a verdict writes, the card's own `judge`.
 *
 * Bound here rather than in `Editor.tsx`, as the pick key is (`segmentHover.ts`), and for the same
 * reason: the keys belong to the card and exist only while one is mounted. Two roads, as for `J`
 * — pressed in Coda's document, or in a neuroglancer frame and handed back — both arriving as a
 * `keydown` on the window. With several cards open the keys go to the one `pickingNode` names,
 * never to every card.
 *
 * **Keys only, never the buttons** (user): a click stays where it is, so a reader working with the
 * mouse is not moved off a row they are still looking at.
 */

import { useEffect, useSyncExternalStore } from 'react'

import { isTypingTarget } from '../../core/keys'
import type { ReviewKey } from '../../data/neuroglancer/frameMessage'
import { reviewKeyOf } from '../../data/neuroglancer/frameMessage'
import { useGraphStore } from '../../store/graphStore'
import { isTourActive } from '../tour/tourState'
import { useLatest } from '../useLatest'
import { pickingNode } from '../viewers/segmentHover'

type Answer = (key: ReviewKey) => void

/** Who answers, by node id, each card's surfaces in the order they mounted (as `pickers`). */
const answerers = new Map<string, Answer[]>()

/** Told when the first review card mounts or the last unmounts (`useReviewCardOpen`). */
const openWatchers = new Set<() => void>()
const reviewCardOpen = () => answerers.size > 0
function onOpenChange(watcher: () => void): () => void {
  openWatchers.add(watcher)
  return () => openWatchers.delete(watcher)
}

/**
 * Whether any review card is mounted, and so whether a neuroglancer frame claims the review keys
 * (`FrameKeysMessage.review`). Off, they are neuroglancer's own: `G` is its multicut swap-group.
 */
export function useReviewCardOpen(): boolean {
  return useSyncExternalStore(onOpenChange, reviewCardOpen)
}

function onKey(event: KeyboardEvent): void {
  const key = reviewKeyOf(event)
  // A held key repeats: one verdict per press.
  if (key === undefined || event.repeat || isTypingTarget(event.target)) return
  /*
   * Nor where something else has the keyboard: a tour, as the editor's own letters stand down
   * (`TOUR_DECLINES`); a key a menu or dialog took; one pressed in an open menu or dialog, which
   * may be another row's (the verdict ▾) — a verdict there would land on the row under the cursor.
   */
  if (event.defaultPrevented || isTourActive()) return
  const within = event.target instanceof Element ? event.target : null
  if (within?.closest('[role="menu"], [role="dialog"]')) return
  event.preventDefault()
  const nodeId = pickingNode([...answerers.keys()])
  if (nodeId === undefined) {
    useGraphStore
      .getState()
      .setNotice(
        'Several review cards are open. Select the one to review in, and press the key again.',
      )
    return
  }
  answerers.get(nodeId)?.at(-1)?.(key)
}

/**
 * Hand `answer` every review key pressed while this card is mounted and the one to answer.
 * `enabled` false holds the keys back — a card with nothing to review must not claim them, since
 * a claimed G is neuroglancer's multicut swap-group taken from every frame.
 */
export function useReviewKeys(nodeId: string, answer: Answer, enabled = true): void {
  const latest = useLatest(answer)
  useEffect(() => {
    if (!enabled) return
    const mine: Answer = (key) => latest.current(key)
    const opening = answerers.size === 0
    if (opening) window.addEventListener('keydown', onKey)
    answerers.set(nodeId, [...(answerers.get(nodeId) ?? []), mine])
    if (opening) openWatchers.forEach((watcher) => watcher())
    return () => {
      const left = (answerers.get(nodeId) ?? []).filter((one) => one !== mine)
      if (left.length > 0) answerers.set(nodeId, left)
      else answerers.delete(nodeId)
      if (answerers.size === 0) {
        window.removeEventListener('keydown', onKey)
        openWatchers.forEach((watcher) => watcher())
      }
    }
  }, [nodeId, latest, enabled])
}
