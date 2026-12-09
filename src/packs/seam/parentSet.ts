/**
 * A set of parent chains for orphans, computed by SEAM's cluster and read by `seam:loadParents`
 * (`docs/seam-orphan-sets-plan.md`, which holds the format SEAM writes). The manifest, and the
 * reader that turns its two files into exactly the `Chains` and `Links` tables Find Parent
 * Neurons publishes, so Review Orphans reads either the same way.
 *
 * Each check here is a failure a reader could not otherwise see: counts that disagree with the
 * manifest (a half-replaced upload), a chain whose path disagrees with its own row or its links,
 * rows out of score order (the card's "next chain" follows row order), links missing the
 * supervoxels Submit merges at. Warned and counted, never refused, as Load Merge Candidates does:
 * the rest of the set is still worth reviewing.
 */

import { ID_COLUMN_NAME } from '../../core/ids'
import { column, tableSchema } from '../../core/types'
import type { CellValue, TableValue } from '../../core/values'
import { makeTable } from '../../core/values'
import { agree, plural } from '../../style/format'
import { distinctStrings, groupBy } from '../../core/collections'
import { chainPath } from './chains'
import { CHAIN_FIELDS, LINK_FIELDS } from './parentTables'
import { asNumber, asRecord, asString } from './pipelineFits'
import type { OpenFile } from './suggestionRead'
import { readFields } from './suggestionRead'
import { manifestCountsWarning } from './setAddress'
import { columnsAt, rowsWhere } from './setRows'
import { PARENT_CHAINS_KIND } from './suggestionIndex'
import type { Field } from './suggestionTables'
import { SOURCE_COLUMN, setSource, tableOf } from './suggestionTables'

/** The files a set is made of, resolved against the manifest's own URL. */
const CHAINS_FILE = 'chains.parquet'
const LINKS_FILE = 'links.parquet'

interface ParentSetCounts {
  readonly orphans: number
  readonly chains: number
  readonly links: number
}

export interface ParentSet {
  readonly manifestUrl: string
  /** The one moment every orphan was searched at, as SEAM wrote it. Shown, never parsed. */
  readonly snapshot: string
  readonly datastack: string
  readonly dataset: string
  readonly commit: string
  /** The set's own version, new each time it is rebuilt; `source` is `set:` and this. */
  readonly version: string | undefined
  /** Every orphan asked about, as text (invariant 8), those with no chain included. */
  readonly orphans: readonly string[]
  readonly counts: ParentSetCounts
}

/** Read a manifest's fields, or say which one is wrong, naming the field and the file. */
export function parseParentSet(json: unknown, manifestUrl: string): ParentSet {
  const root = asRecord(json, 'the manifest', manifestUrl)
  if (root.kind !== PARENT_CHAINS_KIND) {
    throw new Error(`${manifestUrl}: \`kind\` must be "${PARENT_CHAINS_KIND}".`)
  }
  const orphans = root.orphans
  if (!Array.isArray(orphans) || orphans.some((id) => typeof id !== 'string' || !id)) {
    // A numeric id in this list is already a different neuron (invariant 8), so refused.
    throw new Error(
      `${manifestUrl}: \`orphans\` must be a list of root ids as text. A numeric id is a ` +
        `different neuron.`,
    )
  }
  const counts = asRecord(root.counts, 'counts', manifestUrl)
  return {
    manifestUrl,
    snapshot: asString(root.snapshot, 'snapshot', manifestUrl),
    datastack: asString(root.datastack, 'datastack', manifestUrl),
    dataset: asString(root.dataset, 'dataset', manifestUrl),
    commit: asString(root.commit, 'commit', manifestUrl),
    version: typeof root.version === 'string' && root.version ? root.version : undefined,
    orphans: orphans as string[],
    counts: {
      orphans: asNumber(counts.orphans, 'counts.orphans', manifestUrl),
      chains: asNumber(counts.chains, 'counts.chains', manifestUrl),
      links: asNumber(counts.links, 'counts.links', manifestUrl),
    },
  }
}

