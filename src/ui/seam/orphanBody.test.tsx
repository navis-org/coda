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
import { chain } from '../../packs/seam/__fixtures__/orphanChains'
import { chainsTable, linksTable } from '../../packs/seam/parentTables'
import { decodeChainVerdicts } from '../../packs/seam/orphanReview'
import { setHoveredSegment } from '../viewers/segmentHover'
import { OrphanBody } from './OrphanBody'
import type { SubmitRequest, SubmitState } from './mergeSession'
import type * as MergeSession from './mergeSession'
import type { Value } from '../../core/values'
import { resetCredentials, setToken } from '../../data/cave/credentials'
import { DEFAULT_CAVE_SERVER } from '../../data/cave/deployments'

// Submit's session is Proofread Merges' own and is tested there; here, what the card asks of it.
const openSubmit = vi.fn()
let submitState: SubmitState = 'none'
// The gate, the label and the hold are pure: the real ones. Only what opens or watches a session is faked.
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
afterEach(cleanup)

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
      expect(rows()[1]!.textContent).toContain('still searching')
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

  it('puts the cursor on a row and its links, in one write', () => {
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Show orphan 102' }))
    expect(params()).toMatchObject({ orphan: '102', chain: '102/902', step: 1 })
    expect(useGraphStore.getState().past).toHaveLength(1)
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
    // Every orphan with a chain is judged: said, and the cursor stays.
    expect(useGraphStore.getState().notice).toMatch(/Every orphan/)
    expect(params()['orphan']).toBe('102')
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

  it('runs Find Parent Neurons when a chain is rejected, so the next best arrives', () => {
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
    expect(ran).toEqual([])
    fireEvent.click(rows()[0]!.querySelector('[data-verdict="reject"]')!)
    expect(ran).toEqual(['f1'])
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
    expect(ran).toEqual(['f1'])
    // Taken back — as an undo would — and handed on again.
    act(() => useGraphStore.getState().setParams('o1', { verdicts: '' }))
    expect(params()['sent']).toBe('')
    expect(ran).toEqual(['f1', 'f1'])
  })

  describe('Submit', () => {
    const button = () => document.querySelector<HTMLButtonElement>('.review-body__submit')!
    afterEach(() => {
      resetCredentials()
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

    it('opens a session for the first parent, reading the chain verdicts live', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      draw({ verdicts: '101/501/900=a;102/902=a' })
      expect(button().textContent).toBe('Submit 2 pieces into 900 (1 parent after)')
      fireEvent.click(button())
      const request = openSubmit.mock.calls[0]![0] as SubmitRequest
      expect(request).toMatchObject({
        reviewedRoot: '900',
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
    })

    it('moves on to the next parent once one has been shown, and comes back to it', () => {
      INPUTS = { ...INPUTS, dataset: CAVE_DATASET }
      setToken(DEFAULT_CAVE_SERVER, 'test-token')
      // A document of its own: the order is kept per card, outside the component.
      useGraphStore.setState({ activeTabId: 'rotation' } as never)
      draw({ verdicts: '101/501/900=a;102/902=a' })
      let step = 1
      const rerender = (state: SubmitState) => {
        submitState = state
        act(() => useGraphStore.getState().setParams('o1', { step: ++step }))
      }
      // A check cancelled before the overlay moves nothing.
      rerender('planning')
      rerender('none')
      expect(button().textContent).toBe('Submit 2 pieces into 900 (1 parent after)')
      // 900's overlay was shown and left a piece in it (unticked, say): 902 is next, 900 after.
      rerender('planning')
      rerender('open')
      rerender('none')
      expect(button().textContent).toBe('Submit 1 piece into 902 (1 parent after)')
      rerender('planning')
      rerender('running')
      rerender('none')
      expect(button().textContent).toBe('Submit 2 pieces into 900 (1 parent after)')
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

    it('holds the verdicts while a Submit is open', () => {
      draw({ orphan: '101', chain: '101/501/900' })
      submitState = 'running'
      fireEvent.click(rows()[0]!.querySelector('[data-verdict="accept"]')!)
      expect(params()['verdicts']).toBe('')
      expect(useGraphStore.getState().notice).toBeTruthy()
    })
  })
})
