// @vitest-environment jsdom

/**
 * Clicking an Explore thumbnail opens the neuron in 3D: a mesh where there is one, else the
 * skeleton.
 *
 * Asked for after a report that the hover preview "disappears when I try to rotate it": the
 * preview only rocks, and a drag takes the pointer off the tile, which closes it. jsdom has no
 * WebGL, so the renderer is stubbed and this holds what reaches it — which body, and why — plus
 * the gesture: a click on a row's tile opens one dialog, Escape closes it.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { MockSource } from '../../data/mock/MockSource'
import { getConnectome } from '../../data/mock/generate'
import { defaultParams, makeInferContext } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import { T } from '../../core/types'
import type { DatasetAnnotations } from '../../core/values'
import type { DataSource, GeometryRequest } from '../../data/source'
import { registerSource } from '../../data/source'
import type { Viewer3DProps } from '../viewers/Viewer3D'
import '../../nodes'
import { clearStorage, installJsdomStubs, pointerEvent } from '../../test/jsdomStubs'
import { Neuron3DDialog, canView3D, loadNeuron3D } from './Neuron3DDialog'
import { ExploreBody } from './ExploreBody'
import { NeuronThumbnail, resetThumbnailCache } from './NeuronThumbnail'

vi.mock('../viewers/LazyViewers', () => ({
  LazyViewer3D: (props: Viewer3DProps) => (
    <div
      data-testid="viewer3d"
      data-meshes={props.meshes?.items.length ?? 0}
      data-skeletons={props.skeletons?.items.length ?? 0}
      data-mesh-mode={props.meshColor.mode}
    />
  ),
}))

const DATASET = 'optic-lobe-mini'
const BODY = String(getConnectome(DATASET)!.neurons[0]!.neuronId)
/** The dataset request, no annotation chain. */
const ON = { datasetId: DATASET }

/** The first element matching `selector`, once there is one. */
function found(selector: string): Promise<Element> {
  return waitFor(() => {
    const el = document.querySelector(selector)
    if (!el) throw new Error(`no ${selector} yet`)
    return el
  })
}

/** The mock under another id, with some methods replaced — `explore.test.tsx`'s delegation. */
function variant(id: string, overrides: Partial<DataSource> & Record<string, unknown>) {
  const base: DataSource = new MockSource({ latencyMs: 0 })
  const source = Object.assign(Object.create(base) as DataSource, { id, ...overrides })
  registerSource(source)
  return source
}

beforeAll(() => {
  installJsdomStubs({ width: 900, height: 700 })
  registerSource(new MockSource({ latencyMs: 0 }))
})
beforeEach(() => {
  clearStorage()
  resetThumbnailCache()
})
afterEach(cleanup)

describe('loadNeuron3D', () => {
  it('draws the mesh where the dataset has one', async () => {
    const got = await loadNeuron3D(new MockSource({ latencyMs: 0 }), ON, BODY)
    expect(got.meshes?.items).toHaveLength(1)
    expect(got.skeletons).toBeUndefined()
    expect(got.note).toBeUndefined()
  })

  it('asks for the mesh reduced automatically, under the dataset annotation chain', async () => {
    const asked: GeometryRequest[] = []
    const base = new MockSource({ latencyMs: 0 })
    const source = variant('mock-asked', {
      fetchMeshes: (req: GeometryRequest) => {
        asked.push(req)
        return base.fetchMeshes(req)
      },
    })
    // A chain stands in by identity: what matters is that it reaches the source untouched.
    const annotations = { chain: 'sentinel' } as unknown as DatasetAnnotations
    await loadNeuron3D(source, { datasetId: DATASET, annotations }, BODY)
    expect(asked[0]).toMatchObject({ neuronIds: [BODY], downsample: 'auto' })
    expect(asked[0]!.annotations).toBe(annotations)
  })

  it('falls back to the skeleton when the mesh fails, and says why', async () => {
    const source = variant('mock-meshfail', {
      fetchMeshes: () => Promise.reject(new Error('503 from the mesh server')),
    })
    const got = await loadNeuron3D(source, ON, BODY)
    expect(got.meshes).toBeUndefined()
    expect(got.skeletons?.items).toHaveLength(1)
    expect(got.note).toContain('503 from the mesh server')
  })

  it('falls back when the mesh comes back empty', async () => {
    const base = new MockSource({ latencyMs: 0 })
    const source = variant('mock-meshempty', {
      fetchMeshes: async (req: GeometryRequest) => ({
        ...(await base.fetchMeshes(req)),
        items: [],
      }),
    })
    const got = await loadNeuron3D(source, ON, BODY)
    expect(got.skeletons?.items).toHaveLength(1)
    expect(got.note).toContain('no mesh')
  })

  it('goes straight to the skeleton, saying nothing, where the dataset has no meshes', async () => {
    const fetchMeshes = vi.fn()
    const source = variant('mock-nomesh', {
      fetchMeshes,
      capabilitiesFor: () => ({ meshes: false }),
    })
    expect(canView3D(source, DATASET)).toBe(true)
    const got = await loadNeuron3D(source, ON, BODY)
    expect(fetchMeshes).not.toHaveBeenCalled()
    expect(got.skeletons?.items).toHaveLength(1)
    expect(got.note).toBeUndefined()
  })

  it('is refused, in a sentence, where the dataset has neither', async () => {
    const source = variant('mock-neither', {
      capabilitiesFor: () => ({ meshes: false, skeletons: false }),
    })
    expect(canView3D(source, DATASET)).toBe(false)
    await expect(loadNeuron3D(source, ON, BODY)).rejects.toThrow(/neither meshes nor skeletons/)
  })

  it('does not start the skeleton when the mesh was cancelled', async () => {
    const controller = new AbortController()
    const fetchSkeletons = vi.fn()
    const source = variant('mock-abort', {
      fetchMeshes: () => {
        controller.abort()
        return Promise.reject(new DOMException('Aborted', 'AbortError'))
      },
      fetchSkeletons,
    })
    await expect(loadNeuron3D(source, ON, BODY, controller.signal)).rejects.toThrow()
    expect(fetchSkeletons).not.toHaveBeenCalled()
  })
})

