/**
 * The table transforms, in dplyr.
 *
 * Same standard as the pandas emitters: where Coda's semantics differ from the library's
 * default, the chunk says so in code rather than in a comment. The three that cost a row count
 * if missed are the same three, and each is marked where it is handled.
 */

import { ID_COLUMN_NAME, ID_PATTERN } from '../../../core/ids'
import type { CellValue } from '../../../core/values'
import type { DType } from '../../../core/types'
import { columnNames } from '../../../core/types'
import { rawFileNote } from '../../../data/rawFileUrl'
import { decodeSetters, disabledEditNote, editPlan } from '../../../nodes/lib/tableEdits'
import { usesRegex } from '../../../nodes/lib/tableFilter'
import { resolveRows } from '../../../data/filterRows'
import { rowsFromParams } from '../../../nodes/lib/filterRowParams'
import {
  matchesNothing,
  nothingMatchesReason,
  unresolvedRowsReason,
} from '../../../nodes/lib/splitRows'
import { uploadMeshUnit } from '../../../nodes/query/uploadMesh'
import { BOX_FACES, boxVertices, readBox } from '../../../nodes/lib/boundingBox'
import { carryLines, codaIds } from './common'
import { REGEX_FLAVOUR_NOTE, filterPredicates } from './tableFilters'
import type { AggFn } from '../../../nodes/lib/tableOps'
import {
  LABEL_COLUMN_NAME,
  aggColumnName,
  combineLayout,
  combinePlan,
  renameMapping,
} from '../../../nodes/lib/tableOps'
import { importTimeColumns, unpivotPlan } from '../../../nodes/lib/tableOps'
import { ISO_TIME } from '../../../core/time'
import { readUnpivotSpec } from '../../../nodes/table/unpivot'
import { decodeRenames } from '../../../nodes/lib/renames'
import { readAttach } from '../../../nodes/transform/attachAttributes'
import { readSelection } from '../../../nodes/lib/selectNeurons'
import type { ReduceStat } from '../../../nodes/lib/matrixReduce'
import {
  readReduceOptions,
  reduceColumnName,
  reducedAxisIsNeurons,
} from '../../../nodes/lib/matrixReduce'
import { volumeColumnName } from '../../../nodes/lib/pointsInMeshes'
import { edgePlanRefusal, groupColumns, readPlan } from '../../../nodes/lib/synapseEdges'
import {
  rArgs,
  rCol,
  rIsoText,
  rMs,
  rStr,
  rTimeBucket,
  rTimesAsText,
  rTimestamp,
  rValue,
  rVector,
} from '../r'
import { asFrame } from '../../neutral'
import { registerEmitter } from '../registry'
import type { EmitContext } from '../types'
import { COMPARISON, timeColumnsOf } from '../../neutral'
import type { StackPlan } from '../../plans/stack'
import { stackPlan } from '../../plans/stack'
import type { FilterComparison, SortNote } from '../../plans/table'
import {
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
  tableFromUrlPlan,
  tablePointsPlan,
} from '../../plans/table'

/** The short local name this file uses forty times over. The rule itself is `rCol`. */
const col = rCol

// ---------------------------------------------------------------------------
// Attach Attributes
// ---------------------------------------------------------------------------

/**
 * `Attach Attributes`, as columns on the neuronlist's own metadata frame.
 *
 * The same assignment `Carry fields` emits, through the same `carryLines`: the node is that
 * param with the key picked rather than fixed. nat's data model gives this the canvas'
 * semantics for free — a `neuronlist` carries a `data.frame` beside its neurons, `nl[, ]` *is*
 * that frame, and R copies on modify, so the input list is genuinely untouched where the
 * Python cell has to warn that it is not.
 */
registerEmitter('neuron.attachAttributes', (ctx) => {
  const geometry = ctx.wired('in')
  const frame = ctx.wired('table')
  const out = ctx.output('out')
  const { key, columns } = readAttach(ctx, ctx.schema('table'))
  /*
   * A synapse cloud is a `data.frame` here rather than a neuronlist, so its ids are a column
   * rather than `names()`. That is the whole difference in R — the assignment and the `match`
   * are the same — where the Python cell needs a different mechanism entirely. `asFrame` is the
   * predicate, shared with `stackPlan` and with the Python emitter.
   */
  const leftKeys = asFrame(ctx.inputType('in'))
    ? `${out}[[${rStr(ID_COLUMN_NAME)}]]`
    : `names(${out})`
  return [`${out} <- ${geometry}`, ...carryLines(out, frame, columns, key, leftKeys)]
})

// ---------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------

/**
 * A Coda filter operator as a `dplyr::filter` predicate on a bare column name.
 *
 * `pyFilterMask`'s twin, in every respect including the return shape — see its docstring for why
 * the notes and the failure reason are carried in the value rather than through an out-param and
 * a re-derivation. This side is where that bit: `net.filter` passed `[]` and dropped the
 * POSIX-ERE caveat its Python twin prints, so one node's two exporters disagreed about whether a
 * regex needed a warning.
 */
export type FilterPredicate =
  { predicate: string; notes: readonly string[] } | { predicate?: undefined; reason: string }

export function rFilterPredicate(comparison: FilterComparison): FilterPredicate {
  const { column: name, op, value: raw, numeric, keepsNull, instant, time } = comparison
  const c = col(name)
  // What a text operator reads: a time as its ISO text, as the canvas does (`rowPredicate`).
  const text = time ? `coalesce(${rIsoText(c)}, "")` : `as.character(${c})`
  const ok = (predicate: string, notes: readonly string[] = []): FilterPredicate => ({
    predicate,
    notes,
  })
  switch (op) {
    // A time has no empty text, only a missing value — and `x == ""` on a POSIXct is an error.
    case 'isEmpty':
      return ok(time ? `is.na(${c})` : `is.na(${c}) | ${c} == ""`)
    case 'notEmpty':
      return ok(time ? `!is.na(${c})` : `!is.na(${c}) & ${c} != ""`)
    case 'isTrue':
      return ok(`${c} %in% TRUE`)
    case 'isFalse':
      return ok(`${c} %in% FALSE`)
    case 'contains':
      return ok(`grepl(${rStr(raw)}, ${time ? text : c}, fixed = TRUE)`)
    case 'notContains':
      return ok(`!grepl(${rStr(raw)}, ${time ? text : c}, fixed = TRUE)`)
    case 'startsWith':
      return ok(`startsWith(${text}, ${rStr(raw)})`)
    case 'endsWith':
      return ok(`endsWith(${text}, ${rStr(raw)})`)
    case 'matches':
      // A missing cell is tested as the empty string, which is `rowPredicate`'s reading — so a
      // pattern that matches "" keeps it, as on the card, where a bare `grepl` answers FALSE.
      return ok(
        `grepl(${rStr(raw)}, ${time ? text : `coalesce(as.character(${c}), "")`}, perl = TRUE)`,
        [REGEX_FLAVOUR_NOTE],
      )
    default: {
      const operator = COMPARISON[op]
      if (!operator) return { reason: `Unknown filter operator "${op}".` }
      if (numeric) {
        const target = Number(raw)
        if (!Number.isFinite(target)) return { reason: `"${raw}" is not a number.` }
        const compared = `${c} ${operator} ${rValue(target)}`
        // `filter` drops every NA, so only a comparison the canvas keeps a null under needs
        // saying — `keepsNull`, which is `== 0` and `!= t` for any other t: the canvas reads a
        // null as 0.
        return ok(keepsNull ? `is.na(${c}) | ${compared}` : compared)
      }
      if (instant !== undefined) {
        // A time against the typed instant. `filter` drops an NA, and the canvas keeps a missing
        // time under `!=` alone (`keepsNull`).
        const compared = `${rMs(c)} ${operator} ${instant}`
        return ok(keepsNull ? `is.na(${c}) | ${compared}` : compared)
      }
      // Coda reads a null cell as the empty string, so `!= x` keeps the unlabelled rows. R's NA
      // propagates through the comparison and `filter` drops it, which silently shrinks the
      // result — `coalesce` is what reproduces Coda.
      return ok(`coalesce(as.character(${c}), "") ${operator} ${rStr(raw)}`)
    }
  }
}

