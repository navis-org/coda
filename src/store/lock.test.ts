/**
 * The canvas lock, at the store: what a locked graph refuses, and what it deliberately does not.
 *
 * These guards are a **backstop** — every surface that can reach one of them is disabled on
 * screen, and `ui/panels/lock.test.tsx` is what pins that half. What is worth pinning *here* is
 * the line itself, because it is a judgement rather than a mechanism and nothing in a type check
 * can see it: a locked canvas freezes the viewport, the cards' geometry and the graph's
 * structure, and leaves everything else alone. A guard that crept onto `setParam` would make
 * Lock a read-only mode, which is a different feature; one missing from `undo` would let ⌘Z
 * delete a node on a frozen canvas.
 *
 * The lock is session state, so nothing here touches storage: it is off on every fresh store and
 * no load path turns it on.
 */

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { emptyPlan } from '../assistant/planShape'
import { FIRST_TAB_ID, activeTab } from '../core/dashboard'
import { addNode, emptyGraph } from '../core/graph'
import { defaultParams } from '../core/node'
import { requireNodeDef } from '../core/registry'
import { MockSource } from '../data/mock/MockSource'
import { registerSource } from '../data/source'
import '../nodes'
import { clearStorage } from '../test/jsdomStubs'
import { useGraphStore } from './graphStore'

beforeAll(() => {
  registerSource(new MockSource({ latencyMs: 0 }))
})

beforeEach(() => {
  clearStorage()
  useGraphStore.setState({ locked: false })
  useGraphStore.getState().newGraph()
  useGraphStore.getState().loadGraph(twoNodes())
})

const store = () => useGraphStore.getState()
const graph = () => useGraphStore.getState().graph

/** A viewer fed by a table: one wire, two nodes, and a param on each to edit. */
function twoNodes() {
  const table = requireNodeDef('core.tableFromUrl')
  const viewer = requireNodeDef('out.table')
  let g = addNode(emptyGraph('two nodes'), {
    id: 'src',
    type: table.type,
    position: { x: 0, y: 0 },
    params: defaultParams(table),
  })
  g = addNode(g, {
    id: 'view',
    type: viewer.type,
    position: { x: 300, y: 0 },
    params: defaultParams(viewer),
  })
  return {
    ...g,
    edges: [
      { id: 'e1', source: 'src', sourceHandle: 'table', target: 'view', targetHandle: 'table' },
    ],
  }
}

