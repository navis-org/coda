import { plural } from '../../style/format'

/**
 * The foot's "N verdicts on … no longer found" and its **Clear these**, on both review cards
 * (`docs/seam-live-default-plan.md`): one wording, the noun and the button's title each card's own.
 * Draws nothing for none.
 */
export function UnfoundVerdicts(props: {
  readonly count: number
  /** What the verdicts are on: `chains`, `candidates`. */
  readonly on: string
  readonly title: string
  readonly onClear: () => void
}) {
  if (props.count === 0) return null
  return (
    <>
      <span className="review-body__ask">
        {`${plural(props.count, 'verdict')} on ${props.on} no longer found`}
      </span>
      <button
        type="button"
        className="btn review-body__clear-unfound"
        title={props.title}
        onClick={props.onClear}
      >
        Clear these
      </button>
    </>
  )
}