/*
 * The file's columns, from the published lists (`CHAIN_FIELDS`, `LINK_FIELDS`), so the two cannot
 * drift: what the set does not hold is filled in by the loader (`filled`), what it may leave out
 * is `optional`, and what is all nulls in an honest set is `mayBeEmpty`.
 */

/** What a set's files call the orphan's root id. */
const ORPHAN_COLUMN = 'orphan'

/**
 * Chains' columns a set never holds — the run's own state — and what each is filled with: a
 * finished run's, searched, nothing under way, nothing rejected yet (none on a no-chain row).
 */
const CHAIN_FILLS: Readonly<Record<string, (hasChain: boolean) => CellValue>> = {
  searched: () => true,
  piece: () => null,
  ends_done: () => null,
  ends_total: () => null,
  rejected: (hasChain) => (hasChain ? false : null),
}
const CHAIN_FILLED = new Set(Object.keys(CHAIN_FILLS))
/** Chains' columns a set may leave out. */
const CHAIN_OPTIONAL = new Set(['searches'])
/** Chains' columns every set holds, which may hold nothing: no chain, or every orphan has one. */
const CHAIN_MAY_BE_EMPTY = new Set(
  CHAIN_FIELDS.map((f) => f.name).filter((name) => name !== ID_COLUMN_NAME),
)
/** Links' columns a set may leave out or leave empty: everything the walk and Submit can go without. */
const LINK_OPTIONAL = new Set([
  'contact_x',
  'contact_y',
  'contact_z',
  'min_dist_um',
  'cand_l2',
  'nucleus',
  'source',
  'rank',
  'tip_x',
  'tip_y',
  'tip_z',
  'q',
  'r',
  'p_tip',
  'organelle',
])
/** Links' columns every set holds that may be empty: Submit refuses a link without them. */
const LINK_MAY_BE_EMPTY = new Set(['cand_sv', 'tip_sv'])

function fileField(
  published: Field,
  rules: { filled?: Set<string>; optional?: Set<string>; mayBeEmpty?: Set<string> },
): Field {
  const { name } = published
  // The orphan's id: `orphan` in the file, Coda's id column once published.
  if (name === ID_COLUMN_NAME) return { ...published, from: ORPHAN_COLUMN }
  if (rules.filled?.has(name)) return { ...published, filled: true }
  if (rules.optional?.has(name)) return { ...published, optional: true }
  if (rules.mayBeEmpty?.has(name)) return { ...published, mayBeEmpty: true }
  return published
}

const CHAIN_FILE_FIELDS: readonly Field[] = CHAIN_FIELDS.map((f) =>
  fileField(f, {
    filled: CHAIN_FILLED,
    optional: CHAIN_OPTIONAL,
    mayBeEmpty: CHAIN_MAY_BE_EMPTY,
  }),
)
const LINK_FILE_FIELDS: readonly Field[] = LINK_FIELDS.map((f) =>
  fileField(f, { optional: LINK_OPTIONAL, mayBeEmpty: LINK_MAY_BE_EMPTY }),
)

/** `Neurons`' columns: one row per orphan this card reads (the manifest's, or those `Rows` took). */
export function orphanNeuronsSchema() {
  return tableSchema(
    column(ID_COLUMN_NAME, 'str'),
    column('chains', 'i64'),
    column('best', 'f64'),
  )
}

interface BuiltParentSet {
  readonly chains: TableValue
  readonly links: TableValue
  readonly neurons: TableValue
  /** Sentences for `ctx.warn`, one per thing wrong. */
  readonly warnings: string[]
}

/** Where the chains land on the progress bar; the links file is several times larger. */
const CHAINS_SHARE = 0.3

/**
 * Read a set's two files into the published tables. Given its opener, so a test reads the
 * committed fixture over the same code the node runs over HTTP. The two files are read side by
 * side.
 */
