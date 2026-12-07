/**
 * The table transforms, in pandas.
 *
 * With one exception, noted where it sits: `Select One` steps through geometry as well as rows,
 * so its emitter branches on the input's kind and slices a navis `NeuronList` where pandas is
 * not what is being carried. It lives here because it is a transform and because a module of
 * one emitter is worse than a sentence saying why this one is not pandas.
 *
 * These are the emitters where a faithful translation is genuinely reachable, so the standard
 * here is higher than elsewhere: where Coda's semantics differ from pandas' default, the cell
 * says so in code rather than in a comment. Three of those differences cost a row count if
 * missed, and each is marked at the point it is handled:
 *
 *  - `Join` keeps the **first** matching right row, where `merge` multiplies.
 *  - `Group By` buckets nulls as a key, where `groupby` drops them.
 *  - `Sort` puts nulls last in **both** directions, where `sort_values` follows the direction.
 */

import {
  FILTER_TABLE_DEFAULT_OP,
  LABEL_COLUMN_NAME,
  aggColumnName,
  combineLayout,
  combinePlan,
  keepsUnmatchedRight,
  renameMapping,
} from '../../../nodes/lib/tableOps'
import { unpivotPlan } from '../../../nodes/lib/tableOps'
import { readUnpivotSpec } from '../../../nodes/table/unpivot'
import { decodeRenames } from '../../../nodes/lib/renames'
import { readAttach } from '../../../nodes/transform/attachAttributes'
import { readSelection } from '../../../nodes/lib/selectNeurons'
import { volumeColumnName } from '../../../nodes/lib/pointsInMeshes'
import { edgePlanRefusal, groupColumns, readPlan } from '../../../nodes/lib/synapseEdges'
import { carryable } from '../../../nodes/lib/carryParams'
import { ID_COLUMN_NAME, ID_PATTERN } from '../../../core/ids'
import { asFrame } from '../../neutral'
import type { ReduceStat } from '../../../nodes/lib/matrixReduce'
import {
  readReduceOptions,
  reduceColumnName,
  reducedAxisIsNeurons,
} from '../../../nodes/lib/matrixReduce'
import type { AggFn } from '../../../nodes/lib/tableOps'
import type { ParamValues } from '../../../core/node'
import type { CellValue } from '../../../core/values'
import type { DType } from '../../../core/types'
import { NUMERIC_DTYPES } from '../../../core/types'
import { decodeSetters, disabledEditNote, editPlan } from '../../../nodes/lib/tableEdits'
import { usesRegex } from '../../../nodes/lib/tableFilter'
import { filterMasks } from './tableFilters'
import { carryLines } from './common'
import {
  pyIsoText,
  pyList,
  pyStr,
  pyTimeBucket,
  pyTimesAsText,
  pyTimestamp,
  pyValue,
} from '../py'
import { registerEmitter } from '../registry'
import type { EmitContext } from '../types'
import { COMPARISON, dtypeOf, timeColumnsOf } from '../../neutral'
import type { StackPlan } from '../../plans/stack'
import { stackPlan } from '../../plans/stack'
import type { FilterComparison, SortNote } from '../../plans/table'
import {
  filterComparison,
  filterTablePlan,
  groupByPlan,
  joinPlan,
  normalizePlan,
  pivotPlan,
  qualifyIdsPlan,
  relabelPlan,
  samplePlan,
  selectPlan,
  sortPlan,
  tablePointsPlan,
} from '../../plans/table'

/** `df['col']` where the name is safe, `df[...]` otherwise — both are one idiom in pandas. */
export function col(frame: string, name: string): string {
  return `${frame}[${pyStr(name)}]`
}

// ---------------------------------------------------------------------------
// Attach Attributes
// ---------------------------------------------------------------------------

/**
 * `Attach Attributes`: the columns of a table written onto whatever the geometry is here.
 *
 * Two arms, because **a synapse cloud is a frame** where skeletons and meshes are a
 * `NeuronList`: `set_neuron_attributes` on a frame raises, and a frame's columns cannot be set
 * on a neuron. `asFrame` is the predicate, shared with `stackPlan`, which faces the same split
 * for the same reason — `docs/export.md`'s rule that a decision with no language in it belongs
 * above both emitters.
 *
 * The list arm is the same `carryLines` the `Carry fields` param emits: this node is that param
 * with the key picked rather than fixed, and the cell should be the same cell.
 *
 * **The list arm diverges from the canvas, and the divergence is navis' data model rather than
 * this cell's.** `set_neuron_attributes` writes onto the neuron objects, and a `NeuronList`
 * shares them, so the attributes appear on the input list as well — where Coda's node leaves its
 * input untouched and publishes a new value. A deep copy to avoid that would duplicate every
 * skeleton in the scene, so the note says it instead. Neither the frame arm nor R has the
 * problem, both copying on write.
 */
registerEmitter('neuron.attachAttributes', (ctx) => {
  const geometry = ctx.wired('in')
  const frame = ctx.wired('table')
  const out = ctx.output('out')
  const { key, columns } = readAttach(ctx, ctx.schema('table'))
  const taken = columns.filter((name) => carryable(name, key))

  if (asFrame(ctx.inputType('in'))) {
    ctx.require('pandas')
    if (taken.length === 0) return [`${out} = ${geometry}`]
    /*
     * `map` off an indexed right frame rather than `merge`, which is what the first version
     * wrote and what pandas makes needlessly hard: a merge suffixes a colliding column `_x`/`_y`
     * where Coda writes *over* it, and appends where Coda keeps the overwritten column's slot,
     * so reproducing the rule cost a pre-drop, a key-drop and a full reindex. **Assigning to an
     * existing column does both for free** — pandas keeps its position — and a key missing from
     * the right gives `NaN`, which is the left join.
     *
     * Columns are subset *before* `drop_duplicates`, which is the whole-frame copy: with this
     * node's every-column default the frame can be a 165k-row neuron table.
     */
    return [
      `_right = ${frame}[${pyList([key, ...taken])}]`,
      // `keep='first'` is `joinTables`' rule: the side being matched into is deduplicated by
      // key, first occurrence winning, so a neuron listed twice annotates from the same row the
      // canvas used.
      `_right = _right.drop_duplicates(subset=${pyStr(key)}, keep='first').set_index(${pyStr(key)})`,
      `${out} = ${geometry}.copy()`,
      ...taken.map(
        (name) => `${col(out, name)} = ${col(out, ID_COLUMN_NAME)}.map(_right[${pyStr(name)}])`,
      ),
    ]
  }

  return [
    ...ctx.note(
      'navis keeps attributes on the neuron objects and a `NeuronList` shares them, so ' +
        'these columns appear on the input list too. On the canvas this node leaves its ' +
        'input untouched.',
    ),
    `${out} = ${geometry}`,
    ...carryLines(ctx, out, frame, taken, key),
  ]
})

// ---------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------

/**
 * A Coda filter operator as a pandas boolean mask over `frame[column]`.
 *
 * Here rather than inline in the emitter below because `net.filter` asks the same question of a
 * network's node attributes and offers the same operator list — `opsForDType` is one table on
 * the canvas, and two spellings of it in the exporters is how `!=` comes to keep null rows in a
 * notebook and drop them in an R Markdown.
 *
 * **Everything a caller must say is in the return value**, which is why it is a union rather
 * than a string plus a mutable out-param. The first shape of this returned `string | undefined`
 * and took a `notes` array: `net.filter` then passed `[]` and silently dropped the regex caveat
 * `core.filterTable` prints, and flattened two failure reasons into whichever message it
 * happened to pick. Both are the divergence this extraction exists to prevent, arriving with
 * the first second caller — so dropping a note is now a deliberate destructuring omission and
 * the reason is carried rather than re-derived.
 */
