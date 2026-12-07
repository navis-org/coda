/**
 * One row condition, `Filter Table`'s: a column, an operator and the value typed beside it.
 *
 * In `core` rather than beside `filterTable` because two kinds of reader apply it — a table in
 * memory (`nodes/lib/tableOps.ts`) and a table file's rows as a worker reads them
 * (`data/files/filters.ts`) — and a condition that meant one thing on a table and another on the
 * same rows out of a file would be a threshold that moved when a Read Rows was added.
 */

import type { DType } from './types'
import { isOrderedDType } from './types'
import { isoTime, notATime, parseTime } from './time'
import type { CellValue } from './values'

export type FilterOp =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'ge'
  | 'lt'
  | 'le'
  | 'contains'
  | 'notContains'
  | 'matches'
  | 'startsWith'
  | 'endsWith'
  | 'isEmpty'
  | 'notEmpty'
  | 'isTrue'
  | 'isFalse'

/** The operators that compare an ordered column as a number or an instant. */
const COMPARISONS: ReadonlySet<FilterOp> = new Set(['eq', 'ne', 'gt', 'ge', 'lt', 'le'])

/** Whether `op` compares (`=` … `≤`), as opposed to testing text or truth. */
export function isComparison(op: FilterOp): boolean {
  return COMPARISONS.has(op)
}

/**
 * The test a condition applies to one cell, as that cell's column is typed.
 *
 * Note that this does **not** agree with the Table viewer's header filters, which borrow
 * Explore's grammar instead: text compares here are case-*sensitive*, and `Number(null)` is 0
 * so a null matches `== 0`. Neither is wrong on its own and the divergence is recorded in
 * `nodes/lib/tableFilter.ts`; the point is that a graph can hold both an inch apart. Throws for a value the operator cannot use, which is how `evaluate`
 * refuses one before anything is read.
 */
export function rowPredicate(
  dtype: DType,
  op: FilterOp,
  rawValue: string,
): (cell: CellValue) => boolean {
  if (op === 'isTrue') return (c) => c === true || c === 1
  if (op === 'isFalse') return (c) => c === false || c === 0
  if (op === 'isEmpty') return (c) => c === null || c === ''
  if (op === 'notEmpty') return (c) => c !== null && c !== ''

  // A time also takes the text operators, tested against the ISO text it reads as — `contains
  // 2024-06` finds June, and a file timestamp filtered by text before it was a `time` still is.
  const timeAsText = dtype === 'time' && !isComparison(op)
  if (isOrderedDType(dtype) && !timeAsText) {
    // A time compares as an instant typed in ISO 8601 (`parseTime`: no zone is UTC), and a
    // missing one is no instant — it passes only `≠`, as a missing label does. A number reads a
    // null as 0 (`Number(null)`), which the exporters' `keepsNull` reproduces.
    const time = dtype === 'time'
    const target = time ? parseTime(rawValue) : Number(rawValue)
    if (target === undefined || !Number.isFinite(target)) {
      throw new Error(time ? notATime(rawValue) : `"${rawValue}" is not a number`)
    }
    const read = time
      ? (c: CellValue) => (typeof c === 'number' ? c : undefined)
      : (c: CellValue) => Number(c)
    const present = time
      ? (c: CellValue) => typeof c === 'number'
      : (c: CellValue) => c !== null
    switch (op) {
      case 'eq':
        return (c) => read(c) === target
      case 'ne':
        return (c) => read(c) !== target
      case 'gt':
        return (c) => present(c) && read(c)! > target
      case 'ge':
        return (c) => present(c) && read(c)! >= target
      case 'lt':
        return (c) => present(c) && read(c)! < target
      case 'le':
        return (c) => present(c) && read(c)! <= target
      default:
        throw new Error(
          `Operator "${op}" does not apply to ${time ? 'time' : 'numeric'} columns`,
        )
    }
  }

  const needle = rawValue
  const text = timeAsText
    ? (c: CellValue) => (typeof c === 'number' ? isoTime(c) : String(c ?? ''))
    : (c: CellValue) => String(c ?? '')
  switch (op) {
    case 'eq':
      return (c) => text(c) === needle
    case 'ne':
      return (c) => text(c) !== needle
    case 'contains':
      return (c) => text(c).includes(needle)
    case 'notContains':
      return (c) => !text(c).includes(needle)
    case 'startsWith':
      return (c) => text(c).startsWith(needle)
    case 'endsWith':
      return (c) => text(c).endsWith(needle)
    case 'matches': {
      let re: RegExp
      try {
        re = new RegExp(needle)
      } catch (err) {
        throw new Error(`Invalid regex /${needle}/: ${(err as Error).message}`)
      }
      return (c) => re.test(text(c))
    }
    default:
      throw new Error(`Operator "${op}" does not apply to text columns`)
  }
}
