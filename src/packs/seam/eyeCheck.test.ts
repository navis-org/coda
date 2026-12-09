import { describe, expect, it } from 'vitest'

import { inPlaceChanges, sceneIdentity } from '../../data/neuroglancer/scene'
import { tableToCsv } from '../../ui/export'
import { MAX_SERIES, parseHex, seriesColor } from '../../style/colors'
import type { EyeCheck } from './eyeCheck'
import {
  CHOICE_COLOURS,
  MAX_CHOICES,
  decodeEyeVerdicts,
  encodeEyeVerdicts,
  eyeVerdictsSchema,
  eyeVerdictsTable,
  itemScene,
  judgedCount,
  nextUnjudged,
  parseEyeCheck,
  withEyeNote,
  restoreEyeVerdict,
  withEyeVerdict,
} from './eyeCheck'

/** Eighteen digits, past `Number.MAX_SAFE_INTEGER`: a float64 would read a different neuron. */
const ORPHAN = '648518346974762954'
const TARGET = '648518347577392808'
const PIECE = '648518347739258618'
const SECOND = '648518347739258619'

const SEG = 'graphene://middleauth+https://cave.example.org/segmentation/table/stack'

/** The Aedes check's shape (`docs/seam-eye-check-plan.md`, phase 0), cut down to three items. */
function file(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
      projectionScale: 5000,
      title: 'dense eye',
      layout: 'xy-3d',
      layers: [
        { type: 'image', source: 'precomputed://gs://bucket/img', name: 'em' },
        { type: 'segmentation', source: SEG, name: 'orphan', segments: ['1'] },
        { type: 'segmentation', source: SEG, name: 'target' },
        { type: 'segmentation', source: SEG, name: 'piece' },
        { type: 'segmentation', source: SEG, name: 'second' },
        { type: 'annotation', source: { url: 'local://annotations' }, name: 'contact' },
      ],
    },
    items: [
      {
        id: 'e01',
        caption: 'a caption',
        position: [24697, 9908, 4292.5],
        scale: { projection: 10000, crossSection: 2 },
        segments: { orphan: { [ORPHAN]: '#f97316' }, target: { [TARGET]: '#3B82F6' } },
        hidden: { second: { [SECOND]: '#a855f7' } },
        points: { contact: [[24697, 9908, 4292.5]] },
      },
      {
        id: 'e02',
        position: [100, 200, 300],
        segments: { orphan: { [PIECE]: '' }, piece: { [TARGET]: '#00ff00' } },
        points: { contact: [[100, 200, 300]] },
      },
      { id: 'e10', segments: { orphan: { [ORPHAN]: '#f97316' } } },
    ],
    ...overrides,
  }
}

function parse(json: unknown): EyeCheck {
  const parsed = parseEyeCheck(JSON.stringify(json))
  if ('refusal' in parsed) throw new Error(parsed.refusal)
  return parsed.check
}

function refusal(json: unknown): string {
  const parsed = parseEyeCheck(typeof json === 'string' ? json : JSON.stringify(json))
  return 'refusal' in parsed ? parsed.refusal : 'not refused'
}

const layersOf = (scene: Record<string, unknown>) =>
  scene['layers'] as Record<string, unknown>[]
const layer = (scene: Record<string, unknown>, name: string) =>
  layersOf(scene).find((l) => l['name'] === name)!

describe('a camera without a place', () => {
  it('refuses a scale with no position in the item or in base', () => {
    const base = file()['base'] as Record<string, unknown>
    const { position: _position, ...unplaced } = base
    const read = parseEyeCheck(
      JSON.stringify(
        file({ base: unplaced, items: [{ id: 'a', segments: { orphan: { [ORPHAN]: '' } } }] }),
      ),
    )
    // `base`'s own projectionScale, and nowhere to look.
    expect('refusal' in read && read.refusal).toMatch(
      /"a" opens with a zoom .* but no `position`/,
    )
    const placed = parseEyeCheck(
      JSON.stringify(
        file({
          base: unplaced,
          items: [{ id: 'a', position: [1, 2, 3], scale: { projection: 9 } }],
        }),
      ),
    )
    expect('check' in placed).toBe(true)
  })
})

