// @vitest-environment jsdom
/**
 * Review Orphans' card (`OrphanBody`): the rows, the verdicts and the keys, against the store —
 * a press writes through `setParams`, so the card is drawn from the node the store holds.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { addNode, emptyGraph } from '../../core/graph'
import type { ParamValues } from '../../core/node'
import { defaultParams, makeInferContext } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import { useGraphStore } from '../../store/graphStore'
import { clearStorage, installJsdomStubs, installStorageStub } from '../../test/jsdomStubs'
import '../../nodes'
import type { OrphanState } from '../../packs/seam/parentTables'
import { chain, withAnchors } from '../../packs/seam/__fixtures__/orphanChains'
import { chainsTable, linksTable } from '../../packs/seam/parentTables'
import { decodeChainVerdicts } from '../../packs/seam/orphanReview'
import { setHoveredSegment } from '../viewers/segmentHover'
import { OrphanBody, resetSentRecords } from './OrphanBody'
import type { SubmitRequest, SubmitState } from './mergeSession'
import type * as MergeSession from './mergeSession'
import type * as VerdictRecord from '../../packs/seam/verdictRecord'
import type * as VerdictLog from '../../data/verdictLog'
import type * as FollowEdit from '../../packs/seam/followEdit'
import { announceEdit } from '../../data/cave/rootEdits'
import type { Value } from '../../core/values'
import { resetCredentials, setToken } from '../../data/cave/credentials'
import { DEFAULT_CAVE_SERVER } from '../../data/cave/deployments'

// Submit's session is Proofread Merges' own and is tested there; here, what the card asks of it.
const openSubmit = vi.fn()
let submitState: SubmitState = 'none'
// The gate, the label and the hold are pure: the real ones. Only what opens or watches a session is faked.
// Whether the reader shares verdicts, and what the server collects: faked, so nothing asks it.
let sharing = false
vi.mock('../../data/verdictLog', async (importOriginal) => ({
  ...(await importOriginal<typeof VerdictLog>()),
  readSharing: () => ({ on: sharing, name: '', email: '' }),
  collectedDatastacks: () => Promise.resolve(new Set<string>()),
  flushVerdicts: () => Promise.resolve(),
}))
// What a press sends to SEAM's log, watched rather than queued: nothing here reaches a server.
const queued = vi.fn(
  (_target: unknown, _input: { verdict: string; candidate?: string }) => undefined,
)
vi.mock('../../packs/seam/verdictRecord', async (importOriginal) => ({
  ...(await importOriginal<typeof VerdictRecord>()),
  queueRecords: (
    target: unknown,
    records: readonly { verdict: string; candidate?: string }[],
  ) => {
    for (const record of records) queued(target, record)
    return records.length > 0
  },
}))
// Where supervoxels are now: answered here, so a follow reads no server.
const readRoots = vi.fn(
  (
    _datastack: string,
    svs: readonly string[],
  ): Promise<{ ok: true; roots: Map<string, string> }> =>
    Promise.resolve({ ok: true, roots: new Map(svs.map((sv) => [sv, rootsNow[sv] ?? sv])) }),
)
let rootsNow: Record<string, string> = {}
vi.mock('../../packs/seam/followEdit', async (importOriginal) => ({
  ...(await importOriginal<typeof FollowEdit>()),
  readRoots: (datastack: string, svs: readonly string[]) => readRoots(datastack, svs),
}))
/** The currency check, faked: roots in `edited` are outdated, and what was asked is kept. */
const edited = new Set<string>()
const askedCurrency: string[][] = []
/** Asks sooner than usual — the chain in view — each with its age. */
const soonerCurrency: { roots: string[]; currentForMs: number }[] = []
vi.mock('../../packs/seam/rootCurrency', () => ({
  RECHECK_ROW_MS: 20_000,
  rootCurrency: {
    ask: (_: unknown, roots: readonly string[], currentForMs?: number) =>
      currentForMs === undefined
        ? askedCurrency.push([...roots])
        : soonerCurrency.push({ roots: [...roots], currentForMs }),
    askAfter: () => {},
    current: (_: unknown, root: string) => !edited.has(root),
    subscribe: () => () => {},
    version: () => edited.size,
  },
}))
vi.mock('./mergeSession', async (importOriginal) => ({
  ...(await importOriginal<typeof MergeSession>()),
  openSubmit: (...args: unknown[]) => openSubmit(...args),
  closeSubmit: () => {},
  useSubmitState: () => submitState,
  submitStateOf: () => submitState,
  useSubmitChecked: () => undefined,
}))

beforeAll(() => {
  installJsdomStubs({ width: 1000, height: 800 })
  installStorageStub()
})
beforeEach(clearStorage)
afterEach(() => {
  cleanup()
  // What was sent and looked at is per card, and every test's card is `o1`.
  resetSentRecords()
})

const TYPE = 'seam:reviewOrphans'

const STATES: OrphanState[] = [
  {
    orphan: '101',
    result: {
      orphan: '101',
      chains: [chain(['101', '501', '900'], 0.3), chain(['101', '901'], 0.2)],
      searches: 4,
    },
  },
  {
    orphan: '102',
    result: { orphan: '102', chains: [chain(['102', '902'], 0.4)], searches: 2 },
  },
  { orphan: '103', result: { orphan: '103', chains: [], reason: 'budget', searches: 20 } },
]
const CAVE_DATASET: Value = {
  kind: 'dataset',
  sourceId: 'cave',
  datasetId: 'test_stack:1',
  label: 'test',
}
let INPUTS: Record<string, Value> = { chains: chainsTable(STATES), links: linksTable(STATES) }