describe('the dialog', () => {
  it('draws the mesh with the 3D View defaults, and closes on Escape', async () => {
    const onClose = vi.fn()
    render(
      <Neuron3DDialog
        source={new MockSource({ latencyMs: 0 })}
        dataset={ON}
        neuronId={BODY}
        label="Mi1"
        onClose={onClose}
      />,
    )
    const dialog = await screen.findByRole('dialog', { name: `Mi1 ${BODY} in 3D` })
    const viewer = await screen.findByTestId('viewer3d')
    expect(viewer.getAttribute('data-meshes')).toBe('1')
    // A fresh 3D View colours each neuron by neuroglancer's hash; the dialog reads the same.
    expect(viewer.getAttribute('data-mesh-mode')).toBe('hash')
    expect(dialog.textContent).toContain('mesh')

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})

describe('the thumbnail', () => {
  async function drawTile(onOpen3D?: () => void) {
    render(
      <NeuronThumbnail
        sourceId="mock"
        datasetId={DATASET}
        neuronId={BODY}
        size={76}
        hoverPreview
        {...(onOpen3D ? { onOpen3D } : {})}
      />,
    )
    return found('.explore-thumb-slot')
  }

  it('asks to open on a click and on Enter, and is a button while it can', async () => {
    const onOpen3D = vi.fn()
    const slot = await drawTile(onOpen3D)
    expect(slot.getAttribute('role')).toBe('button')
    expect(slot.getAttribute('aria-hidden')).toBeNull()
    fireEvent.keyDown(slot, { key: 'Enter' })
    fireEvent.click(slot, { detail: 1 })
    expect(onOpen3D).toHaveBeenCalledTimes(2)
    // A chord is somebody else's: ⌘Enter runs the graph.
    fireEvent.keyDown(slot, { key: 'Enter', metaKey: true })
    expect(onOpen3D).toHaveBeenCalledTimes(2)
  })

  it('keeps Space from the window, where the editor opens the palette on it', async () => {
    const slot = await drawTile(() => undefined)
    const heard = vi.fn()
    window.addEventListener('keydown', heard)
    fireEvent.keyDown(slot, { key: ' ' })
    window.removeEventListener('keydown', heard)
    expect(heard).not.toHaveBeenCalled()
  })

  it('says so on the preview', async () => {
    const slot = await drawTile(() => undefined)
    fireEvent(slot, pointerEvent('pointerover', 'mouse'))
    const hint = await found('.explore-thumb-preview__hint')
    expect(hint.textContent).toBe('Click for 3D')
  })

  it('is a plain picture where nothing is offered', async () => {
    const slot = await drawTile()
    expect(slot.getAttribute('role')).toBeNull()
    expect(slot.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('Explore', () => {
  function drawExplore(sourceId: string) {
    const def = requireNodeDef('neuron.explore')
    const params = defaultParams(def)
    render(
      <ExploreBody
        node={{ id: 'n1', type: 'neuron.explore', position: { x: 0, y: 0 }, params }}
        ctx={makeInferContext(def, params, { dataset: T.dataset(sourceId, DATASET) })}
        compact={false}
        setParam={() => {}}
        onError={() => {}}
      />,
    )
  }

  it('opens one dialog from a row, named as the row names the neuron', async () => {
    drawExplore('mock')
    const slot = await found('.explore-row .explore-thumb-slot[role="button"]')
    const name = slot
      .closest('.explore-row')!
      .querySelector('.explore-row__name strong')!.textContent
    fireEvent.click(slot, { detail: 1 })
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('.overlay__title strong')!.textContent).toBe(name)
    await screen.findByTestId('viewer3d')
    fireEvent.click(dialog.querySelector('[aria-label="Close"]')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('offers no click where the dataset can draw neither body', async () => {
    variant('mock-flat', { capabilitiesFor: () => ({ meshes: false, skeletons: false }) })
    drawExplore('mock-flat')
    await waitFor(() => expect(document.querySelector('.explore-thumb-slot')).not.toBeNull())
    expect(document.querySelector('[data-opens-3d]')).toBeNull()
  })
})
