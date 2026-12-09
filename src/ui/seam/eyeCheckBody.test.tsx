// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { addNode, emptyGraph } from '../../core/graph'
import type { ParamValues } from '../../core/node'
import { defaultParams, makeInferContext } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import '../../nodes'
import { EYE_CHECK_TEXT } from '../../packs/seam/__fixtures__/eyeCheckItems'
import { decodeEyeVerdicts } from '../../packs/seam/eyeCheck'
import { EYE_CHECK_TYPE } from '../../packs/seam/eyeCheckNode'
import { useGraphStore } from '../../store/graphStore'
import { clearStorage, installJsdomStubs, installStorageStub } from '../../test/jsdomStubs'
import { parseHex, seriesColor } from '../../style/colors'
import { EyeCheckBody } from './EyeCheckBody'

beforeAll(() => {
  installJsdomStubs({ width: 1000, height: 800 })
  installStorageStub()
})
beforeEach(clearStorage)
afterEach(cleanup)

const errors: string[] = []

/** The card, drawn from the store's node so a write shows at once. */
function Live() {
  const node = useGraphStore((s) => s.graph.nodes[0]!)
  const def = requireNodeDef(EYE_CHECK_TYPE)
  return (
    <EyeCheckBody
      node={node}
      ctx={makeInferContext(def, node.params, {})}
      compact
      setParam={(id, value) => useGraphStore.getState().setParam(node.id, id, value)}
      onError={(message) => errors.push(message)}
    />
  )
}

function draw(params: ParamValues = { items: EYE_CHECK_TEXT }) {
  const def = requireNodeDef(EYE_CHECK_TYPE)
  const graph = addNode(emptyGraph(), {
    id: 'eye',
    type: EYE_CHECK_TYPE,
    position: { x: 0, y: 0 },
    params: { ...defaultParams(def), ...params },
  })
  useGraphStore.setState({ graph, past: [], notice: undefined } as never)
  errors.length = 0
  render(<Live />)
}

const params = () => useGraphStore.getState().graph.nodes[0]!.params
const verdicts = () => decodeEyeVerdicts(params()['verdicts'])
const key = (code: string) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, cancelable: true }))
  })
const current = () => document.querySelector('[data-current="yes"] .eye-check__id')?.textContent