registerEmitter('core.filterTable', (ctx) => {
  const src = ctx.wired('in')
  const plan = filterTablePlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.library('dplyr')
  const out = ctx.output('out')
  const built = rFilterPredicate(plan)
  if (built.predicate === undefined) return ctx.todo(built.reason)

  const lines = built.notes.flatMap((note) => ctx.note(note))
  lines.push(`${out} <- ${src} |> filter(${built.predicate})`)
  return lines
})

/**
 * Split Neurons: one condition over the neuronlist's own metadata, read both ways.
 *
 * **This emits where the notebook refuses, and the asymmetry is the libraries' rather than
 * ours.** nat keeps a `data.frame` *beside* the neurons — `nl[,]` is it, one row per neuron in
 * the same order, which is precisely Coda's own contract for a collection's attribute table —
 * where navis keeps attributes on the neuron objects and its `summary()` shadows `type` with the
 * neuron class. So the same node is a working chunk here and a TODO there; `docs/export.md`
 * records the pair.
 *
 * Checked by running it against a synthetic `neuronlist` with an attached frame: `nl[,]` returns
 * the metadata, a `dplyr` predicate over it pulls a logical vector, `nl[mask]` subsets *and*
 * carries the matching metadata rows with it, and `nl[!mask]` is the complement. `nl[FALSE]` is
 * the empty collection, keeping its class and a zero-row frame.
 *
 * **The condition is written once**, into a logical vector both halves index with, because two
 * `filter()` calls — one with the predicates and one negated — is a De Morgan step performed by
 * hand in the exporter, leaving a reader two expressions to check against each other.
 * `!mask` cannot disagree with `mask`, which is the property the node itself gets by asking
 * `fieldTermsMatch` once per item.
 *
 * What it cannot promise is the *columns*: the frame holds whatever read the neurons, and
 * neuprintr was not installed when this was written — so the chunk says that rather than
 * claiming a column set, on `docs/export.md`' rule about recalled signatures.
 */
registerEmitter('neuron.splitNeurons', (ctx) => {
  const src = ctx.wired('in')
  const schema = ctx.attributes('in')
  const rows = rowsFromParams(ctx.params)
  const { terms, problems } = resolveRows(schema, rows)
  // The sentence `evaluate` throws — one refusal, one account of it.
  if (problems.length > 0) {
    return ctx.todo(unresolvedRowsReason(problems, columnNames(schema)))
  }

  ctx.library('dplyr')
  const matched = ctx.output('matched')
  const rest = ctx.output('rest')

  /* Nothing asked, nothing matched — in code rather than in a note, since a chunk falling
     through to an all-true mask would hand the reader a `Matching` holding every neuron. */
  if (matchesNothing(rows)) {
    return [
      ...ctx.note(
        `${nothingMatchesReason()} This chunk does the same. Add a filter row on the canvas and ` +
          'export again, or write the condition here.',
      ),
      `${matched} <- ${src}[FALSE]`,
      `${rest} <- ${src}`,
    ]
  }

  const predicates = filterPredicates(terms, schema)
  const mask = `${ctx.name}_mask`
  return [
    ...ctx.note(
      'The filter reads the metadata frame attached to the neuronlist (`nl[, ]`), ' +
        "nat's equivalent of the attribute table Coda splits on. It holds whatever read " +
        'the neurons, so a column the canvas has may need adding here first.',
    ),
    ...(usesRegex(terms) ? ctx.note(REGEX_FLAVOUR_NOTE) : []),
    `${mask} <- ${src}[, ] |>`,
    `    mutate(.coda_match = ${predicates.join(' & ')}) |>`,
    `    pull(.coda_match)`,
    `${matched} <- ${src}[${mask}]`,
    `${rest} <- ${src}[!${mask}]`,
  ]
})

/**
 * `Select Neurons`: the neuronlist indexed by the ids a frame names.
 *
 * `names(nl)` *is* the id vector for a nat neuronlist — the same read `Attach Attributes` above
 * uses for its join key — so this is one `%in%` and the subset carries its metadata rows with it.
 * The canvas matches on the geometry's own id rather than on its `neuronId` attribute column
 * (`nodes/lib/selectNeurons.ts`), and `names()` is exactly that id, so the two agree without
 * either of them saying so.
 *
 * **`format`, never `as.character`**, which is `coda_ids`' documented rule and not a preference:
 * R switches to scientific notation when printing a wide numeric, so `as.character(7.2e17)` is
 * `"7.20575940628857e+17"` — not an id, and no longer a key anything can match. `trim = TRUE` is
 * the other half, since `format` pads a vector to a common width and space-padded ids join
 * against nothing. The helper itself is not called here because every one of its call sites
 * applies it to the emitter's *own* output; this frame belongs to an upstream cell, and retyping
 * somebody else's binding in place would reach every other cell that reads it.
 *
 * The note that remains is the half `format` cannot fix and the Python side does not have: R has
 * no 64-bit integer, so an 18-digit id that arrived as a `numeric` was already a different neuron
 * before this line ran. The fix is at the read, which is why neuprintr's own `neuprint_ids()`
 * returns character.
 *
 * Nothing is emitted for the ids a frame names that the list has no neuron for: they are simply
 * absent, which is the node's rule — it counts them and warns rather than refusing.
 */
registerEmitter('neuron.selectNeurons', (ctx) => {
  const src = ctx.wired('in')
  const frame = ctx.wired('neurons')
  const out = ctx.output('out')
  const column = readSelection(ctx)
  const ids = `${ctx.name}_ids`
  return [
    ...ctx.note(
      'R has no 64-bit integer, so an 18-digit root id read as a number was already rounded ' +
        'before this line. If these are CAVE ids, read that column as character where it is loaded.',
    ),
    `${ids} <- format(${frame}[[${rStr(column)}]], scientific = FALSE, trim = TRUE)`,
    `${out} <- ${src}[names(${src}) %in% ${ids}]`,
  ]
})

/**
 * Points in Volumes: `nat::pointsinside`, once per shell.
 *
 * R is the easier language here for once, and it is the same reason `Split Neurons` goes the
 * other way: that node needs an attribute table, which nat has and navis does not, while this
 * one needs a coordinate matrix and a surface, which both have. `neuron.roiMeshes` emits a
 * **named** list of `mesh3d`, so `coda_in_volumes` fills the column with region names rather
 * than indices with no extra work.
 *
 * Two notes, matching the Python emitter's, and one that is R's alone:
 *
 * - **Rvcg.** `nat::pointsinside` dispatches to it and nat only *suggests* it, so a reader with
 *   nat alone gets an error naming the package. Said here rather than worked around: the
 *   alternative is a bounding-box fallback, which answers a different question quietly.
 * - **A different containment test**, as in the notebook — this one is Rvcg's ray casting
 *   rather than Coda's BVH, so a point on a face is each library's answer.
 * - **The column vocabulary is neuprintr's**, which this export already says at the Synapses
 *   cell: `x`/`y`/`z` are the columns the helper reads and they are the same in both, but the
 *   frame around them carries `bodyid` where the canvas carries `neuronId`.
 */