export async function readParentSet(
  set: ParentSet,
  open: OpenFile,
  options: {
    signal?: AbortSignal
    onProgress?: (fraction: number, note?: string) => void
    /**
     * The orphans this card takes (`Rows`, `setRows.ts`), in the manifest's order; every orphan
     * where absent. The rest are left out before anything is checked, so what is said is about
     * these — all but the counts, which are the whole set's against its manifest.
     */
    orphans?: readonly string[]
  } = {},
): Promise<BuiltParentSet> {
  const { signal } = options
  const reading = signal ? { signal } : {}
  const done = { chains: 0, links: 0 }
  const progress = (file: keyof typeof done, fraction: number) => {
    done[file] = fraction
    options.onProgress?.(
      done.chains * CHAINS_SHARE + done.links * (1 - CHAINS_SHARE),
      'reading the chains and links',
    )
  }
  const [chainRead, linkRead] = await Promise.all([
    open(CHAINS_FILE, signal).then((reader) =>
      readFields(reader, CHAIN_FILE_FIELDS, 'The chains file', {
        ...reading,
        onProgress: (f) => progress('chains', f),
      }),
    ),
    open(LINKS_FILE, signal).then((reader) =>
      readFields(reader, LINK_FILE_FIELDS, 'The links file', {
        ...reading,
        onProgress: (f) => progress('links', f),
      }),
    ),
  ])
  const warnings: string[] = []
  const counted = manifestCountsWarning(
    [
      // The files as read, before any chain is left out: a chain left out is said apart.
      [
        'orphans',
        set.counts.orphans,
        distinctStrings(chainRead.data[ORPHAN_COLUMN] ?? []).length,
      ],
      [
        'chains',
        set.counts.chains,
        (chainRead.data['path'] ?? []).filter((path) => typeof path === 'string').length,
      ],
      ['links', set.counts.links, linkRead.rows],
    ],
    set.commit,
  )
  if (counted) warnings.push(counted)

  const orphans = options.orphans ?? set.orphans
  const taken = options.orphans && new Set(options.orphans)
  const chainFile = taken ? rowsWhere(chainRead.data, ORPHAN_COLUMN, taken) : chainRead.data
  const linkFile = taken ? rowsWhere(linkRead.data, ORPHAN_COLUMN, taken) : linkRead.data

  const heldSteps = new Set(
    (linkFile['path'] ?? []).map(
      (path, i) => `${String(path)}|${String(linkFile['step']?.[i])}`,
    ),
  )
  const ordered = orderChains(chainFile, heldSteps)
  if (ordered.bad > 0) {
    warnings.push(
      `${plural(ordered.bad, 'chain')} ${agree(ordered.bad, 'disagrees', 'disagree')} ` +
        `with ${agree(ordered.bad, 'its', 'their')} own row: the path does not start at ` +
        `the orphan, end at the parent, have as many steps as \`links\` says, or pass no root ` +
        `twice. Left out.`,
    )
  }
  if (ordered.reordered > 0) {
    warnings.push(
      `${plural(ordered.reordered, 'orphan')}’s chains were not in score order, highest first. ` +
        `They are listed by score here, and \`rank\` follows.`,
    )
  }
  const chainData = columnsAt(chainFile, ordered.rows)
  for (const at of ordered.blank) {
    for (const [name, cells] of Object.entries(chainData)) {
      if (name !== ORPHAN_COLUMN) cells[at] = null
    }
    chainData['reason']![at] = ALL_LEFT_OUT
  }
  // Orphans the manifest names and the chains file does not, listed so the card shows them.
  const inFile = new Set(distinctStrings(chainFile[ORPHAN_COLUMN] ?? []))
  const missing = orphans.filter((id) => !inFile.has(id))
  for (const id of missing) {
    for (const [name, cells] of Object.entries(chainData)) {
      cells.push(name === ORPHAN_COLUMN ? id : name === 'reason' ? NOT_IN_FILE : null)
    }
  }
  const named = new Set(set.orphans)
  const unnamed = [...inFile].filter((id) => !named.has(id)).length
  if (missing.length > 0 || unnamed > 0) {
    warnings.push(
      [
        missing.length > 0 &&
          `${plural(missing.length, 'orphan')} the manifest names ${agree(missing.length, 'has', 'have')} ` +
            `no row in the chains file, and ${agree(missing.length, 'is', 'are')} listed with no chain`,
        unnamed > 0 &&
          `${plural(unnamed, 'orphan')} in the chains file ${agree(unnamed, 'is', 'are')} not in ` +
            `the manifest's \`orphans\`, and ${agree(unnamed, 'is', 'are')} left out of Neurons`,
      ]
        .filter(Boolean)
        .join('; ') + '.',
    )
  }
  const hasChain = (chainData['path'] ?? []).map((path) => typeof path === 'string')
  for (const [name, fill] of Object.entries(CHAIN_FILLS)) chainData[name] = hasChain.map(fill)
  chainData['rank'] = ranksOf(chainData[ORPHAN_COLUMN] ?? [], hasChain)

  const source = setSource(set.version)
  // A link's contacts best first (`listing`), as the card reads its first as the link's own.
  const linkOrder = byListing(linkFile)
  if (linkOrder.reordered) {
    warnings.push(
      'The links file’s contacts were not in `listing` order within each step. They are put in ' +
        'order here, since the card reads a link’s first contact as its best.',
    )
  }
  const linkData = columnsAt(linkFile, linkOrder.rows)
  linkData[SOURCE_COLUMN] = (linkData[SOURCE_COLUMN] ?? []).map((cell) =>
    typeof cell === 'string' && cell ? cell : source,
  )

  if (ordered.short > 0) {
    warnings.push(
      `${plural(ordered.short, 'chain')} ${agree(ordered.short, 'is', 'are')} missing a step ` +
        `in the links file, so the card cannot show ${agree(ordered.short, 'it', 'them')}. Left out.`,
    )
  }
  const unmergeable = countMissingSupervoxels(linkData)
  if (unmergeable > 0) {
    warnings.push(
      `${plural(unmergeable, 'link contact')} ${agree(unmergeable, 'has', 'have')} no ` +
        `supervoxel on one side (\`cand_sv\` or \`tip_sv\`). Submit merges at the supervoxels, ` +
        `so a chain whose best contact has none cannot be merged. Ask whoever made the set.`,
    )
  }

  return {
    chains: tableOf(CHAIN_FILE_FIELDS, chainData),
    links: tableOf(LINK_FILE_FIELDS, linkData),
    neurons: neuronsOf(orphans, chainData, hasChain),
    warnings,
  }
}

