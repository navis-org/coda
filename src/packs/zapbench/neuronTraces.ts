/**
 * Neurons to ZapBench Traces: the calcium-imaging trace of every neuron in a fish2 table that has one.
 *
 * fish2's EM bodies carry a `zapbenchId` where somebody matched them to a cell in the ZapBench
 * light-sheet recording, and *some but not all* of them do. So the node's job is a join across
 * two modalities of one specimen, and the two things that make it interesting are both about
 * the seam rather than about the fetch.
 *
 * **The id is off by one and nothing on either side says so.** `traceColumnOf` in
 * `data/zapbench/traces.ts` is the one statement of the subtraction, and its header records the
 * measurement behind it — the segmentation label is `column + 1` for all 71,721 rows, and the
 * geometry fit that settled which way round. Choosing wrongly does not fail: it
 * returns the *neighbouring cell's* trace, which is a real trace of a real neuron and looks
 * entirely plausible on a heatmap. That is why `evaluate` refuses on an id set inconsistent
 * with the configured base instead of trusting the column it was handed.
 *
 * **The picker cannot be trusted either, for a reason that is `resolveColumn`'s rule 3.** A
 * required picker still holding its declared default falls back to *the first compatible
 * column* when the schema lacks the name — so on a table with no `zapbenchId` at all, `ZapBench
 * ID` silently resolves to whatever comes first and the node would fetch traces at indices
 * derived from body ids. `excludeIds` keeps `neuronId` out of that draw, and the range check
 * below is what catches the rest: a fish2 bodyId is around 10^8 against a ceiling of 71,721, so
 * the numbers themselves give it away. `validate` says the same thing at edit time, where it is
 * cheaper to read.
 *
 * ## One output, and what the second one cost
 *
 * `Matrix` only. The Heatmap is the *only* view for a trace population — there is no line chart
 * in the registry — and a matrix is what it takes.
 *
 * There **was** a second port emitting the same values long (`label, zapbenchId, t, value`),
 * because `core.similarity` takes a table rather than a matrix and no matrix→table node exists.
 * It was removed, and the reason is that a trace matrix is **dense**: the long form is one row
 * per neuron *per timestep*, so it carried the same numbers in four boxed `CellValue[]` columns
 * against the matrix's one `Float64Array` — four times the memory, built on **every** run
 * whether or not anything was wired to it, and it was what set this node's refusal ceiling
 * (`cells * 32` against the matrix's `cells * 8`, so about 2,000 neurons over the whole
 * recording rather than 8,000).
 *
 * That was a real capability removed, not a tidy-up, and both halves of it belonged one level up
 * rather than here. One has arrived: **`core.reduceMatrix`** takes any matrix to one table row
 * per line, which is the per-neuron statistic this node's output had no route to and what a
 * colour-by-activity chain reads. The other has not — **nothing downstream of a `Matrix`
 * computes a correlation**; `Normalize` and `Embed` take a matrix, and `Linkage` takes one but
 * reads it as *distances*, which a trace matrix is not. That is a matrix layout on
 * `core.similarity`, which for dense feature vectors is cheaper than either of its existing
 * layouts rather than a relocation of this cost. See docs/nodes-io.md.
 *
 * ## Why `Condition` is not a convenience
 *
 * Neurons sit on the array's contiguous axis, so cost is *blocks touched × timesteps* and a
 * time window is the only thing that reduces it — the header of the data module has the
 * arithmetic and the measurement. The whole recording is ~16 MiB per 512-neuron block; `flash`
 * is 1.28 MiB. The default is still the whole recording, because that is the honest answer to
 * "the traces for these neurons" and the cost is said out loud rather than pre-empted by
 * picking a stimulus condition on somebody's behalf.
 */