export type FilterMask =
  { mask: string; notes: readonly string[] } | { mask?: undefined; reason: string }

export function pyFilterMask(frame: string, comparison: FilterComparison): FilterMask {
  const { column: name, op, value: raw, numeric, keepsNull, instant, time } = comparison
  const c = col(frame, name)
  // What a text operator reads: a time as its ISO text, as the canvas does (`rowPredicate`).
  const text = time ? `${pyIsoText(c)}.fillna('')` : `${c}.fillna('').astype(str)`
  const ok = (mask: string, notes: readonly string[] = []): FilterMask => ({ mask, notes })
  switch (op) {
    // A time has no empty text, only a missing value.
    case 'isEmpty':
      return ok(time ? `${c}.isna()` : `${c}.isna() | (${c} == '')`)
    case 'notEmpty':
      return ok(time ? `${c}.notna()` : `${c}.notna() & (${c} != '')`)
    case 'isTrue':
      return ok(`${c}.astype('boolean').fillna(False)`)
    case 'isFalse':
      return ok(`~${c}.astype('boolean').fillna(True)`)
    case 'contains':
      return ok(`${text}.str.contains(${pyStr(raw)}, regex=False)`)
    case 'notContains':
      return ok(`~${text}.str.contains(${pyStr(raw)}, regex=False)`)
    case 'startsWith':
      return ok(`${text}.str.startswith(${pyStr(raw)})`)
    case 'endsWith':
      return ok(`${text}.str.endswith(${pyStr(raw)})`)
    case 'matches':
      return ok(`${text}.str.contains(${pyStr(raw)}, regex=True)`, [
        'Coda matches this regex with JavaScript semantics and pandas uses Python `re`. ' +
          'The two agree on ordinary patterns and differ on lookbehind and named groups.',
      ])
    default: {
      const operator = COMPARISON[op]
      if (!operator) return { reason: `Unknown filter operator "${op}".` }
      if (numeric) {
        const target = Number(raw)
        if (!Number.isFinite(target)) return { reason: `"${raw}" is not a number.` }
        const compared = `${c} ${operator} ${pyValue(target)}`
        // The plan says whether the canvas keeps a missing cell (`keepsNull`); pandas keeps one
        // under `!=` and drops it under everything else, so the mask is guarded only where the
        // two disagree — `== 0` and `!= 0`, since the canvas reads a null as 0.
        if (keepsNull === (op === 'ne')) return ok(compared)
        return ok(keepsNull ? `${c}.isna() | (${compared})` : `${c}.notna() & (${compared})`)
      }
      // A time column against the typed instant. pandas reads `NaT` as the canvas reads a
      // missing time — kept by `!=` alone — so the mask needs no guard.
      if (instant !== undefined) return ok(`${c} ${operator} ${pyTimestamp(instant)}`)
      // A text comparison in Coda reads a null cell as the empty string, so `!= x` keeps the
      // unlabelled rows. pandas would drop them, which silently shrinks the result.
      return ok(`${c}.fillna('').astype(str) ${operator} ${pyStr(raw)}`)
    }
  }
}

/**
 * A condition whose column's type was not known at export — an upstream that had not run, a file
 * whose footer the canvas had not read — which is what decides whether `≥ 2` compares numbers or
 * text. The cell asks the column itself when it runs, the one place the answer is: a numeric
 * threshold compared as text keeps plausible, wrong rows and says nothing.
 */
function unknownDtypeMask(frame: string, params: ParamValues, column: string): FilterMask {
  const [asNumber, asText] = (['f64', 'str'] as const).map((dtype) =>
    pyFilterMask(frame, filterComparison(params, column, dtype, FILTER_TABLE_DEFAULT_OP)),
  )
  const untimed = numberOrText(frame, column, asNumber!, asText!)
  // A table file's timestamp is the commonest column whose type is not known at export: asked of
  // the column too, or it is compared as `astype(str)`'s spelling rather than as an instant.
  const timed = filterComparison(params, column, 'time', FILTER_TABLE_DEFAULT_OP)
  // `is empty` needs no branch: a datetime compared with '' is simply unequal in pandas.
  if (timed.op === 'isEmpty' || timed.op === 'notEmpty') return untimed
  const asTime = pyFilterMask(frame, timed)
  if (asTime.mask === undefined || untimed.mask === undefined || asTime.mask === untimed.mask) {
    return untimed
  }
  return {
    mask: `(${asTime.mask}) if pd.api.types.is_datetime64_any_dtype(${frame}[${pyStr(column)}]) else (${untimed.mask})`,
    notes: untimed.notes,
  }
}

function numberOrText(
  frame: string,
  column: string,
  asNumber: FilterMask,
  asText: FilterMask,
): FilterMask {
  // One mask where the two readings agree — `is empty` asks the same of either.
  if (asNumber.mask === undefined || asNumber.mask === asText.mask) return asText
  if (asText.mask === undefined) return asNumber
  return {
    mask: `(${asNumber.mask}) if pd.api.types.is_numeric_dtype(${frame}[${pyStr(column)}]) else (${asText.mask})`,
    notes: asText.notes,
  }
}

registerEmitter('core.filterTable', (ctx) => {
  const src = ctx.wired('in')
  const plan = filterTablePlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.require('pandas')
  const out = ctx.output('out')
  // Below a Link Table nothing is read here: `CodaTableFile.where` carries the same mask to the
  // file's reads (`data/files/filters.ts` on the canvas).
  const file = ctx.inputType('in')?.kind === 'tableFile'
  const frame = file ? 'df' : src
  const built = dtypeOf(ctx, 'in', plan.column)
    ? pyFilterMask(frame, plan)
    : unknownDtypeMask(frame, ctx.params, plan.column)
  if (built.mask === undefined) return ctx.todo(built.reason)

  const lines = built.notes.flatMap((note) => ctx.note(note))
  lines.push(
    file
      ? `${out} = ${src}.where([${pyStr(plan.column)}], lambda df: ${built.mask})`
      : `${out} = ${src}[${built.mask}]`,
  )
  return lines
})

/**
 * Split Neurons, refused — and this is the refusal `docs/export.md`' policy exists for, because
 * both halves of it were measured rather than recalled.
 *
 * The node filters **the attribute table a collection carries**, and a navis `NeuronList` has no
 * such table. Two findings, from navis 2.0.0-rc.1 and neuprint-python 0.6.3 with both installed:
 *
 *  - `neu.fetch_skeletons` — the call the Skeletons cell makes — attaches **no connectome
 *    metadata at all**. It reads SWCs, optionally with synapses, and that is the whole of it. So
 *    `type`, `status`, `size` and a Stack Neurons `source` column simply are not there.
 *  - `NeuronList.summary()` looks like the missing frame and is a trap: its columns are `type`,
 *    `name`, `id`, `n_nodes`, `n_connectors`, `n_branches`, `n_leafs`, `cable_length`, `soma`,
 *    `units`, and **`type` holds `'navis.Skeleton'`** — the neuron class, not the cell type. A
 *    `type matches LC4.*` row compiled against it matches nothing, in silence, which is the worst
 *    shape a translation can take: a cell that runs and hands back an empty half.
 *
 * `cable_length` is the near miss worth naming: it exists, and it is in the neuron's own units,
 * where Coda's `cableLength` is normalised nanometres off the connectome query. Emitting it would
 * compare a number to a threshold measured on a different scale. The five names navis computes
 * for itself are `NAVIS_RESERVED`, shared with the emitter that *writes* attributes, so the two
 * cannot come to disagree about a data model measured once.
 *
 * **One case has since stopped being refused on the canvas, and this cell says so rather than
 * guessing.** `Skeletons` and `Meshes` grew a `Carry fields` control, and their emitters write
 * carried columns onto the neurons with `set_neuron_attributes(..., register=True)` — which puts
 * them in `summary()`, the very frame this refusal says is not there. So a split whose every
 * filtered field was carried upstream *is* expressible, as `nl[mask]` over
 * `nl.summary()[column]`. What this emitter cannot know is which of the columns on its wire were
 * carried and which came from the fetch: the inferred schema shows both, identically. Guessing
 * wrong writes a cell that runs and returns an empty half, which is the failure this refusal
 * exists to avoid — so the TODO names the control and leaves the choice to the reader.
 *
 * So the cell says what to do instead. Both remedies are real: filtering the neuron table *before*
 * the Skeletons or Meshes cell is the same answer on the canvas, and `nl[mask]` is the indexing
 * this node would use — a `NeuronList` takes a boolean list, numpy array or Series, checked by
 * running it. The R side **does** emit, because nat keeps a data.frame beside the neurons; that
 * asymmetry is forced by the libraries rather than chosen, and `docs/export.md` records it.
 */