/** The `reason` of an orphan's no-chain row where the set's chains for it were all left out. */
const ALL_LEFT_OUT = 'every chain in the set was left out: see the card’s warnings'
/** The `reason` of an orphan the manifest names that the chains file has no row for. */
const NOT_IN_FILE = 'not in the set’s chains file'

/**
 * The chains file's rows in the order the card lists them — orphans in first-seen order, each
 * orphan's chains by score, highest first, in the file's own order among equal scores — leaving
 * out the rows whose path disagrees with their own row (`bad`) or that miss a step in the links
 * (`short`). An orphan left with no row keeps one of its rows, to be blanked into a no-chain row
 * (`blank`), so the card still lists it.
 */
function orderChains(
  data: Readonly<Record<string, CellValue[]>>,
  heldSteps: ReadonlySet<string>,
): {
  rows: number[]
  blank: Set<number>
  bad: number
  short: number
  reordered: number
} {
  const ids = data[ORPHAN_COLUMN] ?? []
  const byOrphan = groupBy(ids.keys(), (row) => String(ids[row] ?? ''))
  const score = (row: number) => {
    const cell = data['score']?.[row]
    return typeof cell === 'number' && Number.isFinite(cell) ? cell : -Infinity
  }
  const rows: number[] = []
  const blank = new Set<number>()
  let bad = 0
  let short = 0
  let reordered = 0
  for (const [orphan, held] of byOrphan) {
    const kept = held.filter((row) => {
      const ids = chainPath(data['path']?.[row])
      if (disagrees(data, row, orphan, ids)) {
        bad += 1
        return false
      }
      // Every step of the chain needs its link rows, or the card cannot show it.
      const path = String(data['path']?.[row])
      if (ids && ids.slice(1).some((_, at) => !heldSteps.has(`${path}|${at + 1}`))) {
        short += 1
        return false
      }
      return true
    })
    if (kept.length === 0) {
      blank.add(rows.length)
      rows.push(held[0]!)
      continue
    }
    // Stable: a set's own order among equal scores is its tie-break, not a disorder.
    const sorted = [...kept].sort((a, b) => score(b) - score(a))
    if (kept.some((row, at) => at > 0 && score(kept[at - 1]!) < score(row))) reordered += 1
    rows.push(...sorted)
  }
  return { rows, blank, bad, short, reordered }
}

