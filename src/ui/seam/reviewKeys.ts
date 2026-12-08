/**
 * The review cards' keys (user, 2026-11-22): a verdict on the row under the cursor, then on to the
 * next row nobody has reviewed — `Q` Accept, `W` Reject, `T` Ends, `Y` Unsure, `U` Ignore — and `G`
 * to move on without one. Proofread Merges takes all six; Review Orphans, whose verdict is about a
 * chain, takes Q, W, Y and G, and `E` for the next link in the chain. Which keys, and why bare letters, is `REVIEW_KEY_CODES`'; where the
 * cursor goes, `nextToReview`'s; what a verdict writes, the card's own `judge`.
 *
 * Who gets a press — one card, of whichever kind, while several are open — is `cardKeys.ts`'.
 *
 * **Keys only, never the buttons** (user): a click stays where it is, so a reader working with the
 * mouse is not moved off a row they are still looking at.
 */

import type { ReviewKey } from '../../data/neuroglancer/frameMessage'
import { reviewKeyOf } from '../../data/neuroglancer/frameMessage'
import { useCardKeys } from '../cardKeys'

/**
 * Hand `answer` every review key pressed while this card is mounted and the one to answer.
 * `enabled` false holds the keys back — a card with nothing to review must not claim them, since
 * a claimed G is neuroglancer's multicut swap-group taken from every frame.
 */
export function useReviewKeys(
  nodeId: string,
  answer: (key: ReviewKey) => void,
  enabled = true,
): void {
  useCardKeys('review', nodeId, reviewKeyOf, answer, enabled)
}