registerEmitter('neuron.pointsInVolumes', (ctx) => {
  const points = ctx.wired('points')
  const volumes = ctx.wired('volumes')
  const name = volumeColumnName(ctx.params)
  const inside = ctx.output('inside')
  const outside = ctx.output('outside')
  const split = `${ctx.name}_split`

  ctx.library('nat')
  ctx.helper('coda_in_volumes')
  return [
    ...ctx.note(
      'nat::pointsinside needs Rvcg, which nat does not install for you. Run ' +
        'install.packages("Rvcg") if this errors. Rvcg and Coda use different inside tests, ' +
        'so they agree on any closed mesh except for points on its surface.',
    ),
    `${split} <- coda_in_volumes(${points}, ${volumes}, ${rStr(name)})`,
    `${inside} <- ${split}$points[!is.na(${split}$points[[${rStr(name)}]]), ]`,
    `${outside} <- ${split}$points[is.na(${split}$points[[${rStr(name)}]]), ]`,
    `cat(nrow(${inside}), "points inside ·", nrow(${outside}), "outside ·",`,
    `    ${split}$overlapping, "in more than one volume\n")`,
  ]
})

/**
 * Synapses to Edges: the fold, in `coda_synapse_edges`.
 *
 * Base R, and the cell is the call plus the two counts the canvas warns about — `cat` where the
 * notebook prints, for `Points in Volumes`' reason one node upstream.
 *
 * **The one note is R's alone, and it is about the cell above rather than this one.** The R
 * `Synapses` emitter says out loud that neuprintr answers in its own vocabulary — `bodyid` and a
 * 0/1 `prepost` where Coda carries `neuronId` and a `"pre"`/`"post"` polarity — and normalises
 * nothing. The names here are resolved against the *canvas's* schema (`readPlan`, invariant 5),
 * so on that path they name columns the R frame does not have. It is exactly the polarity
 * orientation that reaches this node down that path, which is what the note is gated on;
 * `Synapses Between` emits Coda's names in R as it does in Python, and needs nothing said.
 */
registerEmitter('neuron.synapseEdges', (ctx) => {
  const src = ctx.wired('in')
  const plan = readPlan(ctx)
  const refusal = edgePlanRefusal(plan)
  if (refusal !== undefined) return ctx.todo(refusal)
  const out = ctx.output('out')
  const fold = `${ctx.name}_fold`

  ctx.helper('coda_synapse_edges')
  return [
    ...(plan.polarity
      ? ctx.note(
          "These column names are Coda's. A point cloud from the Synapses cell above uses " +
            "neuprintr's names (bodyid and a 0/1 prepost), so rename those columns first.",
        )
      : []),
    `${fold} <- coda_synapse_edges(`,
    `  ${src},`,
    `  ${rValue(plan.source)},`,
    `  ${rValue(plan.target)},`,
    `  ${rValue(plan.sourceType)},`,
    `  ${rValue(plan.targetType)},`,
    `  ${rValue(plan.polarity)},`,
    // `rVector` already answers `character(0)` for an empty list, and says why.
    `  ${rVector(groupColumns(plan))}`,
    `)`,
    `${out} <- ${fold}$edges`,
    `cat(nrow(${out}), "connections \u00b7", ${fold}$dropped, "synapses with no id at one end \u00b7",`,
    `    ${fold}$unoriented, "with an unreadable polarity\n")`,
  ]
})

// ---------------------------------------------------------------------------
// Sort
// ---------------------------------------------------------------------------

const SORT_NOTES: Record<SortNote, string> = {
  textCollation:
    'Coda sorts text with numeric-aware collation, so "item2" comes before "item10". ' +
    "R uses the session's locale collation, which orders that pair the other way.",
}

registerEmitter('core.sort', (ctx) => {
  const src = ctx.wired('in')
  const plan = sortPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.library('dplyr')
  const out = ctx.output('out')
  const { column: name, descending, limit } = plan
  const lines = plan.notes.flatMap((note) => ctx.note(SORT_NOTES[note]))

  // `arrange` already puts NA last in both directions, which is Coda's rule: a null is
  // absence, not an extreme, so it does not migrate to the top when the sort is reversed.
  lines.push(`${out} <- ${src} |> arrange(${descending ? `desc(${col(name)})` : col(name)})`)
  if (limit > 0) lines.push(`${out} <- ${out} |> head(${limit})`)
  return lines
})

// ---------------------------------------------------------------------------
// Select / Select One
// ---------------------------------------------------------------------------

registerEmitter('core.select', (ctx) => {
  const src = ctx.wired('in')
  ctx.library('dplyr')
  const plan = selectPlan(ctx)
  const out = ctx.output('out')
  if (plan.note !== undefined) return [...ctx.note(plan.note), `${out} <- ${src}`]
  // `all_of` so a missing column is an error rather than a silently narrower table.
  return [`${out} <- ${src} |> select(all_of(${rVector(plan.columns)}))`]
})

registerEmitter('core.selectOne', (ctx) => {
  const src = ctx.wired('in')
  ctx.library('dplyr')
  const index = Number(ctx.params.selected)
  // R is 1-based, and this is exactly the sort of off-by-one that produces a valid answer
  // about the wrong row.
  return [`${ctx.output('item')} <- ${src} |> slice(${index + 1})`]
})

// ---------------------------------------------------------------------------
// Deduplicate
// ---------------------------------------------------------------------------

registerEmitter('core.dedupe', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const names = ctx.columns('columns')
  const keep = String(ctx.params.keep)

  /*
   * Base R's `duplicated()` rather than `dplyr::distinct()`, which is the house verb everywhere
   * else in this file. Three reasons, and they only apply to this node:
   *
   *  - `distinct()` keeps the **first** row of a set and has no argument for the other two.
   *    `duplicated(..., fromLast = TRUE)` is exactly Coda's `last`, and OR-ing the two directions
   *    is exactly `none` — one idiom covering all three, against a `group_by`/`slice`/`arrange`
   *    contortion for the second.
   *  - It **preserves row order**, where grouping reorders rows into group order. A dedupe that
   *    also reordered would be two operations wearing one name, and the difference is invisible
   *    until something downstream depends on the order.
   *  - It needs no library at all, so this chunk is honest about depending on nothing.
   */
  const subject = names.length > 0 ? `${src}[${rVector(names)}]` : src
  if (keep === 'none') {
    // Both directions: a row is dropped when anything before *or* after it matches, which leaves
    // only the rows that were already unique.
    return [
      `${out} <- ${src}[!(duplicated(${subject}) | duplicated(${subject}, fromLast = TRUE)), ]`,
    ]
  }
  const fromLast = keep === 'last' ? ', fromLast = TRUE' : ''
  return [`${out} <- ${src}[!duplicated(${subject}${fromLast}), ]`]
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
    return [`${out} <- ${src}`]
  }

  ctx.helper('coda_combine')

  /*
   * A column already holding the result's name is renamed rather than overwritten — the node's
   * own rule, and the opposite of what `df[[name]] <- ...` does. Taken from `combineLayout`, the
   * same function the node's own halves use, rather than reconstructed by diffing
   * `combineSchema`'s output positionally; an unknown input schema predicts nothing and the
   * assignment lands as base R would have it.
   */
  const inNames = ctx.schema('in')?.columns.map((c) => c.name) ?? []
  const layout = combineLayout(inNames, { columns, into, sourceColumn })
  const renamed = inNames.flatMap((name, i) =>
    layout.renamed[i] === name ? [] : [[name, layout.renamed[i]!] as const],
  )

  // A time combined into text is written as the canvas writes it (`cellText`).
  const textResult =
    combinePlan(ctx.schema('in'), { columns, into, sourceColumn })?.dtype === 'str'
  const times = textResult ? timeColumnsOf(ctx, 'in', columns) : []
  if (times.length > 0) ctx.library('dplyr')
  const from = times.length > 0 ? `(${src} |> ${rTimesAsText(times)})` : src
  const lines = [`${out} <- ${src}`]
  for (const [from, to] of renamed) {
    lines.push(`names(${out})[names(${out}) == ${rStr(from)}] <- ${rStr(to)}`)
  }
  lines.push(`${out}[[${rStr(into)}]] <- coda_combine(${from}, ${rVector(columns)})`)
  if (sourceColumn) {
    const name = layout.sourceName ?? sourceColumn
    lines.push(
      `${out}[[${rStr(name)}]] <- coda_combine(${src}, ${rVector(columns)}, source = TRUE)`,
    )
  }
  return lines
})