registerEmitter('neuron.splitNeurons', (ctx) => {
  const src = ctx.wired('in')
  return ctx.todo(
    'Split Neurons filters the attribute table that comes with a set of skeletons or meshes, ' +
      'and a navis NeuronList has none: `fetch_skeletons` attaches no connectome metadata, and ' +
      'the `type` column of `NeuronList.summary()` is the neuron class (`navis.Skeleton`), ' +
      'not the cell type. A filter on it would silently match nothing. If the fields you split on were brought along by `Carry fields` on the ' +
      'Skeletons or Meshes node, they *are* registered on the neurons and ' +
      '`nl[nl.summary()[column] == value]` works. Otherwise filter the neuron table above the ' +
      'Skeletons cell, or merge your neuron ' +
      `frame onto \`[n.id for n in ${src}]\` and index the list with the mask: ` +
      `\`${ctx.output('matched')} = ${src}[mask.to_numpy()]\`, ` +
      `\`${ctx.output('rest')} = ${src}[~mask.to_numpy()]\`.`,
  )
})

// ---------------------------------------------------------------------------
// Select Neurons
// ---------------------------------------------------------------------------

/**
 * `Select Neurons`: the geometry whose ids a frame names, as a boolean index over the list.
 *
 * The opposite outcome from its `Split Neurons` neighbour above, and for one reason: that node
 * filters the *attribute table* a collection carries, which a navis `NeuronList` does not have,
 * where this one matches on `Neuron.id` — which every navis neuron has and which is the same
 * thing the canvas matches on (`nodes/lib/selectNeurons.ts`, and invariant 8). So the cell needs
 * nothing that was not fetched, and `nl[mask]` is the indexing the node itself would use.
 *
 * **`str` on both sides is load-bearing**, and the cast is `coda_ids`' rule rather than
 * `astype(str)`. That helper's own docstring names the failure: a column pandas widened to
 * `float64` for one null prints as `'10001.0'`, and `'nan'` arrives as a four-letter string —
 * so an integer column goes through `Int64` first, which is exact to eighteen digits. The helper
 * itself is not called here because every one of its call sites applies it to the emitter's *own*
 * output; this frame belongs to an upstream cell, and retyping somebody else's binding in place
 * would reach every other cell that reads it.
 *
 * The dtype is known at emit time, so the branch costs nothing and removes the need for a note:
 * a `str` column is already exact, and a numeric one is made exact rather than warned about.
 */
registerEmitter('neuron.selectNeurons', (ctx) => {
  const src = ctx.wired('in')
  const frame = ctx.wired('neurons')
  const out = ctx.output('out')
  const column = readSelection(ctx)
  const ids = `${ctx.name}_ids`
  /*
   * `Int64` before `string` only where the column really is a number. On a column of text it
   * would raise, and on an unknown dtype — a Raw Cypher result — the honest assumption is that
   * whatever it holds is already the text the canvas held.
   */
  const dtype = dtypeOf(ctx, 'neurons', column)
  const exact = dtype && NUMERIC_DTYPES.includes(dtype) ? `.astype('Int64')` : ''
  return [
    `${ids} = set(${col(frame, column)}.dropna()${exact}.astype('string'))`,
    /* A neuron named by the frame with nothing in the list is simply absent, which is the
       canvas' rule — it counts them and warns rather than refusing. Nothing to emit for that. */
    `${out} = ${src}[[str(n.id) in ${ids} for n in ${src}]]`,
  ]
})

/**
 * Points in Volumes: `navis.in_volume`, once per shell, folded by the node's own rules.
 *
 * The faithful route and a genuinely short cell, which is the opposite of its `Split Neurons`
 * neighbour above — there the refusal is that a navis `NeuronList` has no attribute table to
 * filter, here both operands are exactly what navis takes: a frame of coordinates and a
 * `Volume`, which is what `neuron.roiMeshes` already emits (`navis.interfaces.neuprint.fetch_roi`
 * returns `Volume.from_object(ob, name=roi)`, so the names the column is filled with are the
 * region names and not indices — read off the installed source rather than recalled).
 *
 * `coda_in_volumes` carries the loop and the first-wins rule; see it for why every volume is
 * tested. What stays here is the pair of ports and the two divergences, and both are notes
 * rather than refusals because the *answer* is the same question honestly asked:
 *
 * - **The containment test is a different implementation.** navis goes through ncollpyde and
 *   the canvas casts a BVH ray, so a point on a face — or any point at all in a surface that is
 *   not closed — is each library's own answer rather than a shared one.
 * - **The overlap count is returned rather than warned.** A notebook has no status bar, so the
 *   number the canvas puts in a warning is bound to a name and printed.
 */
registerEmitter('neuron.pointsInVolumes', (ctx) => {
  const points = ctx.wired('points')
  const volumes = ctx.wired('volumes')
  const name = volumeColumnName(ctx.params)
  const inside = ctx.output('inside')
  const outside = ctx.output('outside')
  // `ctx.name`-scoped, as the R emitter's `_split` is: a bare `_overlapping` is a
  // document-level global that a second Points in Volumes node would silently reuse.
  const labelled = `${ctx.name}_labelled`
  const overlapping = `${ctx.name}_overlapping`

  ctx.require('navis')
  ctx.helper('coda_in_volumes')
  return [
    ...ctx.note(
      'navis tests containment with ncollpyde, and Coda casts a ray through a bounding ' +
        'volume hierarchy. They agree on any closed mesh, except for points exactly on a face ' +
        'and any point in a mesh that is not watertight, where the results can differ.',
    ),
    `${labelled}, ${overlapping} = coda_in_volumes(${points}, ${volumes}, ${pyStr(name)})`,
    `${inside} = ${labelled}[${labelled}[${pyStr(name)}].notna()].reset_index(drop=True)`,
    `${outside} = ${labelled}[${labelled}[${pyStr(name)}].isna()].reset_index(drop=True)`,
    ``,
    `print(f"{len(${inside})} points inside · {len(${outside})} outside · "`,
    `      f"{${overlapping}} in more than one volume")`,
  ]
})

/**
 * Synapses to Edges: the fold, in `coda_synapse_edges`.
 *
 * Nothing here is a divergence — pandas can say every rule this node has — so the cell is the
 * call, the two counts the canvas warns about, and no note. What it *does* have to get right is
 * the column names, which come through `readPlan` rather than off `ctx.params`: invariant 5's
 * corollary for an emitter, and with five column pickers on this node it is five chances to
 * write a name the run never used. The refusal is `edgePlanRefusal`'s for the same reason one
 * layer over — the canvas says this in the same words.
 */