/** `STATES` with what a record needs on every link (`LinkContact.source` and after). */
function sendableStates(): OrphanState[] {
  return STATES.map((state) =>
    'result' in state
      ? {
          ...state,
          result: {
            ...state.result,
            chains: state.result.chains.map((one) => ({
              ...one,
              links: one.links.map((link) => ({
                ...link,
                refs: link.refs.map((ref) => ({
                  ...ref,
                  source: 'model:r@1/a@2',
                  rank: 1,
                  tipNm: [1, 2, 3] as const,
                })),
              })),
            })),
          },
        }
      : state,
  )
}

/** The card, drawn from the store's node so a write shows at once. */
function Live() {
  const node = useGraphStore((s) => s.graph.nodes[0]!)
  const def = requireNodeDef(TYPE)
  return (
    <OrphanBody
      node={node}
      ctx={makeInferContext(def, node.params, {})}
      inputValues={INPUTS}
      compact
      setParam={() => {}}
      onError={() => {}}
    />
  )
}

function draw(params: ParamValues = {}) {
  const def = requireNodeDef(TYPE)
  const graph = addNode(emptyGraph(), {
    id: 'o1',
    type: TYPE,
    position: { x: 0, y: 0 },
    params: { ...defaultParams(def), ...params },
  })
  useGraphStore.setState({ graph, past: [], notice: undefined } as never)
  render(<Live />)
}

const params = () => useGraphStore.getState().graph.nodes[0]!.params
const rows = () => [...document.querySelectorAll('.review-row')]
const key = (code: string) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code }))
  })

