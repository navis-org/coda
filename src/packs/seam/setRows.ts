/**
 * Which part of a published set a proofreader takes (`docs/seam-task-split-plan.md`): `Rows`, a
 * list of 1-based, inclusive ranges over the set's own list — the manifest's `orphans` on Load
 * Parent Neurons, its `neurons` on Load Merge Candidates. A set never changes once published (a
 * card holds it by id), so `101-200` names the same orphans for everybody, always.
 *
 * Read by both loaders, on `validate` and `evaluate` alike.
 */

import type { ParamDef } from '../../core/node'
import type { CellValue } from '../../core/values'
import { formatNumber, plural } from '../../style/format'

/** One range, 1-based and inclusive. */
interface Range {
  readonly from: number
  readonly to: number
}

/**
 * `Rows` read: the ranges, or the sentence saying what is wrong. Empty is every row. Entries are
 * `n` or `n-m`, separated by commas or spaces; `n-` runs to the end of the list.
 */
export function parseRows(text: string): { ranges: Range[] | undefined } | { error: string } {
  // `1,001-1,200` would split on its commas into rows nobody meant, so it is refused, not read.
  if (/\d,\d{3}(?!\d)/.test(text)) {
    return {
      error:
        '`Rows` separates ranges with commas, so write numbers without thousands separators: ' +
        '`1001-1200`, not `1,001-1,200`.',
    }
  }
  // A range pasted from a message: spaces around its hyphen, or an en or em dash for one.
  const entries = text
    .replace(/\s*[-–—]\s*/g, '-')
    .split(/[\s,]+/)
    .filter(Boolean)
  if (entries.length === 0) return { ranges: undefined }
  const ranges: Range[] = []
  for (const entry of entries) {
    // No leading zero: `001` is a piece of a number split at its thousands separator.
    const match = /^([1-9]\d*)(?:-([1-9]\d*)?)?$/.exec(entry)
    const from = match ? Number(match[1]) : NaN
    // `n` is one row, `n-` runs to the end, `n-m` is a range.
    const to =
      match?.[2] !== undefined ? Number(match[2]) : entry.endsWith('-') ? Infinity : from
    if (!match || from < 1 || to < from) {
      return {
        error:
          `\`Rows\` cannot read “${entry}”. Give rows of the set's list as numbers from 1, ` +
          'or ranges such as `101-200`, separated by commas.',
      }
    }
    ranges.push({ from, to })
  }
  return { ranges }
}

/**
 * The ids of `list` that `Rows` takes, in the list's order and each once, and how many of the
 * rows asked for lie past its end.
 */
export function pickRows(
  list: readonly string[],
  ranges: readonly Range[],
): { ids: string[]; beyond: number } {
  const taken = new Set<number>()
  for (const { from, to } of ranges) {
    const last = Math.min(to, list.length)
    for (let row = from; row <= last; row++) taken.add(row - 1)
  }
  return { ids: list.filter((_, at) => taken.has(at)), beyond: pastTheEnd(ranges, list.length) }
}

/**
 * How many distinct rows the ranges name past a list of `length` — overlapping ranges counted
 * once. An open range (`401-`) names none: it asks for what there is.
 */
function pastTheEnd(ranges: readonly Range[], length: number): number {
  const past = ranges
    .filter(({ to }) => Number.isFinite(to) && to > length)
    .map(({ from, to }) => ({ from: Math.max(from, length + 1), to }))
    .sort((a, b) => a.from - b.from)
  let count = 0
  let reached = length
  for (const { from, to } of past) {
    if (to > reached) count += to - Math.max(from - 1, reached)
    reached = Math.max(reached, to)
  }
  return count
}

/** What is wrong with a node's `Rows`, for `validate`: its sentence, or nothing. */
export function rowsIssues(params: Readonly<Record<string, unknown>>): string[] {
  const parsed = parseRows(String(params.rows))
  return 'error' in parsed ? [parsed.error] : []
}

/**
 * The ids of `list` a node's `Rows` takes — undefined where it takes them all — or throws its
 * sentence: what `evaluate` reads. Rows past the end are warned about.
 */
export function rowsOf(
  params: Readonly<Record<string, unknown>>,
  list: readonly string[],
  noun: string,
  warn: (message: string) => void,
): string[] | undefined {
  const parsed = parseRows(String(params.rows))
  if ('error' in parsed) throw new Error(parsed.error)
  if (!parsed.ranges) return undefined
  const { ids, beyond } = pickRows(list, parsed.ranges)
  if (ids.length === 0) {
    warn(
      `\`Rows\` takes none of the ${formatNumber(list.length)} ${noun} the set lists: every row ` +
        'it names is past the end.',
    )
  } else if (beyond > 0) {
    warn(
      `\`Rows\` asks for ${plural(beyond, 'row')} past the end of the set, which lists ` +
        `${formatNumber(list.length)} ${noun}. Those are left out.`,
    )
  }
  return ids
}

/** The `Rows` param, for a loader whose list is of `noun`. */
export function rowsParam(noun: string): ParamDef {
  return {
    id: 'rows',
    kind: 'string',
    label: 'Rows',
    default: '',
    // Saved before the param existed: the whole set, as it was read then.
    absentMeans: '',
    placeholder: 'all, or e.g. 101-200',
    help:
      `Which of the set's ${noun} to read, by their place in its list, counting from 1: ` +
      '`101-200`, or several ranges, `1-50, 120-130`. Empty reads them all. For splitting one ' +
      'set between proofreaders: the set never changes, so a range names the same ' +
      `${noun} for everybody.`,
  }
}

/** Columns read from a file, every one cut to `rows`, in the order given. */
export function columnsAt(
  data: Readonly<Record<string, CellValue[]>>,
  rows: readonly number[],
): Record<string, CellValue[]> {
  const out: Record<string, CellValue[]> = {}
  for (const [name, cells] of Object.entries(data))
    out[name] = rows.map((row) => cells[row] ?? null)
  return out
}

/** A file's rows whose `column` is one of `keep` — the orphans or neurons `Rows` took. */
export function rowsWhere(
  data: Readonly<Record<string, CellValue[]>>,
  column: string,
  keep: ReadonlySet<string>,
): Record<string, CellValue[]> {
  const ids = data[column] ?? []
  return columnsAt(
    data,
    [...ids.keys()].filter((row) => keep.has(String(ids[row]))),
  )
}
