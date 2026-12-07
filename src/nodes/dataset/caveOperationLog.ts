/**
 * CAVE operations log: the proofreading edits behind a datastack's neurons, one row per edit —
 * for plotting who edited, and when.
 *
 * **Two sources** — `data/cave/operationLog.ts` has the routes and the measurements. Per neuron
 * reads each wired neuron's history, about ten seconds a neuron. Every edit in a window reads the
 * log itself in runs of operation ids, about a minute for a month of FlyWire and an hour for all of
 * it, and looks the editors' names up on the login service.
 *
 * **One schema for both**, so a chart built on one keeps working on the other: the columns a route
 * does not answer are null rather than absent (`neuronId` and `before_root_ids` on the whole
 * log). The time is one `time` column, `timestamp`: Group By buckets it by day, week, month or
 * year, and a Line Chart draws it on a date axis.
 *
 * **An edit appears once per queried neuron it shaped.** Two neurons merged together each carry
 * the merge in their history, so counting edits per user over a set counts that one twice. Said in
 * the guide; `operation_id` is there to deduplicate on.
 *
 * The Dataset input is a reference, as on every CAVE tool card (`nodes/lib/caveParams.ts`).
 */

import { packNode } from '../../core/registry'
import { ID_COLUMN_NAME } from '../../core/ids'
import { T, column, tableSchema } from '../../core/types'
import type { TableSchema } from '../../core/types'
import type { CellValue, TableValue } from '../../core/values'
import { isTableValue, makeTable } from '../../core/values'
import { warnOverWait } from '../../core/limits'
import type { Slicer } from '../../core/slice'
import { sliced } from '../../core/slice'
import type { Edit, EditWindow } from '../../data/cave/operationLog'
import {
  NEURON_LOG_SECONDS,
  OPS_BATCH_SECONDS,
  editsBetween,
  neuronsEdits,
  unreadRoots,
} from '../../data/cave/operationLog'
import { notATime, parseTime } from '../../core/time'
import { grapheneFor } from '../../data/cave/rootIds'
import { plural } from '../../style/format'
import {
  CAVE_DATASET_INPUT,
  caveDatastackIssues,
  caveDatastackParam,
  caveTargetOfValue,
} from '../lib/caveParams'
import { collectIds } from '../lib/idList'

const WHOLE_LOG = 'all'

/** The output's columns, whichever source answered. The value half is `editsTable`, below. */
export const OPERATION_LOG_SCHEMA: TableSchema = tableSchema(
  column('operation_id', 'i64'),
  column('timestamp', 'time'),
  column('user_id', 'str'),
  column('user_name', 'str'),
  column('user_affiliation', 'str'),
  column('operation', 'str'),
  column(ID_COLUMN_NAME, 'str'),
  column('before_root_ids', 'str'),
  column('after_root_ids', 'str'),
)

const OUTPUT_TYPE = T.table(OPERATION_LOG_SCHEMA)

/**
 * The schema half's values, side by side with it (invariant 3), rows in time order. Sorts `edits`
 * in place: both callers hand over an array of their own.
 *
 * The whole log can be millions of rows, so the columns are sized before they are filled and the
 * loop is `sliced` (it hands the browser a turn and sees Cancel).
 */
export async function editsTable(edits: Edit[], slicer: Slicer = {}): Promise<TableValue> {
  edits.sort((a, b) => a.timestamp - b.timestamp || a.operationId - b.operationId)
  const n = edits.length
  const data: Record<string, CellValue[]> = Object.fromEntries(
    OPERATION_LOG_SCHEMA.columns.map((c) => [c.name, new Array<CellValue>(n)]),
  )
  await sliced(n, slicer, (i) => {
    const e = edits[i]!
    data.operation_id![i] = e.operationId
    data.timestamp![i] = e.timestamp
    data.user_id![i] = e.userId
    data.user_name![i] = e.userName
    data.user_affiliation![i] = e.affiliation
    data.operation![i] = e.isMerge ? 'merge' : 'split'
    data[ID_COLUMN_NAME]![i] = e.neuron
    data.before_root_ids![i] = e.before
    data.after_root_ids![i] = e.after
  })
  return makeTable(OPERATION_LOG_SCHEMA, data)
}