describe('the orphan card', () => {
  it('lists every orphan, its best chain or why it has none', () => {
    draw()
    expect(rows()).toHaveLength(3)
    expect(rows()[0]!.textContent).toContain('0.300')
    expect(rows()[0]!.textContent).toContain('chain 1 of 2')
    expect(rows()[2]!.textContent).toContain('budget')
    // The estimate for a best chain of 0.3, under its score; none where there is no chain.
    expect(rows()[0]!.querySelector('.review-row__estimate')!.textContent).toBe('≈20%')
    expect(rows()[2]!.querySelector('.review-row__estimate')).toBeNull()
  })

  it('tells an orphan with its best chain and more to come from one still waiting', () => {
    const states: OrphanState[] = [
      { ...STATES[1]!, more: true } as OrphanState,
      { orphan: '104', waiting: true },
      { orphan: '105', waiting: true },
    ]
    INPUTS = { chains: chainsTable(states), links: linksTable(states) }
    try {
      draw()
      // The best chain is shown and can be judged; the other two have nothing to show yet.
      expect(rows()[0]!.textContent).toContain('0.400')
      expect(rows()[0]!.textContent).toContain('other chains still to come')
      expect(rows()[1]!.textContent).toContain('queued')
      const foot = document.querySelector('.list-body__foot')!.textContent
      expect(foot).toContain('still searching — 2 to go')
      expect(foot).not.toContain('other chains')
    } finally {
      INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
    }
  })

  it('counts the orphans whose other chains are still searched, once none is waiting', () => {
    const states: OrphanState[] = [{ ...STATES[1]!, more: true } as OrphanState, STATES[0]!]
    INPUTS = { chains: chainsTable(states), links: linksTable(states) }
    try {
      draw()
      expect(document.querySelector('.list-body__foot')!.textContent).toContain(
        'searching for other chains — 1 to go',
      )
    } finally {
      INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
    }
  })

  it('tells an orphan being searched from one queued, with how far the piece has got', () => {
    const states: OrphanState[] = [
      { orphan: '104', waiting: true, searching: { piece: 3, endsDone: 12, endsTotal: 40 } },
      {
        orphan: '105',
        waiting: true,
        searching: { piece: 1, endsDone: 0, endsTotal: undefined },
      },
      { orphan: '106', waiting: true },
      {
        ...STATES[1]!,
        more: true,
        searching: { piece: 2, endsDone: 1, endsTotal: 4 },
      } as OrphanState,
    ]
    INPUTS = { chains: chainsTable(states), links: linksTable(states) }
    // `Chains` wired from a search that is running: only then is the progress on it live.
    const wire = () =>
      act(() => {
        const { graph } = useGraphStore.getState()
        const edge = {
          id: 'e',
          source: 'search',
          sourceHandle: 'chains',
          target: 'o1',
          targetHandle: 'chains',
        }
        useGraphStore.setState({ graph: { ...graph, edges: [edge] } } as never)
      })
    const nodeInfo = useGraphStore.getState().nodeInfo
    const running = (state: string) =>
      act(() => {
        useGraphStore.setState({
          nodeInfo: (id: string) => (id === 'search' ? { state } : nodeInfo(id)),
        } as never)
      })
    try {
      draw()
      wire()
      running('running')
      expect(rows()[0]!.textContent).toContain('searching piece 3 · 12 of 40 ends')
      const bar = rows()[0]!.querySelector('progress')!
      expect([bar.value, bar.max]).toEqual([12, 40])
      // Its ends not found yet: a bar with no value, which the browser draws running.
      expect(rows()[1]!.textContent).toContain('searching piece 1 · finding its ends')
      expect(rows()[1]!.querySelector('progress')!.hasAttribute('value')).toBe(false)
      expect(rows()[2]!.textContent).toContain('queued')
      expect(rows()[2]!.querySelector('progress')).toBeNull()
      expect(rows()[3]!.textContent).toContain('other chains: searching piece 2 · 1 of 4 ends')
      // A retired run's partial still stands, but nothing is being searched any more.
      running('stale')
      expect(rows()[0]!.textContent).toContain('queued')
      expect(rows()[3]!.textContent).toContain('other chains still to come')
      expect(document.querySelector('progress')).toBeNull()
    } finally {
      useGraphStore.setState({ nodeInfo } as never)
      INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
    }
  })

  it('lists what the filters pass, in the order asked for, and counts every orphan', () => {
    draw({ sortBy: 'score' })
    // 102 (0.4) before 101 (0.3); 103 has no chain and comes last.
    expect(
      rows().map((row) => row.querySelector('.review-row__id')!.getAttribute('title')),
    ).toEqual(['102', '101', '103'])
    cleanup()
    draw({ minScore: '0.35' })
    expect(rows()).toHaveLength(1)
    expect(
      document.querySelector('.list-body__foot:not(.list-body__foot--empty)')!.textContent,
    ).toContain('1 of 3 orphans')
    cleanup()
    draw({ verdicts: '101/901=u', verdictFilter: 'unsure' })
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.textContent).toContain('0.300')
    cleanup()
    draw({ minScore: '0.9' })
    expect(rows()).toHaveLength(0)
    expect(document.body.textContent).toContain(
      'No orphan passes the filters. 3 orphans in all.',
    )
  })

  it('walks a second pass over one verdict, on the chain that carries it', () => {
    draw({ verdicts: '101/901=u;102/902=u', verdictFilter: 'unsure', orphan: '102' })
    expect(rows()).toHaveLength(2)
    // G: every listed row has a verdict, so it is the next listed row, not the next unjudged —
    // and on 101's second chain, the unsure one, not its best.
    key('KeyG')
    expect(params()).toMatchObject({ orphan: '101', chain: '101/901' })
    // Rejected, 101 is out of the pass, and the cursor is on the row that is still in it.
    key('KeyW')
    expect(params().verdicts).toContain('101/901=r')
    expect(params().orphan).toBe('102')
    expect(rows()).toHaveLength(1)
  })

  it('keeps the cursor’s row listed when a button’s verdict or a filter would take it away', () => {
    draw({ verdicts: '101/999=r;102/902=r', verdictFilter: 'reject', orphan: '101' })
    expect(rows()).toHaveLength(2)
    act(() => {
      ;[...rows()[0]!.querySelectorAll('button')]
        .find((one) => /rejected/.test(one.textContent ?? ''))!
        .click()
    })
    expect(params().verdicts).toBe('102/902=r')
    // No reject left on 101, but the cursor is on it: it stays where it is, still listed.
    expect(params().orphan).toBe('101')
    expect(rows()).toHaveLength(2)
    cleanup()
    // A floor its best chain (0.3) does not pass: listed all the same, as the cursor's row.
    draw({ minScore: '0.35', orphan: '101' })
    expect(rows()).toHaveLength(2)
  })

  it('shows no estimate where a better chain was rejected and passed over', () => {
    draw({ verdicts: '102/999=r' })
    expect(rows()[1]!.textContent).toContain('1 rejected')
    expect(rows()[1]!.querySelector('.review-row__estimate')).toBeNull()
    expect(rows()[0]!.querySelector('.review-row__estimate')).not.toBeNull()
  })

  it('copies the orphan’s id, or every id of the chain shown, from a right-click', async () => {
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => (written.push(text), Promise.resolve()) },
    })
    draw()
    const open = () =>
      act(() => {
        rows()[0]!.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
      })
    const item = (name: RegExp) =>
      [...document.querySelectorAll('.context-menu__item')].find((one) =>
        name.test(one.textContent ?? ''),
      ) as HTMLButtonElement
    open()
    await act(async () => item(/Copy orphan ID/).click())
    open()
    await act(async () => item(/Copy all 3 IDs/).click())
    expect(written).toEqual(['101', '101, 501, 900'])
  })

  it('puts the cursor on a row and its links, in one write', () => {
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Show orphan 102' }))
    expect(params()).toMatchObject({ orphan: '102', chain: '102/902', step: 1 })
    expect(useGraphStore.getState().past).toHaveLength(1)
  })

  it('shows no estimate on an orphan’s other chains', () => {
    draw({ orphan: '101', chain: '101/901' })
    expect(rows()[0]!.textContent).toContain('chain 2 of 2')
    expect(rows()[0]!.querySelector('.review-row__estimate')).toBeNull()
  })

  it('pages through the orphan’s chains, and moves the camera along its links', () => {
    draw({ orphan: '101', chain: '101/501/900' })
    const first = () => within(rows()[0] as HTMLElement)
    fireEvent.click(first().getByRole('button', { name: 'Next chain' }))
    expect(params()['chain']).toBe('101/901')
    fireEvent.click(first().getByRole('button', { name: 'Previous chain' }))
    fireEvent.click(first().getByRole('button', { name: /^2$/ }))
    expect(params()).toMatchObject({ chain: '101/501/900', step: 2 })
  })

  it('steps the camera along the chain’s links with E, and round again', () => {
    draw({ orphan: '101', chain: '101/501/900' })
    key('KeyE')
    expect(params()).toMatchObject({ orphan: '101', chain: '101/501/900', step: 2 })
    key('KeyE')
    expect(params()).toMatchObject({ chain: '101/501/900', step: 1 })
    // No verdict: E only moves the camera.
    expect(params().verdicts).toBe('')
  })

  it('judges the whole chain, and a second press clears it', () => {
    draw({ orphan: '101', chain: '101/501/900' })
    const accept = rows()[0]!.querySelector('[data-verdict="accept"]') as HTMLButtonElement
    fireEvent.click(accept)
    expect(decodeChainVerdicts(params()['verdicts'])).toEqual(
      new Map([['101/501/900', 'accept']]),
    )
    expect(rows()[0]!.getAttribute('data-verdict')).toBe('accept')
    fireEvent.click(rows()[0]!.querySelector('[data-verdict="accept"]')!)
    expect(params()['verdicts']).toBe('')
  })

  it('judges by key and moves to the next orphan to judge, as one undo step', () => {
    draw({ orphan: '101', chain: '101/501/900' })
    key('KeyW')
    expect(decodeChainVerdicts(params()['verdicts'])).toEqual(
      new Map([['101/501/900', 'reject']]),
    )
    expect(params()).toMatchObject({ orphan: '102', chain: '102/902' })
    expect(useGraphStore.getState().past).toHaveLength(1)
    key('KeyQ')
    // Back to 101, on the chain it has not shown since the reject.
    expect(params()).toMatchObject({ orphan: '101', chain: '101/901' })
    key('KeyW')
    // Every orphan with a chain is judged: said, and the cursor stays.
    expect(useGraphStore.getState().notice).toMatch(/Every orphan/)
    expect(params()['orphan']).toBe('101')
  })

  it('lights the rows whose chain holds the piece under the pointer', () => {
    draw()
    act(() => setHoveredSegment({}, '501'))
    expect(rows().map((row) => row.getAttribute('data-hovered'))).toEqual(['yes', null, null])
    act(() => setHoveredSegment({}, undefined))
  })

  it('asks for the wires it needs', () => {
    draw({ verdicts: '101/901=r' })
    const foot = document.querySelector('.list-body__foot')!.textContent!
    expect(foot).toContain('Wire Current')
    expect(foot).toContain('Wire Rejected')
  })

  /** Auto-run decides whether the search re-runs (user, 2026-12-07): `sent` is an edit like any. */
  it('hands a reject to Find Parent Neurons, and never runs it itself', () => {
    draw({ orphan: '101', chain: '101/501/900' })
    const ran: string[] = []
    const { graph } = useGraphStore.getState()
    useGraphStore.setState({
      graph: {
        ...graph,
        nodes: [
          ...graph.nodes,
          { id: 'f1', type: 'seam:findParents', position: { x: 0, y: 0 }, params: {} },
        ],
        edges: [
          {
            id: 'back',
            source: 'o1',
            sourceHandle: 'rejected',
            target: 'f1',
            targetHandle: 'review',
          },
        ],
      },
      runNode: async (id: string) => {
        ran.push(id)
      },
    } as never)
    fireEvent.click(rows()[0]!.querySelector('[data-verdict="accept"]')!)
    expect(params()['sent']).toBe('')
    fireEvent.click(rows()[0]!.querySelector('[data-verdict="reject"]')!)
    expect(params()['sent']).toBe('101/501/900')
    expect(ran).toEqual([])
  })

  /*
   * A published set (Load Parent Neurons) searches no further, so its rows carry no `reason`: an
   * orphan with every listed chain rejected says so all the same.
   */
  it('says there is no other chain once every listed chain is rejected, with no reason given', () => {
    draw({ verdicts: '101/501/900=r;101/901=r', orphan: '101', chain: '101/901' })
    const first = rows().find((r) => r.textContent?.includes('101'))!
    expect(first.textContent).toMatch(/no other chain/)
    expect(first.textContent).not.toMatch(/undefined/)
  })

  describe('Clear verdicts', () => {
    const clear = () => screen.getByRole('button', { name: 'Clear verdicts' })

    it('asks first, then clears every verdict and the cursor in one step', () => {
      draw({
        orphan: '101',
        chain: '101/901',
        step: 1,
        verdicts: '101/501/900=r;102/902=r;101/901=a',
      })
      fireEvent.click(clear())
      expect(screen.getByText(/Clear 3 verdicts\? The merge record stays\./)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(params()['verdicts']).not.toBe('')
      fireEvent.click(clear())
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      expect(params()['verdicts']).toBe('')
      expect(params()['orphan']).toBe('')
      expect(useGraphStore.getState().past).toHaveLength(1)
    })

    it('keeps the accept of a chain Submit has merged, and says so', () => {
      // 102 merged into 902: its chain is locked, and its accept is what was merged.
      const merges = JSON.stringify([
        {
          deployment: DEFAULT_CAVE_SERVER,
          datastack: 'test_stack',
          reviewedRoot: '902',
          candidateRoot: '102',
          endUid: 1,
          neuronRoot: '902',
          neuron: { supervoxel: '11', positionNm: [1, 2, 3] },
          candidate: { supervoxel: '12', positionNm: [1, 2, 3] },
          at: '2026-12-07T10:00:00.000Z',
          outcome: 'merged',
          newRoot: '9020',
        },
      ])
      draw({ verdicts: '101/501/900=r;102/902=a', merges })
      fireEvent.click(clear())
      expect(
        screen.getByText(/Clear 1 verdict\? 1 merged chain keeps its accept\./),
      ).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      expect(params()['verdicts']).toBe('102/902=a')
      expect(params()['merges']).toBe(merges)
    })

    it('is off with nothing to clear', () => {
      draw()
      expect(clear()).toHaveProperty('disabled', true)
    })
  })

  describe('verdicts on chains no longer found', () => {
    it('says how many, and clears only those, in one step', () => {
      // 101/777/900 is no chain the search lists: searched again, the chain came back otherwise.
      draw({ verdicts: '101/777/900=a;101/501/900=a;101/778/900=r' })
      expect(screen.getByText('1 verdict on chains no longer found')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Clear these' }))
      expect([...decodeChainVerdicts(params()['verdicts'])]).toEqual([
        ['101/501/900', 'accept'],
        ['101/778/900', 'reject'],
      ])
      expect(useGraphStore.getState().past).toHaveLength(1)
      expect(screen.queryByText(/no longer found/)).toBeNull()
    })
  })

  it('hands a taken-back reject on too, and holds rejects while the search runs', () => {
    draw({ orphan: '101', chain: '101/501/900' })
    const ran: string[] = []
    let running = true
    const { graph } = useGraphStore.getState()
    useGraphStore.setState({
      graph: {
        ...graph,
        nodes: [
          ...graph.nodes,
          { id: 'f1', type: 'seam:findParents', position: { x: 0, y: 0 }, params: {} },
        ],
        edges: [
          {
            id: 'back',
            source: 'o1',
            sourceHandle: 'rejected',
            target: 'f1',
            targetHandle: 'review',
          },
        ],
      },
      runNode: async (id: string) => {
        ran.push(id)
      },
      nodeInfo: () => ({ state: running ? 'running' : 'ok' }),
    } as never)
    fireEvent.click(rows()[0]!.querySelector('[data-verdict="reject"]')!)
    // Mid-run: the reject waits, the search is not restarted.
    expect(params()['sent']).toBe('')
    expect(ran).toEqual([])
    running = false
    act(() => useGraphStore.setState({ notice: undefined } as never))
    expect(params()['sent']).toBe('101/501/900')
    // Taken back — as an undo would — and handed on again.
    act(() => useGraphStore.getState().setParams('o1', { verdicts: '' }))
    expect(params()['sent']).toBe('')
    expect(ran).toEqual([])
  })

  /** A reject re-runs the search; the rejected chain stays in view until the next best arrives. */
  it('keeps a rejected chain in view, struck out, while its orphan is searched again', () => {
    const again = STATES.map((state) =>
      state.orphan === '101' && 'result' in state ? { ...state, more: true as const } : state,
    )
    INPUTS = { chains: chainsTable(again), links: linksTable(again) }
    draw({ orphan: '101', chain: '101/501/900', verdicts: '101/501/900=r' })
    const row = rows()[0] as HTMLElement
    expect(row.dataset['verdict']).toBe('reject')
    expect(row.textContent).toContain('rejected — looking for the next best')
    INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
  })

  /**
   * After the reject the search found 101's next chains, and listed the rejected one again among
   * them (`OrphanChains.rejected`): it stays on the row, and `›` pulses for the new ones.
   */
  describe('new chains after a reject', () => {
    const AFTER: OrphanState[] = STATES.map((state) =>
      state.orphan === '101'
        ? {
            orphan: '101',
            result: {
              orphan: '101',
              chains: [chain(['101', '901'], 0.2), chain(['101', '950'], 0.1)],
              rejected: [chain(['101', '501', '900'], 0.3)],
              searches: 6,
            },
          }
        : state,
    )
    const next = (at = 0) =>
      within(rows()[at] as HTMLElement).getByRole('button', { name: 'Next chain' })
    beforeEach(() => {
      INPUTS = { chains: chainsTable(AFTER), links: linksTable(AFTER) }
    })
    afterEach(() => {
      INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
      resetSentRecords()
    })

    it('keeps the rejected chain first, and pulses until every new one is looked at', () => {
      draw({ orphan: '102', verdicts: '101/501/900=r' })
      expect(rows()[0]!.textContent).toContain('chain 1 of 3')
      expect((rows()[0] as HTMLElement).dataset['verdict']).toBe('reject')
      // Off the cursor's row, and still a way to the first chain not looked at.
      expect(next().dataset['fresh']).toBe('yes')
      fireEvent.click(next())
      expect(params()).toMatchObject({ orphan: '101', chain: '101/901' })
      expect(next().dataset['fresh']).toBe('yes')
      fireEvent.click(next())
      expect(params()['chain']).toBe('101/950')
      expect(next().dataset['fresh']).toBeUndefined()
    })

    it('stops pulsing once one of the orphan’s chains is accepted', () => {
      draw({ orphan: '102', verdicts: '101/501/900=r;101/950=a' })
      expect(next().dataset['fresh']).toBeUndefined()
      // An orphan never rejected does not pulse, whatever it has not shown.
      expect(next(1).dataset['fresh']).toBeUndefined()
    })

    it('says when the search found nothing but the rejected chain', () => {
      const only: OrphanState[] = [
        {
          orphan: '101',
          result: {
            orphan: '101',
            chains: [],
            reason: 'rejected',
            rejected: [chain(['101', '501', '900'], 0.3)],
            searches: 6,
          },
        },
      ]
      INPUTS = { chains: chainsTable(only), links: linksTable(only) }
      draw({ orphan: '101', verdicts: '101/501/900=r' })
      expect(rows()[0]!.textContent).toContain('no other chain (rejected)')
      expect(next().dataset['fresh']).toBeUndefined()
    })

    it('brings the keys back to the orphan, on its first chain not looked at', () => {
      draw({ orphan: '102', verdicts: '101/501/900=r;102/902=u' })
      key('KeyG')
      expect(params()).toMatchObject({ orphan: '101', chain: '101/901' })
    })
  })

  /*
   * Roots edited since the chains were found (`rootCurrency`; `docs/seam-orphan-sets-plan.md`):
   * asked once a CAVE dataset and a sign-in are there, of every root on a listed chain; a chain
   * through an edited one is tagged and Submit leaves it out.
   */
  describe('roots edited since', () => {
    const button = () => document.querySelector<HTMLButtonElement>('.review-body__submit')!
    afterEach(() => {
      resetCredentials()
      edited.clear()
      askedCurrency.length = 0
      INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
    })

    it('asks about every root on the listed chains, and only once signed in', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      draw()
      expect(askedCurrency).toEqual([])
      cleanup()
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      draw()
      expect(askedCurrency.at(-1)).toEqual(['101', '501', '900', '901', '102', '902'])
    })

    it('asks again, sooner, about the chain in view', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      soonerCurrency.length = 0
      draw()
      expect(soonerCurrency.at(-1)).toEqual({
        roots: ['101', '501', '900'],
        currentForMs: 20_000,
      })
      const second = rows().find((r) => r.textContent?.includes('102'))!
      fireEvent.click(second.querySelector('.review-row__id')!)
      expect(soonerCurrency.at(-1)?.roots).toEqual(['102', '902'])
    })

    it('tags a chain through an edited root, and Submit leaves it out', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      edited.add('501')
      draw({ verdicts: '101/501/900=a;102/902=a' })
      const first = rows().find((r) => r.textContent?.includes('101'))!
      const tag = first.querySelector('.review-row__outdated')!
      expect(tag.textContent).toBe('edited since')
      expect(tag.getAttribute('title')).toMatch(/501 was edited since these chains were found/)
      expect(
        rows()
          .find((r) => r.textContent?.includes('102'))!
          .querySelector('.review-row__outdated'),
      ).toBeNull()
      expect(button().textContent).toBe('Submit 1 chain')
    })

    it('says so when every accepted chain was edited since', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      edited.add('902')
      draw({ verdicts: '102/902=a' })
      expect(button().disabled).toBe(true)
      expect(button().title).toMatch(/edited since it was found/)
    })

    it('never counts a root the card’s own merge retired', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      edited.add('102').add('902')
      const merges = JSON.stringify([
        {
          deployment: DEFAULT_CAVE_SERVER,
          datastack: 'test_stack',
          reviewedRoot: '902',
          candidateRoot: '102',
          endUid: 1,
          neuronRoot: '902',
          neuron: { supervoxel: '11', positionNm: [1, 2, 3] },
          candidate: { supervoxel: '12', positionNm: [1, 2, 3] },
          at: '2026-11-30T10:00:00.000Z',
          outcome: 'merged',
          newRoot: '999',
        },
      ])
      draw({ verdicts: '102/902=a', merges })
      expect(askedCurrency.at(-1)).not.toContain('102')
      const row = rows().find((r) => r.textContent?.includes('102'))!
      expect(row.querySelector('.review-row__outdated')).toBeNull()
    })
  })

  describe('Submit', () => {
    const button = () => document.querySelector<HTMLButtonElement>('.review-body__submit')!
    afterEach(() => {
      resetCredentials()
      resetSentRecords()
      sharing = false
      openSubmit.mockReset()
      submitState = 'none'
      INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
    })

    it('says why it is off: no dataset, no sign-in, nothing accepted', () => {
      draw({ verdicts: '101/501/900=a' })
      expect(button().disabled).toBe(true)
      expect(button().title).toMatch(/Wire a CAVE Dataset/)
      cleanup()
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      draw({ verdicts: '101/501/900=a' })
      expect(button().title).toMatch(/Sign in/)
      cleanup()
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      draw()
      expect(button().title).toMatch(/Accept a chain/)
    })

    it('opens one session for every parent, reading the chain verdicts live', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      draw({ verdicts: '101/501/900=a;102/902=a' })
      expect(button().textContent).toBe('Submit 2 chains')
      fireEvent.click(button())
      const request = openSubmit.mock.calls[0]![0] as SubmitRequest
      expect(request).toMatchObject({
        reviewedRoots: ['900', '902'],
        overlay: 'chains',
        datastack: 'test_stack',
        nodeId: 'o1',
      })
      // The plan reads the card's verdicts at the moment it plans, turned into the queue's accepts.
      const live = request.stateOf!({ verdicts: '101/501/900=a' })
      expect([...live.verdicts.keys()].sort()).toEqual(['501/101', '900/501'])
      // The queue from the same reading: an accept taken back since takes its merges with it.
      expect(live.queue!.map((tip) => tip.candidates[0]!.candidateId).sort()).toEqual([
        '101',
        '501',
      ])
      // And the chains the overlay lists, a row each.
      expect(live.chains!.map((one) => one.path.join('/'))).toEqual(['101/501/900'])
    })

    it('counts the chains left, a merged one dropping out', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      const merges = JSON.stringify([
        {
          deployment: DEFAULT_CAVE_SERVER,
          datastack: 'test_stack',
          reviewedRoot: '902',
          candidateRoot: '102',
          endUid: 1,
          neuronRoot: '902',
          neuron: { supervoxel: '11', positionNm: [1, 2, 3] },
          candidate: { supervoxel: '12', positionNm: [1, 2, 3] },
          at: '2026-11-30T10:00:00.000Z',
          outcome: 'merged',
          newRoot: '999',
        },
      ])
      draw({ verdicts: '101/501/900=a;102/902=a', merges })
      expect(button().textContent).toBe('Submit 1 chain')
      fireEvent.click(button())
      const request = openSubmit.mock.calls[0]![0] as SubmitRequest
      expect(request.reviewedRoots).toEqual(['900'])
    })

    it('keeps a merged chain’s accept: no other chain of its orphan can be accepted', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      const merges = JSON.stringify([
        {
          deployment: DEFAULT_CAVE_SERVER,
          datastack: 'test_stack',
          reviewedRoot: '901',
          candidateRoot: '101',
          endUid: 1,
          neuronRoot: '901',
          neuron: { supervoxel: '11', positionNm: [1, 2, 3] },
          candidate: { supervoxel: '12', positionNm: [1, 2, 3] },
          at: '2026-11-30T10:00:00.000Z',
          outcome: 'merged',
          newRoot: '999',
        },
      ])
      draw({ orphan: '101', chain: '101/501/900', verdicts: '101/901=a', merges })
      fireEvent.click(rows()[0]!.querySelector('[data-verdict="accept"]')!)
      expect(params()['verdicts']).toBe('101/901=a')
      expect(useGraphStore.getState().notice).toMatch(
        /Submit has merged another chain of this orphan/,
      )
    })

    it('locks a chain Submit merged part of, and its orphan’s other chains', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      // The batch sends from the tips in: 101 onto 501, then stopped before 501 went onto 900.
      const merges = JSON.stringify([
        {
          deployment: DEFAULT_CAVE_SERVER,
          datastack: 'test_stack',
          reviewedRoot: '900',
          candidateRoot: '101',
          parentRoot: '501',
          endUid: 1,
          neuronRoot: '501',
          neuron: { supervoxel: '11', positionNm: [1, 2, 3] },
          candidate: { supervoxel: '12', positionNm: [1, 2, 3] },
          at: '2026-11-30T10:00:00.000Z',
          outcome: 'merged',
          newRoot: '777',
        },
      ])
      draw({ orphan: '101', chain: '101/501/900', verdicts: '101/501/900=a', merges })
      expect(rows()[0]!.textContent).toContain('part merged')
      fireEvent.click(
        within(rows()[0] as HTMLElement).getByRole('button', { name: 'Next chain' }),
      )
      fireEvent.click(rows()[0]!.querySelector('[data-verdict="accept"]')!)
      expect(params()['verdicts']).toBe('101/501/900=a')
    })

    /** An accept goes on the press too; accepting another of the orphan's chains clears it. */
    it('sends an accept’s links on the press, and clears them when another chain is accepted', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET, links: linksTable(sendableStates()) }
      sharing = true
      queued.mockClear()
      draw({ orphan: '101', chain: '101/501/900' })
      const press = (verdict: string) =>
        fireEvent.click(rows()[0]!.querySelector(`[data-verdict="${verdict}"]`)!)
      press('accept')
      expect(queued.mock.calls.map(([, input]) => input.verdict)).toEqual(['accept', 'accept'])
      queued.mockClear()
      act(() => useGraphStore.getState().setParams('o1', { chain: '101/901' }))
      press('accept')
      // The first chain's two links taken back, the second's one accepted, in one press.
      expect(queued.mock.calls.map(([, input]) => input.verdict)).toEqual([
        'cleared',
        'cleared',
        'accept',
      ])
      sharing = false
    })

    /** Undo sends nothing; the next press puts the log right, by pair, for the orphan. */
    it('clears an accept that was undone, at the next press on its orphan', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET, links: linksTable(sendableStates()) }
      sharing = true
      draw({ orphan: '101', chain: '101/501/900' })
      const press = (verdict: string) =>
        fireEvent.click(rows()[0]!.querySelector(`[data-verdict="${verdict}"]`)!)
      press('accept')
      queued.mockClear()
      // As Ctrl+Z does: the verdicts change, and no press is made.
      act(() => useGraphStore.getState().setParams('o1', { verdicts: '', chain: '101/901' }))
      expect(queued).not.toHaveBeenCalled()
      press('unsure')
      expect(queued.mock.calls.map(([, input]) => [input.verdict, input.candidate])).toEqual([
        ['cleared', '501'],
        ['cleared', '900'],
      ])
    })

    /** "Help improve": a one-link chain's reject goes on the press (user, 2026-12-05). */
    it('sends a one-link chain’s reject to SEAM’s log, and its taking back', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      const sendable = sendableStates()
      INPUTS = { ...INPUTS, links: linksTable(sendable) }
      queued.mockClear()
      // Opted in, as the reader does in the foot; off, nothing is built at all.
      sharing = true
      draw({ orphan: '101', chain: '101/901' })
      const reject = () => fireEvent.click(rows()[0]!.querySelector('[data-verdict="reject"]')!)
      reject()
      expect(queued.mock.calls.map(([, input]) => input.verdict)).toEqual(['reject'])
      expect(queued.mock.calls[0]![0]).toMatchObject({ datastack: 'test_stack' })
      reject()
      expect(queued.mock.calls.map(([, input]) => input.verdict)).toEqual(['reject', 'cleared'])
      // Rejected again, then the search drops the chain: taking it back still sends `cleared`.
      reject()
      cleanup()
      const without = sendable.map((state) =>
        'result' in state
          ? {
              ...state,
              result: {
                ...state.result,
                chains: state.result.chains.filter((one) => one.path.join('/') !== '101/901'),
              },
            }
          : state,
      )
      INPUTS = { ...INPUTS, chains: chainsTable(without), links: linksTable(without) }
      draw({ orphan: '101', verdicts: '101/901=r' })
      queued.mockClear()
      fireEvent.click(screen.getByRole('button', { name: /rejected/ }))
      expect(queued.mock.calls.map(([, input]) => input.verdict)).toEqual(['cleared'])
      sharing = false
    })

    it('holds the verdicts while a Submit is open', () => {
      draw({ orphan: '101', chain: '101/501/900' })
      submitState = 'running'
      fireEvent.click(rows()[0]!.querySelector('[data-verdict="accept"]')!)
      expect(params()['verdicts']).toBe('')
      expect(useGraphStore.getState().notice).toBeTruthy()
    })
  })
})

