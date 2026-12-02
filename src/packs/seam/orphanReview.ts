/**
 * Review Orphans' pure half (`docs/seam-deorphan-plan.md`, phase 3): the queue of orphans, the
 * verdicts on their chains, and what the card publishes — the scene for the Neuroglancer card,
 * the verdicts, and the chains rejected, which Find Parent Neurons reads back so its walk goes on
 * to the next best (`ChainWalk`'s `rejected`). The map of contacts is `scene.ts`'
 * `chainContactLayer`.
 *
 * ## A verdict is about a chain
 *
 * Keyed by the chain's path (`pathKey`: the orphan, every piece, the parent), the spelling the
 * walk's rejected set and both tables use, so a verdict, a row and a refusal cannot disagree
 * about which chain they mean. Stored with Proofread Merges' codec (`encodeVerdicts`), grouped by
 * orphan: a path's head is its orphan. A root edited since makes a different path, and the
 * verdict no longer applies to anything listed — which is right: it was about the pieces as they
 * were.
 *
 * **One accepted chain per orphan.** Accepting another clears the first, since an orphan is
 * joined to one neuron. A Reject or Unsure on another chain of the orphan stands beside it.
 *
 * Headless and pure.
 */

import { ID_COLUMN_NAME, idText } from '../../core/ids'
import { column, tableSchema } from '../../core/types'
import type { TableSchema } from '../../core/types'
import type { TableValue, Value } from '../../core/values'
import { isTableValue, tableFromRows } from '../../core/values'
import type { ControlPart } from '../../data/neuroglancer/control'
import { controlTable } from '../../data/neuroglancer/control'
import type { Chain } from './chains'
import { chainPath } from './chains'
import type { LinkContact } from './parentTables'
import { chainsFromTables } from './parentTables'
import { pathKey } from './pieces'
import type { Verdict } from './reviewQueue'
import { decodeVerdicts, encodeVerdicts } from './reviewQueue'

/** The verdicts a chain can have: Proofread Merges' less Ends and Ignore, which a chain lacks. */
export const CHAIN_VERDICTS = [
  'accept',
  'reject',
  'unsure',
] as const satisfies readonly Verdict[]
export type ChainVerdict = (typeof CHAIN_VERDICTS)[number]

const isChainVerdict = (verdict: Verdict): verdict is ChainVerdict =>
  (CHAIN_VERDICTS as readonly Verdict[]).includes(verdict)

/** The verdicts as stored, read back: chain paths only, and the three verdicts a chain has. */
export function decodeChainVerdicts(raw: unknown): Map<string, ChainVerdict> {
  const out = new Map<string, ChainVerdict>()
  for (const [path, verdict] of decodeVerdicts(raw)) {
    if (chainPath(path) && isChainVerdict(verdict)) out.set(path, verdict)
  }
  return out
}

/** The verdicts as stored (Proofread Merges' codec, grouped by orphan and sorted). */
export const encodeChainVerdicts = (verdicts: ReadonlyMap<string, ChainVerdict>): string =>
  encodeVerdicts(verdicts)

/** The orphan a chain's path starts at. */
const orphanOf = (path: string): string => chainPath(path)?.[0] ?? path

/**
 * The verdicts with `verdict` given to the chain at `path`. The same verdict again clears it, as
 * on Proofread Merges; an accept clears any other accepted chain of the same orphan.
 */
export function withChainVerdict(
  verdicts: ReadonlyMap<string, ChainVerdict>,
  path: string,
  verdict: ChainVerdict,
): Map<string, ChainVerdict> {
  const out = new Map(verdicts)
  if (out.get(path) === verdict) {
    out.delete(path)
    return out
  }
  out.set(path, verdict)
  if (verdict === 'accept') {
    const orphan = orphanOf(path)
    for (const [other, said] of out) {
      if (other !== path && said === 'accept' && orphanOf(other) === orphan) out.delete(other)
    }
  }
  return out
}

/** One orphan as the card lists it: its chains, best first, or why it has none. */
export interface OrphanRow {
  readonly orphan: string
  readonly chains: readonly Chain<LinkContact>[]
  /** Why there is no chain (`Chains`' `reason`), where there is none. */
  readonly reason?: string | undefined
  /**
   * `Chains`' `searched`: true done, false never, null still under way — waiting where it has no
   * chain yet, and its best chain listed with the others to come where it has one.
   */
  readonly searched: boolean | null
}

/** The orphans of the two tables, in `Chains`' order, each once. */
export function orphanRows(chains: TableValue, links: TableValue): OrphanRow[] {
  const chainAt = new Map(
    chainsFromTables(chains, links).map((chain) => [pathKey(chain), chain]),
  )
  const rows = new Map<
    string,
    { chains: Chain<LinkContact>[]; reason?: string; searched: boolean | null }
  >()
  const searching = chains.data['searched'] !== undefined
  for (let i = 0; i < chains.length; i++) {
    const orphan = idText(chains.data[ID_COLUMN_NAME]?.[i] ?? null)
    if (!orphan) continue
    // A table with no `searched` column is not a search under way: its rows are all there is.
    const row = rows.get(orphan) ?? { chains: [], searched: searching ? null : true }
    rows.set(orphan, row)
    const searched = chains.data['searched']?.[i]
    if (typeof searched === 'boolean') row.searched = searched
    const reason = chains.data['reason']?.[i]
    if (typeof reason === 'string') row.reason = reason
    const path = chains.data['path']?.[i]
    const chain = typeof path === 'string' ? chainAt.get(path) : undefined
    if (chain) row.chains.push(chain)
  }
  return [...rows].map(([orphan, row]) => ({ orphan, ...row }))
}