// ---------------------------------------------------------------------------
// Relabel
// ---------------------------------------------------------------------------

/**
 * One column rewritten through a mapping table. `coda_relabel` carries every rule — see the
 * helper for which of them base R gets wrong, and `emitters/table.ts` in Python for the same
 * call one language over.
 *
 * The target name is `relabelTarget`'s, not the helper's fallback: `df[[name]] <- ...`
 * overwrites a column of that name where Coda suffixes.
 */
registerEmitter('core.relabel', (ctx) => {
  const src = ctx.wired('in')
  const map = ctx.wired('map')
  const plan = relabelPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.helper('coda_relabel')
  const out = ctx.output('out')
  const { column, keyColumn, valueColumn, unmatched, target } = plan
  return [
    `${out} <- coda_relabel(${src}, ${rStr(column)}, ${map}, ${rStr(keyColumn)}, ` +
      `${rStr(valueColumn)}, into = ${rStr(target)}, unmatched = ${rStr(unmatched)})`,
  ]
})

// ---------------------------------------------------------------------------
// Group By
// ---------------------------------------------------------------------------

/**
 * Coda's aggregations as R expressions over one column, `x`.
 *
 * Expressions rather than bare function names, because **four of the seven need an argument to
 * mean what Coda means** and writing that argument at the call site put it three lines from the
 * name it belongs to. Every one of these differences is a wrong number rather than an error:
 *
 *  - `sum`/`mean` without `na.rm` answer **`NA` for a group with a single null in it**, so one
 *    missing weight takes out the whole row.
 *  - `n_distinct` counts `NA` as a distinct value where Coda and `nunique` do not.
 *  - `min`/`max` answer `Inf`/`-Inf` with a warning for a group holding no value at all, which is
 *    why those two are generated helpers — see `coda_min`.
 */
const AGG_EXPRESSIONS: Record<AggFn, (x: string) => string> = {
  sum: (x) => `sum(${x}, na.rm = TRUE)`,
  mean: (x) => `mean(${x}, na.rm = TRUE)`,
  min: (x) => `coda_min(${x})`,
  max: (x) => `coda_max(${x})`,
  count: () => 'n()',
  countDistinct: (x) => `n_distinct(${x}, na.rm = TRUE)`,
  join: (x) => `coda_join(${x})`,
}

/**
 * The generated helpers an aggregation needs, so the emitter requests exactly those.
 *
 * Keyed on `AggFn | ReduceStat` because what it records is a fact about **base R** rather than
 * about either node's vocabulary: `min`/`max` answer `±Inf` on an all-`NA` vector whoever asked.
 * `Reduce Matrix` reads the same two entries, where a second table of its own could drift from
 * the helper names in `helpers.ts`.
 */
const AGG_HELPERS: Partial<Record<AggFn | ReduceStat, readonly string[]>> = {
  min: ['coda_min'],
  max: ['coda_max'],
  join: ['coda_join'],
}

/**
 * The same aggregations as bare function *names*, for `pivot_wider`'s `values_fn`.
 *
 * A separate table rather than a second use of `AGG_EXPRESSIONS`, because the two arguments are
 * different things: `summarise` takes a call over a named column, and `values_fn` takes a function
 * value. Deliberately not switched to the `na.rm` forms above — `core.pivot` is a different node
 * with its own null contract (an absent cell reads as 0 on both sides, which is what
 * `values_fill` reproduces), and changing what it emits is not this table's business.
 */
const PIVOT_AGG_FUNCS: Record<AggFn, string> = {
  sum: 'sum',
  mean: 'mean',
  min: 'min',
  max: 'max',
  count: 'n',
  countDistinct: 'n_distinct',
  join: 'coda_join',
}

registerEmitter('core.groupBy', (ctx) => {
  const src = ctx.wired('in')
  const plan = groupByPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.library('dplyr')
  const out = ctx.output('out')
  if (plan.aggregate.refusal !== undefined) return ctx.todo(plan.aggregate.refusal)
  const { by, bucket, bucketed, maybeTimes } = plan
  const { agg, values } = plan.aggregate
  for (const helper of AGG_HELPERS[agg] ?? []) ctx.helper(helper)
  if (bucketed.length > 0 || maybeTimes.length > 0) ctx.library('lubridate')
  // A column whose type was not known at export is asked when the chunk runs.
  const keyOf = (c: string) =>
    bucketed.includes(c)
      ? `${col(`.coda_${c}`)} = ${rTimeBucket(col(c), bucket)}`
      : maybeTimes.includes(c)
        ? `${col(`.coda_${c}`)} = if (inherits(${col(c)}, "POSIXct")) ${rTimeBucket(col(c), bucket)} else ${col(c)}`
        : col(c)
  const renamed = by.filter((c) => bucketed.includes(c) || maybeTimes.includes(c))
  // `join` lists a time as the canvas writes it (`cellText`), not `as.character`'s spelling.
  const joinedTimes = agg === 'join' ? timeColumnsOf(ctx, 'in', values) : []

  // `n` rides along with every aggregation, exactly as the node emits it, and one summary per
  // value column beside it. Written out rather than reached through `across()`: the names Coda
  // publishes are `<agg>_<column>`, which is `.names = "{.fn}_{.col}"` only as long as the
  // function is passed under exactly that name — a spelling `across` would silently vary, and
  // half of these are not a bare name at all (see `AGG_EXPRESSIONS`).
  const aggs = ['n = n()']
  for (const value of values) {
    aggs.push(`${col(aggColumnName(agg, value))} = ${AGG_EXPRESSIONS[agg](col(value))}`)
  }

  return [
    // `.groups = "drop"` because a silently grouped result changes what every later verb does.
    `${out} <- ${src} |>`,
    // `Time bucket`: each time key grouped by its bucket under a temporary name, so the column
    // itself — which `Of columns` may also read — keeps its own times, as on the canvas.
    `  group_by(${by.map(keyOf).join(', ')}) |>`,
    ...(joinedTimes.length > 0 ? [`  ${rTimesAsText(joinedTimes)} |>`] : []),
    `  summarise(${aggs.join(', ')}, .groups = "drop")${renamed.length > 0 ? ' |>' : ''}`,
    ...(renamed.length > 0
      ? [`  rename(${renamed.map((c) => `${col(c)} = ${col(`.coda_${c}`)}`).join(', ')})`]
      : []),
  ]
})

// ---------------------------------------------------------------------------
// Rename
// ---------------------------------------------------------------------------

/**
 * `rename(any_of(...))` rather than `rename(new = old)`, and that is not a style choice: bare
 * `rename` **errors** on a column the frame does not carry, where Coda's rule is that such a
 * row renames nothing. `any_of` is the tidyselect form that renames what is there and passes
 * over what is not, which is the same tolerance `df.rename(columns=...)` has in pandas.
 *
 * The named vector reads backwards from Coda's rows on purpose — tidyselect spells it
 * `new = "old"`, where `renameMapping` answers `[from, to]`. Note also that the mapping is
 * resolved against the incoming schema first, so a collision comes out as the suffix Coda
 * applies rather than as `rename`'s "Names must be unique" error.
 */
