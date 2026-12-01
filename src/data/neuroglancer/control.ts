/**
 * What a Neuroglancer card's `Control` port reads (`out.neuroglancer`): ids to show, the part
 * each plays (which colours it, `controlPartColor`), and where to look. Here, on the viewer's
 * side, because both review cards (`seam:proofreadMerges`, `seam:reviewOrphans`) write it and
 * neither should have to import the other.
 */

import { ID_COLUMN_NAME } from '../../core/ids'
import { column, tableSchema } from '../../core/types'
import type { TableSchema } from '../../core/types'
import type { TableValue } from '../../core/values'
import { makeTable } from '../../core/values'

/**
 * The parts a `Control` row can play: the `neuron` under review, a `candidate` proposed for it,
 * a piece already `accepted`, and an accepted piece in `focus`.
 */
export type ControlPart = 'neuron' | 'candidate' | 'accepted' | 'focus'

/**
 * A `Control` table's columns. **`x`/`y`/`z` are where to look, not where each row is**: the same
 * point on every row, so sorting or filtering the table cannot move the camera.
 */
export function controlSchema(): TableSchema {
  return tableSchema(
    column(ID_COLUMN_NAME, 'str'),
    column('part', 'str'),
    column('x', 'f64', 'nm'),
    column('y', 'f64', 'nm'),
    column('z', 'f64', 'nm'),
  )
}

/**
 * A `Control` table: the ids in order, each with its part, and `at` — where to look, in
 * nanometres — on every row (`controlSchema`). With no `at` the camera stays where it is.
 */
export function controlTable(
  rows: readonly { readonly id: string; readonly part: ControlPart }[],
  at: readonly [number, number, number] | null | undefined,
): TableValue {
  return makeTable(
    controlSchema(),
    {
      [ID_COLUMN_NAME]: rows.map((row) => row.id),
      part: rows.map((row) => row.part),
      x: rows.map(() => at?.[0] ?? null),
      y: rows.map(() => at?.[1] ?? null),
      z: rows.map(() => at?.[2] ?? null),
    },
    'neurons',
  )
}