registerEmitter('neuron.synapseEdges', (ctx) => {
  const src = ctx.wired('in')
  const plan = readPlan(ctx)
  const refusal = edgePlanRefusal(plan)
  if (refusal !== undefined) return ctx.todo(refusal)
  const out = ctx.output('out')
  const dropped = `${ctx.name}_dropped`
  const unoriented = `${ctx.name}_unoriented`

  ctx.require('pandas')
  ctx.helper('coda_synapse_edges')
  return [
    `${out}, ${dropped}, ${unoriented} = coda_synapse_edges(`,
    `    ${src},`,
    `    ${pyValue(plan.source)},`,
    `    ${pyValue(plan.target)},`,
    `    ${pyValue(plan.sourceType)},`,
    `    ${pyValue(plan.targetType)},`,
    `    ${pyValue(plan.polarity)},`,
    `    ${pyList(groupColumns(plan))},`,
    `)`,
    ``,
    // The canvas raises both as warnings; a notebook has no status bar, so they are printed —
    // `coda_in_volumes`' arrangement at the cell one node upstream.
    `print(f"{len(${out})} connections · {${dropped}} synapses with no id at one end · "`,
    `      f"{${unoriented}} with an unreadable polarity")`,
  ]
})

// ---------------------------------------------------------------------------
// Sort
// ---------------------------------------------------------------------------

const SORT_NOTES: Record<SortNote, string> = {
  textCollation:
    'Coda sorts text with numeric-aware collation, so "item2" comes before "item10". ' +
    'pandas compares strings codepoint by codepoint, which reverses that pair.',
}

registerEmitter('core.sort', (ctx) => {
  const src = ctx.wired('in')
  const plan = sortPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.require('pandas')
  const out = ctx.output('out')
  const { column: name, descending, limit } = plan

  const lines = plan.notes.flatMap((note) => ctx.note(SORT_NOTES[note]))

  // `na_position='last'` in both directions is Coda's rule: a null is absence, not an
  // extreme, so it does not migrate to the top when the sort is reversed.
  const args = [
    `by=${pyStr(name)}`,
    ...(descending ? ['ascending=False'] : []),
    "na_position='last'",
    "kind='stable'",
  ]
  lines.push(`${out} = ${src}.sort_values(${args.join(', ')})`)
  if (limit > 0) lines.push(`${out} = ${out}.head(${limit})`)
  return lines
})

// ---------------------------------------------------------------------------
// Select
// ---------------------------------------------------------------------------

registerEmitter('core.select', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('pandas')

  const plan = selectPlan(ctx)
  const out = ctx.output('out')
  if (plan.note !== undefined) return [...ctx.note(plan.note), `${out} = ${src}`]
  return [`${out} = ${src}[${pyList(plan.columns)}]`]
})

// ---------------------------------------------------------------------------
// Deduplicate
// ---------------------------------------------------------------------------

/** Coda's `keep` and pandas' are the same three answers; only `none` is spelled differently. */
const KEEP_ARG: Record<string, string> = { first: "'first'", last: "'last'", none: 'False' }

registerEmitter('core.dedupe', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('pandas')

  const out = ctx.output('out')
  const names = ctx.columns('columns')
  const keep = KEEP_ARG[String(ctx.params.keep)] ?? "'first'"
  // Omitted rather than passed as an empty list: `subset=[]` compares on *no* columns, which
  // makes every row a duplicate of the first. Absent is pandas' own "compare whole rows", which
  // is what an empty picker means here.
  const subset = names.length > 0 ? `subset=${pyList(names)}, ` : ''
  return [`${out} = ${src}.drop_duplicates(${subset}keep=${keep})`]
})

// ---------------------------------------------------------------------------
// Combine Columns
// ---------------------------------------------------------------------------

registerEmitter('core.combineColumns', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const columns = ctx.columns('columns')
  const into = String(ctx.params.into).trim()
  const sourceColumn = String(ctx.params.sourceColumn).trim()
  if (!into || columns.length === 0) {
    // Not configured, and the node passes its input through in exactly that case.
    return [`${out} = ${src}`]
  }

  ctx.require('pandas')
  ctx.helper('coda_combine')

  /*
   * A column already holding the result's name is renamed rather than overwritten, which is the
   * node's own rule and pandas' opposite — `df['type'] = ...` replaces silently. Taken from
   * `combineLayout`, the same function the node's own halves use, rather than reconstructed by
   * diffing `combineSchema`'s output positionally — which bound this to two array-order facts
   * ("the result is appended last", "the source column is last") that nothing stated. Where the
   * input schema is unknown (downstream of a Pivot, say) there is nothing to predict and the
   * assignment simply lands as pandas would have it.
   */
  const inNames = ctx.schema('in')?.columns.map((c) => c.name) ?? []
  const layout = combineLayout(inNames, { columns, into, sourceColumn })
  const renames = inNames.flatMap((name, i) =>
    layout.renamed[i] === name ? [] : [`${pyStr(name)}: ${pyStr(layout.renamed[i]!)}`],
  )
  // A time combined into text is written as the canvas writes it (`cellText`).
  const textResult =
    combinePlan(ctx.schema('in'), { columns, into, sourceColumn })?.dtype === 'str'
  const from = textResult ? pyTimesAsText(src, timeColumnsOf(ctx, 'in', columns)) : src

  const lines = [
    renames.length > 0
      ? `${out} = ${src}.rename(columns={${renames.join(', ')}})`
      : `${out} = ${src}.copy()`,
    `${out}[${pyStr(into)}] = coda_combine(${from}, ${pyList(columns)})`,
  ]
  if (sourceColumn) {
    const name = layout.sourceName ?? sourceColumn
    lines.push(`${out}[${pyStr(name)}] = coda_combine(${src}, ${pyList(columns)}, source=True)`)
  }
  return lines
})

// ---------------------------------------------------------------------------
// Relabel
// ---------------------------------------------------------------------------

/**
 * One column rewritten through a mapping table.
 *
 * Every rule of it is inside `coda_relabel` rather than spelled out here, which is the opposite
 * of this file's usual standard and is deliberate: four of them are silent-wrong-answer rules —
 * first key wins, text matching, a null as its own key, "no match" told apart from "mapped to
 * nothing" — and inlining four `.where` clauses per Relabel node would put four copies of each
 * into a notebook with several. `coda_combine`'s call, one operation over.
 *
 * The one thing left here is the target name, taken from `relabelTarget` rather than written as
 * `into or column`: pandas would *overwrite* a column the typed name collides with, where Coda
 * suffixes. The helper's own `into or column` is the fallback for somebody calling it by hand.
 */
registerEmitter('core.relabel', (ctx) => {
  const src = ctx.wired('in')
  const map = ctx.wired('map')
  const plan = relabelPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.require('pandas')
  ctx.helper('coda_relabel')
  const out = ctx.output('out')
  const { column, keyColumn, valueColumn, unmatched, target } = plan
  return [
    `${out} = coda_relabel(${src}, ${pyStr(column)}, ${map}, ${pyStr(keyColumn)}, ` +
      `${pyStr(valueColumn)}, into=${pyStr(target)}, unmatched=${pyStr(unmatched)})`,
  ]
})

// ---------------------------------------------------------------------------
// Group By
// ---------------------------------------------------------------------------

/** `join` is absent on purpose: it is a callable rather than a pandas method name. */
const AGG_FUNCS: Record<Exclude<AggFn, 'join'>, string> = {
  sum: 'sum',
  mean: 'mean',
  min: 'min',
  max: 'max',
  count: 'size',
  countDistinct: 'nunique',
}