registerEmitter('core.rename', (ctx) => {
  const src = ctx.wired('in')
  const pairs = renameMapping(ctx.schema('in'), decodeRenames(ctx.params.renames))
  ctx.library('dplyr')
  const out = ctx.output('out')

  // An unconfigured Rename is a pass-through on the canvas, so it is one here.
  if (pairs.length === 0) return [`${out} <- ${src}`]

  /*
   * Joined rather than one entry per line, which is what `select(all_of(...))` above already
   * does — and here it is load-bearing as well as consistent. Python takes a trailing comma in
   * a dict and R does **not** take one in `c()`: `c(a = 1,)` is `argument 2 is empty`, a parse
   * error in a document knitr aborts on rather than a stylistic wart. Verified against R 4.4,
   * since the same shape one file over is perfectly legal. `join` cannot produce one at all,
   * where a per-line index test is a hand-rolled separator somebody has to check is not off by
   * one.
   */
  const entries = pairs.map(([from, to]) => `${col(to)} = ${rStr(from)}`)
  return [`${out} <- ${src} |>`, `  rename(any_of(c(${entries.join(', ')})))`]
})

// ---------------------------------------------------------------------------
// Join / Stack
// ---------------------------------------------------------------------------

registerEmitter('core.join', (ctx) => {
  const left = ctx.wired('left')
  const right = ctx.wired('right')
  const plan = joinPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.library('dplyr')
  const out = ctx.output('out')
  const { leftKey, rightKey, how, suffix } = plan
  const verb =
    { left: 'left_join', inner: 'inner_join', outer: 'full_join', right: 'right_join' }[how] ??
    'left_join'

  /*
   * Which side is deduplicated flips with the direction, and getting it wrong costs a row count
   * rather than an error. `left`/`inner`/`outer` match *into* the right, so the right is the
   * side a duplicated key would multiply; `right` is the mirror, and thinning the right there
   * would drop rows a right join is defined to keep.
   */
  const distinct = (frame: string, key: string) =>
    `${frame} |> distinct(${col(key)}, .keep_all = TRUE)`

  return [
    ...ctx.note(
      'Coda keeps the first matching row, so a duplicated key does not add extra rows. ' +
        '`distinct` reproduces that; without it the join returns every matching pair.',
    ),
    /*
     * The one place R is the closer of the two languages, so it is worth saying which way
     * round that is: `join_by(a == b)` publishes a *single* key column, coalesced from both
     * sides, which is exactly what `joinTables` does and what the pandas cell has to rebuild
     * by hand.
     */
    ...(how === 'right'
      ? ctx.note(
          'Row **order** differs here, and only here. Coda emits one row per right-table row ' +
            "in the right table's order; dplyr 1.2 puts the matched rows in the left table's " +
            'order and the unmatched right rows after them. The rows themselves are identical, so ' +
            'add an `arrange()` only if something downstream depends on the order.',
        )
      : []),
    `${out} <- ${how === 'right' ? distinct(left, leftKey) : left} |>`,
    `  ${verb}(`,
    `    ${how === 'right' ? right : distinct(right, rightKey)},`,
    `    by = join_by(${col(leftKey)} == ${col(rightKey)}),`,
    `    suffix = c("", ${rStr(suffix)})`,
    `  )`,
  ]
})

/**
 * Any number of data frames end to end: `core.stack`'s whole body, and the points branch of
 * `neuron.stack`.
 *
 * Shared rather than copied, because the copy had drifted three ways — `rbind` for
 * `bind_rows`, which errors outright on frames whose columns differ where the node null-fills;
 * a bare column name where `col()` quotes one that needs it; and no `ctx.library('dplyr')` at
 * all. Each of the three is invisible until somebody runs the document.
 */
function stackFrames(ctx: EmitContext, plan: StackPlan): string[] {
  ctx.library('dplyr')
  const out = ctx.output('out')
  const frames = plan.inputs
  // `bind_rows` unions the columns and fills the gaps with NA, which is what the node does —
  // a column only some inputs carry is not recorded for the others' rows.
  if (!plan.source) return [`${out} <- bind_rows(${frames.join(', ')})`]
  const { column, labels } = plan.source
  return [
    `${out} <- bind_rows(`,
    ...frames.map(
      (frame, i) =>
        `  ${frame} |> mutate(${col(column)} = ${rStr(labels[i]!)})` +
        (i === frames.length - 1 ? '' : ','),
    ),
    `)`,
  ]
}

registerEmitter('core.stack', (ctx) => stackFrames(ctx, stackPlan(ctx, false)))

// ---------------------------------------------------------------------------
// Sample
// ---------------------------------------------------------------------------

registerEmitter('core.sample', (ctx) => {
  const src = ctx.wired('in')
  ctx.library('dplyr')
  const out = ctx.output('out')
  const plan = samplePlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { count, step, seed } = plan

  switch (plan.mode) {
    case 'head':
      return [`${out} <- ${src} |> head(${count})`]
    case 'tail':
      return [`${out} <- ${src} |> tail(${count})`]
    case 'stride':
      return [`${out} <- ${src} |> slice(seq(1, n(), by = ${step}))`]
    case 'random':
      // Not `slice_sample(...)` with `set.seed`: R's Mersenne Twister is a different generator,
      // so the same seed draws different rows and the document silently disagrees with the
      // canvas. The helper is Coda's own generator.
      ctx.helper('coda_sample_rows')
      return [`${out} <- ${src} |> slice(coda_sample_rows(nrow(${src}), ${count}, ${seed}))`]
  }
})

// ---------------------------------------------------------------------------
// Pivot / Normalize
// ---------------------------------------------------------------------------

registerEmitter('core.pivot', (ctx) => {
  const src = ctx.wired('in')
  const plan = pivotPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  ctx.library('dplyr')
  ctx.library('tidyr')
  const { rows, columns: cols, agg, value } = plan
  const matrix = ctx.output('matrix')
  const table = ctx.output('table')

  return [
    // `values_fill = 0`: an absent pair reads as 0 in both of Coda's outputs, rather than as
    // a null the table half invented.
    `${table} <- ${src} |>`,
    `  pivot_wider(`,
    `    id_cols = ${col(rows)},`,
    `    names_from = ${col(cols)},`,
    ...(value ? [`    values_from = ${col(value)},`] : []),
    `    values_fn = ${PIVOT_AGG_FUNCS[agg] === 'n' ? 'length' : PIVOT_AGG_FUNCS[agg]},`,
    `    values_fill = 0`,
    `  )`,
    ``,
    `# The matrix half of the same pivot: row labels moved into rownames.`,
    `${matrix} <- as.matrix(${table}[, -1])`,
    `rownames(${matrix}) <- ${table}[[1]]`,
  ]
})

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
    return [`${out} <- ${src}`]
  }

  ctx.library('dplyr')
  ctx.library('tidyr')

  /*
   * `pivot_longer` keeps every column it was not given, which is what an unset Keep means here
   * too — so only an explicit Keep needs saying, as a `select` in front of the fold.
   */
  const kept = plan?.kept ?? [...new Set(spec.keep)]
  const selection =
    spec.keep.length > 0 ? [`  select(all_of(${rVector([...kept, ...melted])})) |>`] : []

  /*
   * The widening the node's own `combinedDType` does, said in code because `pivot_longer`
   * refuses instead: folding a count together with a label is "Can't combine <double> and
   * <character>", where Coda has already decided the honest common type is text.
   */
  const folded = melted.map((n) => ctx.schema('in')?.columns.find((c) => c.name === n)?.dtype)
  const transform =
    plan?.dtype === 'str' && folded.some((d) => d && d !== 'str')
      ? [`    values_transform = list(${rStr(valueCol)} = as.character),`]
      : []

  const lines = [
    // tidyr folds row by row, which is Coda's order exactly — unlike `pandas.melt`.
    `${out} <- ${src} |>`,
    ...selection,
    // A time folded into a text value column is written as the canvas writes it (`cellText`).
    ...(plan?.dtype === 'str' && timeColumnsOf(ctx, 'in', melted).length > 0
      ? [`  ${rTimesAsText(timeColumnsOf(ctx, 'in', melted))} |>`]
      : []),
    `  pivot_longer(`,
    `    cols = all_of(${rVector(melted)}),`,
    `    names_to = ${rStr(nameCol)},`,
    ...transform,
    `    values_to = ${rStr(valueCol)}`,
    `  )`,
  ]

  if (spec.dropEmpty) {
    // `values_drop_na` alone would leave the blanks: Coda counts null and the empty string as
    // one absence. A zero is neither, and stays.
    lines.push(
      `${out} <- ${out} |>`,
      `  filter(!is.na(${col(valueCol)}), ${col(valueCol)} != ${rStr('')})`,
    )
  }
  return lines
})

