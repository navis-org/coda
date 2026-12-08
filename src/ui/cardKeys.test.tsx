// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { EyeCheckKey, ReviewKey } from '../data/neuroglancer/frameMessage'
import { entersControl } from '../data/neuroglancer/frameMessage'
import { useGraphStore } from '../store/graphStore'
import { clearStorage, installJsdomStubs, installStorageStub } from '../test/jsdomStubs'
import { useEyeCheckKeys } from './seam/eyeCheckKeys'
import { useReviewKeys } from './seam/reviewKeys'
import { setHoveredSegment, useSegmentPick } from './viewers/segmentHover'

beforeAll(() => {
  installJsdomStubs({ width: 800, height: 600 })
  installStorageStub()
})
beforeEach(() => {
  clearStorage()
  useGraphStore.setState({ selection: [], notice: undefined } as never)
})
afterEach(cleanup)

/** The frame a segment is hovered in. */
const FRAME = {}

const press = (code: string) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, cancelable: true }))
  })

/** A review card mounted first, then an Eye Check card: the order that used to decide. */
function bothOpen() {
  const review: ReviewKey[] = []
  const eye: EyeCheckKey[] = []
  renderHook(() => useReviewKeys('merges', (key) => review.push(key)))
  renderHook(() => useEyeCheckKeys('eye', ['KeyQ', 'KeyW'], (key) => eye.push(key)))
  return { review, eye }
}

describe('the cards’ shared keys', () => {
  it('gives a key only one card reads to that card, whichever mounted first', () => {
    const { review, eye } = bothOpen()
    press('Enter')
    expect(eye).toEqual([{ action: 'note' }])
    expect(review).toEqual([])
  })

  it('asks which card, across kinds, where both read the key and neither is chosen', () => {
    const { review, eye } = bothOpen()
    press('KeyU')
    expect(review).toEqual([])
    expect(eye).toEqual([])
    expect(useGraphStore.getState().notice).toMatch(/Several cards that take this key/)
  })

  it('leaves a choice letter this check gives no answer to for the card that reads it', () => {
    const { review, eye } = bothOpen()
    press('KeyT') // the review cards' Ends; this check's answers are Q and W
    expect(review).toEqual(['ends'])
    expect(eye).toEqual([])
  })

  it('shares J between the hand pick, over a segment, and the Eye Check', () => {
    const picked: string[] = []
    const eye: EyeCheckKey[] = []
    renderHook(() => useSegmentPick('merges', (pointed) => picked.push(pointed.segment)))
    renderHook(() => useEyeCheckKeys('eye', ['KeyQ'], (key) => eye.push(key)))
    press('KeyJ') // nothing under the pointer: only the Eye Check reads it
    expect(eye).toEqual([{ action: 'next' }])
    setHoveredSegment(FRAME, '5', [1, 2, 3])
    press('KeyJ') // both read it, and neither is chosen
    expect(picked).toEqual([])
    expect(eye).toHaveLength(1)
    useGraphStore.setState({ selection: ['merges'] } as never)
    press('KeyJ')
    expect(picked).toEqual(['5'])
    setHoveredSegment(FRAME, undefined)
  })

  it('takes a key pressed inside the expanded card’s overlay, but not in another dialog', () => {
    const eye: EyeCheckKey[] = []
    renderHook(() => useEyeCheckKeys('eye', ['KeyQ'], (key) => eye.push(key)))
    const pressIn = (className: string) => {
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.className = className
      const button = document.createElement('button')
      dialog.append(button)
      document.body.append(dialog)
      act(() => {
        button.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true, cancelable: true }),
        )
      })
      dialog.remove()
    }
    pressIn('overlay__panel viewer-surface')
    expect(eye).toEqual([{ choice: 'KeyQ' }])
    pressIn('overlay__panel')
    expect(eye).toHaveLength(1)
  })

  it('reads a pinned viewer as the one card wired into it', () => {
    const { review, eye } = bothOpen()
    const wire = (source: string, target: string) => ({
      id: `${source}-${target}`,
      source,
      sourceHandle: 'dataset',
      target,
      targetHandle: 'dataset',
    })
    const graph = useGraphStore.getState().graph
    useGraphStore.setState({
      graph: { ...graph, edges: [wire('eye', 'view'), wire('merges', 'other')] },
      pinnedNodeId: 'view',
    } as never)
    press('KeyU')
    expect(eye).toEqual([{ action: 'undo' }])
    expect(review).toEqual([])
    useGraphStore.setState({ graph, pinnedNodeId: undefined } as never)
  })

  it('leaves Enter to a focused control, in a frame or not', () => {
    const button = document.createElement('button')
    expect(entersControl({ code: 'Enter', target: button })).toBe(true)
    expect(entersControl({ code: 'Enter', target: document.body })).toBe(false)
    expect(entersControl({ code: 'KeyQ', target: button })).toBe(false)
  })

  it('gives a shared key to the selected card, of either kind', () => {
    const { review, eye } = bothOpen()
    useGraphStore.setState({ selection: ['eye'] } as never)
    press('KeyU')
    expect(eye).toEqual([{ action: 'undo' }])
    useGraphStore.setState({ selection: ['merges'] } as never)
    press('KeyU')
    expect(review).toEqual(['ignore'])
  })
})
