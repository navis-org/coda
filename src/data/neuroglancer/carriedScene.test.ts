import { describe, expect, it } from 'vitest'

import { NoNeuronListError, getSource } from '../source'
import { CARRIED_SCENE_SOURCE, carriedSceneDataset, carriedSceneSource } from './carriedScene'

describe('the carried-scene source', () => {
  it('is registered by the first dataset made, once', () => {
    const dataset = carriedSceneDataset(
      'eye:abc',
      'dense eye',
      { layers: [] },
      { position: [1, 2, 3] },
      { cameraFor: 'e01#0', zoomFor: 'e01#0', selectionFor: 'e01#0' },
    )
    expect(dataset).toEqual({
      kind: 'dataset',
      sourceId: CARRIED_SCENE_SOURCE,
      datasetId: 'eye:abc',
      label: 'dense eye',
      viewerScene: {
        state: { layers: [] },
        camera: { position: [1, 2, 3] },
        cameraFor: 'e01#0',
        zoomFor: 'e01#0',
        selectionFor: 'e01#0',
      },
    })
    expect(getSource(CARRIED_SCENE_SOURCE)).toBe(carriedSceneSource())
  })

  it('offers a scene and nothing else, and says so', async () => {
    const source = carriedSceneSource()
    const offered = Object.entries(source.capabilities).filter(([, yes]) => yes)
    expect(offered.map(([name]) => name)).toEqual(['viewerScene'])
    await expect(source.findNeurons({ datasetId: 'eye:abc' } as never)).rejects.toBeInstanceOf(
      NoNeuronListError,
    )
    await expect(source.fetchConnectivity({} as never)).rejects.toThrow(/nothing more/)
    // Its Link opens where a CAVE segmentation can be read; the same answer every time.
    expect(source.peekDataset('eye:abc')?.viewerSite).toBe(
      'https://spelunker.cave-explorer.org',
    )
    expect(source.peekDataset('eye:abc')).toBe(source.peekDataset('eye:abc'))
  })
})