registerEmitter('core.normalize', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const plan = normalizePlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  /*
   * `[!is.finite()] <- 0` was the old ending and it reproduced Coda's old bug: a line that holds
   * values and still totals zero or less has no fraction — `+5` against `-5` divides to `±Inf` —
   * and zero there is a manufactured measurement rather than the answer. The totals are masked to
   * `NA` instead, so an unusable line divides to `NA` and `geom_tile` leaves it blank.
   *
   * `empty_` is the other half and it is not symmetric with it: a line of pure zeroes is
   * *measured*, so it stays zero rather than becoming a hole in the picture.
   *
   * `m / v` recycles `v` down each column, so a row-total vector applies per row; the column arm
   * transposes for the same reason it always did.
   */
  switch (plan.mode) {
    case 'none':
      return [`${out} <- ${src}`]
    case 'row':
      return [
        `totals_ <- rowSums(${src})`,
        `empty_ <- rowSums(${src} != 0, na.rm = TRUE) == 0`,
        `${out} <- ${src} / ifelse(totals_ > 0, totals_, NA_real_)`,
        `${out}[empty_, ] <- 0`,
      ]
    case 'column':
      return [
        `totals_ <- colSums(${src})`,
        `empty_ <- colSums(${src} != 0, na.rm = TRUE) == 0`,
        `${out} <- t(t(${src}) / ifelse(totals_ > 0, totals_, NA_real_))`,
        `${out}[, empty_] <- 0`,
      ]
    case 'max':
      // The largest *magnitude*, so a matrix of signed scores keeps its sign; identical to
      // `max()` whenever nothing is negative.
      return [
        `scale_ <- max(abs(${src}), na.rm = TRUE)`,
        `${out} <- if (is.finite(scale_) && scale_ > 0) ${src} / scale_ else ${src} * 0`,
      ]
    case 'log':
      // `log10` of a non-positive argument is NaN with a warning, which is the same answer Coda
      // gives for a cell at or below -1.
      return [`${out} <- log10(1 + ${src})`]
  }
})

// ---------------------------------------------------------------------------
// Importers
// ---------------------------------------------------------------------------

/**
 * The two shaping controls both importers share — the notebook emitter's twin.
 *
 * **The id rename carries a retype.** `uploadShapeSchema` types the renamed column `str` and
 * `uploadShapeTable` stringifies its cells, so a document that only renamed held whatever
 * `read_csv` guessed — a `double` for a column of digits, which is the case R punishes hardest:
 * `bind_rows` on `<double>` against `<character>` errors outright rather than coercing.
 */
function shapingLines(ctx: EmitContext, out: string): string[] {
  const lines: string[] = []
  const idColumn = String(ctx.params.idColumn)
  const textColumns = ctx.columns('textColumns')
  const timeColumns = importTimeColumns({
    idColumn,
    textColumns,
    timeColumns: ctx.columns('timeColumns'),
  })

  if (idColumn) {
    ctx.library('dplyr')
    lines.push(
      `${out} <- ${out} |> rename(neuronId = ${col(idColumn)})`,
      codaIds(ctx, out, ID_COLUMN_NAME),
    )
  }
  if (textColumns.length > 0) {
    ctx.library('dplyr')
    lines.push(
      `${out} <- ${out} |> mutate(across(all_of(${rVector(textColumns)}), as.character))`,
    )
  }
  if (timeColumns.length > 0) {
    // `read_csv` may already have read an ISO column as a date-time or a date; `as_datetime`
    // takes either, or text, into UTC, and leaves what is not a time NA — the card's rule.
    ctx.library('dplyr')
    ctx.library('lubridate')
    lines.push(
      // The canvas's pattern first (`ISO_TIME`): lubridate also takes `2024/06/01` and numbers.
      `${out} <- ${out} |> mutate(across(all_of(${rVector(timeColumns)}), \\(x) {`,
      `  x <- as.character(x)`,
      `  x[!grepl(${rStr(ISO_TIME.source)}, x, ignore.case = TRUE, perl = TRUE)] <- NA`,
      `  suppressWarnings(lubridate::as_datetime(x, tz = "UTC"))`,
      `}))`,
    )
  }
  return lines
}

registerEmitter('core.uploadTable', (ctx) => {
  ctx.library('readr')
  const out = ctx.output('out')
  const fileName = String(ctx.params.fileName)
  return [
    ...ctx.note(
      fileName
        ? `Coda stores an uploaded table in the browser, so its rows are not ` +
            `in this document. Point this at your copy of "${fileName}".`
        : 'This Upload Table node has no file. Point the path below at your CSV.',
    ),
    `${out} <- read_csv(${rStr(fileName || 'your-table.csv')}, show_col_types = FALSE)`,
    ...shapingLines(ctx, out),
  ]
})

/**
 * Region shells read off disk, as `mesh3d`.
 *
 * Three formats and, unlike navis's one call, **three different routes** — which is the finding
 * rather than an inconvenience, since each was checked by running it:
 *
 *  - OBJ is `rgl::readOBJ`, which answers a `mesh3d` directly.
 *  - STL is `rgl::readSTL`, which with `plot = FALSE` answers a **matrix of triangle corners**,
 *    not a mesh — `m$vb` on it is "$ operator is invalid for atomic vectors", which reads as a
 *    corrupt file. `tmesh3d` is what turns it into one.
 *  - PLY has no reader in rgl at all, so it goes through `Rvcg::vcgImport` — which nat only
 *    *suggests*, so the cell says so, exactly as `Points in Volumes` does for `pointsinside`.
 *
 * One more difference worth stating rather than discovering: an STL stores every triangle's
 * corners separately and `readSTL` does not merge them, where Coda's reader does. The same
 * sphere is 42 vertices on the canvas and 240 here, with identical triangles and identical
 * shape — so a vertex count taken from this document will not match the card's.
 */
registerEmitter('core.uploadMesh', (ctx) => {
  /*
   * No `ctx.library` call: every reader is namespaced. **rgl is in nat's `Depends`**, so it is
   * attached the moment anything else in this document runs, and Rvcg is only *suggested* — so
   * `Rvcg::vcgImport` is the same arrangement `Points in Volumes` makes for `pointsinside`,
   * where naming the package in the setup chunk would demand it of a reader whose files are all
   * OBJ.
   */
  ctx.helper('coda_read_mesh')
  const out = ctx.output('meshes')
  const fileName = String(ctx.params.fileName)
  const unit = uploadMeshUnit(ctx.params.units)

  return [
    ...ctx.note(
      fileName
        ? `Coda stores uploaded meshes in the browser, so they are not in this document. Point ` +
            `this at your copy of "${fileName}". OBJ and STL are read with rgl (installed with ` +
            `nat); PLY needs Rvcg: install.packages("Rvcg").`
        : 'This Upload Mesh node has no files. Point the paths below at your OBJ, STL or PLY.',
    ),
    `${out}_paths <- c(${rStr(fileName || 'your-region.obj')})`,
    `${out} <- lapply(${out}_paths, coda_read_mesh)`,
    // The stem, which is what Coda calls a region and what navis's reader names a Volume.
    `names(${out}) <- tools::file_path_sans_ext(basename(${out}_paths))`,
    ...(unit.nm === 1
      ? []
      : [
          ``,
          `# These files are in ${unit.label} (Coda's \`Units\`). Convert to nanometres,`,
          `# which is what everything downstream expects.`,
          `${out} <- lapply(${out}, function(m) { m$vb[1:3, ] <- m$vb[1:3, ] * ${unit.nm}; m })`,
        ]),
  ]
})