registerEmitter('core.groupBy', (ctx) => {
  const src = ctx.wired('in')
  const plan = groupByPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.require('pandas')
  const out = ctx.output('out')
  if (plan.aggregate.refusal !== undefined) return ctx.todo(plan.aggregate.refusal)
  const { by, bucket, bucketed, maybeTimes } = plan
  const { agg, values } = plan.aggregate
  // `Time bucket`: each time key grouped by its bucket, as a Series under the column's name, so
  // the column itself — which `Of columns` may also read — keeps its own times, as on the canvas.
  // A column whose type was not known at export is asked when the cell runs.
  const keys = by.map((c) => {
    const bucketedKey = `${pyTimeBucket(col(src, c), bucket)}.rename(${pyStr(c)})`
    if (bucketed.includes(c)) return bucketedKey
    if (!maybeTimes.includes(c)) return pyStr(c)
    return `(${bucketedKey} if pd.api.types.is_datetime64_any_dtype(${col(src, c)}) else ${pyStr(c)})`
  })
  // `join` lists a time as the canvas writes it (`cellText`), not `str`'s spelling.
  const frame = agg === 'join' ? pyTimesAsText(src, timeColumnsOf(ctx, 'in', values)) : src

  /*
   * `n` rides along with every aggregation, exactly as the node emits it — you almost always
   * want to know whether a mean came from 2 rows or 200. It counts rows, so *which* column it
   * sizes cannot matter: the first value column when there is one, and a key column for `count`,
   * which has none.
   */
  const aggs = [`n=(${pyStr(values[0] ?? by[0]!)}, 'size')`]
  if (agg === 'join') {
    // A callable, not a method name: pandas takes either in a named-aggregation tuple, and
    // Coda's rule about absences and empties is not one `', '.join` expresses.
    ctx.helper('coda_join')
  }
  // One named aggregation per value column, which is what `.agg(**kwargs)` is for — the
  // alternative, `.agg({col: fn})`, produces a frame whose columns keep their *source* names
  // and so disagrees with `<agg>_<column>` the moment there is more than one of them.
  for (const value of values) {
    const fn = agg === 'join' ? 'coda_join' : pyStr(AGG_FUNCS[agg as Exclude<AggFn, 'join'>])
    aggs.push(`${aggColumnName(agg, value)}=(${pyStr(value)}, ${fn})`)
  }

  return [
    // `dropna=False`: Coda buckets an unlabelled row under a null key rather than discarding
    // it, so the default would quietly drop every neuron with no type.
    `${out} = (`,
    `    ${frame}.groupby([${keys.join(', ')}], dropna=False)`,
    `    .agg(${aggs.join(', ')})`,
    `    .reset_index()`,
    `)`,
  ]
})

// ---------------------------------------------------------------------------
// Rename
// ---------------------------------------------------------------------------

/**
 * `rename(columns=...)` tolerates a name the frame does not carry, which is Coda's rule too —
 * a row naming a column an upstream edit removed renames nothing rather than failing. What it
 * does *not* reproduce is the collision suffix, so the mapping is resolved against the incoming
 * schema first; see `renameMapping`.
 */
registerEmitter('core.rename', (ctx) => {
  const src = ctx.wired('in')
  const pairs = renameMapping(ctx.schema('in'), decodeRenames(ctx.params.renames))
  ctx.require('pandas')
  const out = ctx.output('out')

  // An unconfigured Rename is a pass-through on the canvas, so it is one here — `rename` with
  // an empty dict would work and would read as a step that was meant to do something.
  if (pairs.length === 0) return [`${out} = ${src}`]

  return [
    `${out} = ${src}.rename(`,
    `    columns={`,
    ...pairs.map(([from, to]) => `        ${pyStr(from)}: ${pyStr(to)},`),
    `    },`,
    `)`,
  ]
})

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

/**
 * The name a Join's right key is moved to before the merge, where the two keys differ.
 *
 * Deliberately unlikely to be a real column: it exists for one line and is dropped on the next,
 * and a collision with something already in the table would be a wrong answer rather than an
 * error. pandas-only — R's `join_by(a == b)` coalesces the keys natively.
 */
const SCRATCH_KEY = '_coda_join_key'

registerEmitter('core.join', (ctx) => {
  const left = ctx.wired('left')
  const right = ctx.wired('right')

  const plan = joinPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { leftKey, rightKey, suffix } = plan
  /*
   * Verified against pandas 2.3 rather than assumed, because it decides whether the two lines
   * below are needed at all: with `left_on` and `right_on` naming the *same* column, `merge`
   * publishes a single key column — already coalesced under `how='outer'`/`'right'` — which is
   * exactly what Coda publishes. Naming them differently is what makes pandas keep both.
   */
  const sameKey = leftKey === rightKey

  ctx.require('pandas')
  const out = ctx.output('out')
  const how = plan.how
  // The op's own predicate, not a second copy of it — see `keepsUnmatchedRight`.
  const fillsKey = keepsUnmatchedRight(how)

  /*
   * Which side is deduplicated flips with the direction, and getting it wrong costs a row
   * count rather than an error. `left`/`inner`/`outer` match *into* the right, so the right is
   * the side a duplicated key would multiply; `right` is the mirror, and dropping duplicates
   * from the right there would delete rows a right join is defined to keep.
   *
   * Where the two keys are named differently the right one is renamed to a scratch name before
   * the merge, and that is not decoration — it is what makes the drop below *knowable*.
   * Measured against pandas 2.3: a right key whose name collides with a left column comes out
   * suffixed (`postType_r`) while one that does not keeps its own name, so
   * `drop(columns=[rightKey])` would delete the **left** table's own column in the first case.
   * The scratch name cannot collide with anything, so one line is right either way and no
   * schema has to be known at export time to write it — the same scratch-key idiom the label
   * joins already use.
   */
  const moveKey = sameKey ? '' : `.rename(columns={${pyStr(rightKey)}: ${pyStr(SCRATCH_KEY)}})`
  // Deduplicated before the rename, on the column as it is actually called, so the two reads
  // in one line stay in the order somebody would do them by hand.
  const frames =
    how === 'right'
      ? [`${left}.drop_duplicates(subset=[${pyStr(leftKey)}])`, `${right}${moveKey}`]
      : [left, `${right}.drop_duplicates(subset=[${pyStr(rightKey)}])${moveKey}`]

  return [
    ...ctx.note(
      'Coda keeps only the first matching row for a duplicated key, so rows are never ' +
        'multiplied. `drop_duplicates` does the same here; without it `merge` returns every ' +
        'matching pair.',
    ),
    ...(sameKey
      ? []
      : ctx.note(
          `Coda outputs **one** key column, filled from whichever side the row came from ` +
            `(like \`dplyr::full_join\`). When the two keys have different names pandas keeps ` +
            `both, so the right one is renamed and then ` +
            `dropped` +
            (fillsKey ? `, after filling ${pyStr(leftKey)} from it.` : `.`),
        )),
    `${out} = pd.merge(`,
    ...frames.map((frame) => `    ${frame},`),
    `    how=${pyStr(how)},`,
    `    left_on=${pyStr(leftKey)},`,
    `    right_on=${pyStr(sameKey ? rightKey : SCRATCH_KEY)},`,
    `    suffixes=('', ${pyStr(suffix)}),`,
    `)`,
    ...(!sameKey && fillsKey
      ? [
          `${out}[${pyStr(leftKey)}] = ${out}[${pyStr(leftKey)}].fillna(${out}[${pyStr(SCRATCH_KEY)}])`,
        ]
      : []),
    ...(sameKey ? [] : [`${out} = ${out}.drop(columns=[${pyStr(SCRATCH_KEY)}])`]),
  ]
})

