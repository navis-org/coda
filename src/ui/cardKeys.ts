/**
 * One registry for the cards whose bare letters answer them: the review cards
 * (`seam/reviewKeys.ts`), Eye Check (`seam/eyeCheckKeys.ts`) and the hand pick
 * (`viewers/segmentHover.ts`' `J`). Each card brings its own reading of a key (`keyOf`); the
 * registry decides who gets the press.
 *
 * **One listener, one choice across every kind of card.** The two kinds share letters (Q W T Y G U),
 * so a press goes to the one card, of whichever kind, that reads it and that `pickingNode` names —
 * never to the kind that happened to mount first. Separate registries did that: with Proofread
 * Merges open first, an Eye Check's `U` marked a merge row Ignore, and a `J` over a segment both
 * picked it and moved the Eye Check on.
 *
 * Bound here rather than in `Editor.tsx`, as the pick key is (`segmentHover.ts`), and for the same
 * reason: the keys belong to the card and exist only while one is mounted. Two roads — pressed in
 * Coda's document, or in a neuroglancer frame and handed back — both arriving as a `keydown` on the
 * window.
 */

import { useEffect, useSyncExternalStore } from 'react'

import { isTypingTarget } from '../core/keys'
import { useGraphStore } from '../store/graphStore'
import { isTourActive } from './tour/tourState'
import { useLatest } from './useLatest'

/** Which kind of card, for whether a frame claims that kind's keys (`useCardKindOpen`). */
export type CardKind = 'review' | 'eyeCheck' | 'pick'

/** One mounted surface of a card: its kind, how it reads a press, and what it does with one. */
interface Answerer {
  readonly kind: CardKind
  readonly keyOf: (event: KeyboardEvent) => unknown
  readonly answer: (key: unknown) => void
}

/**
 * Who answers, by node id, each card's surfaces in the order they mounted: a card drawn on two
 * surfaces answers once, from the newest of each kind (one card may take the review keys and the
 * pick), and the older answers again when that one goes.
 */
const answerers = new Map<string, Answerer[]>()

/** Told when a kind's first card mounts or its last unmounts. */
const openWatchers = new Set<() => void>()
function onOpenChange(watcher: () => void): () => void {
  openWatchers.add(watcher)
  return () => openWatchers.delete(watcher)
}
function kindOpen(kind: CardKind): boolean {
  for (const surfaces of answerers.values())
    if (surfaces.some((one) => one.kind === kind)) return true
  return false
}

/**
 * Whether any card of `kind` is mounted, and so whether a neuroglancer frame claims its keys
 * (`FrameKeysMessage`). Off, they are neuroglancer's own: `G` is its multicut swap-group.
 */
export function useCardKindOpen(kind: CardKind): boolean {
  return useSyncExternalStore(onOpenChange, () => kindOpen(kind))
}

/**
 * Which card a press goes to: the only one that reads it, else the one expanded, pinned or alone
 * selected — never every card, each of which would act on it (a pick adding the piece to its own
 * neuron). A node in one of those places that is not such a card stands for the one such card
 * wired straight into it: the reader works in the Neuroglancer card an Eye Check or a review card
 * feeds, and pinning or expanding that is saying which card they are at.
 */
export function pickingNode(ids: readonly string[]): string | undefined {
  if (ids.length <= 1) return ids[0]
  const { expandedNodeId, pinnedNodeId, selection, graph } = useGraphStore.getState()
  const answering = (id: string | undefined): string | undefined => {
    if (id === undefined || ids.includes(id)) return id
    const feeding = new Set(
      graph.edges.filter((e) => e.target === id && ids.includes(e.source)).map((e) => e.source),
    )
    return feeding.size === 1 ? [...feeding][0] : undefined
  }
  const selected = new Set(selection.map(answering).filter((id) => id !== undefined))
  return [
    answering(expandedNodeId),
    answering(pinnedNodeId),
    selected.size === 1 ? [...selected][0] : undefined,
  ].find((id) => id !== undefined)
}

function onKey(event: KeyboardEvent): void {
  // A held key repeats: one answer per press.
  if (event.repeat || isTypingTarget(event.target)) return
  // Each card's newest surface of each kind, and what it read the press as — read once.
  const read = new Map<string, { answer: (key: unknown) => void; key: unknown }>()
  for (const [nodeId, surfaces] of answerers) {
    const asked = new Set<CardKind>()
    for (const card of [...surfaces].reverse()) {
      if (asked.has(card.kind)) continue
      asked.add(card.kind)
      const key = card.keyOf(event)
      if (key === undefined) continue
      read.set(nodeId, { answer: card.answer, key })
      break
    }
  }
  if (read.size === 0) return
  /*
   * Nor where something else has the keyboard: a tour, as the editor's own letters stand down
   * (`TOUR_DECLINES`); a key a menu or dialog took; one pressed in an open menu or dialog, which
   * may be another row's (the verdict ▾) — an answer there would land on the row under the cursor.
   */
  if (event.defaultPrevented || isTourActive()) return
  const within = event.target instanceof Element ? event.target : null
  // The expanded card's own overlay is a dialog too (`ViewerOverlay`, `.viewer-surface`): a press
  // after a click inside it is the card's.
  if (within?.closest('[role="menu"], [role="dialog"]:not(.viewer-surface)')) return
  event.preventDefault()
  const nodeId = pickingNode([...read.keys()])
  if (nodeId === undefined) {
    useGraphStore
      .getState()
      .setNotice(
        'Several cards that take this key are open. Select the one to answer in, and press the key again.',
      )
    return
  }
  const chosen = read.get(nodeId)!
  chosen.answer(chosen.key)
}

/**
 * Hand `answer` every key `keyOf` reads while this card is mounted and the one to answer.
 * `enabled` false holds the keys back.
 */
export function useCardKeys<K>(
  kind: CardKind,
  nodeId: string,
  keyOf: (event: KeyboardEvent) => K | undefined,
  answer: (key: K) => void,
  enabled = true,
): void {
  const latest = useLatest(answer)
  useEffect(() => {
    if (!enabled) return
    const mine: Answerer = { kind, keyOf, answer: (key) => latest.current(key as K) }
    const opening = !kindOpen(kind)
    if (answerers.size === 0) window.addEventListener('keydown', onKey)
    answerers.set(nodeId, [...(answerers.get(nodeId) ?? []), mine])
    if (opening) openWatchers.forEach((watcher) => watcher())
    return () => {
      const left = (answerers.get(nodeId) ?? []).filter((one) => one !== mine)
      if (left.length > 0) answerers.set(nodeId, left)
      else answerers.delete(nodeId)
      if (answerers.size === 0) window.removeEventListener('keydown', onKey)
      if (!kindOpen(kind)) openWatchers.forEach((watcher) => watcher())
    }
  }, [kind, nodeId, keyOf, latest, enabled])
}
