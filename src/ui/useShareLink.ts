/**
 * Opening a workflow somebody sent you.
 *
 * The receiving half of the share feature: read the `#!` fragment once at boot, resolve it, and
 * hand the graph to `openDocument` — which opens it in a document of its own, with the
 * lenient-load warnings and the fit request every other open path gets.
 *
 * **It runs once per page load, and the guard is a ref rather than a dependency list.** The
 * fragment is cleared the moment it has been dealt with, so a second pass would find nothing —
 * but under `StrictMode` an effect runs twice in development, and the two passes would both
 * start a fetch before either had cleared anything.
 *
 * **The hash is cleared once it has been handled**, including when the user declines. Left in
 * place, a reload after ten minutes of editing silently throws that work away and reverts to
 * the shared graph, which is the single worst thing this feature could do. The link is not the
 * store; the Share dialog regenerates it on demand.
 *
 * **A `demo://` link is built, not fetched.** The node guide's "Open in a workflow" carries a
 * node type and nothing else, and `wizard/demo.ts` assembles the graph on arrival — so that
 * branch is answered here, above `src/data`, and never reaches `resolveShareRef`. Everything
 * after that point is the ordinary path: serialised, deserialised leniently, opened in a
 * document of its own.
 *
 * **One confirmation, and it is about the network rather than the canvas.** *Shall I fetch from
 * this host?* is asked only for a bare `https://` link, whose destination the recipient cannot
 * see — `gh://` and `gs://` name a known host in the link itself, and neither asks.
 *
 * There used to be a second question, *shall I replace what is on your canvas?*, because
 * `loadGraph` reset the undo history and the autosave was the only copy of what was about to go.
 * A link now opens in a document of its own, so nothing is replaced and no history goes: the
 * question had nothing left to be about and is gone rather than left inert. See
 * `store/graphStore`'s `openDocument`.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import type { CodaGraph, LoadResult } from '../core/graph'
import { deserializeGraph, serializeGraph } from '../core/graph'
import { errorMessage } from '../core/errors'
import type { FetchableRef, ShareRef } from '../data/share/fragment'
import { hasShareFragment, parseShareFragment } from '../data/share/fragment'
import type { ShareTarget } from '../data/share/resolve'
import { resolveShareRef, shareTarget } from '../data/share/resolve'
import { useGraphStore } from '../store/graphStore'

export type ShareLoad =
  | { state: 'idle' }
  /** A bare https link, waiting on "fetch from this host?". */
  | { state: 'confirm-fetch'; ref: FetchableRef; target: ShareTarget }
  | { state: 'loading'; target: ShareTarget }
  | { state: 'error'; message: string }

export interface ShareLinkState {
  load: ShareLoad
  /** Answer whichever question is being asked. */
  accept: () => void
  /** Decline, keep the canvas, and forget the link. */
  dismiss: () => void
}

/**
 * The graph with `meta.shortcut` as the link says: kept only where a shortcut opened it. A workflow
 * *sent* to somebody may carry the sender's mark, and it would then stand in for the shortcut's own
 * copy on the recipient's next visit to it.
 */
function withShortcut(graph: CodaGraph, shortcut: string | undefined): CodaGraph {
  if (graph.meta?.shortcut === shortcut) return graph
  const meta = { ...graph.meta }
  if (shortcut) meta.shortcut = shortcut
  else delete meta.shortcut
  return { ...graph, meta }
}

/** Take the link out of the address bar, leaving path and query alone. */
function clearFragment(): void {
  if (typeof window === 'undefined') return
  const { pathname, search } = window.location
  window.history.replaceState(null, '', `${pathname}${search}`)
}