import { refuseIfOverCrashFloor } from '../../core/limits'
import { packNode } from '../../core/registry'
import { T, findColumn } from '../../core/types'
import { getColumn, isTableValue, makeMatrix, neuronLines, withLines } from '../../core/values'
import { ID_COLUMN_NAME, idText } from '../../core/ids'
import type { CellValue } from '../../core/values'
import type { TraceCost } from '../../data/zapbench/traces'
import {
  TRACE_COLUMNS,
  TRACE_PRODUCTS,
  WHOLE_RECORDING_ID,
  conditionWindow,
  fetchTraces,
  readProduct,
  traceColumnOf,
  windowLength,
} from '../../data/zapbench/traces'
import { numericCell } from '../../nodes/lib/chartSelection'
import {
  CONDITION_OPTIONS,
  ZAPBENCH_ID_COLUMN,
  noSuchCondition,
  stepLabels,
  traceCostWarning,
  traceValueLabel,
} from './cells'

/**
 * What becomes of a neuron the release has no trace for.
 *
 * The spellings are `Relabel`'s: `tableOps.ts` exports `UnmatchedMode = 'null' | 'keep' | 'drop'`
 * and ships it under a param also called `unmatched`, so calling this idea `blank` would be one
 * vocabulary in two spellings — in a **stored param value**, where the param system offers no
 * per-value migration. `keep` is not offered because there is no original value to keep: a
 * neuron with no id has no trace.
 *
 * This lived in `nodes/lib/traceTable.ts` while the node also emitted a long table, because the
 * choice then had two spellings — `NaN` for the matrix and `null` for a table cell — and wanted
 * one owner. With the table gone there is one spelling and one consumer, so it comes back here.
 */
type TraceUnmatched = 'drop' | 'null' | 'zero'

const TRACE_UNMATCHED_OPTIONS = [
  { value: 'drop', label: 'Drop them' },
  { value: 'null', label: 'Keep, with no values' },
  { value: 'zero', label: 'Keep, as zeros' },
]

function readTraceUnmatched(value: unknown): TraceUnmatched {
  return value === 'null' || value === 'zero' ? value : 'drop'
}

/**
 * What a kept row's cells hold in the matrix.
 *
 * `NaN` is the house spelling for "no cell here" — `tableOps`' line totals write it and
 * `heatmapPlot` skips non-finite cells rather than reading them as zero — so a kept-but-unmeasured
 * neuron draws as a gap and aggregates as absent. `0` is offered because some downstream work
 * wants it, and it is the dangerous one: a manufactured measurement among real ones, afterwards
 * indistinguishable from a neuron that was recorded and did nothing.
 */
function matrixFill(unmatched: TraceUnmatched): number {
  return unmatched === 'zero' ? 0 : Number.NaN
}

/**
 * The unset-picker refusal, worded once. Its sibling for an unknown condition is
 * `noSuchCondition` in `packs/zapbench/cells.ts`, shared with ZapBench Traces.
 *
 * Said at edit time *and* refused at run time is the right shape — a card should not wait for a
 * Run to say its picker is unset — but written out at both stages the same sentence existed
 * twice with different wording, which is how one gets improved and the other does not.
 */
function noIdColumn(available?: string): string {
  return (
    '`ZapBench ID` is not set. On fish2 the ZapBench ids are in "zapbenchId".' +
    (available === undefined ? '' : ` This table has: ${available || '(none)'}.`)
  )
}

/**
 * A cell as a whole number, or `undefined` for one that is not.
 *
 * `numericCell` is the existing reader for "this cell as a number" — it already handles the
 * null/blank/boolean cases and the numeric-string one, which is what nothing says a backend does
 * not publish an integer property as. What is added here is only the *whole number* rule.
 *
 * Deliberately **not** `core/ids.ts`' `idText`/`numericId`: those are the one definition of a
 * *neuron* id, and a ZapBench cell index is not one. Borrowing them would say it was, which is
 * the second-spelling hazard invariant 8 is about, pointed the other way.
 */
function readId(cell: CellValue): number | undefined {
  const value = numericCell(cell)
  return value !== undefined && Number.isInteger(value) ? value : undefined
}