describe('parseEyeCheck', () => {
  it('reads the v1 shape', () => {
    const check = parse(file())
    expect(check.name).toBe('dense eye 1')
    expect(check.items.map((item) => item.id)).toEqual(['e01', 'e02', 'e10'])
    expect(check.items[0]!.caption).toBe('a caption')
    expect(check.fingerprint).toMatch(/^eye:/)
  })

  it('keeps an 18-digit id exactly, as text', () => {
    const check = parse(file())
    expect([...check.items[0]!.segments.get('orphan')!.keys()]).toEqual([ORPHAN])
    const { scene } = itemScene(check, check.items[0]!, { showHidden: false })
    expect(layer(scene, 'orphan')['segments']).toEqual([ORPHAN])
  })

  it('gives the choices the free letters in order, a button only past five', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((value) => ({ value }))
    const check = parse(file({ choices: six }))
    expect(check.choices.map((c) => c.code)).toEqual([
      'KeyQ',
      'KeyW',
      'KeyT',
      'KeyY',
      'KeyG',
      undefined,
    ])
    expect(check.choices[0]!.label).toBe('a')
  })

  it('honours a choice key the file names, and gives the rest what is left', () => {
    const check = parse(file({ choices: [{ value: 'a' }, { value: 'b', key: 'q' }] }))
    expect(check.choices.map((c) => c.code)).toEqual(['KeyW', 'KeyQ'])
  })

  it('refuses a choice key nobody can press in neuroglancer', () => {
    expect(refusal(file({ choices: [{ value: 'a', key: 'h' }, { value: 'b' }] }))).toMatch(
      /asks for the key "h"; a choice key is one of Q W T Y G/,
    )
  })

  it('colours an answer as its label names, and the rest with colours nothing names', () => {
    // The check that asked for it (user, 2026-12-09): by place, Green was orange and Purple teal.
    const check = parse(
      file({
        question: 'Which coloured object does the orange piece belong to?',
        choices: [
          'Blue',
          'Green',
          'Purple',
          'None of these',
          "Can't tell",
          'Not a neuron piece',
        ].map((value) => ({ value })),
      }),
    )
    expect(check.choices.map((c) => c.colour)).toEqual([
      'blue',
      'green',
      'purple',
      'teal',
      'yellow',
      'pink',
    ])
  })

  it('keeps a colour the file names, before any a label names', () => {
    const check = parse(
      file({
        choices: [
          { value: 'a', label: 'Red' },
          { value: 'b', colour: 'Red' },
          { value: 'c', label: 'Blue or green' },
          { value: 'd', label: 'Cyan' },
        ],
      }),
    )
    // `a` loses red to `b`'s asking; `c` names two colours, so neither; then the free ones skip
    // what the question names (orange, blue) and what any choice does (red, blue, green, teal).
    expect(check.choices.map((c) => c.colour)).toEqual(['yellow', 'red', 'pink', 'teal'])
    expect(
      refusal(file({ choices: [{ value: 'a', colour: 'grey' }, { value: 'b' }] })),
    ).toMatch(/colour "grey"; a choice colour is one of blue orange/)
    expect(
      refusal(
        file({
          choices: [
            { value: 'a', colour: 'red' },
            { value: 'b', colour: 'RED' },
          ],
        }),
      ),
    ).toMatch(/Two choices ask for the colour red/)
  })

  it('names each choice colour after its palette slot’s hue, in both modes', () => {
    // Hue in degrees, by the textbook formula: a palette change that moves a slot fails here.
    const hue = (hex: string) => {
      const [r, g, b] = parseHex(hex).map((v) => v / 255) as [number, number, number]
      const max = Math.max(r, g, b)
      const d = max - Math.min(r, g, b)
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
      return (h * 60 + 360) % 360
    }
    const range: Record<string, [number, number]> = {
      blue: [200, 240],
      orange: [10, 35],
      teal: [140, 175],
      yellow: [36, 55],
      pink: [320, 350],
      green: [100, 139],
      purple: [241, 290],
      red: [351, 365],
    }
    for (const mode of ['light', 'dark'] as const) {
      CHOICE_COLOURS.forEach((name, slot) => {
        const h = hue(seriesColor(slot, mode))
        const [lo, hi] = range[name]!
        expect((h >= lo && h <= hi) || h + 360 <= hi, `${name} in ${mode}: ${h}`).toBe(true)
      })
    }
  })

  it('refuses, in a sentence naming where, what it cannot show as written', () => {
    expect(refusal('{')).toBe('The item file is not JSON.')
    expect(refusal(file({ version: 2 }))).toMatch(/version 1; this one says 2/)
    expect(refusal(file({ question: '' }))).toMatch(/asks no `question`/)
    expect(refusal(file({ choices: [{ value: 'a' }] }))).toMatch(/2 to 8 `choices`/)
    const answers = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `a${i}` }))
    expect(refusal(file({ choices: answers(9) }))).toMatch(/2 to 8 `choices`/)
    expect('check' in parseEyeCheck(JSON.stringify(file({ choices: answers(8) })))).toBe(true)
    // Each answer has a colour of its own in the card's strip, which the palette must have.
    expect(MAX_CHOICES).toBeLessThanOrEqual(MAX_SERIES)
    expect(refusal(file({ choices: [{ value: 'a' }, { value: 'a' }] }))).toMatch(
      /Two choices have the value "a"/,
    )
    expect(refusal(file({ items: [] }))).toMatch(/no `items`/)
    expect(refusal(file({ items: [{ id: 7 }] }))).toMatch(
      /id is a number; write it as text \("7"\)/,
    )
    expect(refusal(file({ items: [{ id: 'a' }, { id: 'a' }] }))).toMatch(
      /Two items have the id "a"/,
    )
    expect(
      refusal(file({ items: [{ id: 'a', segments: { nope: { [ORPHAN]: '' } } }] })),
    ).toMatch(
      /Item "a" names the layer "nope" in `segments`, and `base` has no layer of that name/,
    )
    expect(refusal(file({ items: [{ id: 'a', segments: { em: { [ORPHAN]: '' } } }] }))).toMatch(
      /puts segments in "em", which is not a segmentation layer/,
    )
    expect(
      refusal(file({ items: [{ id: 'a', segments: { orphan: { '1e21': '' } } }] })),
    ).toMatch(/"1e21" in "orphan" is not a segment id/)
    expect(
      refusal(file({ items: [{ id: 'a', segments: { orphan: { [ORPHAN]: 'orange' } } }] })),
    ).toMatch(/colour for .* is not #rrggbb/)
    expect(refusal(file({ items: [{ id: 'a', position: [1, 2] }] }))).toMatch(
      /`position` is not 3 numbers/,
    )
    expect(refusal(file({ items: [{ id: 'a', scale: { projection: 0 } }] }))).toMatch(
      /scale.projection/,
    )
    expect(
      refusal(
        file({
          items: [
            {
              id: 'a',
              segments: { orphan: { [ORPHAN]: '' } },
              hidden: { orphan: { [PIECE]: '' } },
            },
          ],
        }),
      ),
    ).toMatch(/both `segments` and `hidden`/)
    expect(refusal(file({ items: [{ id: 'a', points: { em: [[1, 2, 3]] } }] }))).toMatch(
      /not a local annotation layer/,
    )
    expect(refusal(file({ items: [{ id: 'a', points: { contact: [[1, 2]] } }] }))).toMatch(
      /are not lists of 3 numbers/,
    )
    const { dimensions: _d, ...noDimensions } = file()['base'] as Record<string, unknown>
    expect(refusal(file({ base: noDimensions }))).toMatch(/no `dimensions`/)
    expect(refusal(file({ base: undefined }))).toMatch(
      /no `base`, and item "e01" has no `scene` of its own/,
    )
  })

  it('refuses a camera it could not send', () => {
    expect(refusal(file({ items: [{ id: 'a', position: [] }] }))).toMatch(
      /`position` is not 3 numbers/,
    )
    const base = { ...(file()['base'] as Record<string, unknown>), position: [1, 2] }
    expect(refusal(file({ base }))).toMatch(/`base`'s `position` is not 3 numbers/)
    expect(refusal(file({ items: [{ id: 'a', scale: { projectionScale: 10000 } }] }))).toMatch(
      /`scale` has "projectionScale"; it takes `projection` and `crossSection`/,
    )
  })

  it('checks the ids of a layer no item fills, which go to neuroglancer as written', () => {
    const fileWith = (segments: string) =>
      JSON.stringify(file()).replace('"segments":["1"]', `"segments":${segments}`)
    expect(refusal(fileWith(`[${ORPHAN}]`))).toMatch(
      /`base` lists a segment id as a number in "orphan" \(`segments`\)/,
    )
    expect(refusal(fileWith('[null]'))).toMatch(
      /`base`'s null in "orphan" \(`segments`\) is not a segment id/,
    )
  })

  it('reads null as left out, as Python writes None', () => {
    const check = parse(
      file({
        items: [
          {
            id: 'a',
            caption: null,
            scene: null,
            hidden: null,
            points: null,
            position: null,
            scale: null,
            segments: { orphan: { [ORPHAN]: null } },
          },
        ],
        choices: [{ value: 'a', key: null, label: null }, { value: 'b' }],
      }),
    )
    expect(check.items[0]!.caption).toBeUndefined()
    expect(check.choices[0]).toEqual({ value: 'a', label: 'a', code: 'KeyQ', colour: 'teal' })
  })

  it('refuses a points layer with no name, and says when a number id has already lost digits', () => {
    expect(refusal(file({ items: [{ id: 'a', points: { '': [[1, 2, 3]] } }] }))).toMatch(
      /puts points in a layer with no name/,
    )
    expect(
      refusal(
        `{"version":1,"question":"q","choices":[{"value":"a"},{"value":"b"}],"items":[{"id":${ORPHAN}}]}`,
      ),
    ).toMatch(/too long to read exactly, so its last digits are already lost/)
  })

  it('refuses a base or scene camera that is there but cannot be sent', () => {
    const base = file()['base'] as Record<string, unknown>
    expect(refusal(file({ base: { ...base, position: [1, '2', 3] } }))).toMatch(
      /`base`'s `position` is not 3 numbers/,
    )
    expect(refusal(file({ base: { ...base, projectionScale: 0 } }))).toMatch(
      /`base`'s `projectionScale` is not a positive number/,
    )
    const scene = { dimensions: { x: [1e-9, 'm'], y: [1e-9, 'm'], z: [1e-9, 'm'] }, layers: [] }
    expect(
      refusal(file({ base: undefined, items: [{ id: 'x', scene, position: [5] }] })),
    ).toMatch(/Item "x"'s `position` is not 3 numbers/)
  })

  it('takes a segmentation layer in either flavour’s spelling, and a short colour in full', () => {
    const base = file()['base'] as { layers: Record<string, unknown>[] }
    const layers = base.layers.map((l) =>
      l['name'] === 'target' ? { ...l, type: 'segmentation_with_graph' } : l,
    )
    const check = parse(
      file({
        base: { ...base, layers },
        items: [{ id: 'a', segments: { target: { [TARGET]: '#F80' } } }],
      }),
    )
    const { scene } = itemScene(check, check.items[0]!, { showHidden: false })
    expect(layer(scene, 'target')).toMatchObject({
      segments: [TARGET],
      segmentColors: { [TARGET]: '#ff8800' },
      ignoreNullVisibleSet: false,
    })
  })

  it('ignores fields it does not know, which never reach the card', () => {
    const check = parse(
      file({ items: [{ id: 'a', score: 0.93, label: 'yes' }], answers: { a: 'yes' } }),
    )
    expect(JSON.stringify(check.items)).not.toMatch(/0\.93|"yes"/)
  })
})