/** An edit announced in this tab (`rootEdits.ts`), followed onto the chains (`orphanFollow.ts`). */
describe('following an edit', () => {
  /** `STATES` with supervoxels on every contact: link `i` of a chain `<orphan>0<i>0` and `…1`. */
  const anchoredStates = (): OrphanState[] =>
    STATES.map((state) =>
      'result' in state
        ? {
            ...state,
            result: {
              ...state.result,
              chains: state.result.chains.map((one) =>
                withAnchors(
                  one,
                  (i, side) => `${one.path.join('')}0${i}${side === 'tip' ? 0 : 1}`,
                ),
              ),
            },
          }
        : state,
    )
  const announce = async (roots: string[], datastack = 'test_stack') => {
    await act(async () => {
      announceEdit({ deployment: DEFAULT_CAVE_SERVER, datastack, roots, certain: true })
      await Promise.resolve()
      await Promise.resolve()
    })
  }
  beforeEach(() => {
    const states = anchoredStates()
    INPUTS = { chains: chainsTable(states), links: linksTable(states), dataset: CAVE_DATASET }
    setToken(DEFAULT_CAVE_SERVER, 'test-token')
  })
  afterEach(() => {
    resetCredentials()
    readRoots.mockClear()
    rootsNow = {}
    INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES) }
  })

  it('follows a split parent onto the part the chain meets, keeping the verdict on the found path', async () => {
    draw({ orphan: '101', chain: '101/501/900', verdicts: '101/501/900=a' })
    // 101/501/900's link 1 meets 900 by `101501900111`.
    rootsNow = { '101501900011': '9100' }
    await announce(['900'])
    expect(readRoots).toHaveBeenCalledTimes(1)
    expect(params()['followed']).toContain('9100')
    const row = rows()[0]!
    expect(row.textContent).toContain('followed an edit')
    expect(row.textContent).toContain('into 9100')
    expect(decodeChainVerdicts(params()['verdicts']).get('101/501/900')).toBe('accept')
    expect(useGraphStore.getState().notice).toMatch(/Followed the edit: 1 chain changed/)
  })

  /*
   * Proofreaders splitting a set share parents: one's merge gives the parent a new root under the
   * other's chains. The currency check calls it outdated, and the card follows it as a suggested
   * edit — the chain runs into the parent's new root, never `edited since`.
   */
  it('follows a parent somebody else edited onto its new root, rather than refusing it', async () => {
    edited.add('900')
    rootsNow = { '101501900011': '9100' }
    try {
      await act(async () => {
        draw({ orphan: '101', chain: '101/501/900', verdicts: '101/501/900=a' })
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      expect(readRoots).toHaveBeenCalled()
      expect(params()['followed']).toContain('9100')
      const row = rows()[0]!
      expect(row.textContent).toContain('into 9100')
      expect(row.textContent).not.toContain('edited since')
    } finally {
      edited.clear()
    }
  })

  it('asks again about a parent whose read failed, a minute later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    edited.add('900')
    rootsNow = { '101501900011': '9100' }
    readRoots.mockImplementationOnce(() =>
      Promise.resolve({ ok: false, message: 'The chunkedgraph is down.' } as never),
    )
    try {
      await act(async () => {
        draw({ orphan: '101', chain: '101/501/900', verdicts: '101/501/900=a' })
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      expect(readRoots).toHaveBeenCalledTimes(1)
      expect(String(params()['followed'] ?? '')).not.toContain('9100')
      await act(async () => {
        vi.advanceTimersByTime(61_000)
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      expect(readRoots).toHaveBeenCalledTimes(2)
      expect(params()['followed']).toContain('9100')
    } finally {
      vi.useRealTimers()
      edited.clear()
    }
  })

  it('leaves a piece below the parent somebody else edited as edited since', async () => {
    edited.add('501')
    try {
      await act(async () => {
        draw({ orphan: '101', chain: '101/501/900' })
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      expect(readRoots).not.toHaveBeenCalled()
      expect(rows()[0]!.textContent).toContain('edited since')
    } finally {
      edited.clear()
    }
  })

  it('tags a chain whose piece the split parted', async () => {
    draw({ orphan: '101', chain: '101/501/900' })
    rootsNow = { '101501900001': '5010', '101501900010': '5011' }
    await announce(['501'])
    expect(rows()[0]!.textContent).toContain('broken by an edit')
    expect(useGraphStore.getState().notice).toMatch(/1 broken by it/)
  })

  it('writes nothing where the readings move no chain, or no chain holds the root', async () => {
    draw({ orphan: '101' })
    // A suggested edit that did not happen: 900's contact is on 900 still.
    rootsNow = { '101501900011': '900' }
    await announce(['900'])
    expect(readRoots).toHaveBeenCalledTimes(1)
    expect(params()['followed']).toBe('')
    await announce(['777'])
    await announce(['900'], 'another_stack')
    expect(readRoots).toHaveBeenCalledTimes(1)
  })

  it('breaks a chain the tables give no supervoxels for, on a certain edit, reading nothing', async () => {
    INPUTS = { chains: chainsTable(STATES), links: linksTable(STATES), dataset: CAVE_DATASET }
    draw({ orphan: '102' })
    await announce(['902'])
    expect(readRoots).not.toHaveBeenCalled()
    expect(rows()[1]!.textContent).toContain('broken by an edit')
  })

  it('holds an edit while a Submit holds the card, and follows it once the Submit ends', async () => {
    submitState = 'running'
    draw({ orphan: '101' })
    rootsNow = { '101501900011': '9100' }
    await announce(['900'])
    expect(readRoots).not.toHaveBeenCalled()
    submitState = 'none'
    // Any write redraws the same card, which now reads the Submit as over.
    await act(async () => {
      useGraphStore.getState().setParam('o1', 'layerName', 'redraw')
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(readRoots).toHaveBeenCalledTimes(1)
    expect(params()['followed']).toContain('9100')
  })

  it('hands Submit the chains as they stand', async () => {
    draw({ orphan: '101', chain: '101/501/900', verdicts: '101/501/900=a' })
    rootsNow = { '101501900011': '9100' }
    await announce(['900'])
    fireEvent.click(document.querySelector<HTMLButtonElement>('.review-body__submit')!)
    const request = openSubmit.mock.calls.at(-1)![0] as SubmitRequest
    expect(request.reviewedRoots).toEqual(['9100'])
    const live = request.stateOf!(params())
    expect(live.chains!.map((one) => one.path.join('/'))).toEqual(['101/501/9100'])
    openSubmit.mockReset()
  })
})
