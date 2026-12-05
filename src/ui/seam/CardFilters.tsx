/**
 * The filter fields of a review card and the fold that hides them: shared by Proofread Merges'
 * card (`ReviewBody.tsx`) and Review Orphans' (`OrphanBody.tsx`), which list the same kind of
 * rows under the same kind of controls.
 *
 * Whether the fields are folded is a preference about one surface, so it lives in `localStorage`
 * per node and never in the document.
 */

import { useState } from 'react'
import type { InferContext, ParamDef, ParamValue } from '../../core/node'
import type { GraphNode } from '../../core/graph'
import { ParamField } from '../params/ParamField'

/**
 * Whether a card's filter fields are folded, remembered per node and browser under `key`, and
 * the function that folds or unfolds them.
 */
export function useFilterFold(key: string, nodeId: string): [boolean, (next: boolean) => void] {
  const [folded, setFolded] = useState(() => {
    try {
      return window.localStorage.getItem(`${key}.${nodeId}`) === 'folded'
    } catch {
      // Private windows, blocked site data, a thumbnail capture: shown is the safe answer.
      return false
    }
  })
  const fold = (next: boolean) => {
    setFolded(next)
    try {
      window.localStorage.setItem(`${key}.${nodeId}`, next ? 'folded' : 'shown')
    } catch {
      // Remembering is the convenience; not remembering is not a failure worth reporting.
    }
  }
  return [folded, fold]
}

/** A card's filter and sort params, one labelled field each. */
export function CardFields(props: {
  readonly fields: readonly ParamDef[]
  readonly node: GraphNode
  readonly ctx: InferContext
  readonly setParam: (id: string, value: ParamValue) => void
}) {
  const { fields, node, ctx, setParam } = props
  return (
    <div className="list-body__fields">
      {fields.map((param) => (
        <label key={param.id} className="list-body__field">
          <span className="param__label" title={param.help ?? param.label}>
            {param.label}
          </span>
          <ParamField
            param={param}
            value={node.params[param.id]}
            ctx={ctx}
            onChange={(value) => setParam(param.id, value)}
          />
        </label>
      ))}
    </div>
  )
}

/** The foot's button that shows or hides the fields. */
export function FilterFoldButton(props: {
  readonly folded: boolean
  readonly fold: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      className="review-body__fold"
      aria-expanded={!props.folded}
      onClick={() => props.fold(!props.folded)}
      title="Show or hide the filter and sort controls on this card"
    >
      {props.folded ? 'Filters ▸' : 'Filters ▾'}
    </button>
  )
}
