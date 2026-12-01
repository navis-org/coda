/**
 * The review cards' Submit button (Proofread Merges, Review Orphans): the one gesture that starts
 * a merge, so its behaviour is written once — off with the reason as its title, its Cancel while
 * the check runs, and the session opened with the request the gate built (`pressSubmit`).
 *
 * An opener of the merge chain (`importGraph.test.ts`' `CHAINS`), beside the two cards.
 */

import type { SubmitRequest, SubmitState } from './mergeSession'
import { closeSubmit, openSubmit, submitLabel, useSubmitChecked } from './mergeSession'

export function SubmitButton(props: {
  readonly docId: string
  readonly nodeId: string
  readonly press: { blocked: string } | { request: SubmitRequest }
  readonly submitting: SubmitState
  /** The title where Submit can be pressed: what it will do. */
  readonly help: string
  /** The label where no Submit is under way: the card's own count. */
  readonly idle: string
}) {
  const { press, submitting } = props
  // How far the card's check has got, on the label: the state is `planning` whenever it runs.
  const checked = useSubmitChecked(props.docId, props.nodeId)
  return (
    <button
      type="button"
      className="btn btn--primary review-body__submit"
      // While the check runs, nothing else is drawn for it: the button is its Cancel.
      disabled={submitting !== 'planning' && 'blocked' in press}
      title={
        submitting === 'planning'
          ? 'Stop checking, and open nothing.'
          : 'blocked' in press
            ? press.blocked
            : props.help
      }
      onClick={() => {
        if (submitting === 'planning') closeSubmit()
        else if ('request' in press) openSubmit(press.request)
      }}
    >
      {submitLabel(submitting, checked, props.idle)}
    </button>
  )
}