export function useShareLink(): ShareLinkState {
  const openDocument = useGraphStore((s) => s.openDocument)
  const [load, setLoad] = useState<ShareLoad>({ state: 'idle' })
  const started = useRef(false)

  /**
   * Deserialise, then either load or ask.
   *
   * The graph is read *before* the question is asked, so a link that was never going to open
   * says so instead of putting a replace-confirm in front of somebody over nothing.
   */
  const receive = useCallback(
    (json: string, shortcut?: string) => {
      let result: LoadResult
      try {
        result = deserializeGraph(json)
      } catch (err) {
        setLoad({
          state: 'error',
          message: `That link does not contain a Coda workflow: ${errorMessage(err)}`,
        })
        return
      }
      clearFragment()
      /*
       * Opened in a document of its own, so the second question this used to ask — "replace what
       * is on the canvas?" — no longer has anything to be about: nothing is replaced and no undo
       * history goes. The *first* question stands, because it is about a different risk entirely:
       * a bare `https://` hides where the fetch goes, and that is unchanged by where the result
       * lands. `confirm-replace` is left in `ShareLoad` and unreachable rather than torn out,
       * since `SharedLinkGate` and the suite still describe the shape.
       */
      openDocument(withShortcut(result.graph, shortcut), result.warnings)
      setLoad({ state: 'idle' })
    },
    [openDocument],
  )

  const fetchRef = useCallback(
    (ref: FetchableRef) => {
      setLoad({ state: 'loading', target: shareTarget(ref) })
      resolveShareRef(ref).then(receive, (err: unknown) => {
        clearFragment()
        setLoad({ state: 'error', message: errorMessage(err) })
      })
    },
    [receive],
  )

  useEffect(() => {
    if (started.current) return
    started.current = true
    if (typeof window === 'undefined') return
    const hash = window.location.hash
    if (!hasShareFragment(hash)) return

    let ref: ShareRef
    try {
      ref = parseShareFragment(hash)
    } catch (err) {
      clearFragment()
      setLoad({ state: 'error', message: errorMessage(err) })
      return
    }

    /*
     * A demo reference is built here rather than fetched, because the builder reaches the wizard
     * and `src/data` may not (invariant 1) — which is why `ShareRef` splits into `FetchableRef`
     * and `BuiltRef`, and why `resolveShareRef` cannot be handed this one. Serialised straight
     * back into `receive` so a demo takes exactly the path every other link takes: the same
     * lenient load, the same warnings, its own document.
     */
    if (ref.kind === 'demo') {
      /*
       * Imported at the moment it is needed, on the pattern `ui/export.ts` and `ZooGate` follow:
       * it drags in the wizard, the registry and the inference pass for a branch that fires only
       * when somebody arrives on a `demo://` link. Defined inside the effect rather than in a
       * `useCallback`, because this effect runs once per page load and its identity never
       * matters — a deps array here would be one more thing to keep right for no reader.
       */
      void (async () => {
        const { demoGraph } = await import('../wizard/demo')
        const graph = demoGraph(ref.type, ref.plan)
        if (!graph) {
          /*
           * The only way `demoGraph` answers nothing is a type this build does not have: a plan
           * it cannot honour falls back to searching for the node rather than refusing, which is
           * `parseDemoRef`'s rule one layer down. So this sentence is true, where a message
           * covering every `undefined` it used to return was false in three cases out of four.
           */
          clearFragment()
          setLoad({
            state: 'error',
            message: `This build has no node called "${ref.type}", so there is no workflow to open. It may have been renamed or retired since the link was made.`,
          })
          return
        }
        receive(serializeGraph(graph))
      })()
      return
    }

    if (ref.kind === 'shortcut') {
      /*
       * A shortcut's own workflow (`packs/shortcuts.ts`): switched to where an earlier visit's copy
       * is still open, built and opened otherwise. Asked only once the rest of this tab's documents
       * are back — `restoreSession` is an IndexedDB read after the first paint, and a document
       * still on its way back would otherwise be opened a second time beside itself.
       */
      const { id } = ref
      void (async () => {
        const [{ shortcutWorkflow }] = await Promise.all([
          import('../packs/shortcutWorkflows'),
          useGraphStore.getState().sessionRestored(),
        ])
        const { tabs, activeTabId, documentGraph, switchDocument } = useGraphStore.getState()
        const open = tabs.find((tab) => documentGraph(tab.id)?.meta?.shortcut === id)
        if (open) {
          clearFragment()
          if (open.id !== activeTabId) switchDocument(open.id)
          return
        }
        const graph = shortcutWorkflow(id)
        if (!graph) {
          clearFragment()
          setLoad({
            state: 'error',
            message: `This version of Coda has no workflow for the "${id}" shortcut. It may have been renamed or retired since the link was made.`,
          })
          return
        }
        // No layout pass, unlike a starter (`loadStarter`): a shortcut's cards are placed by hand.
        receive(serializeGraph(graph), id)
      })()
      return
    }

    const target = shareTarget(ref)
    if (target.needsConfirm) setLoad({ state: 'confirm-fetch', ref, target })
    else fetchRef(ref)
  }, [fetchRef, receive])

  /*
   * Read straight off `load` rather than through a functional updater. `accept` only ever runs
   * from a click, so the rendered `load` *is* the current state — and the updater form was what
   * forced the `queueMicrotask` that used to be here, since React may invoke an updater twice
   * and a fetch started from one is a fetch started twice.
   */
  const accept = useCallback(() => {
    if (load.state === 'confirm-fetch') fetchRef(load.ref)
  }, [fetchRef, load])

  const dismiss = useCallback(() => {
    clearFragment()
    setLoad({ state: 'idle' })
  }, [])

  return { load, accept, dismiss }
}
