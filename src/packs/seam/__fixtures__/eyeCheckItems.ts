/**
 * A small Eye Check item file in the Aedes check's shape (`docs/seam-eye-check-plan.md`): three
 * items, four answers, an EM layer, two segmentation layers, a hidden one and a points layer. Ids
 * are eighteen digits, past `Number.MAX_SAFE_INTEGER`, so a float64 anywhere would show.
 */

export const ORPHAN = '648518346974762954'
export const TARGET = '648518347577392808'
export const SECOND = '648518347739258619'

const SEG = 'graphene://middleauth+https://cave.example.org/segmentation/table/stack'

export const EYE_CHECK_FILE = {
  version: 1,
  name: 'dense eye 1',
  question: 'Does the orange piece belong to the blue neuron?',
  choices: [
    { value: 'yes', label: 'Belongs to blue' },
    { value: 'no', label: 'Belongs elsewhere' },
    { value: 'notn', label: 'Not a neuron piece' },
    { value: 'cant', label: "Can't tell" },
  ],
  base: {
    dimensions: { x: [1.6e-8, 'm'], y: [1.6e-8, 'm'], z: [4.5e-8, 'm'] },
    position: [1, 2, 3],
    layout: 'xy-3d',
    layers: [
      { type: 'image', source: 'precomputed://gs://bucket/img', name: 'em' },
      { type: 'segmentation', source: SEG, name: 'orphan' },
      { type: 'segmentation', source: SEG, name: 'target' },
      { type: 'segmentation', source: SEG, name: 'second' },
      { type: 'annotation', source: { url: 'local://annotations' }, name: 'contact' },
    ],
  },
  items: [
    {
      id: 'e01',
      caption: 'first',
      position: [10, 20, 30],
      scale: { projection: 10000, crossSection: 2 },
      segments: { orphan: { [ORPHAN]: '#f97316' }, target: { [TARGET]: '#3b82f6' } },
      hidden: { second: { [SECOND]: '#a855f7' } },
      points: { contact: [[10, 20, 30]] },
    },
    { id: 'e02', position: [40, 50, 60], segments: { orphan: { [TARGET]: '' } } },
    { id: 'e03', segments: { orphan: { [ORPHAN]: '#f97316' } } },
  ],
}

export const EYE_CHECK_TEXT = JSON.stringify(EYE_CHECK_FILE)
