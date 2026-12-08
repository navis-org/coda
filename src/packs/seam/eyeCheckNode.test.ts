import { beforeAll, describe, expect, it } from 'vitest'

import type { EvalContext, ParamValues } from '../../core/node'
import { defaultParams } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import type { DatasetValue, TableValue } from '../../core/values'
import { CARRIED_SCENE_SOURCE } from '../../data/neuroglancer/carriedScene'
import { getSource } from '../../data/source'
import '../../nodes'
import { EYE_CHECK_TEXT, ORPHAN, SECOND, TARGET } from './__fixtures__/eyeCheckItems'
import { encodeEyeVerdicts, withEyeVerdict } from './eyeCheck'
import { EYE_CHECK_TYPE, NO_ITEMS } from './eyeCheckNode'

const def = () => requireNodeDef(EYE_CHECK_TYPE)

function ctxOf(params: Partial<ParamValues>): EvalContext {
  return {
    params: { ...defaultParams(def()), ...params } as ParamValues,
    refresh: false,
    reportFetched: () => undefined,
    warn: () => undefined,
    publish: () => undefined,
    input: () => undefined,
    inputKey: () => undefined,
    column: () => undefined,
    columns: () => [],
    inputPorts: () => [],
    outputPorts: () => [],
    resolveSource: () => {
      throw new Error('Eye Check reads no source')
    },
    signal: new AbortController().signal,
    progress: () => {},
  }
}

async function run(params: Partial<ParamValues>) {
  const out = await def().evaluate(ctxOf({ items: EYE_CHECK_TEXT, ...params }))
  return { dataset: out['dataset'] as DatasetValue, verdicts: out['verdicts'] as TableValue }
}

const layer = (dataset: DatasetValue, name: string) =>
  (dataset.viewerScene!.state['layers'] as Record<string, unknown>[]).find(
    (l) => l['name'] === name,
  )!

beforeAll(() => expect(def().type).toBe(EYE_CHECK_TYPE))

describe('the Eye Check node', () => {
  it('hands on the item the cursor names, as a carried scene with its own camera', async () => {
    const { dataset } = await run({ item: 'e01' })
    expect(dataset.sourceId).toBe(CARRIED_SCENE_SOURCE)
    expect(dataset.datasetId).toMatch(/^eye:/)
    expect(dataset.label).toBe('dense eye 1')
    expect(layer(dataset, 'orphan')['segments']).toEqual([ORPHAN])
    expect(layer(dataset, 'target')['segments']).toEqual([TARGET])
    expect(dataset.viewerScene!.camera).toEqual({
      position: [10, 20, 30],
      projectionScale: 10000,
      crossSectionScale: 2,
    })
    expect(dataset.viewerScene!.cameraFor).toMatch(/:e01#0$/)
  })

  it('stands on the first item where the cursor names none it has', async () => {
    const { dataset } = await run({ item: 'gone' })
    expect(dataset.viewerScene!.cameraFor).toMatch(/:e01#0$/)
  })

  it('keeps one dataset id from item to item, so the card moves in place', async () => {
    const one = (await run({ item: 'e01' })).dataset
    const two = (await run({ item: 'e02' })).dataset
    expect(two.datasetId).toBe(one.datasetId)
    expect(layer(two, 'orphan')['segments']).toEqual([TARGET])
    // An item with no camera of its own opens at the base's.
    expect((await run({ item: 'e03' })).dataset.viewerScene!.camera).toEqual({
      position: [1, 2, 3],
    })
  })

  it('draws the hidden layers on request, and sends the camera again on Back to start', async () => {
    expect(layer((await run({ item: 'e01' })).dataset, 'second')['segments']).toEqual([])
    const shown = (await run({ item: 'e01', showHidden: true })).dataset
    expect(layer(shown, 'second')['segments']).toEqual([SECOND])
    expect((await run({ item: 'e01', recentre: 2 })).dataset.viewerScene!.cameraFor).toMatch(
      /:e01#2$/,
    )
  })

  it('keeps the reader’s zoom from item to item unless Reset zoom is on', async () => {
    const zoom = async (params: Partial<ParamValues>) =>
      (await run(params)).dataset.viewerScene!.zoomFor
    // Off: the same for every item, new only on Back to start.
    expect(await zoom({ item: 'e01' })).toBe(await zoom({ item: 'e02' }))
    expect(await zoom({ item: 'e02', recentre: 1 })).not.toBe(await zoom({ item: 'e02' }))
    // On: each item's own.
    expect(await zoom({ item: 'e01', resetZoom: true })).toMatch(/:e01#0$/)
    expect(await zoom({ item: 'e02', resetZoom: true })).toMatch(/:e02#0$/)
    // Another check never passes for this one, so its first item opens at its own zoom.
    const other = JSON.stringify({ ...JSON.parse(EYE_CHECK_TEXT), name: 'another' })
    expect(await zoom({ item: 'e01', items: other })).not.toBe(await zoom({ item: 'e01' }))
  })

  it('drops the segments the reader added on a move unless Keep added segments is on', async () => {
    const tag = async (params: Partial<ParamValues>) =>
      (await run(params)).dataset.viewerScene!.selectionFor
    // Off: each item's own, so a move drops them; Back to start does not.
    expect(await tag({ item: 'e01' })).not.toBe(await tag({ item: 'e02' }))
    expect(await tag({ item: 'e02', recentre: 1 })).toBe(await tag({ item: 'e02' }))
    // On: the same for every item.
    expect(await tag({ item: 'e01', keepAdded: true })).toBe(
      await tag({ item: 'e02', keepAdded: true }),
    )
    const other = JSON.stringify({ ...JSON.parse(EYE_CHECK_TEXT), name: 'another' })
    expect(await tag({ item: 'e01', items: other })).not.toBe(await tag({ item: 'e01' }))
  })

  it('publishes a row per item in file order, judged or not', async () => {
    const verdicts = encodeEyeVerdicts(
      withEyeVerdict(new Map(), 'e02', { verdict: 'no', at: 't', seconds: 3 }),
    )
    const { verdicts: table } = await run({ verdicts })
    expect(table.data['item']).toEqual(['e01', 'e02', 'e03'])
    expect(table.data['verdict']).toEqual([null, 'no', null])
  })

  it('says why where there is no readable item file, at edit time and on a run', () => {
    expect(def().validate!({ params: { ...defaultParams(def()) } } as never)).toEqual([
      NO_ITEMS,
    ])
    expect(
      def().validate!({ params: { ...defaultParams(def()), items: '{' } } as never),
    ).toEqual(['The item file is not JSON.'])
    expect(() => def().evaluate(ctxOf({ items: '' }))).toThrow(NO_ITEMS)
  })

  it('registers the carried-scene source when its outputs are inferred', () => {
    def().inferOutputs!({ params: defaultParams(def()), inputs: {} } as never)
    expect(getSource(CARRIED_SCENE_SOURCE)?.capabilities.viewerScene).toBe(true)
  })
})