describe('a locked canvas', () => {
  beforeEach(() => {
    useGraphStore.setState({ locked: true })
  })

  it('refuses to move or resize a card', () => {
    store().moveNodes([{ id: 'src', position: { x: 999, y: 999 } }], true)
    store().resizeNodes([{ id: 'view', size: { width: 800, height: 600 } }], true)
    expect(graph().nodes.find((n) => n.id === 'src')?.position).toEqual({ x: 0, y: 0 })
    expect(graph().nodes.find((n) => n.id === 'view')?.size).toBeUndefined()
  })

  it('refuses an arrange, so auto-layout cannot move a frozen graph either', () => {
    store().arrangeNodes(new Map([['src', { x: 500, y: 500 }]]))
    expect(graph().nodes.find((n) => n.id === 'src')?.position).toEqual({ x: 0, y: 0 })
  })

  it('adds nothing, and says so with an id nobody can wire to', () => {
    const before = graph().nodes.length
    expect(store().addNode('out.table', { x: 10, y: 10 })).toBe('')
    expect(graph().nodes.length).toBe(before)
  })

  it('refuses to wire, rewire, delete or duplicate', () => {
    const edges = graph().edges.length
    const nodes = graph().nodes.length
    expect(
      store().connect({
        source: 'src',
        sourceHandle: 'table',
        target: 'view',
        targetHandle: 'table',
      }),
    ).toBe(false)
    expect(
      store().reconnect('e1', {
        source: 'src',
        sourceHandle: 'table',
        target: 'view',
        targetHandle: 'table',
      }),
    ).toBe(false)
    store().setSelection(['src'])
    store().duplicateSelection()
    store().deleteNodes(['view'])
    store().deleteEdges(['e1'])
    expect(graph().nodes.length).toBe(nodes)
    expect(graph().edges.length).toBe(edges)
  })

  /*
   * A group frame is decoration, but the *frame* is graph structure the way a card's position
   * is: it decides what one drag moves. So creating and removing one is refused, while naming
   * and colouring one — which move nothing — are not, and that split is the whole judgement.
   */
  it('refuses to group or ungroup, and still renames and restyles a frame', () => {
    useGraphStore.setState({ locked: false })
    store().setSelection(['src', 'view'])
    const groupId = store().groupSelection()
    expect(groupId).toBeDefined()
    useGraphStore.setState({ locked: true })

    expect(store().groupSelection()).toBeUndefined()
    store().ungroup([groupId!])
    expect(graph().groups?.length).toBe(1)

    store().renameGroup(groupId!, 'Sensory')
    store().styleGroup(groupId!, { color: 'blue', filled: true })
    const group = graph().groups?.[0]
    expect(group?.title).toBe('Sensory')
    expect(group?.color).toBe('blue')
    expect(group?.filled).toBe(true)
  })

  it('refuses an assistant plan, and answers with a reason rather than in silence', () => {
    const result = store().applyAssistantPlan({
      ...emptyPlan(),
      summary: 'add a table',
      add: [{ ref: 'a', type: 'out.table', params: {} }],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.join(' ')).toMatch(/locked/i)
  })

  /*
   * Undo is a graph edit like any other, and the reason it is here rather than left alone: with
   * add and delete refused, a ⌘Z that still ran would be the one way to restructure a frozen
   * graph — and the node it removed would come back from nowhere.
   */
  it('refuses undo and redo, leaving the history where it was', () => {
    useGraphStore.setState({ locked: false })
    store().setParam('src', 'url', 'https://example.org/a.csv')
    const depth = store().past.length
    expect(depth).toBeGreaterThan(0)
    useGraphStore.setState({ locked: true })
    store().undo()
    expect(store().past.length).toBe(depth)
    expect(graph().nodes.find((n) => n.id === 'src')?.params.url).toBe(
      'https://example.org/a.csv',
    )
  })

  it('still edits params, renames, mutes and collapses — the lock is about the canvas', () => {
    store().setParam('src', 'url', 'https://example.org/b.csv')
    store().renameNode('view', 'Results')
    store().setHints('view', [{ text: 'Sort by weight first.' }])
    store().setNodeCachePolicy('src', { maxAgeMs: 0 })
    store().toggleDisabled(['view'])
    store().toggleCollapsed(['view'])
    const view = graph().nodes.find((n) => n.id === 'view')
    expect(graph().nodes.find((n) => n.id === 'src')?.params.url).toBe(
      'https://example.org/b.csv',
    )
    expect(view?.title).toBe('Results')
    expect(view?.hints).toEqual([{ text: 'Sort by weight first.' }])
    expect(graph().nodes.find((n) => n.id === 'src')?.cache).toEqual({ maxAgeMs: 0 })
    expect(view?.disabled).toBe(true)
    expect(view?.collapsed).toBe(true)
  })

  /*
   * The dashboard is the *other view*, not a change to this one, so a lock over the canvas has
   * no business over it. And the direction matters: freezing the canvas so it can be used as a
   * dashboard is the want the grid replaces, which makes a locked canvas exactly the state
   * somebody is in while assembling one.
   */
  it('still builds a dashboard — the grid is the other view, not a canvas edit', () => {
    store().setDashboardOpen(true)
    store().addToDashboard(['view', 'src'])
    store().setDashboardColumns(3)
    store().setDashboardSpan('view', { w: 2 })
    store().setDashboardRail('view', true)
    store().moveDashboardCell('view', 1)
    expect(store().dashboardOpen).toBe(true)
    // `open: true` rides along because the grid was the view while the cells were placed — see
    // `DashboardLayout.open`. That it lands in the *same* commit is what stops a save between
    // the two from capturing a dashboard that does not know it is being looked at.
    expect(graph().dashboard).toEqual({
      tabs: [
        {
          id: FIRST_TAB_ID,
          columns: 3,
          cells: [{ nodeId: 'src' }, { nodeId: 'view', w: 2, rail: true }],
        },
      ],
      open: true,
    })
    store().removeFromDashboard(['src'])
    expect(activeTab(graph()).cells).toEqual([{ nodeId: 'view', w: 2, rail: true }])
    // The tabs, too: a second page, named, switched away from and back, then taken off.
    store().addDashboardTab(['src'])
    store().renameDashboardTab('t2', 'Inputs')
    store().setDashboardTab(FIRST_TAB_ID)
    store().duplicateDashboardTab('t2')
    store().moveDashboardTab('t3', 0)
    expect(graph().dashboard?.tabs.map((t) => t.title ?? t.id)).toEqual([
      'Inputs copy',
      FIRST_TAB_ID,
      'Inputs',
    ])
    store().removeDashboardTab('t3')
    expect(graph().dashboard?.tabs).toHaveLength(2)
  })

  it('still selects, which is what the inspector and every viewer are reached through', () => {
    store().setSelection(['view'])
    expect(store().selection).toEqual(['view'])
  })

  it('refuses a cut and a paste, and copies all the same', () => {
    /*
     * The one asymmetry in the clipboard trio, and it is deliberate: cutting and pasting are
     * structural edits, while copying takes nothing away and changes nothing. A locked canvas is
     * exactly the one somebody wants to lift a piece out of to use elsewhere, so refusing the
     * copy would be refusing the reason the graph was frozen.
     */
    store().setSelection(['src'])
    expect(store().cutSelection()).toBeUndefined()
    expect(graph().nodes).toHaveLength(2)
    const text = store().copySelection()
    expect(text).toBeTruthy()
    expect(store().pasteFragment(text)).toBe(0)
    expect(graph().nodes).toHaveLength(2)
  })

  it('refuses to insert a recipe, before it reads one', async () => {
    // Refused ahead of the storage read, so no IndexedDB is needed to see it.
    expect(await store().insertRecipe('any')).toBe(0)
    expect(graph().nodes).toHaveLength(2)
  })

  it("refuses to attach a dataset's annotation chain", () => {
    store().loadGraph({
      ...emptyGraph('fly'),
      nodes: [{ id: 'fly', type: 'dataset.flywire', position: { x: 0, y: 0 }, params: {} }],
    })
    store().attachAnnotationChain('fly')
    expect(graph().nodes.map((n) => n.id)).toEqual(['fly'])
    expect(graph().edges).toHaveLength(0)
  })

  it('still opens another graph — a document load is not a canvas gesture', () => {
    store().loadGraph(emptyGraph('another'))
    expect(graph().meta?.name).toBe('another')
    expect(store().locked).toBe(true)
  })
})

/**
 * The list that keeps the guards honest.
 *
 * The lock is enforced as one `if (frozen()) return` per action, which is readable and local but
 * **fail-open**: nothing makes the author of the next structural action — align, group, paste —
 * think about it, and a missing guard is silent. So the partition is written down, and a store
 * action that is neither classified nor deliberately live fails this test until somebody decides
 * which it is. That decision is the whole feature; the list is just where it is recorded.
 */
describe('every store action is on one side of the lock', () => {
  /** Moves a card, restructures the graph, or moves the viewport: refused while locked. */
  const FROZEN = [
    'arrangeNodes',
    'addNode',
    'spliceNode',
    'moveNodes',
    'resizeNodes',
    'duplicateSelection',
    // Copy's two structural halves. `copySelection` is on the live side below — see the case
    // above, which is where that split is argued.
    'cutSelection',
    'pasteFragment',
    // A recipe is a paste with its wires attached; saving one is on the live side, as copy is.
    'insertRecipe',
    // Six cards and their wires in front of a dataset: an add, whichever button asked for it.
    'attachAnnotationChain',
    'groupSelection',
    'ungroup',
    'deleteNodes',
    'deleteEdges',
    'connect',
    'reconnect',
    'applyAssistantPlan',
    'undo',
    'redo',
  ]

  /** Not the canvas — a param, a preference, a panel, a run, a document, or a read. */
  const LIVE = [
    'requestPalette',
    'requestNodeBrowser',
    'requestShare',
    'requestShortcuts',
    'requestPrivacy',
    'requestMemory',
    'requestFeedback',
    'requestFitView',
    'setAutoRun',
    'setNotifyRuns',
    'setAutoLayout',
    'toggleLocked',
    'setLayoutOptions',
    'toggleEdgeRouting',
    'setTheme',
    'togglePanel',
    'openEdgePanel',
    'closeEdgePanel',
    'attachEdgeSet',
    'openStartPage',
    'closeStartPage',
    // The first-run guides dialog is the launch sequence's other stage, so all three sit
    // beside the two above. `beginGuide` takes it off screen for a tour and `finishGuide`
    // brings it back; neither is a canvas gesture, and the tour they wrap is not one either.
    'closeGuides',
    'beginGuide',
    'finishGuide',
    // The Screen Map is the fourth guide and the only one that is not a driver.js tour, so its
    // open and close are the store's rather than `tour.ts`'. Live for the same reason as the
    // three above: it reads the shell and labels it, and it puts back the panel and the
    // selection it borrowed. The graph it opens onto an empty canvas goes through `loadGraph`,
    // which is LIVE for its own reason a few lines down — a document load is not a canvas
    // gesture — so the map behaves the same way whether the lock is on or not.
    'openScreenMap',
    'closeScreenMap',
    // The canvas's **+** menu. Live, because unfolding a menu is not an edit — and the menu
    // closes itself when the lock arrives, so on a frozen canvas this only ever runs to shut it.
    'setAddMenu',
    // Opening a *browser* of workflows is a panel. Opening one of them is `loadGraph`, which
    // is a document load and is on the same side as opening a file.
    'openZoo',
    'closeZoo',
    // Connections is a dialog about credentials, which are not in the document at all.
    'openSources',
    'closeSources',
    // Plugins switches what is offered for new work; nothing in the document changes.
    'openPlugins',
    'closePlugins',
    // What's New is a card about the app, not the document.
    'openWhatsNew',
    'closeWhatsNew',
    // The wizard opens a dialog and remembers a preference; it only touches the canvas through
    // `loadGraph`, which is a document load and is classified as one.
    'openWizard',
    'closeWizard',
    'setWizardNotes',
    'setWizardDashboard',
    'setWizardViewsOff',
    'setWizardArrange',
    // A layout pass is not an edit to the document until it commits, and `arrangeNodes` — which
    // is what commits — is classified on its own.
    'requestArrange',
    'setStartPageDismissed',
    'expandNode',
    // Looking inside a folded frame: a panel, and one that edits nothing but params.
    'peekGroup',
    // Which frame's title is being typed — the field itself writes through `renameGroup`.
    'editGroupTitle',
    // Which hint is being written, and the write itself: text on a card, like a title.
    'editHint',
    'setHints',
    // How long a node may answer from its downloads — freshness, not the canvas.
    'setNodeCachePolicy',
    // The dock is the same kind of thing as the overlay — looking at a result, not editing the
    // graph — and its width is a panel preference.
    'pinNode',
    'setDockFraction',
    /*
     * The dashboard, on both counts. Opening it and switching its tab are view switches like
     * the overlay; the ones that *edit* a layout or its tabs do write to the document, which is
     * the one place this list holds something structural on the live side — and deliberately,
     * because a dashboard is not the canvas the lock is about. See the case above.
     */
    'setDashboardOpen',
    'toggleDashboard',
    'setDashboardFocus',
    'addToDashboard',
    'removeFromDashboard',
    'moveDashboardCell',
    'setDashboardSpan',
    'setDashboardRail',
    'setDashboardColumns',
    'setDashboardTab',
    'addDashboardTab',
    'renameDashboardTab',
    'removeDashboardTab',
    'moveDashboardTab',
    'duplicateDashboardTab',
    'openHelp',
    'setGraph',
    'setGraphName',
    'setGraphGist',
    'newGraph',
    'loadGraph',
    'loadStarter',
    'refreshLibrary',
    'saveToLibrary',
    'openFromLibrary',
    'renameInLibrary',
    'deleteFromLibrary',
    'refreshRecipes',
    'openRecipeSave',
    'saveRecipe',
    'importRecipe',
    'renameRecipe',
    'deleteRecipe',
    'openRecipes',
    'setParam',
    // Several params in one commit: `setParam`'s kind of edit, made once.
    'setParams',
    // Several nodes' params in one commit: the same kind of edit, across cards.
    'setParamsMany',
    'renameNode',
    'toggleDisabled',
    'toggleCollapsed',
    'toggleParamRows',
    // A frame's title and its colour are `renameNode` and `setParam`'s kind of edit: nothing
    // moves and nothing is restructured, and the lock is about geometry and structure.
    'renameGroup',
    'styleGroup',
    // And folding one, which is `toggleCollapsed` for a set of cards rather than for one: it
    // hides them where they are and puts them back where they were. Dragging the box that
    // results is `moveNodes`, which is on the frozen side.
    'toggleGroupCollapsed',
    // Which of a member's params the folded box draws. A decision about the frame, and the
    // control it puts on screen writes through `setParam`, which is live for the same reason.
    'toggleExposedParam',
    'canConnect',
    'setSelection',
    'runAll',
    'runNode',
    // A fix's button (`IssueFix`). `tickAndRun` is a boolean param ticked and the node run, live
    // so a reader of a locked dashboard can still allow a model download; `attachAnnotationChain`
    // refuses under the lock itself (above).
    'applyFix',
    'cancelRun',
    'invalidateNode',
    'clearNodeCache',
    // The card's ⟳: the node's run record emptied (a `setParam`'s kind of edit, and live for the
    // same reason), its key moved and its cache dropped, and the node run.
    'refreshNode',
    'clearResults',
    'needsRun',
    'nodeInfo',
    // How far the run in flight has got. A read, like its four neighbours here.
    'runProgress',
    'nodeInputs',
    // Whether what arrives on a node's inputs is still being produced. A read, like its
    // neighbours — a card draws a caption from it and nothing about the graph moves.
    'nodeInputsFilling',
    'nodeOutput',
    'nodeFetchedAt',
    'nodeWarning',
    // What each workflow's results hold, for the memory readout. A read.
    'workflowMemory',
    'setNotice',
    // A card writing to a server holds its node and document; it edits nothing, and a locked
    // canvas does not stop merges the reader confirmed (`writeHold.test.ts`).
    'holdForWrite',
    'copySelection',
    /*
     * The workflow switcher, all on this side. The lock freezes edits landing on *this* graph;
     * looking at a different one, opening another beside it or closing one is not an edit to the
     * locked canvas at all — the same call `addToDashboard` makes, and for the same reason.
     * `loadGraph` is already LIVE, and `openDocument` is `loadGraph` with a document minted first.
     */
    'switchDocument',
    'closeDocument',
    'openDocument',
    // `newGraph` is the in-place reset and is already above; this is the one that mints a
    // document, and it is `openDocument` with a blank graph.
    'newWorkflow',
    // A copy opened beside the original is `openDocument`'s kind of act, and naming one is
    // `setGraphName`'s — which is what it calls for the document on screen.
    'duplicateDocument',
    'renameDocument',
    'documentGraph',
    // A promise that this tab's documents are back: it reads, and writes nothing.
    'sessionRestored',
    // Where the canvas was left. Not an edit to anything: it writes no store state and nothing in
    // the document moves — see `recordViewport`.
    'recordViewport',
  ]

  it('is classified, so a new one cannot slip past the lock unnoticed', () => {
    const state = useGraphStore.getState() as unknown as Record<string, unknown>
    const actions = Object.keys(state).filter((key) => typeof state[key] === 'function')
    const classified = new Set([...FROZEN, ...LIVE])
    const unclassified = actions.filter((name) => !classified.has(name))
    // If this fails: decide whether the new action edits the canvas. If it does, guard it with
    // `frozen()` and add it to FROZEN — with a case above proving it refuses. If it does not,
    // add it to LIVE.
    expect(unclassified).toEqual([])
    // And the other way, so a renamed or deleted action does not leave a stale name behind.
    expect([...classified].filter((name) => !actions.includes(name))).toEqual([])
  })
})

describe('the lock itself', () => {
  it('is off on a fresh store and toggles both ways', () => {
    expect(store().locked).toBe(false)
    store().toggleLocked()
    expect(store().locked).toBe(true)
    store().toggleLocked()
    expect(store().locked).toBe(false)
  })

  it('is not written into the document, so a saved or shared graph carries no lock', () => {
    useGraphStore.setState({ locked: true })
    expect(JSON.stringify(graph())).not.toMatch(/locked/)
  })
})