/**
 * The box as a named list of one `mesh3d`, the shape `Upload Mesh` emits, so `coda_in_volumes`
 * and the viewers take it unchanged. `rgl` is in nat's `Depends`, hence no `ctx.library`. Corners
 * already in nanometres (`readBox`); faces one-based for R. The Layers port has no R form.
 */
registerEmitter('core.boundingBox', (ctx) => {
  const read = readBox(ctx.params)
  if ('error' in read) return ctx.todo(read.error)
  const out = ctx.output('meshes')
  const faces = BOX_FACES.flat().map((i) => i + 1)
  return [
    `${out} <- list(rgl::tmesh3d(`,
    ...rArgs([
      `vertices = matrix(${rVector(boxVertices(read.box).flat())}, nrow = 3)`,
      `indices = matrix(${rVector(faces)}, nrow = 3)`,
      `homogeneous = FALSE`,
    ]),
    `))`,
    `names(${out}) <- ${rStr(read.name)}`,
    ...ctx.note('Neuroglancer layers cannot be exported to R, so `Layers` is NULL.'),
    `${ctx.output('layers')} <- NULL`,
  ]
})

registerEmitter('core.tableFromUrl', (ctx) => {
  ctx.library('readr')
  const out = ctx.output('out')
  const plan = tableFromUrlPlan(ctx.params)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)
  const { typed, url } = plan
  return [
    ...(url === typed ? [] : ctx.note(rawFileNote(typed, 'readr'))),
    `${out} <- read_csv(${rStr(url)}, show_col_types = FALSE)`,
    ...shapingLines(ctx, out),
  ]
})

/**
 * Stack Neurons, as a `nat` neuronlist.
 *
 * `c()` on two neuronlists concatenates them *and* merges the attached data frames, which is
 * the same pairing this node has to keep — the geometry and its attribute table move together
 * or every neuron after the join wears somebody else\u2019s name.
 *
 * The source column is assigned through the neuronlist\u2019s own `[, 'col'] <-`, which writes
 * to that attached frame. That is what `plot3d(..., soma = )` and the nat colour helpers read,
 * so the co-visualisation gesture survives here as it does in Python.
 *
 * **Points take the `bind_rows` branch** — `core.stack`'s code — being a data frame on this side
 * rather than a neuron object. Which branch, the inputs and their labels are `stackPlan`'s, read
 * off the first input's type rather than guessed, since the two emit unrelated cells.
 */