// ---------------------------------------------------------------------------
// Stack
// ---------------------------------------------------------------------------

/**
 * Any number of data frames end to end: `core.stack`'s whole body, and the branch of
 * `neuron.stack` that handles points.
 *
 * Shared rather than copied, because the copy had already lost a line — the points branch
 * returned its `pd.concat` *before* reaching `ctx.require('pandas')`, so an unlabelled stack
 * emitted a pandas call into a notebook that never imported pandas. One `require` at the top,
 * ahead of every return, is what makes that unrepresentable.
 */
function stackFrames(ctx: EmitContext, plan: StackPlan): string[] {
  ctx.require('pandas')
  const out = ctx.output('out')
  if (!plan.source) {
    // `concat` unions the columns and fills the gaps with NaN, which is exactly what the
    // node does — a column only some inputs carry is not recorded for the others' rows.
    return [`${out} = pd.concat([${plan.inputs.join(', ')}], ignore_index=True)`]
  }
  const { column, labels } = plan.source
  return [
    `${out} = pd.concat(`,
    `    [`,
    ...plan.inputs.map(
      (frame, i) => `        ${frame}.assign(**{${pyStr(column)}: ${pyStr(labels[i]!)}}),`,
    ),
    `    ],`,
    `    ignore_index=True,`,
    `)`,
  ]
}

registerEmitter('core.stack', (ctx) => stackFrames(ctx, stackPlan(ctx, false)))

// ---------------------------------------------------------------------------
// Sample
// ---------------------------------------------------------------------------

registerEmitter('core.sample', (ctx) => {
  const src = ctx.wired('in')

  ctx.require('pandas')
  const out = ctx.output('out')
  const plan = samplePlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { count, step, seed } = plan

  switch (plan.mode) {
    case 'head':
      return [`${out} = ${src}.head(${count})`]
    case 'tail':
      return [`${out} = ${src}.tail(${count})`]
    case 'stride':
      return [`${out} = ${src}.iloc[::${step}]`]
    case 'random':
      // Not `df.sample(random_state=seed)`: that is a different PRNG, so the same seed draws
      // different rows and the notebook silently disagrees with the canvas. The helper is
      // Coda's own generator, which is what makes the seed mean the same thing in both.
      ctx.helper('coda_sample_rows')
      return [`${out} = ${src}.iloc[coda_sample_rows(len(${src}), ${count}, ${seed})]`]
  }
})

// ---------------------------------------------------------------------------
// Pivot
// ---------------------------------------------------------------------------

registerEmitter('core.pivot', (ctx) => {
  const src = ctx.wired('in')
  const plan = pivotPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.require('pandas')
  const { rows, columns: cols, agg, value } = plan
  const matrix = ctx.output('matrix')
  const table = ctx.output('table')

  // Unreachable through the picker, which offers `NUMERIC_AGG_OPTIONS`; a hand-edited file is
  // the only way here, and `pivot_table` would answer a frame of zeroes rather than fail.
  if (agg === 'join')
    return ctx.todo('A pivot cannot aggregate text, because a matrix cell must be a number.')

  const args = [
    `index=${pyStr(rows)}`,
    `columns=${pyStr(cols)}`,
    ...(value ? [`values=${pyStr(value)}`] : []),
    `aggfunc=${pyStr(AGG_FUNCS[agg])}`,
    'fill_value=0',
  ]

  return [
    // Coda's two outputs are one pivot in two shapes; here the wide table is the same frame
    // with its index put back as a column, which is what `matrixToTable` does.
    `${matrix} = ${src}.pivot_table(`,
    ...args.map((a) => `    ${a},`),
    `)`,
    `${table} = ${matrix}.reset_index()`,
  ]
})

// ---------------------------------------------------------------------------
// Unpivot
// ---------------------------------------------------------------------------

registerEmitter('core.unpivot', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const spec = readUnpivotSpec(ctx)
  const plan = unpivotPlan(ctx.schema('in'), spec)
  const melted = plan?.melted ?? [...new Set(spec.columns)]
  const nameCol = plan?.nameName ?? spec.nameInto.trim()
  const valueCol = plan?.valueName ?? spec.valueInto.trim()
  if (melted.length === 0 || !nameCol || !valueCol) {
    // Not configured, and the node passes its input through in exactly that case.
    return [`${out} = ${src}`]
  }

  ctx.require('pandas')

  /*
   * An unset Keep means "everything not folded", and the comprehension says that rather than
   * naming today's answer — `melt` with no `id_vars` keeps *nothing*, which is the one place
   * pandas' default and this node's disagree outright. An explicit Keep is listed, so a
   * notebook shows the same columns the card does.
   */
  const idVars =
    spec.keep.length > 0
      ? pyList(plan?.kept ?? [...new Set(spec.keep)])
      : `[c for c in ${src}.columns if c not in ${pyList(melted)}]`

  // A time folded into a text value column is written as the canvas writes it (`cellText`).
  const meltFrom =
    plan?.dtype === 'str' ? pyTimesAsText(src, timeColumnsOf(ctx, 'in', melted)) : src
  const lines = [
    // pandas emits one folded column's whole block before the next; Coda interleaves, keeping
    // an input row's cells together. Same rows either way — sort if the order matters.
    `${out} = ${meltFrom}.melt(`,
    `    id_vars=${idVars},`,
    `    value_vars=${pyList(melted)},`,
    `    var_name=${pyStr(nameCol)},`,
    `    value_name=${pyStr(valueCol)},`,
    `)`,
  ]

  /*
   * The widening the node's own `combinedDType` does, said in code because pandas will not do
   * it: melting a count together with a label leaves an object column holding both, where Coda
   * has already decided the honest common type is text.
   */
  const folded = melted.map((n) => dtypeOf(ctx, 'in', n))
  if (plan?.dtype === 'str' && folded.some((d) => d && d !== 'str')) {
    lines.push(
      `# The melted columns have different types, so the value column is text, as in Coda.`,
      `${out}[${pyStr(valueCol)}] = ${col(out, valueCol)}.astype('string')`,
    )
  }

  if (spec.dropEmpty) {
    // `dropna` alone would leave the blanks: Coda counts null and the empty string as one
    // absence. A zero is neither, and stays.
    lines.push(
      `${out} = ${out}[${col(out, valueCol)}.notna() & (${col(out, valueCol)} != ${pyStr('')})]`,
    )
  }
  return lines
})

// ---------------------------------------------------------------------------
// Normalize
// ---------------------------------------------------------------------------

registerEmitter('core.normalize', (ctx) => {
  const src = ctx.wired('in')

  ctx.require('pandas')
  const out = ctx.output('out')
  const plan = normalizePlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  /*
   * The totals are masked rather than filled, and an empty line is put back afterwards.
   *
   * `.fillna(0)` was the old ending and it reproduced Coda's old bug: a line that holds values and
   * still totals zero or less has no fraction — `+5` against `-5` divides to `±inf` — and
   * answering 0 puts a stripe of manufactured measurements across the picture.
   * `.where(total > 0)` makes such a total `NaN`, dividing by it gives `NaN`, and seaborn draws
   * that as blank, which is what the card does.
   *
   * The `mask` is the other half and it is not symmetric with it: a line of pure zeroes is
   * *measured* — that neuron has no partners in this set — so it stays zero rather than becoming a
   * hole in the picture. `0 / 0` is `NaN` in pandas, so it has to be put back explicitly.
   */
  const emptyLines = (axis: 0 | 1): string => `(${src} == 0).all(axis=${axis})`
  switch (plan.mode) {
    case 'none':
      return [`${out} = ${src}`]
    case 'row':
      return [
        `_totals = ${src}.sum(axis=1)`,
        `${out} = ${src}.div(_totals.where(_totals > 0), axis=0).mask(${emptyLines(1)}, 0.0)`,
      ]
    case 'column':
      return [
        `_totals = ${src}.sum(axis=0)`,
        `${out} = ${src}.div(_totals.where(_totals > 0), axis=1)`,
        `${out}.loc[:, ${emptyLines(0)}] = 0.0`,
      ]
    case 'max':
      // The largest *magnitude*, so a matrix of signed scores keeps its sign and lands in
      // [-1, 1]; identical to `.max()` whenever nothing is negative.
      ctx.require('numpy')
      return [
        `_scale = float(np.nanmax(np.abs(${src}.to_numpy())))`,
        `${out} = ${src} / _scale if _scale > 0 else ${src} * 0`,
      ]
    case 'log':
      // `np.log10` of a non-positive argument is NaN with a RuntimeWarning, which is the same
      // answer Coda gives for a cell at or below -1.
      ctx.require('numpy')
      return [`${out} = np.log10(1 + ${src})`]
  }
})

