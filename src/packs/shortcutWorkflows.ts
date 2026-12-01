/**
 * The workflow each shortcut with `workflow: true` opens (`packs/shortcuts.ts`).
 *
 * Apart from `shortcuts.ts` because that file is also read by the build (`vite/shortcutPages.ts`),
 * which needs only ids and must not pull the node registry in; this is imported at the moment a
 * `shortcut://` link is followed (`useShareLink`).
 */

import type { CodaGraph } from '../core/graph'
import { aedesOrphans, aedesProofreading } from './seam/workflows'

const WORKFLOWS: Readonly<Record<string, () => CodaGraph>> = {
  'seam-aedes': aedesProofreading,
  'seam-orphans': aedesOrphans,
}

/** The ids with a workflow here, for `shortcutWorkflows.test.ts` to hold against `SHORTCUTS`. */
export const SHORTCUT_WORKFLOW_IDS: readonly string[] = Object.keys(WORKFLOWS)

/** A fresh copy of the shortcut's workflow, marked as its own; undefined for an id with none. */
export function shortcutWorkflow(id: string): CodaGraph | undefined {
  const graph = WORKFLOWS[id]?.()
  return graph && { ...graph, meta: { ...graph.meta, shortcut: id } }
}
