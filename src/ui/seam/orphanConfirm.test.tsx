// @vitest-environment jsdom

/**
 * Review Orphans' confirm overlay (user, 2026-12-05): a row per accepted chain, ticked whole, the
 * picked chain alone in the viewer. The viewer is stubbed — jsdom has no WebGL — and records the
 * scene and camera it was handed.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { NgScene } from '../../data/neuroglancer/scene'
import { parseSceneUrl } from '../../data/neuroglancer/scene'
import type { PlannedMerge, ReadyPlan } from '../../packs/seam/mergePlan'
import type { MergeProgress } from '../../packs/seam/mergeRecord'
import type { Candidate, QueueTip } from '../../packs/seam/reviewQueue'
import { installJsdomStubs } from '../../test/jsdomStubs'
import { chain } from '../../packs/seam/__fixtures__/orphanChains'
import { OrphanConfirm, rowProgress } from './OrphanConfirm'
import { orphanMergeRows } from '../../packs/seam/orphanSubmit'

interface ViewerProps {
  url: string
  focus?: readonly number[]
}
let viewer: Partial<ViewerProps> = {}
vi.mock('../viewers/NeuroglancerViewer', () => ({
  NeuroglancerViewer: (props: ViewerProps) => {
    viewer = props
    return <div data-testid="viewer" />
  },
}))

beforeAll(() => installJsdomStubs())
afterEach(() => {
  cleanup()
  viewer = {}
})

const PUBLISHED: NgScene = {
  dimensions: { x: [16e-9, 'm'], y: [16e-9, 'm'], z: [45e-9, 'm'] },
  layers: [
    { type: 'segmentation', name: 'seg', source: 'graphene://https://h/segmentation/table/t' },
  ],
}

/** A merge of `id` onto `parent` (none: the neuron), at `x` nm along. */
function merge(id: string, x: number, parent?: string): PlannedMerge {
  const row = {
    neuronId: parent ?? 'n',
    endUid: 1,
    candidate: {} as Candidate,
    tip: {} as QueueTip,
  }
  return {
    candidateRoot: id,
    rows: [row],
    used: row,
    neuron: { supervoxel: `${id}1`, positionNm: [x, 0, 0] },
    candidate: { supervoxel: `${id}2`, positionNm: [x + 10, 0, 0] },
    joinsNeuron: false,
    auto: false,
    ...(parent ? { parent, needs: parent } : {}),
  } as PlannedMerge
}

const plan = (
  reviewedRoot: string,
  merges: PlannedMerge[],
  rejected: ReadyPlan['rejected'] = [],
): ReadyPlan => ({
  ok: true,
  datastack: 'test_stack',
  graphene: { server: 'https://h', table: 't', base: 'https://h/segmentation/table/t' },
  reviewedRoot,
  currentRoot: reviewedRoot,
  merges,
  rejected,
})

// Orphan 1 into 900 through 5; orphan 3 into 901, which the check refuses.
const PLANS = [
  plan('900', [merge('5', 0), merge('1', 50_000, '5')]),
  plan(
    '901',
    [],
    [{ candidateRoot: '3', rows: [], reason: 'outdated', message: 'Edited since.' }],
  ),
]
const CHAINS = [chain(['1', '5', '900']), chain(['3', '901'])]

function open(over: Partial<Parameters<typeof OrphanConfirm>[0]> = {}) {
  const onConfirm = vi.fn()
  render(
    <OrphanConfirm
      plans={PLANS}
      chains={CHAINS}
      plannedAt={0}
      published={PUBLISHED}
      datasetId="test_stack"
      viewerSite={undefined}
      onConfirm={onConfirm}
      onClose={() => {}}
      neuronRoots={new Map(PLANS.map((one) => [one.reviewedRoot, one.currentRoot]))}
      {...over}
    />,
  )
  return { onConfirm }
}

const go = () => screen.getByRole('button', { name: /^Merge \d+ chain/ })
const rows = () => [...document.querySelectorAll<HTMLElement>('.merge-confirm__row')]
/** The segments of the dataset's layer in the scene last handed to the viewer. */
const pieces = () => {
  const scene = parseSceneUrl(viewer.url!)!
  const layer = (scene['layers'] as { name: string; segments?: string[] }[]).find(
    (one) => one.name === 'seg',
  )
  return layer?.segments ?? []
}

describe('the orphan confirm overlay', () => {
  it('lists every chain, ticks the ready ones, and says why one cannot be merged', () => {
    open()
    expect(rows()).toHaveLength(2)
    const [ready, refused] = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(ready!.checked).toBe(true)
    expect(refused!).toMatchObject({ checked: false, disabled: true })
    expect(rows()[1]!.textContent).toContain('outdated: Edited since.')
    expect(go().textContent).toBe('Merge 1 chain (2 pieces) into 1 parent on test_stack')
  })

  it('hands on the whole chain, and nothing once it is unticked', () => {
    const { onConfirm } = open()
    fireEvent.click(go())
    expect(onConfirm).toHaveBeenCalledWith(PLANS[0]!.merges)
    cleanup()
    const again = open()
    fireEvent.click(screen.getAllByRole('checkbox')[0]!)
    expect((go() as HTMLButtonElement).disabled).toBe(true)
    expect(again.onConfirm).not.toHaveBeenCalled()
  })

  it('shows the picked chain alone, framed on it, and moves with the pick', () => {
    open()
    expect(pieces().sort()).toEqual(['1', '5'])
    const first = viewer.focus
    fireEvent.click(rows()[1]!)
    expect(rows()[1]!.dataset['current']).toBe('yes')
    expect(pieces()).toEqual(['3'])
    expect(viewer.focus).not.toEqual(first)
    // The arrow keys walk the list.
    fireEvent.keyDown(screen.getByRole('list', { name: 'Accepted chains' }), { key: 'ArrowUp' })
    expect(rows()[0]!.dataset['current']).toBe('yes')
  })

  it('says where the batch is with each chain', () => {
    const [row] = orphanMergeRows(CHAINS, PLANS)
    const at = (states: Record<string, MergeProgress['state']>, running = true) =>
      rowProgress(
        row!,
        new Map(Object.entries(states).map(([id, state]) => [id, { state }])),
        running,
      )
    expect(at({})).toBeUndefined()
    expect(at({ 5: 'merged', 1: 'sending' })?.label).toBe('merging, 1 of 2 in')
    expect(at({ 5: 'merged', 1: 'merged' })?.label).toBe('✓ merged')
    expect(at({ 5: 'failed', 1: 'not-sent' })?.label).toBe('✗ failed')
    expect(at({ 5: 'merged', 1: 'not-sent' })?.label).toBe('1 of 2 in, the rest not sent')
    // Stopped with the orphan joined short of the parent: it never went in.
    expect(at({ 5: 'not-sent', 1: 'joined' }, true)?.label).toBe('merging, 0 of 2 in')
    expect(at({ 5: 'not-sent', 1: 'joined' }, false)?.label).toBe(
      '0 of 2 in, the rest not sent',
    )
  })
})