registerEmitter('neuron.stack', (ctx) => {
  const plan = stackPlan(ctx, true)
  if (plan.as === 'frames') return stackFrames(ctx, plan)

  const out = ctx.output('out')
  ctx.library('nat')
  const joined = `c(${plan.inputs.join(', ')})`
  if (!plan.source) return [`${out} <- ${joined}`]

  const { column, labels } = plan.source
  return [
    ...ctx.note(
      'c() merges the neuronlists and their attached data frames together, so each neuron ' +
        'keeps its own row of attributes, as in Coda.',
    ),
    ...plan.inputs.map((v, i) => `${v}[, ${rStr(column)}] <- ${rStr(labels[i]!)}`),
    `${out} <- ${joined}`,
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

  ctx.helper('coda_qualify_ids')
  const args = [
    src,
    rStr(plan.column),
    `direction = ${rStr(plan.direction)}`,
    ...(plan.prefix !== undefined ? [`prefix = ${rStr(plan.prefix)}`] : []),
    ...(plan.into ? [`into = ${rStr(plan.into)}`] : []),
  ]
  return [`${ctx.output('out')} <- coda_qualify_ids(${args.join(', ')})`]
})

// ---------------------------------------------------------------------------
// Edit Table
// ---------------------------------------------------------------------------

/** R's typed `NA`, so an added column and a cleared cell carry the dtype the port publishes. */
const R_NA: Record<DType, string> = {
  i64: 'NA_integer_',
  f64: 'NA_real_',
  str: 'NA_character_',
  bool: 'NA',
  time: 'as.POSIXct(NA, tz = "UTC")',
}

/** The cast that puts a widened column into the dtype Coda widened it to. */
const R_CAST: Record<DType, string> = {
  i64: 'as.integer',
  f64: 'as.numeric',
  str: 'as.character',
  bool: 'as.logical',
  time: 'lubridate::as_datetime',
}

/**
 * One edited cell as an R literal.
 *
 * `rValue` for everything but the null, which is the only arm that differs: `rValue` answers
 * `NULL`, and assigning that into a vector *removes* the element rather than emptying it. A
 * typed `NA` is what an absent cell is in R. Quoting and number formatting stay in `r.ts`.
 */
function rCell(cell: CellValue, dtype: DType): string {
  if (cell === null) return R_NA[dtype]
  return dtype === 'time' && typeof cell === 'number' ? rTimestamp(cell) : rValue(cell)
}

/**
 * The dplyr half of `.loc[rows, column] = value`. The counterpart of the pandas emitter, and a
 * **copy** rather than a shared module for `tableFilters.ts`’ stated reason.
 *
 * Three things about R make this more than a transcription, and each would produce a wrong
 * dtype rather than an error:
 *
 *  - **`replace()` rather than `if_else()`.** `dplyr::if_else` requires both arms to have the
 *    same type and errors when they do not, which is precisely the case this node exists for —
 *    writing text into a numeric column. `replace(x, i, value)` is `x[i] <- value`, which
 *    coerces the vector exactly as Coda widens the column.
 *  - **`"name" := …`,** because a Coda column can be called anything an uploaded CSV’s header
 *    can be, including something that is not a syntactic R identifier. dplyr re-exports rlang’s
 *    `:=`, so this needs no library beyond the one already loaded.
 *  - **A typed `NA` for an added column.** Bare `NA` is *logical*, so `mutate(group = NA)` gives
 *    a logical column that the first `replace` then coerces — a dtype that depends on whether
 *    any row matched, which is the kind of difference that surfaces two joins later.
 *
 * A rule whose filter Coda could not resolve is skipped here too: same rule and same direction,
 * since a term dropped rather than refused widens what gets overwritten.
 */
registerEmitter('core.editTable', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const plan = editPlan(ctx.schema('in'), decodeSetters(ctx.params.edits))

  // An unconfigured Edit Table is a pass-through on the canvas, so it is one here.
  if (plan.noop) return [`${out} <- ${src}`]

  ctx.library('dplyr')

  /*
   * One `mutate` per step, each already indented, so the assembly below only has to decide
   * where the pipe goes. A comment rides with its step rather than being a step of its own —
   * a `|>` has to land on the last *code* line of a stage, and a trailing comment would take it.
   */
  const steps: Array<{ comment?: string; lines: string[] }> = []

  for (const entry of plan.widened) {
    steps.push({
      // A time widened to text reads as the canvas writes it (`cellText`), not `as.character`'s.
      lines: [
        entry.from === 'time' && entry.to === 'str'
          ? `  mutate(${rStr(entry.column)} := ${rIsoText(col(entry.column))})`
          : `  mutate(${rStr(entry.column)} := ${R_CAST[entry.to]}(${col(entry.column)}))`,
      ],
    })
  }
  for (const entry of plan.added) {
    steps.push({ lines: [`  mutate(${rStr(entry.column)} := ${R_NA[entry.dtype]})`] })
  }
  for (const target of plan.active) {
    // Against the *output* schema, which is what Coda matches against too: a column widened to
    // text compares as text on both sides, and a column an earlier rule added exists on both.
    const predicates = filterPredicates(target.terms, plan.schema)
    const value = rCell(target.cell, target.dtype)
    const comment = target.setter.where.trim()
      ? `where ${target.setter.where.trim()}`
      : undefined
    if (predicates.length === 0) {
      steps.push({ comment, lines: [`  mutate(${rStr(target.column)} := ${value})`] })
      continue
    }
    /*
     * `.data[[…]]` inside `mutate` as well as inside `filter` — the predicates come from the
     * shared compiler and the pronoun is valid in both, which is what lets one column reference
     * serve the mask and the vector being written.
     *
     * The `&` sits at the *end* of each line rather than the start of the next. Inside the
     * parentheses either parses, but a reader commenting one clause out gets a syntax error
     * from the leading form and a working document from this one.
     */
    steps.push({
      comment,
      lines: [
        `  mutate(${rStr(target.column)} := replace(`,
        `    .data[[${rStr(target.column)}]],`,
        ...predicates.map(
          (predicate, i) => `    ${predicate}${i < predicates.length - 1 ? ' &' : ','}`,
        ),
        `    ${value}`,
        `  ))`,
      ],
    })
  }

  const lines = [`${out} <- ${src} |>`]
  steps.forEach((step, i) => {
    if (step.comment) lines.push(`  # ${step.comment}`)
    const body = [...step.lines]
    if (i < steps.length - 1) body[body.length - 1] = `${body[body.length - 1]} |>`
    lines.push(...body)
  })

  /*
   * The regex flavour note, which the R Table viewer's chunk also attaches. `grepl(perl = TRUE)`
   * is the closer of R's two engines to JavaScript's, not the same one — and leaving it off here
   * while `out.table` carries it would say the difference applies to a filter and not to an edit.
   */
  if (usesRegex(plan.active.flatMap((target) => target.terms))) {
    lines.push(
      ...ctx.note(
        'Coda matches these regexes with JavaScript semantics and R uses PCRE via ' +
          '`grepl(perl = TRUE)`. They agree on everything these rules use; named groups and ' +
          'lookbehind differ.',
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
 * Coda's seven statistics as base-R reductions over a matrix's rows.
 *
 * `rowSums`/`rowMeans` where they exist and `apply` where they do not, which is not a style
 * choice: the two vectorised ones are an order of magnitude faster on the shapes this node is
 * written for (a trace matrix is thousands of lines by thousands of cells), and `apply` on the
 * other four is the only spelling that reaches a per-line function at all.
 *
 * Two divergences from pandas one seam over, both deliberate and both marked:
 *
 *  - `min`/`max` go through `coda_min`/`coda_max`, because `min(x, na.rm = TRUE)` answers
 *    `Inf` for a line with no values — with a warning per line — and `Inf` survives `is.na`,
 *    is not dropped by a `filter`, and plots off the end of an axis. This is `Group By`'s
 *    reason for the same two helpers, and the helpers are the same ones.
 *  - `rowMeans(na.rm = TRUE)` answers `NaN` rather than `NA` for a line with no values. That is
 *    R's own answer and `is.na(NaN)` is `TRUE`, so nothing downstream treats it as a number;
 *    naming it `NA_real_` would cost a helper for a distinction R does not draw.
 */
const REDUCE_EXPRESSIONS: Record<ReduceStat, (m: string) => string> = {
  n: (m) => `rowSums(!is.na(${m}))`,
  sum: (m) => `rowSums(${m}, na.rm = TRUE)`,
  mean: (m) => `rowMeans(${m}, na.rm = TRUE)`,
  sd: (m) => `apply(${m}, 1, sd, na.rm = TRUE)`,
  min: (m) => `apply(${m}, 1, coda_min)`,
  max: (m) => `apply(${m}, 1, coda_max)`,
  median: (m) => `apply(${m}, 1, median, na.rm = TRUE)`,
}

registerEmitter('core.reduceMatrix', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const options = readReduceOptions(ctx.params)
  for (const stat of options.stats) {
    for (const helper of AGG_HELPERS[stat] ?? []) ctx.helper(helper)
  }

  /*
   * Transposed once for the column axis, so every expression above reduces rows and the labels
   * are `rownames` in both arms.
   *
   * `as.matrix` for `viewers.ts`' reason, and it is not defensive clutter: `coda_similarity_*`
   * hands back whatever `Matrix` gave it, which for a symmetric metric is a `dsyMatrix` rather
   * than a base matrix, and `is.finite` on one of those is an error rather than a coercion. A
   * no-op on anything already dense.
   */
  const lines: string[] =
    options.axis === 'rows'
      ? [`m_ <- as.matrix(${src})`]
      : [
          `# Reducing each column, so the lines are the transpose's rows.`,
          `m_ <- t(as.matrix(${src}))`,
        ]

  // Coda skips every non-finite cell, and `na.rm` reaches only `NA` and `NaN` — an `Inf` from a
  // `log` Normalize upstream would otherwise take a whole line's mean with it.
  lines.push(`m_[!is.finite(m_)] <- NA`)

  if (options.excludeDiagonal) {
    lines.push(
      `# Only when the row and column labels are identical. A square matrix is not`,
      `# necessarily a self-comparison, and Coda skips the diagonal only in that case.`,
      `if (identical(rownames(m_), colnames(m_))) diag(m_) <- NA`,
    )
  }

  lines.push(`${out} <- data.frame(${col(LABEL_COLUMN_NAME)} = rownames(m_))`)
  // `neuronId`: see `reducedAxisIsNeurons`.
  const neurons = reducedAxisIsNeurons(ctx.inputType('in'), options.axis)
  lines.push(
    neurons
      ? `${out}[[${rStr(ID_COLUMN_NAME)}]] <- ifelse(grepl(${rStr(`^${ID_PATTERN}$`)}, ${out}[[${rStr(LABEL_COLUMN_NAME)}]]), ${out}[[${rStr(LABEL_COLUMN_NAME)}]], ${R_NA.str})`
      : `${out}[[${rStr(ID_COLUMN_NAME)}]] <- ${R_NA.str}`,
  )
  for (const stat of options.stats) {
    lines.push(
      `${out}[[${rStr(reduceColumnName(stat, options.prefix))}]] <- ${REDUCE_EXPRESSIONS[stat]('m_')}`,
    )
  }
  return lines
})

// ---------------------------------------------------------------------------
// Table to Points
// ---------------------------------------------------------------------------

/** `core.tablePoints`: the frame is the cloud — see the Python emitter for why. */
registerEmitter('core.tablePoints', (ctx) => {
  const src = ctx.wired('in')
  const out = ctx.output('out')
  const plan = tablePointsPlan(ctx)
  if (plan.refusal !== undefined) return ctx.todo(plan.refusal)

  /*
   * Written to `.coda_x` and renamed at the end rather than straight to `x`. `dplyr::mutate`
   * assigns in sequence, so an axis whose source column is named `x`, `y` or `z` would read the
   * value an earlier axis had just written — X from `z` and Z from `x` gives both the old `z`,
   * silently, and only when the pickers happen to cross.
   */
  return [
    `${out} <- ${src} |>`,
    `  dplyr::mutate(`,
    ...plan.axes.map(
      ({ axis, column, scale }) =>
        `    .coda_${axis} = suppressWarnings(as.numeric(${rCol(column)}))` +
        (scale === 1 ? ',' : ` * ${scale},`),
    ),
    `  ) |>`,
    // The same rule as the card: a row without three finite numbers has no position.
    `  dplyr::filter(is.finite(.coda_x), is.finite(.coda_y), is.finite(.coda_z)) |>`,
    `  dplyr::select(`,
    ...(plan.carry.length > 0 ? [`    dplyr::all_of(${rVector(plan.carry)}),`] : []),
    `    x = .coda_x, y = .coda_y, z = .coda_z,`,
    `  )`,
  ]
})
