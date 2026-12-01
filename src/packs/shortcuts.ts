/**
 * Shortcuts: a way into Coda that makes sure a set of packs is switched on — `coda.science/cortex`
 * for somebody told "go and try the cortex tools".
 *
 * There is **one environment**. A shortcut is not a separate app with its own settings: following
 * one flips the same pack switches the Plugins dialog does, and the packs stay on afterwards
 * wherever Coda is opened. It adds; it never switches anything off, never narrows the datasets
 * offered and never changes what a workflow means, so a workflow made after following one opens
 * the same for everybody. `ui/packSwitches.ts`' `applyShortcut` is what follows one, and says
 * which packs it switched on.
 *
 * A module list, like `packs/index.ts`, so `packs.test.ts` can refuse a shortcut naming a pack
 * nobody registered. Following one needs the packs registered first, which importing
 * `ui/packSwitches.ts` already ensures: it imports the graph store, which imports every node pack
 * for its side effect.
 *
 * **How a path reaches it**: the build emits a redirect page at `<id>/index.html` for each entry
 * here (`vite/shortcutPages.ts`), which sends the reader to `?shortcut=<id>`, followed by
 * `ui/shortcutRoute.ts`. Why it takes a page and a parameter is in `docs/packs.md`, "Shortcuts".
 */

export interface ShortcutDefinition {
  /** The path segment it is reached by: `cortex` for `/cortex`. */
  id: string
  /** The packs it makes sure are on. */
  packs: readonly string[]
  /**
   * It also opens a workflow of its own: `shortcutWorkflow(id)` (`packs/shortcutWorkflows.ts`),
   * built from code that ships with the build, so it names only nodes and params this build has.
   *
   * The redirect page adds `#!shortcut://<id>` where the address names no workflow itself, so it
   * opens by the share link's road (`useShareLink`) — the start page stays shut and a `#!` link
   * somebody added still wins. A second visit switches to the copy the first opened, where that
   * is still open (`meta.shortcut`), rather than stacking another.
   *
   * **This is the one thing a shortcut does besides switching packs on, and it is still additive**:
   * the workflow opens in a document of its own and nothing already open is touched.
   */
  workflow?: true
}

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  // The Cortex Gallery and its frames; CAVE and Connectome come with it, being what it needs.
  { id: 'cortex', packs: ['cortex'] },
  // Compartment models of single neurons; needs nothing else switched on.
  { id: 'biophys', packs: ['biophys'] },
  // Virtual Fly Brain for connectome neurons: their types, papers, driver lines and images.
  { id: 'vfb', packs: ['vfb'] },
  // Running a model over a reconstruction to find segmentation errors; needs nothing else on.
  { id: 'seam', packs: ['seam'] },
  // Proofreading the Aedes brain (`wclee_aedes_brain`), where SEAM's models were trained: open
  // ends, merge candidates and the review card, wired (`seam/workflows.ts`). CAVE for its Dataset
  // card, whose pack a reader may have switched off.
  { id: 'seam-aedes', packs: ['seam', 'cave'], workflow: true },
  // Joining orphan fragments of the Aedes brain to their neurons: Find Parent Neurons and Review
  // Orphans, wired (`seam/workflows.ts`, `docs/seam-deorphan-plan.md`). CAVE as above.
  { id: 'seam-orphans', packs: ['seam', 'cave'], workflow: true },
]

export function shortcut(id: string): ShortcutDefinition | undefined {
  return SHORTCUTS.find((s) => s.id === id)
}
