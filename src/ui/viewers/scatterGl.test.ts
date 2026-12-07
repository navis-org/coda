/**
 * The GPU pass's one pure decision: whether float32 positions, less the data's centre, can still
 * land within a quarter pixel at a view's scale. jsdom has no WebGL, so the drawing itself is the
 * browser's to check.
 */

import { describe, expect, it } from 'vitest'

import { placesExactly } from './scatterGl'

const YEAR = 365 * 86_400_000

describe('the GPU pass declines where float32 cannot place a mark', () => {
  // Three years of epoch ms, centred: float32 holds the farthest mark to ~4 s.
  const start = Date.UTC(2022, 0, 1)
  const marks = { extent: { x: { min: start, max: start + 3 * YEAR }, y: { min: 0, max: 10 } } }
  const centre = { cx: start + 1.5 * YEAR, cy: 5 }

  it('draws the whole span, and a few days of it, on the GPU', () => {
    expect(placesExactly(marks, centre, 1000 / (3 * YEAR), 100)).toBe(true)
    expect(placesExactly(marks, centre, 1000 / (4 * 86_400_000), 100)).toBe(true)
  })

  it('hands a window of minutes to the CPU raster', () => {
    expect(placesExactly(marks, centre, 1000 / 600_000, 100)).toBe(false)
  })
})
