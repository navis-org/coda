/**
 * The Eye Check card's keys (user, 2026-12-08; `docs/seam-eye-check-plan.md`): a choice's letter
 * gives that verdict and moves on to the next item without one, `J`/`K` the next and previous item,
 * `U` takes back the last verdict, `Enter` opens the note. Which keys, and why only these, is
 * `EYE_CHECK_CHOICE_CODES`' and `EYE_CHECK_ACTION_CODES`'. Who gets a press when several cards are
 * open is `ui/cardKeys.ts`'.
 */

import { useMemo } from 'react'

import type { EyeCheckKey } from '../../data/neuroglancer/frameMessage'
import { entersControl, eyeCheckKeyOf } from '../../data/neuroglancer/frameMessage'
import { useCardKeys } from '../cardKeys'

/**
 * Hand `answer` every Eye Check key pressed while this card is mounted and the one to answer. A
 * choice key reads only where one of this check's choices took it (`choiceCodes`): a letter no
 * answer stands behind is left to another card that reads it. Enter opens the note everywhere
 * except on a control Enter presses — a focused button keeps its own Enter.
 */
export function useEyeCheckKeys(
  nodeId: string,
  choiceCodes: readonly string[],
  answer: (key: EyeCheckKey) => void,
): void {
  const codes = choiceCodes.join(' ')
  const keyOf = useMemo(() => {
    const taken = new Set(codes.split(' '))
    return (event: KeyboardEvent): EyeCheckKey | undefined => {
      const key = eyeCheckKeyOf(event)
      if (!key) return undefined
      if ('choice' in key) return taken.has(key.choice) ? key : undefined
      return entersControl(event) ? undefined : key
    }
  }, [codes])
  useCardKeys('eyeCheck', nodeId, keyOf, answer)
}