/** The `From`/`To` window, each field parsed once and read as UTC, and what is wrong with it. */
function readWindow(params: Record<string, unknown>): EditWindow & { issues: string[] } {
  const issues: string[] = []
  const read = (id: 'from' | 'to', label: string): number | undefined => {
    const text = String(params[id]).trim()
    if (!text || text.toLowerCase() === 'now') return undefined
    // ISO 8601 only, no zone or a bare date read as UTC: `parseTime`, which a Filter on a time
    // column uses too.
    const at = parseTime(text)
    if (at !== undefined) return at
    issues.push(`\`${label}\`: ${notATime(text)}`)
    return undefined
  }
  const from = read('from', 'From')
  const to = read('to', 'To')
  if (from !== undefined && to !== undefined && from >= to) {
    issues.push('`From` is not before `To`, so no edit can fall between them.')
  }
  return { from, to, issues }
}

export const caveOperationLogNode = packNode({
  type: 'cave:operationLog',
  label: 'CAVE operations log',
  category: 'dataset',
  description:
    'The proofreading edits of CAVE neurons, one row per edit with its user, time and kind, for plotting who edited what and when.',
  guide:
    'Reads the chunkedgraph’s operations log as a table: one row per merge or split, with the ' +
    'editor’s name and affiliation, and the time as a time column: Group By buckets it by day, ' +
    'week, month or year, and a Line Chart draws it on a date axis. By default it reads the history of each neuron in a wired table, one request per ' +
    'neuron, which takes about ten seconds a neuron; an edit that shaped two of those neurons ' +
    'appears under each, so count distinct operation_id values for a total. It can read every ' +
    'edit made between two times instead: on FlyWire a month takes about a minute, the whole ' +
    'log about an hour.',
  cost: 'expensive',
  /*
   * For the ⟳ on a whole log that ends now, which every run reads afresh. On the per-neuron route
   * a re-run asks again only for neurons that failed: a root's history cannot change, so Clear
   * Cache does not drop it (`data/cave/operationLog.ts`, beside `neuronLogs`).
   */
  dataCache: true,

  inputs: [
    CAVE_DATASET_INPUT,
    { id: 'neurons', label: 'Neurons', type: T.table(), required: false },
  ],
  outputs: [{ id: 'out', label: 'Edits', type: OUTPUT_TYPE }],
  params: [
    caveDatastackParam(
      'Datastack and materialization, as `name:number`. Ignored when a Dataset is wired.',
    ),
    {
      id: 'source',
      kind: 'enum',
      label: 'Edits of',
      default: 'neurons',
      options: [
        { value: 'neurons', label: 'the wired neurons' },
        { value: WHOLE_LOG, label: 'everything' },
      ],
      help: '"the wired neurons" reads the edit history of every neuron in the `Neurons` table: the merges and splits that made each one what it is. It is one request per neuron, about ten seconds each. "everything" reads every edit made on the datastack between `From` and `To`, about a minute per month of FlyWire’s log; it has no `before_root_ids` and no neuron.',
    },
    {
      id: 'idColumn',
      kind: 'column',
      label: 'ID column',
      from: 'neurons',
      default: ID_COLUMN_NAME,
      help: 'The root ids whose edit histories to read.',
      visibleIf: (params) => params.source !== WHOLE_LOG,
    },
    {
      id: 'from',
      kind: 'string',
      label: 'From',
      placeholder: '2024-01-01',
      default: '',
      help: 'Keep edits made at or after this time, in ISO 8601 (UTC). Empty means from the start. For "everything" only the edits in the window are read, so leaving it empty reads the whole log: about an hour on FlyWire.',
    },
    {
      id: 'to',
      kind: 'string',
      label: 'To',
      placeholder: 'now',
      default: '',
      help: 'Keep edits made before this time, in ISO 8601 (UTC). Empty or `now` means up to now; for "everything", the ⟳ on the card reads the log again.',
    },
  ],

  inferOutputs: () => ({ out: OUTPUT_TYPE }),

  validate: (ctx) => {
    const issues = [
      ...caveDatastackIssues(ctx.inputs.dataset, ctx.params),
      ...readWindow(ctx.params).issues,
    ]
    if (ctx.params.source === WHOLE_LOG && ctx.inputs.neurons) {
      // Still in the provenance key while wired, so an edit upstream would re-read the whole log.
      issues.push(
        '`Neurons` is not read when `Edits of` is "everything". Unwire it, or an edit upstream ' +
          'of it reads the whole log again.',
      )
    }
    if (ctx.params.source !== WHOLE_LOG && !ctx.inputs.neurons) {
      issues.push(
        'Wire a table of neurons into `Neurons`, or set `Edits of` to "everything" for every edit between `From` and `To`.',
      )
    }
    return issues
  },

  evaluate: async (ctx) => {
    const target = caveTargetOfValue(ctx.input('dataset'), ctx.params)
    if (!target) {
      throw new Error(
        'Name a datastack, e.g. flywire_fafb_public:783, or wire a CAVE Dataset into `Dataset`.',
      )
    }
    const { issues, ...window } = readWindow(ctx.params)
    if (issues[0]) throw new Error(issues[0])
    const options = { deployment: target.deployment, signal: ctx.signal }

    const graphene = await grapheneFor(target.datastack, options)
    if (!graphene) {
      throw new Error(
        `${target.datastack} has no chunkedgraph, so its segmentation is not edited and there is no operations log.`,
      )
    }

    if (ctx.params.source === WHOLE_LOG) {
      // A window ending now or later moves with the clock: say when it was read, which puts the ⟳
      // on the card.
      if (window.to === undefined || window.to > Date.now()) ctx.reportFetched(Date.now())
      ctx.progress(0, 'finding the window in the log')
      const read = await editsBetween(graphene, window, options, {
        planned: (batches) =>
          warnOverWait(ctx, {
            seconds: batches * OPS_BATCH_SECONDS,
            what: `Reading ${plural(batches, 'batch', 'batches')} of the operations log`,
            lever: 'A shorter window between `From` and `To` shortens it.',
          }),
        progress: (done, of) =>
          ctx.progress(
            0.9 * (of > 0 ? done / of : 1),
            `${done.toLocaleString()} of ${plural(of, 'batch', 'batches')}`,
          ),
      })
      if (read.unreadIds > 0) {
        ctx.warn(
          `${plural(read.unreadIds, 'operation id')} could not be read, so any edits among them ` +
            `are missing from the table (${read.firstError ?? 'no reason given'}).`,
        )
      }
      if (read.unnamed) {
        ctx.warn(
          `Some editors' names could not be looked up, so their \`user_name\` and ` +
            `\`user_affiliation\` are empty; \`user_id\` still tells them apart (${read.unnamed}).`,
        )
      }
      return { out: await editsTable(read.edits, rowSlicer(ctx)) }
    }

    const neurons = ctx.input('neurons')
    if (!isTableValue(neurons)) throw new Error('Wire a table of neurons into `Neurons`.')
    // An unresolved column is not grounds to throw (invariant 5): nothing to read is no rows.
    const idColumn = ctx.column('idColumn')
    const { ids: roots, dropped } = collectIds({ typed: '', table: neurons, column: idColumn })
    if (!idColumn || !neurons.data[idColumn]) ctx.warn('Pick the `ID column` holding root ids.')
    if (dropped > 0) {
      ctx.warn(
        `${plural(dropped, 'row')} of \`${idColumn}\` ${dropped === 1 ? 'is' : 'are'} not a root ` +
          'id this can read, so ' +
          (roots.length === 0 ? 'no neuron was asked about.' : 'those rows were skipped.') +
          ' An id stored as a number loses its last digits; keep root ids as text.',
      )
    }
    if (roots.length === 0) return { out: await editsTable([]) }

    // Priced on the neurons not read yet this session: a grown set costs only what it added.
    const unread = unreadRoots(graphene, roots)
    warnOverWait(ctx, {
      seconds: unread * NEURON_LOG_SECONDS,
      what: `Reading the edit histories of ${plural(unread, 'neuron')}, one request each,`,
      lever: 'Fewer neurons is the only thing that shortens it.',
    })
    const read = await neuronsEdits(graphene, roots, window, options, (done) =>
      ctx.progress(
        0.9 * (done / roots.length),
        `${done.toLocaleString()} of ${plural(roots.length, 'neuron')}`,
      ),
    )
    if (read.failed.length > 0) {
      ctx.warn(
        `The edit history of ${read.failed.length.toLocaleString()} of ` +
          `${plural(roots.length, 'neuron')} could not be read, so they are missing from the ` +
          `table (for example ${read.firstFailure?.root ?? read.failed[0]}: ${read.firstFailure?.message ?? 'no reason given'}).`,
      )
    }
    return { out: await editsTable(read.edits, rowSlicer(ctx)) }
  },
})

/** The table build's share of the bar: the last tenth, after the reading. */
function rowSlicer(ctx: { progress: (f: number, note?: string) => void; signal: AbortSignal }) {
  return {
    progress: (f: number) => ctx.progress(0.9 + f * 0.1, 'building the table'),
    signal: ctx.signal,
  }
}