/** Whether a chain row's path disagrees with its orphan, parent or step count, or repeats a root. */
function disagrees(
  data: Readonly<Record<string, CellValue[]>>,
  row: number,
  orphan: string,
  ids: readonly string[] | undefined,
): boolean {
  const text = data['path']?.[row]
  if (text === null || text === undefined) return false
  if (!ids) return true
  const links = data['links']?.[row]
  return (
    ids[0] !== orphan ||
    ids.at(-1) !== data['parent']?.[row] ||
    new Set(ids).size !== ids.length ||
    (typeof links === 'number' && links !== ids.length - 1)
  )
}

/**
 * The links file's rows ordered by chain, step and `listing`, keeping the chains' and steps' own
 * order of first appearance; and whether any step's contacts were out of `listing` order.
 */
function byListing(data: Readonly<Record<string, CellValue[]>>): {
  rows: number[]
  reordered: boolean
} {
  const paths = data['path'] ?? []
  const steps = data['step'] ?? []
  const listings = data['listing'] ?? []
  const groups = groupBy(paths.keys(), (row) => `${String(paths[row])}|${String(steps[row])}`)
  const listing = (row: number) => {
    const cell = listings[row]
    return typeof cell === 'number' ? cell : Infinity
  }
  let reordered = false
  const rows = [...groups.values()].flatMap((held) => {
    const sorted = [...held].sort((a, b) => listing(a) - listing(b))
    if (sorted.some((row, at) => row !== held[at])) reordered = true
    return sorted
  })
  return { rows, reordered }
}

/** `rank` as the card lists the chains: 1 the best of each orphan, null on a no-chain row. */
function ranksOf(ids: readonly CellValue[], hasChain: readonly boolean[]): CellValue[] {
  const seen = new Map<string, number>()
  return hasChain.map((chain, row) => {
    if (!chain) return null
    const id = String(ids[row] ?? '')
    const rank = (seen.get(id) ?? 0) + 1
    seen.set(id, rank)
    return rank
  })
}

/** Link contacts with no supervoxel on one side. */
function countMissingSupervoxels(data: Readonly<Record<string, CellValue[]>>): number {
  const cand = data['cand_sv'] ?? []
  const tip = data['tip_sv'] ?? []
  let missing = 0
  for (let i = 0; i < cand.length; i++) {
    if (typeof cand[i] !== 'string' || typeof tip[i] !== 'string') missing += 1
  }
  return missing
}

/** One row per orphan this card reads, in the manifest's order: how many chains, and the best score. */
function neuronsOf(
  orphans: readonly string[],
  chains: Readonly<Record<string, CellValue[]>>,
  hasChain: readonly boolean[],
): TableValue {
  const per = new Map<string, { chains: number; best: number | null }>()
  const ids = chains[ORPHAN_COLUMN] ?? []
  const scores = chains['score'] ?? []
  for (let row = 0; row < ids.length; row++) {
    if (!hasChain[row]) continue
    const id = String(ids[row])
    const held = per.get(id) ?? { chains: 0, best: null }
    held.chains += 1
    const score = scores[row]
    if (typeof score === 'number' && (held.best === null || score > held.best))
      held.best = score
    per.set(id, held)
  }
  const out: Record<string, CellValue[]> = { [ID_COLUMN_NAME]: [], chains: [], best: [] }
  for (const id of orphans) {
    out[ID_COLUMN_NAME]!.push(id)
    out['chains']!.push(per.get(id)?.chains ?? 0)
    out['best']!.push(per.get(id)?.best ?? null)
  }
  return makeTable(orphanNeuronsSchema(), out, 'neurons')
}