// ---------------------------------------------------------------------------
// Select One
// ---------------------------------------------------------------------------

registerEmitter('core.selectOne', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('item')

  /*
   * A *slice*, never `iloc[[i]]` or `nl[i]`. Both of those raise on an index past the end and
   * both hand back a Series / a single neuron rather than a collection of one — where Coda
   * emits an empty collection of the same kind, and emits a collection either way. `[i:i+1]`
   * is the one spelling that reproduces both, in pandas and in navis alike.
   */
  const index = Math.floor(Number(ctx.params.selected))
  const from = Number.isFinite(index) && index > 0 ? index : 0
  // A negative index would slice from the end in Python and emit nothing in Coda. Only
  // reachable by hand-editing the file, and an empty slice is what the canvas would show.
  const empty = !Number.isFinite(index) || index < 0

  const kind = ctx.inputType('in')?.kind
  if (kind === 'skeletons' || kind === 'meshes') {
    ctx.require('navis')
    return [`${out} = ${src}[${empty ? '0:0' : `${from}:${from + 1}`}]`]
  }

  ctx.require('pandas')
  return [`${out} = ${src}.iloc[${empty ? '0:0' : `${from}:${from + 1}`}]`]
})

/**
 * Stack Neurons, as a `navis.NeuronList`.
 *
 * The geometry twin of `core.stack` above, and the two differ in the *object* rather than the
 * verb: a table stacks with `pd.concat`, a collection of neurons with `NeuronList`, which is
 * what every downstream navis call takes. `[*a, *b]` rather than `a + b` — `NeuronList` does
 * define addition, but a reader seeing `+` on two of them has to go and check whether it
 * concatenates or does arithmetic on the neurons, and the answer differs by library.
 *
 * **The source column becomes a per-neuron attribute**, which is navis' equivalent of the same
 * fact: neurons carry arbitrary attributes, `NeuronList` gathers them into `.summary()`, and
 * `plot3d(..., color_by=)` reads one. So the co-visualisation gesture survives the translation.
 * Assigned in a loop rather than a comprehension, because it is a side effect.
 *
 * **A point cloud takes the other branch entirely.** `neuron.synapses` is a DataFrame in this
 * translation rather than a neuron object, so stacking it is `pd.concat` — the same code
 * `core.stack` emits. Which branch, the inputs and their labels are `stackPlan`'s, read off the
 * first input's type rather than guessed, since the two produce completely different cells.
 */
registerEmitter('neuron.stack', (ctx) => {
  const plan = stackPlan(ctx, true)
  if (plan.as === 'frames') return stackFrames(ctx, plan)

  const out = ctx.output('out')
  ctx.require('navis')
  const joined = `navis.NeuronList([${plan.inputs.map((v) => `*${v}`).join(', ')}])`
  if (!plan.source) return [`${out} = ${joined}`]

  const { column, labels } = plan.source
  return [
    ...ctx.note(
      'Coda adds the source as a column on the attribute table. navis stores it as an ' +
        'attribute on each neuron, which is what plot3d(color_by=) and NeuronList.summary() read.',
    ),
    ...plan.inputs.flatMap((v, i) => [
      `for _n in ${v}:`,
      `    _n.${column} = ${pyStr(labels[i]!)}`,
    ]),
    `${out} = ${joined}`,
  ]
})

// ---------------------------------------------------------------------------
// Qualify Ids
// ---------------------------------------------------------------------------

/** Tag an id column with its dataset, or strip it. Every rule is in `coda_qualify_ids`. */
registerEmitter('core.qualifyIds', (ctx) => {
  const src = ctx.wired('in')
  const plan = qualifyIdsPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.require('pandas')
  ctx.helper('coda_qualify_ids')
  const args = [
    src,
    pyStr(plan.column),
    `direction=${pyStr(plan.direction)}`,
    ...(plan.prefix !== undefined ? [`prefix=${pyStr(plan.prefix)}`] : []),
    ...(plan.into ? [`into=${pyStr(plan.into)}`] : []),
  ]
  return [`${ctx.output('out')} = coda_qualify_ids(${args.join(', ')})`]
})

// ---------------------------------------------------------------------------
// Edit Table
// ---------------------------------------------------------------------------

/** A pandas dtype string for a Coda dtype, nullable throughout so a cleared cell stays `<NA>`. */
const PY_DTYPE: Record<DType, string> = {
  i64: 'Int64',
  f64: 'Float64',
  str: 'string',
  bool: 'boolean',
  time: 'datetime64[ms, UTC]',
}

/**
 * One edited cell as a Python literal.
 *
 * `pyValue` for everything but the null, which is the only arm that differs: a missing cell has
 * to be `pd.NA` and not `None`, or an assignment into a nullable column puts an object in it.
 * Quoting and number formatting stay in `py.ts`, which is the module that owns them.
 */
function pyCell(cell: CellValue, dtype: DType): string {
  if (cell === null) return 'pd.NA'
  return dtype === 'time' && typeof cell === 'number' ? pyTimestamp(cell) : pyValue(cell)
}

/**
 * `.loc[rows, column] = value`, which is the node written out — this is the one emitter whose
 * generated line is the thing the node was modelled on rather than a translation of it.
 *
 * Two steps precede the assignments and neither is optional, because pandas would otherwise
 * answer differently from Coda about the *dtype* rather than about the values:
 *
 *  - **A widened column is cast first.** Coda widens `pre` to text the moment a rule writes
 *    something non-numeric into it; pandas 2 emits a `FutureWarning` and upcasts to `object`
 *    for the same assignment, and pandas 3 raises. An explicit `astype` says which dtype the
 *    frame ends up with, and it is the same one the port publishes. `"string"` and not `str`:
 *    `astype(str)` turns a missing value into the four characters `"nan"`.
 *  - **An added column is created with its dtype**, rather than assigned `pd.NA` and left as
 *    `object`.
 *
 * A rule whose filter Coda could not resolve is skipped here too — same rule, same direction:
 * a term dropped rather than refused widens what gets overwritten. The comment above each
 * assignment carries the rule as it was typed, which is the only place the reader can see what
 * a mask of five terms was meant to say.
 */