describe('itemScene', () => {
  it('lists the same layers for every item, so every move goes in place', () => {
    const check = parse(file())
    const scenes = check.items.flatMap((item) =>
      [false, true].map((showHidden) => itemScene(check, item, { showHidden }).scene),
    )
    for (const a of scenes) {
      for (const b of scenes) {
        expect(sceneIdentity(a)).toBe(sceneIdentity(b))
        expect(inPlaceChanges(a, b)?.whole).toBe(true)
      }
    }
  })

  it('lifts the camera out of the scene and lays the item’s over the base’s', () => {
    const check = parse(file())
    const first = itemScene(check, check.items[0]!, { showHidden: false })
    for (const key of ['position', 'projectionScale', 'crossSectionScale', 'title']) {
      expect(first.scene).not.toHaveProperty(key)
    }
    expect(first.camera).toEqual({
      position: [24697, 9908, 4292.5],
      projectionScale: 10000,
      crossSectionScale: 2,
    })
    expect(itemScene(check, check.items[2]!, { showHidden: false }).camera).toEqual({
      position: [1, 2, 3],
      projectionScale: 5000,
    })
  })

  it('turns prefetch off and an empty layer to nothing rather than everything', () => {
    const check = parse(file())
    const { scene } = itemScene(check, check.items[2]!, { showHidden: false })
    expect(scene['prefetch']).toBe(false)
    expect(layer(scene, 'piece')).toMatchObject({ segments: [], ignoreNullVisibleSet: false })
    // A layer the items never fill keeps what `base` gave it.
    expect(layer(scene, 'em')).not.toHaveProperty('ignoreNullVisibleSet')
  })

  it('shows each item’s own segments, colours and points, and the hidden ones on request', () => {
    const check = parse(file())
    const hiddenOff = itemScene(check, check.items[0]!, { showHidden: false }).scene
    expect(layer(hiddenOff, 'target')).toMatchObject({
      segments: [TARGET],
      segmentColors: { [TARGET]: '#3b82f6' },
    })
    expect(layer(hiddenOff, 'second')['segments']).toEqual([])
    expect(layer(hiddenOff, 'contact')['annotations']).toEqual([
      { type: 'point', id: 'p1', point: [24697, 9908, 4292.5] },
    ])
    const hiddenOn = itemScene(check, check.items[0]!, { showHidden: true }).scene
    expect(layer(hiddenOn, 'second')).toMatchObject({
      segments: [SECOND],
      segmentColors: { [SECOND]: '#a855f7' },
    })
    // No colour given: neuroglancer's own, so no colour is sent.
    const second = itemScene(check, check.items[1]!, { showHidden: false }).scene
    expect(layer(second, 'orphan')['segments']).toEqual([PIECE])
    expect(layer(second, 'orphan')).not.toHaveProperty('segmentColors')
  })

  it('adds a local annotation layer for points in a layer the base lacks', () => {
    const check = parse(file({ items: [{ id: 'a', points: { 'new points': [[1, 2, 3]] } }] }))
    const { scene } = itemScene(check, check.items[0]!, { showHidden: false })
    expect(layer(scene, 'new points')).toMatchObject({
      type: 'annotation',
      source: { url: 'local://annotations' },
      annotations: [{ type: 'point', id: 'p1', point: [1, 2, 3] }],
    })
  })

  it('checks every id list of a whole scene, not only `segments`', () => {
    const old = (layer: string) =>
      `{"version":1,"question":"q","choices":[{"value":"a"},{"value":"b"}],"items":[{"id":"x","scene":{"layers":[${layer}]}}]}`
    expect(
      refusal(old(`{"type":"segmentation","name":"s","hiddenSegments":[${ORPHAN}]}`)),
    ).toMatch(/as a number in "s" \(`hiddenSegments`\)/)
    expect(refusal(old(`{"type":"segmentation","name":"s","segments":["abc"]}`))).toMatch(
      /"abc" in "s" \(`segments`\) is not a segment id/,
    )
    expect(refusal(old(`{"type":"segmentation","name":"s","segments":["!${ORPHAN}"]}`))).toBe(
      'not refused',
    )
    // No `type`: older links leave it to the source.
    expect(refusal(old(`{"name":"s","source":"graphene://x","segments":[${ORPHAN}]}`))).toMatch(
      /as a number in "s"/,
    )
  })

  it('takes a whole scene per item, camera lifted out, and refuses an id written as a number', () => {
    const scene = {
      dimensions: { x: [1e-9, 'm'], y: [1e-9, 'm'], z: [1e-9, 'm'] },
      position: [5, 6, 7],
      projectionScale: 900,
      layers: [{ type: 'segmentation', source: SEG, name: 'seg', segments: [ORPHAN] }],
    }
    const check = parse(file({ base: undefined, items: [{ id: 'old', scene }] }))
    const shown = itemScene(check, check.items[0]!, { showHidden: false })
    expect(shown.camera).toEqual({ position: [5, 6, 7], projectionScale: 900 })
    expect(shown.scene).not.toHaveProperty('position')
    expect(shown.scene['prefetch']).toBe(false)
    // As JSON.parse reads it: the digits are gone before anything can check them.
    const rounded = `{"version":1,"question":"q","choices":[{"value":"a"},{"value":"b"}],"items":[{"id":"x","scene":{"layers":[{"type":"segmentation","name":"s","segments":[${ORPHAN}]}]}}]}`
    expect(refusal(rounded)).toMatch(/lists a segment id as a number/)
  })
})

