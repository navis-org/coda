/**
 * The Find Parent Neurons card, without a run. `evaluate` needs a GPU, a CAVE token and the live
 * segmentation, so what it does with them is tested where it is pure: the walk (`chains.test.ts`),
 * the tables (`parentTables.test.ts`), and the searches it borrows (Find Open Ends', Find Merge
 * Candidates').
 */

import { describe, expect, it } from 'vitest'
import { defaultParams, makeInferContext } from '../../core/node'
import type { ParamValues } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import { T } from '../../core/types'
import type { TableSchema } from '../../core/types'
import '../../nodes'
import { seam } from './index'
import { CHAIN_LIMITS } from './chains'
import { centreEnd, limitsOf, startOf } from './findParents'
import type { OrphanState } from './parentTables'
import { chain } from './__fixtures__/orphanChains'
import { CHAIN_FIELDS, LINK_FIELDS } from './parentTables'
import { candidateFields } from './searchTips'
import { schemaOf } from './suggestionTables'

const def = requireNodeDef('seam:findParents')
const ctxOf = (params: Partial<ParamValues> = {}) =>
  makeInferContext(def, { ...defaultParams(def), ...params } as ParamValues, {
    neurons: T.neurons(),
  })

describe('the card', () => {
  /** Invariant 6: `cheap` would search segmentation per keystroke, at a shared server. */
  it('is expensive, and listed in the pack', () => {
    expect(def.cost).toBe('expensive')
    expect(seam.nodes.map((node) => node.type)).toContain('seam:findParents')
  })

  it('promises the tables it publishes, before anything runs', () => {
    const out = def.inferOutputs!(ctxOf()) as Record<string, { schema?: TableSchema }>
    expect(out.chains!.schema).toEqual(schemaOf(CHAIN_FIELDS))
    expect(out.links!.schema).toEqual(schemaOf(LINK_FIELDS))
    expect(out.candidates!.schema).toEqual(schemaOf(candidateFields(true)))
  })

  it('defaults the walk’s limits to the plan’s', () => {
    expect(limitsOf(defaultParams(def))).toEqual(CHAIN_LIMITS)
  })

  it('names a model this build does not have', () => {
    expect(def.validate!(ctxOf({ assessor: 'gone' })).join(' ')).toContain('`gone`')
    expect(def.validate!(ctxOf({ model: 'gone' })).join(' ')).toContain('`gone`')
  })
})

describe('the one end of a tiny fragment', () => {
  it('is the vertex nearest its middle, where the box covers it all', () => {
    const positions = Float32Array.from([0, 0, 0, 100, 100, 100, 210, 200, 200])
    expect(centreEnd(positions, 3000)).toEqual([100, 100, 100])
    // Larger than the box on one axis: its ends are the skeleton's.
    expect(centreEnd(positions, 100)).toBeUndefined()
    expect(centreEnd(new Float32Array(0), 3000)).toBeUndefined()
  })
})

/** A reject re-runs the search: every orphan starts from its last answer, never blank. */
describe('where a re-run starts an orphan', () => {
  const result = { orphan: '101', chains: [chain(['101', '900'])], searches: 2 }
  const before = new Map<string, OrphanState>([
    ['101', { orphan: '101', result }],
    ['102', { orphan: '102', never: 'not a root at any moment' }],
  ])

  it('keeps its last chains, as still to be redone', () => {
    expect(startOf('101', before)).toEqual({
      orphan: '101',
      result,
      more: true,
    })
  })

  it('waits where the last run left no chains to keep, or there was no last run', () => {
    expect(startOf('102', before)).toEqual({ orphan: '102', waiting: true })
    expect(startOf('103', before)).toEqual({ orphan: '103', waiting: true })
    expect(startOf('101', undefined)).toEqual({ orphan: '101', waiting: true })
  })
})