registerEmitter('core.editTable', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const plan = editPlan(ctx.schema('in'), decodeSetters(ctx.params.edits))

  // An unconfigured Edit Table is a pass-through on the canvas, so it is one here.
  if (plan.noop) return [`${out} = ${src}`]

  ctx.require('pandas')
  const lines = [`${out} = ${src}.copy()`]

  for (const entry of plan.widened) {
    // A time widened to text reads as the canvas writes it (`cellText`), not `astype`'s spelling.
    const from = col(out, entry.column)
    lines.push(
      entry.from === 'time' && entry.to === 'str'
        ? `${from} = ${pyIsoText(from)}.astype('string')`
        : `${from} = ${from}.astype(${pyStr(PY_DTYPE[entry.to])})`,
    )
  }
  for (const entry of plan.added) {
    lines.push(
      `${col(out, entry.column)} = pd.Series(pd.NA, index=${out}.index, dtype=${pyStr(PY_DTYPE[entry.dtype])})`,
    )
  }

  for (const target of plan.active) {
    // Against the *output* schema, which is what Coda matches against too: a column widened to
    // text compares as text on both sides, and a column an earlier rule added exists on both.
    const masks = filterMasks(out, target.terms, plan.schema)
    if (target.setter.where.trim()) lines.push(`# where ${target.setter.where.trim()}`)
    if (masks.length === 0) {
      lines.push(
        `${out}.loc[:, ${pyStr(target.column)}] = ${pyCell(target.cell, target.dtype)}`,
      )
    } else if (masks.length === 1) {
      lines.push(
        `${out}.loc[${masks[0]}, ${pyStr(target.column)}] = ${pyCell(target.cell, target.dtype)}`,
      )
    } else {
      // Inside the subscript brackets, so the continuation needs no backslashes and a reader can
      // comment one clause out without touching the others. `out.table`'s layout, same reason.
      lines.push(
        `${out}.loc[`,
        ...masks.map((mask, i) => `    ${i === 0 ? ' ' : '&'} ${mask}`),
        `, ${pyStr(target.column)}] = ${pyCell(target.cell, target.dtype)}`,
      )
    }
  }

  if (usesRegex(plan.active.flatMap((target) => target.terms))) {
    lines.push(
      ...ctx.note(
        'Coda matches these regexes with JavaScript semantics and pandas uses Python `re`. ' +
          'They agree on everything these rules use; named groups and lookbehind differ.',
      ),
    )
  }
  for (const target of plan.targets) {
    if (target.problems.length > 0) lines.push(...ctx.note(disabledEditNote(target)))
  }
  return lines
})

// ---------------------------------------------------------------------------
// Reduce Matrix
// ---------------------------------------------------------------------------

/**
 * Coda's seven statistics as pandas reductions over `axis=1`.
 *
 * Every one of them is pandas' default behaviour rather than a spelling chosen here, which is
 * the whole reason this emitter is worth writing: `skipna=True` is the default, `sum` of an
 * all-absent line is `0` and `mean` of one is `NaN`, `std` is `ddof=1` and `NaN` below two
 * values, and `median` interpolates linearly. That is Coda's null rule, line for line, with the
 * one exception handled in the cell — see `_m` below.
 */
const REDUCE_EXPRESSIONS: Record<ReduceStat, (m: string) => string> = {
  n: (m) => `${m}.count(axis=1)`,
  sum: (m) => `${m}.sum(axis=1)`,
  mean: (m) => `${m}.mean(axis=1)`,
  sd: (m) => `${m}.std(axis=1)`,
  min: (m) => `${m}.min(axis=1)`,
  max: (m) => `${m}.max(axis=1)`,
  median: (m) => `${m}.median(axis=1)`,
}

registerEmitter('core.reduceMatrix', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const options = readReduceOptions(ctx.params)

  ctx.require('pandas')
  ctx.require('numpy')

  /*
   * Transposed once for the column axis so every reduction below is `axis=1`. The alternative —
   * passing `axis=0` for one of the two — puts the axis word in seven places and leaves the
   * labels being read off `columns` in one arm and `index` in the other.
   */
  const lines: string[] =
    options.axis === 'rows'
      ? [`_m = ${src}`]
      : [`# Reducing each column, so the lines are the transpose's rows.`, `_m = ${src}.T`]
  lines.push(
    /*
     * The one place pandas and Coda disagree, and it is about infinities rather than about
     * nulls: `skipna` skips `NaN` and keeps `±inf`, where Coda skips every non-finite cell.
     * A `log` Normalize upstream is where one comes from.
     */
    `# Coda skips every non-finite cell, where skipna skips only NaN.`,
    `_m = _m.replace([np.inf, -np.inf], np.nan)`,
  )

  if (options.excludeDiagonal) {
    lines.push(
      `# Only when the row and column labels are the same: a square matrix is not`,
      `# necessarily a self-comparison, so Coda does not assume one.`,
      `if _m.index.equals(_m.columns):`,
      `    _m = _m.mask(np.eye(len(_m), dtype=bool))`,
    )
  }

  /*
   * `.to_numpy()` on every assignment, and it is load-bearing rather than tidy: a reduction
   * comes back indexed by the *label*, the frame being built is indexed 0..n-1, and assigning
   * one to the other aligns on the index and fills the column with `NaN` throughout. Silent,
   * and it looks exactly like a matrix of absences.
   */
  lines.push(`${out} = pd.DataFrame({${pyStr(LABEL_COLUMN_NAME)}: _m.index.astype('string')})`)
  // `neuronId`: see `reducedAxisIsNeurons`.
  const neurons = reducedAxisIsNeurons(ctx.inputType('in'), options.axis)
  lines.push(
    neurons
      ? `${col(out, ID_COLUMN_NAME)} = ${col(out, LABEL_COLUMN_NAME)}.where(${col(out, LABEL_COLUMN_NAME)}.str.fullmatch(r'${ID_PATTERN}'))`
      : `${col(out, ID_COLUMN_NAME)} = pd.Series(pd.NA, index=${out}.index, dtype=${pyStr(PY_DTYPE.str)})`,
  )
  for (const stat of options.stats) {
    lines.push(
      `${col(out, reduceColumnName(stat, options.prefix))} = ${REDUCE_EXPRESSIONS[stat]('_m')}.to_numpy()`,
    )
  }
  return lines
})

// ---------------------------------------------------------------------------
// Table to Points
// ---------------------------------------------------------------------------

/**
 * Three columns read as a position, which in a notebook is a frame with `x`, `y` and `z`.
 *
 * **That is the convention rather than an invention**: `coda_in_volumes` already reads a cloud
 * as `df[['x', 'y', 'z']]`, so a points frame with those three columns is what the exported
 * notebook already means by one, and this conforms to it. The rules worth reproducing exactly
 * are the node's own: a row whose coordinates are not three numbers has no position and goes
 * (`to_numeric(errors='coerce')` then `dropna`, the same test as the card's "a blank is not a
 * row at the origin"), the scale is applied so the frame is nanometres, and the coordinate
 * columns are not carried unless they were picked, since they are the geometry now.
 *
 * **Two things the frame does not carry**, both named here rather than left to be noticed: the
 * minted `row` column, which exists on the canvas because a `PointsValue`'s length lives in its
 * attribute table and a frame's does not; and anything that would say these are nanometres,
 * which a `DataFrame` has nowhere to put.
 */
registerEmitter('core.tablePoints', (ctx) => {
  const src = ctx.wired('in')
  ctx.require('pandas')
  ctx.require('numpy')

  const plan = tablePointsPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  const out = ctx.output('out')
  return [
    `${out} = ${src}[${pyList(plan.carry)}].copy()`,
    ...plan.axes.map(
      ({ axis, column, scale }) =>
        `${out}[${pyStr(axis)}] = pd.to_numeric(${src}[${pyStr(column)}], errors='coerce')` +
        (scale === 1 ? '' : ` * ${scale}`),
    ),
    '# A row without three *finite* numbers has no position: it is left out rather than placed',
    '# at 0. `dropna` alone would keep an infinity, which the card and the R document both drop.',
    `${out} = ${out}[np.isfinite(${out}[['x', 'y', 'z']]).all(axis=1)].reset_index(drop=True)`,
  ]
})