describe('the Eye Check card', () => {
  it('shows the question, the answers with their keys, and the progress', () => {
    draw()
    expect(screen.getByText('Does the orange piece belong to the blue neuron?')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Belongs to blue (Q)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: "Can't tell (Y)" })).toBeTruthy()
    expect(screen.getByText('0 / 3')).toBeTruthy()
    expect(current()).toBe('e01')
  })

  it('gives a verdict by key and moves on to the next item without one', () => {
    draw()
    key('KeyW')
    expect(verdicts().get('e01')).toMatchObject({ verdict: 'no' })
    expect(verdicts().get('e01')?.at).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(params()['item']).toBe('e02')
    expect(screen.getByText('1 / 3')).toBeTruthy()
  })

  it('gives a verdict by click and stays on the item', () => {
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Not a neuron piece (T)' }))
    expect(verdicts().get('e01')).toMatchObject({ verdict: 'notn' })
    expect(current()).toBe('e01')
    expect(
      screen
        .getByRole('button', { name: 'Not a neuron piece (T)' })
        .getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('moves with J and K, round the ends, and skips nothing — and no move is an undo step', () => {
    draw()
    const before = useGraphStore.getState().past.length
    key('KeyJ')
    expect(current()).toBe('e02')
    key('KeyK')
    key('KeyK')
    expect(current()).toBe('e03')
    expect(useGraphStore.getState().past.length).toBe(before)
  })

  it('lets the last verdict stand, and U take it back to the one before', () => {
    draw()
    key('KeyQ')
    key('KeyK') // back to e01
    key('KeyW')
    expect(verdicts().get('e01')?.verdict).toBe('no')
    key('KeyU')
    expect(verdicts().get('e01')?.verdict).toBe('yes')
    expect(current()).toBe('e01')
    key('KeyU')
    expect(verdicts().get('e01')?.verdict).toBeUndefined()
  })

  it('writes a note with Enter, and takes no answer key while one is typed', () => {
    draw()
    key('Enter')
    const field = screen.getByRole('textbox', { name: 'Note' })
    fireEvent.change(field, { target: { value: 'thin branch, maybe' } })
    // Typed in the field, Q is a letter, not a verdict.
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true }))
    })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(verdicts().get('e01')).toEqual({ note: 'thin branch, maybe' })
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull()
    expect(document.querySelector('.eye-check__noted')).toBeTruthy()
  })

  it('leaves a note unwritten when the item changes under it', () => {
    draw()
    key('Enter')
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), {
      target: { value: 'about e01' },
    })
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    key('KeyJ')
    expect(current()).toBe('e02')
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull()
    key('Enter')
    expect((screen.getByRole('textbox', { name: 'Note' }) as HTMLInputElement).value).toBe('')
  })

  it('leaves Enter to a focused button', () => {
    draw()
    const button = screen.getByRole('button', { name: 'First open' })
    button.focus()
    act(() => {
      button.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull()
  })

  it('takes back a verdict given by key from any surface of the card', () => {
    draw()
    render(<Live />) // a second surface: the newest, so the keys go to it
    key('KeyQ')
    expect(verdicts().get('e01')?.verdict).toBe('yes')
    fireEvent.click(screen.getAllByRole('button', { name: /^Undo/ })[0]!)
    expect(verdicts().get('e01')?.verdict).toBeUndefined()
  })

  it('sends the camera back to the start, and shows the hidden layers, on a press', () => {
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Back to start' }))
    expect(params()['recentre']).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Hidden layers' }))
    expect(params()['showHidden']).toBe(true)
  })

  it('draws a cell per item, grey until answered, then in its answer’s colour', () => {
    draw()
    const cells = () => screen.getAllByRole('button', { name: /^e0\d: / })
    expect(cells().map((cell) => cell.getAttribute('aria-label'))).toEqual([
      'e01: no verdict',
      'e02: no verdict',
      'e03: no verdict',
    ])
    expect(cells()[0]!.style.background).toBe('')
    key('KeyW')
    expect(cells()[0]!.getAttribute('aria-label')).toBe('e01: Belongs elsewhere')
    // The cell and the answer's swatch are one colour.
    const swatch = screen
      .getByRole('button', { name: 'Belongs elsewhere (W)' })
      .querySelector<HTMLElement>('.eye-check__swatch')!
    expect(cells()[0]!.style.background).not.toBe('')
    expect(cells()[0]!.style.background).toBe(swatch.style.background)
    expect(cells()[1]!.getAttribute('data-current')).toBe('yes')
    fireEvent.click(cells()[2]!)
    expect(current()).toBe('e03')
  })

  it('colours an answer naming a colour in that colour', () => {
    const file = JSON.parse(EYE_CHECK_TEXT) as Record<string, unknown>
    file['choices'] = ['Blue', 'Green', 'Purple', 'None of these'].map((value) => ({ value }))
    draw({ items: JSON.stringify(file) })
    const swatch = (name: string) =>
      screen
        .getByRole('button', { name: new RegExp(`^${name} \\(`) })
        .querySelector<HTMLElement>('.eye-check__swatch')!.style.background
    // jsdom writes a colour back as rgb(); either mode's slot, whichever this run draws in.
    const rgb = (slot: number) =>
      (['light', 'dark'] as const).map(
        (mode) => `rgb(${parseHex(seriesColor(slot, mode)).join(', ')})`,
      )
    expect(rgb(5)).toContain(swatch('Green'))
    expect(rgb(6)).toContain(swatch('Purple'))
  })

  it('marks an answer this file does not offer as answered, not as grey', () => {
    // Given under an earlier version of the file, whose answers differed.
    draw({
      items: EYE_CHECK_TEXT,
      verdicts: '{"version":1,"items":{"e02":{"verdict":"merge","at":"t"}}}',
    })
    const cell = screen.getByRole('button', { name: /^e02: / })
    expect(cell.getAttribute('data-judged')).toBe('other')
    expect(cell.tabIndex).toBe(-1)
  })

  it('jumps to the first item without a verdict', () => {
    draw()
    key('KeyQ')
    key('KeyQ')
    key('KeyJ') // round to e01, which has one
    fireEvent.click(screen.getByRole('button', { name: 'First open' }))
    expect(current()).toBe('e03')
  })

  it('takes an item file pasted into an empty card, and refuses one it cannot read', () => {
    draw({ items: '' })
    const box = screen.getByRole('textbox', { name: 'Item file text' })
    fireEvent.change(box, { target: { value: '{"version":2}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use pasted text' }))
    expect(errors.at(-1)).toMatch(/version 1; this one says 2/)
    expect(params()['items']).toBe('')
    fireEvent.change(box, { target: { value: EYE_CHECK_TEXT } })
    fireEvent.click(screen.getByRole('button', { name: 'Use pasted text' }))
    expect(params()['items']).toBe(EYE_CHECK_TEXT)
    expect(screen.getByText('0 / 3')).toBeTruthy()
  })

  it('names the host a link would be read from, and reads nothing until pressed', () => {
    draw({ items: '' })
    const url = screen.getByRole('textbox', { name: 'Item file link' })
    fireEvent.change(url, { target: { value: 'gs://bucket/check.json' } })
    expect(
      screen.getByRole('button', { name: 'Load from the storage bucket "bucket"' }),
    ).toBeTruthy()
    fireEvent.change(url, { target: { value: 'ftp://example.org/x' } })
    expect(screen.getByRole('button', { name: 'Load' }).hasAttribute('disabled')).toBe(true)
  })
})