export const neuronTracesNode = packNode({
  type: 'zapbench:neuronTraces',
  // Built in until it moved into this pack; files saved before then name it so.
  formerTypes: ['zapbench.neuronTraces'],
  label: 'Neurons to ZapBench Traces',
  category: 'query',
  cardWidth: 300,
  description:
    'Calcium-imaging traces from ZapBench, as a matrix, for the fish2 neurons that carry a ' +
    '`zapbenchId`.',
  guide:
    'Fetches the ZapBench calcium traces for the neurons in a fish2 table that have a zapbenchId, as a matrix for a Heatmap or Reduce Matrix. ' +
    'Reads are priced in 512-cell blocks (about 16 MiB each over the whole recording); pick a Condition to make them smaller.',
  cost: 'expensive',
  // The session cache in `data/zapbench/traces.ts` is in memory, not `loadCachedTable`'s
  // IndexedDB layer, so this deliberately does not declare `dataCache`: the Clear Cache button
  // names a persistent copy there is none of. `ctx.refresh` is still honoured.

  inputs: [{ id: 'in', label: 'Neurons', type: T.table() }],
  outputs: [{ id: 'traces', label: 'Matrix', type: T.matrix() }],

  params: [
    {
      id: 'idColumn',
      kind: 'column',
      label: 'ZapBench ID',
      from: 'in',
      default: ZAPBENCH_ID_COLUMN,
      /*
       * `ColumnParam.excludeIds` is documented for a picker that wants a *label*; this is a
       * third use of it — blocking rule 3's likeliest substitution on a picker that wants
       * numeric ids, `neuronId` being the first `str` column on every neuron schema. It only
       * blocks that one, which is why the range refusal below is the guard that actually
       * catches a wrong column.
       */
      excludeIds: true,
      help: 'The column holding each neuron’s ZapBench cell id, e.g. zapbenchId on fish2. Only some fish2 neurons have one; `Unmatched neurons` decides what happens to the rest.',
    },
    {
      id: 'labelColumn',
      kind: 'column',
      label: 'Label by',
      from: 'in',
      default: 'neuronId',
      help: 'The column naming each matrix row. Heatmap filters and Reduce Matrix use these names.',
    },
    {
      id: 'condition',
      kind: 'enum',
      label: 'Condition',
      default: WHOLE_RECORDING_ID,
      options: CONDITION_OPTIONS,
      help: 'Which stimulus block to read. One timestep is removed at each end, as ZapBench does. One condition downloads much less data than the whole recording.',
    },
    {
      id: 'unmatched',
      kind: 'enum',
      label: 'Unmatched neurons',
      default: 'drop',
      options: TRACE_UNMATCHED_OPTIONS,
      help: 'What to do with neurons that have no ZapBench id. Keep them to keep all input rows, for example for a join. With “Keep, as zeros”, you cannot tell them apart from recorded neurons that were silent.',
    },
    {
      id: 'product',
      kind: 'enum',
      label: 'Values',
      default: 'traces',
      advanced: true,
      // Spread because `EnumOption[]` is mutable and the table is readonly; the extra `unit`
      // key rides along harmlessly, which is the point of the table carrying it.
      options: [...TRACE_PRODUCTS],
      help: 'Which released array to read. Both have identical shape and chunking.',
    },
  ],

  /*
   * Both exact before anything runs. A matrix carries no schema, and the long table's columns
   * are named here rather than by the data — so nothing downstream waits for a run.
   */
  // Exact before anything runs: a matrix carries no schema, so nothing downstream waits on a run.
  inferOutputs: () => ({ traces: T.matrix() }),

  validate: (ctx) => {
    const issues: string[] = []
    const idColumn = ctx.column('idColumn')
    /*
     * Nothing here about an *unset* picker: `validateColumnParams` runs for every node on every
     * graph mutation and already says `No columns available for "ZapBench ID"`, and for the
     * substitution case it even names what rule 3 picked (`Column "zapbenchId" is gone — using
     * "type"`). What it cannot say is the case below, where the resolved column exists and is
     * simply not the one this node is about — a column somebody chose by hand.
     */
    if (idColumn && idColumn !== ZAPBENCH_ID_COLUMN) {
      issues.push(
        `Reading ZapBench ids from "${idColumn}". On fish2 they are in "zapbenchId", so ` +
          `check that this is the column you meant.`,
      )
    }
    const condition = String(ctx.params.condition)
    if (!conditionWindow(condition)) issues.push(noSuchCondition(condition))
    return issues
  },

  evaluate: async (ctx) => {
    const input = ctx.input('in')
    if (!isTableValue(input)) throw new Error('Neurons input is not a table')

    const idColumnName = ctx.column('idColumn')
    if (!idColumnName) {
      throw new Error(noIdColumn(input.schema.columns.map((c) => c.name).join(', ')))
    }
    const conditionName = String(ctx.params.condition)
    const window = conditionWindow(conditionName)
    if (!window) throw new Error(noSuchCondition(conditionName))

    const ids = getColumn(input, idColumnName)
    const labelColumnName = ctx.column('labelColumn')
    const labels = labelColumnName ? getColumn(input, labelColumnName) : undefined
    // Each row's neuron, recorded beside its label: the ZapBench id is another numbering.
    const neurons = findColumn(input.schema, ID_COLUMN_NAME)
      ? getColumn(input, ID_COLUMN_NAME)
      : undefined

    /*
     * One pass, one array. A row without an id is a neuron nobody matched to the functional
     * recording — the ordinary state of most of fish2 — so what happens to it is the
     * `Unmatched neurons` decision rather than a fixed rule; a row whose value is not a whole
     * number is counted *separately* either way, because that says the column is not what it
     * looks like rather than that a match is missing.
     *
     * `lo`/`hi` are tracked here rather than derived afterwards because they are only wanted for
     * the refusal below, and `Math.min(...ids)` over a 70,000-row fish2 table is a spread
     * argument list.
     */
    const unmatched = readTraceUnmatched(ctx.params.unmatched)
    const fill = matrixFill(unmatched)
    /*
     * One pass, one array, and the fetch slot pushed onto the entry as it is made. `columns` is
     * the request and `at` is where that row's values land in the reply — which is no longer the
     * output's row order once unmatched rows sit between them. Derived in a second walk this was
     * a `Map` keyed by a dense array index and a `matched` counter that nothing tied to
     * `columns.length`.
     */
    const neuronAt = (row: number) => idText(neurons?.[row] ?? null)
    const selected: Array<{
      id: number | null
      label: string
      neuron: string | null
      at?: number
    }> = []
    const columns: number[] = []
    let unparsed = 0
    for (let row = 0; row < ids.length; row++) {
      const cell = ids[row]!
      const id = readId(cell)
      const text = labels?.[row]
      const label = text === null || text === undefined ? '' : String(text)
      if (id === undefined) {
        if (cell !== null && cell !== '') unparsed += 1
        if (unmatched === 'drop') continue
        /*
         * No id to fall back to, so the row number stands in — a blank would collide with every
         * other blank on an axis the Heatmap filters, which is the same reason the matched
         * branch below falls back at all. One-based, because it names a row of the input table
         * as a reader would count it.
         */
        selected.push({ id: null, label: label || `row ${row + 1}`, neuron: neuronAt(row) })
        continue
      }
      const column = traceColumnOf(id)
      /*
       * The refusal `traces.ts`' header argues for, and it is a refusal rather than a skip: an
       * id this cannot place means the wrong column was wired, not one bad row. Both numbers are
       * named because that is the whole diagnosis — a fish2 bodyId is around 10^8 against a
       * ceiling of 71,721, four orders of magnitude, which the reader can see at a glance.
       *
       * The range is measured here, off the hot path, rather than carried as a running min/max
       * on every row — and it reports the **whole column's** range rather than a prefix of it.
       *
       * **Unaffected by `Unmatched neurons`, deliberately.** An out-of-range integer is a wrong
       * column, not a missing match, so folding it into the kept branch would turn wiring
       * `bodyId` into a silent matrix of nothing — the exact failure the check exists for.
       */
      if (column === undefined) {
        let lo = Infinity
        let hi = -Infinity
        for (const other of ids) {
          const value = readId(other)
          if (value === undefined) continue
          lo = Math.min(lo, value)
          hi = Math.max(hi, value)
        }
        throw new Error(
          `"${idColumnName}" holds values from ${lo.toLocaleString()} to ${hi.toLocaleString()}, ` +
            `which are not ZapBench cell ids. This release has ${TRACE_COLUMNS.toLocaleString()} ` +
            `cells, numbered 1 to ${TRACE_COLUMNS.toLocaleString()}. On fish2, set ` +
            `\`ZapBench ID\` to "zapbenchId"; a bodyId will not work.`,
        )
      }
      // A blank label would collide with every other blank on an axis the Heatmap filters, so
      // the id is the fallback rather than an empty string.
      selected.push({
        id,
        label: label || String(id),
        neuron: neuronAt(row),
        at: columns.length,
      })
      columns.push(column)
    }

    /*
     * Thrown whatever `Unmatched neurons` says: with nothing matched there is no trace data
     * behind the answer at all, and a matrix of nothing but gaps is not a result to hand on.
     */
    if (columns.length === 0) {
      throw new Error(
        `No neuron in this table has a ZapBench id in "${idColumnName}". ` +
          `Only some fish2 neurons have one. Filter for rows that do, or check \`ZapBench ID\`.`,
      )
    }

    const steps = windowLength(window)
    const cells = selected.length * steps

    /*
     * One flat `Float64Array`. This used to be priced at four times the shape, because the node
     * also built a long table of four `CellValue[]` columns and that was always the binding
     * constraint; with the table gone the ceiling is the matrix's own and about four times
     * further out.
     */
    refuseIfOverCrashFloor(`A ${selected.length} × ${steps} trace matrix`, cells * 8)

    // Priced by the reader, which alone knows the layout; worded by `traceCostWarning`.
    const announceCost = (cost: TraceCost) => {
      const warning = traceCostWarning(columns.length, cost)
      if (warning) ctx.warn(warning)
    }

    /*
     * One sentence, because two counted the same rows twice: the total without an id *includes*
     * the unparseable ones, so a table with one `n/a` used to raise both "1 row holds something
     * that is not a whole number" and "1 of 3 neurons have no ZapBench id".
     *
     * Said whichever way the param goes — keeping them is not a reason to stop mentioning them.
     * A kept-and-blank matrix looks exactly like a matrix of measurements until somebody
     * aggregates it, and a kept-and-zero one does not even look different then.
     */
    // `columns.length >= 1` by here — the throw above guarantees it.
    const without = ids.length - columns.length
    if (without > 0) {
      const tail =
        unmatched === 'drop'
          ? 'and are left out'
          : unmatched === 'null'
            ? 'and are kept with no values'
            : 'and are kept as zeros, which look like real measurements to anything downstream'
      ctx.warn(
        `${without.toLocaleString()} of ${ids.length.toLocaleString()} neurons carry no ` +
          `ZapBench id in "${idColumnName}" ${tail}` +
          (unparsed > 0
            ? ` (${unparsed.toLocaleString()} hold something that is not a whole number)`
            : '') +
          `; ${columns.length.toLocaleString()} have one.`,
      )
    }

    const product = readProduct(ctx.params.product)
    const result = await fetchTraces({
      product,
      columns,
      window,
      signal: ctx.signal,
      onProgress: ctx.progress,
      onCost: announceCost,
      refresh: ctx.refresh,
    })

    /*
     * Scattered per row rather than `set` wholesale, because unmatched rows sit between the
     * fetched ones and the fetched block is in request order. A `Float64Array` starts zeroed, so
     * `zero` is the absence of work and only `blank` writes anything into a gap.
     */
    const values = new Float64Array(cells)
    for (let row = 0; row < selected.length; row++) {
      const at = selected[row]!.at
      if (at === undefined) {
        // A `Float64Array` starts zeroed, so `zero` is the absence of work.
        if (fill !== 0) values.fill(fill, row * steps, (row + 1) * steps)
        continue
      }
      values.set(result.values.subarray(at * steps, (at + 1) * steps), row * steps)
    }

    const stepNames = stepLabels(window)
    const matrix = makeMatrix(
      selected.map((entry) => entry.label),
      stepNames,
      values,
      traceValueLabel(product, conditionName),
    )
    if (!neurons) return { traces: matrix }
    // Timesteps name no neuron, though `0`, `1`, `2` would read as ids: their lines are null.
    const rows = neuronLines(selected.map((entry) => entry.neuron))
    return {
      traces: withLines(matrix, { rows, cols: neuronLines(stepNames.map(() => null)) }),
    }
  },
})