describe('verdicts', () => {
  it('round-trips the record in id order, and is empty when nothing is said', () => {
    expect(encodeEyeVerdicts(new Map())).toBe('')
    let v = withEyeVerdict(new Map(), 'e10', {
      verdict: 'yes',
      at: '2026-12-08T14:02:11Z',
      seconds: 3.04,
    })
    v = withEyeVerdict(v, 'e2', { verdict: 'no', at: '2026-12-08T14:03:00Z', seconds: 1 })
    const text = encodeEyeVerdicts(v)
    expect(JSON.parse(text)).toEqual({
      version: 1,
      items: {
        e2: { verdict: 'no', at: '2026-12-08T14:03:00Z', seconds: 1 },
        e10: { verdict: 'yes', at: '2026-12-08T14:02:11Z', seconds: 3 },
      },
    })
    expect(Object.keys(JSON.parse(text).items)).toEqual(['e2', 'e10'])
    expect(decodeEyeVerdicts(text)).toEqual(v)
  })

  it('adds the time on screen over visits, and the last verdict stands', () => {
    let v = withEyeVerdict(new Map(), 'a', { verdict: 'yes', at: 't1', seconds: 4 })
    v = withEyeVerdict(v, 'a', { verdict: 'no', at: 't2', seconds: 6 })
    expect(v.get('a')).toEqual({ verdict: 'no', at: 't2', seconds: 10 })
  })

  it('keeps a note through a verdict and its taking back', () => {
    let v = withEyeNote(new Map(), 'a', '  thin branch  ')
    v = withEyeVerdict(v, 'a', { verdict: 'yes', at: 't', seconds: 2 })
    expect(v.get('a')).toEqual({ verdict: 'yes', note: 'thin branch', at: 't', seconds: 2 })
    v = restoreEyeVerdict(v, 'a', undefined)
    expect(v.get('a')).toEqual({ note: 'thin branch', seconds: 2 })
    // A note written after the verdict is not taken back with it.
    let w = withEyeVerdict(new Map(), 'b', { verdict: 'no', at: 't', seconds: 1 })
    w = withEyeNote(w, 'b', 'later')
    expect(restoreEyeVerdict(w, 'b', undefined).get('b')).toEqual({ note: 'later', seconds: 1 })
    v = withEyeNote(v, 'a', '')
    // The time stays: only a record with nothing at all in it is dropped.
    expect(v.get('a')).toEqual({ seconds: 2 })
    expect(withEyeNote(new Map(), 'b', '').has('b')).toBe(false)
  })

  it('keeps the time already spent when a verdict is taken back, note or not', () => {
    let v = withEyeVerdict(new Map(), 'e01', { verdict: 'yes', at: 't1', seconds: 12 })
    v = restoreEyeVerdict(v, 'e01', undefined)
    expect(v.get('e01')).toEqual({ seconds: 12 })
    expect(decodeEyeVerdicts(encodeEyeVerdicts(v))).toEqual(v)
    v = withEyeVerdict(v, 'e01', { verdict: 'no', at: 't3', seconds: 5 })
    expect(v.get('e01')).toEqual({ verdict: 'no', at: 't3', seconds: 17 })
  })

  it('writes the same verdicts as the same text, whatever order they were given in', () => {
    const one = { verdict: 'yes', at: 't', seconds: 1 }
    const a = withEyeVerdict(withEyeVerdict(new Map(), 'e1', one), 'e01', one)
    const b = withEyeVerdict(withEyeVerdict(new Map(), 'e01', one), 'e1', one)
    expect(encodeEyeVerdicts(a)).toBe(encodeEyeVerdicts(b))
  })

  it('adds nothing for a time that is not a finite number, and keeps what was there', () => {
    let v = withEyeVerdict(new Map(), 'a', { verdict: 'yes', at: 't', seconds: 12 })
    v = withEyeVerdict(v, 'a', { verdict: 'no', at: 't2', seconds: Number.NaN })
    v = withEyeVerdict(v, 'a', { verdict: 'no', at: 't3', seconds: Number.POSITIVE_INFINITY })
    expect(v.get('a')).toEqual({ verdict: 'no', at: 't3', seconds: 12 })
  })

  it('round-trips a time too short to write', () => {
    const v = withEyeVerdict(new Map(), 'a', { verdict: 'yes', at: 't', seconds: 0.04 })
    expect(v.get('a')).toEqual({ verdict: 'yes', at: 't' })
    expect(decodeEyeVerdicts(encodeEyeVerdicts(v))).toEqual(v)
  })

  it('reads a record of another version as none', () => {
    expect(decodeEyeVerdicts('{"version":2,"items":{"a":{"verdict":"yes"}}}').size).toBe(0)
  })

  it('reads anything unreadable as no verdict', () => {
    expect(decodeEyeVerdicts('not json').size).toBe(0)
    expect(decodeEyeVerdicts(undefined).size).toBe(0)
    expect(
      decodeEyeVerdicts(
        '{"version":1,"items":{"a":{"verdict":3},"b":{"verdict":"yes","seconds":-1}}}',
      ),
    ).toEqual(new Map([['b', { verdict: 'yes' }]]))
  })

  it('publishes the table its schema declares', () => {
    const check = parse(file())
    const v = withEyeVerdict(new Map(), 'e02', { verdict: 'yes', at: 't', seconds: 2 })
    expect(eyeVerdictsTable(check, v).schema).toEqual(eyeVerdictsSchema())
  })

  it('writes the CSV with a row per item in file order, ids as text', () => {
    const check = parse(
      file({
        items: [
          { id: ORPHAN, segments: { orphan: { [ORPHAN]: '' } } },
          { id: 'e02', segments: { orphan: { [PIECE]: '' } } },
        ],
      }),
    )
    const v = withEyeNote(
      withEyeVerdict(new Map(), 'e02', {
        verdict: 'cant',
        at: '2026-12-08T14:02:11Z',
        seconds: 12.44,
      }),
      'e02',
      'faint, "maybe"',
    )
    expect(tableToCsv(eyeVerdictsTable(check, v))).toBe(
      'item,verdict,note,at,seconds\n' +
        `${ORPHAN},,,,\n` +
        'e02,cant,"faint, ""maybe""",2026-12-08T14:02:11Z,12.4\n',
    )
  })

  it('counts progress and finds the next item without a verdict, wrapping round', () => {
    const check = parse(file())
    const v = withEyeVerdict(new Map(), 'e02', { verdict: 'yes', at: 't', seconds: 1 })
    expect(judgedCount(check, v)).toBe(1)
    expect(nextUnjudged(check, v, 0)).toBe(2)
    expect(nextUnjudged(check, v, 2)).toBe(0)
    const all = check.items.reduce(
      (acc, item) => withEyeVerdict(acc, item.id, { verdict: 'no', at: 't', seconds: 1 }),
      new Map(),
    )
    expect(nextUnjudged(check, all, 0)).toBeUndefined()
  })
})