/**
 * The row the cursor is on: the one `orphan` names, else the first — **one rule for the card and
 * the node**, so the row the keys judge is the chain the Neuroglancer card shows.
 */
export function cursorRow(rows: readonly OrphanRow[], orphan: string): number {
  return Math.max(
    0,
    rows.findIndex((row) => row.orphan === orphan),
  )
}

/** The link the camera is on: `step` held to the chain's links (1 the orphan's own). */
export const stepOn = (chain: Chain<LinkContact> | undefined, step: number): number =>
  Math.min(Math.max(Math.floor(step) || 1, 1), Math.max(chain?.links.length ?? 1, 1))

/** The chain of `row` the card shows: the one `path` names, else the best. */
export function shownChain(
  row: OrphanRow | undefined,
  path: string,
): Chain<LinkContact> | undefined {
  return row?.chains.find((chain) => pathKey(chain) === path) ?? row?.chains[0]
}

/**
 * The next row after `from` with a chain still to judge, going round from the top; `undefined`
 * where every row with a chain has a verdict on one of its chains.
 */
export function nextToJudge(
  rows: readonly OrphanRow[],
  verdicts: ReadonlyMap<string, ChainVerdict>,
  from: number,
): number | undefined {
  for (let step = 1; step <= rows.length; step++) {
    const at = (from + step) % rows.length
    const row = rows[at]!
    if (row.chains.length > 0 && !row.chains.some((chain) => verdicts.has(pathKey(chain)))) {
      return at
    }
  }
  return undefined
}

/**
 * What the Neuroglancer card shows (`controlTable`): the orphan, the pieces between and the
 * parent, each in the part that colours it — the orphan as the `candidate` under review, the
 * pieces as `accepted`, the parent as the `neuron` they join. The camera is on link `step`'s
 * contact (1 the orphan's own), held to the chain.
 */
export function currentTable(chain: Chain<LinkContact> | undefined, step: number): TableValue {
  const ids = chain?.path ?? []
  const parts = ids.map((_, at): ControlPart =>
    at === 0 ? 'candidate' : at === ids.length - 1 ? 'neuron' : 'accepted',
  )
  const link = chain?.links[stepOn(chain, step) - 1]
  return controlTable(
    ids.map((id, i) => ({ id, part: parts[i]! })),
    link?.refs[0]?.contactNm,
  )
}

/** The verdicts, sorted by path. */
const byPath = (verdicts: ReadonlyMap<string, ChainVerdict>) =>
  [...verdicts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

/** `Verdicts`' columns: one row per judged chain. */
export function chainVerdictsSchema(): TableSchema {
  return tableSchema(
    column(ID_COLUMN_NAME, 'str'),
    column('path', 'str'),
    column('parent', 'str'),
    column('links', 'i64'),
    column('verdict', 'str'),
  )
}

/** Every verdict as a row, by path — whether or not the chain is still listed. */
export function chainVerdictsTable(verdicts: ReadonlyMap<string, ChainVerdict>): TableValue {
  return tableFromRows(
    chainVerdictsSchema(),
    byPath(verdicts).map(([path, verdict]) => {
      const ids = chainPath(path)!
      return {
        [ID_COLUMN_NAME]: ids[0]!,
        path,
        parent: ids.at(-1)!,
        links: ids.length - 1,
        verdict,
      }
    }),
  )
}

/** The port Find Parent Neurons' `Review` reads by reference. */
export const REJECTED_PORT = 'rejected'

/** `Rejected`'s columns: the orphan, and the path of a chain the reader rejected. */
export function rejectedSchema(): TableSchema {
  return tableSchema(column(ID_COLUMN_NAME, 'str'), column('path', 'str'))
}

/**
 * The rejected chains as text, sorted and `;`-joined: what the card hands Find Parent Neurons
 * (the node's `sent`). **Only the rejects**: the search re-runs when this changes, and an accept
 * or an unsure changes nothing about what it should find.
 */
export function rejectedText(verdicts: ReadonlyMap<string, ChainVerdict>): string {
  return byPath(verdicts)
    .filter(([, verdict]) => verdict === 'reject')
    .map(([path]) => path)
    .join(';')
}

/** `Rejected`: the chains in `rejectedText`'s text, one row each. */
export function rejectedTable(text: string): TableValue {
  return tableFromRows(
    rejectedSchema(),
    text
      .split(';')
      .filter((path) => chainPath(path))
      .map((path) => ({ [ID_COLUMN_NAME]: orphanOf(path), path })),
  )
}

/** `rejectedTable` read back, by orphan — what Find Parent Neurons hands each orphan's walk. */
export function rejectedByOrphan(value: Value | undefined): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  if (!isTableValue(value)) return out
  for (const cell of value.data['path'] ?? []) {
    const ids = chainPath(cell)
    if (!ids) continue
    const held = out.get(ids[0]!) ?? new Set<string>()
    held.add(cell as string)
    out.set(ids[0]!, held)
  }
  return out
}
