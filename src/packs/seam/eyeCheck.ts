/**
 * Eye Check: a list of neuroglancer scenes and one question, judged by eye (`docs/seam-eye-check-plan.md`).
 *
 * This module is the item file an agent writes and everything that follows from it without a
 * browser: reading and checking the file (`parseEyeCheck`), the scene each item shows
 * (`itemScene`), the verdict record kept in the card's `verdicts` param, and the `Verdicts` table
 * the CSV is written from. The card draws it.
 *
 * ## The file is a contract with somebody else's code
 *
 * SEAM's agents write it from Python and read the verdicts back, so it is versioned and refused
 * whole, in a sentence naming the item and the field, rather than read as far as it goes: a check
 * that silently lost three items is a check that measured something else. `parseEyeCheck` never
 * throws.
 *
 * ## Every item shows the same layer list
 *
 * Moving between items is fast only in place (`inPlaceChanges`): the frame edits the live layers'
 * segments and points and rebuilds nothing. It applies only when the scene differs in nothing but
 * those, so `base` names every layer once and an item says only which segments and points each one
 * holds; a layer an item does not name is shown empty. Two settings make that hold up (phase 0,
 * measured):
 *
 * - `ignoreNullVisibleSet: false` on every segmentation layer an item fills: neuroglancer's
 *   default draws *every* segment in the cross-sections of a layer whose selection is empty.
 * - `prefetch: false`: a camera jump between items reads to neuroglancer as fast motion, and its
 *   velocity-driven prefetch then fetched 700–1,500 EM chunks a move, making in place twice as slow
 *   as a navigation and pushing the meshes out of memory. Off, the two are equal.
 *
 * The camera is lifted out of the scene (`withoutCamera`): a scene is identified by everything
 * outside `layers` (`sceneIdentity`), so a camera inside it would make every move a navigation.
 *
 * ## Ids are text
 *
 * In `segments` and `hidden` an id is an object *key*, which JSON can only write as a string, so
 * the v1 shape cannot lose a digit. A full `scene` (the slow path, for old checks) lists ids in
 * arrays, where a number has already been rounded by the time it is read, so one is refused.
 */

import { LruMap } from '../../core/lruMap'
import { hashString } from '../../core/hash'
import { isSegmentId } from '../../core/ids'
import { column, tableSchema } from '../../core/types'
import type { TableSchema } from '../../core/types'
import type { TableValue } from '../../core/values'
import { tableFromRows } from '../../core/values'
import { EYE_CHECK_CHOICE_CODES } from '../../data/neuroglancer/frameMessage'
import type { NgCamera } from '../../core/values'
import type { NgScene } from '../../data/neuroglancer/scene'
import {
  isLocalSource,
  isNumberList,
  isPositive,
  isSegmentationType,
  sceneCamera,
  segmentEntry,
  withoutCamera,
} from '../../data/neuroglancer/scene'

/** The item file's version this build reads. */
export const EYE_CHECK_VERSION = 1

/** The verdict record's version (the card's `verdicts` param). */
export const VERDICTS_VERSION = 1

/** How many choices a check may offer. */
const MIN_CHOICES = 2
/**
 * The categorical palette's size (user, 2026-12-08): the card colours each answer from it, one
 * colour each (`CHOICE_COLOURS`), and a ninth would be the palette's achromatic residual — grey, as
 * an item with no answer is. A number of the format's own, so a palette change cannot quietly
 * change which files are read: `eyeCheck.test.ts` holds it within `MAX_SERIES`.
 */
export const MAX_CHOICES = 8

/**
 * The chart palette's eight colours by name, in its slot order (`style/colors.ts`, categorical):
 * what a choice's `colour` may say. `eyeCheck.test.ts` holds each name to its slot's hue in both
 * modes, so a palette change that moves one is caught.
 */
export const CHOICE_COLOURS = [
  'blue',
  'orange',
  'teal',
  'yellow',
  'pink',
  'green',
  'purple',
  'red',
] as const

export type ChoiceColour = (typeof CHOICE_COLOURS)[number]

/** Words in a label that name one of them (user, 2026-12-09): "Which coloured object…". */
const COLOUR_WORDS: ReadonlyMap<string, ChoiceColour> = new Map([
  ...CHOICE_COLOURS.map((colour) => [colour, colour] as const),
  ['cyan', 'teal'],
  ['turquoise', 'teal'],
  ['amber', 'yellow'],
  ['gold', 'yellow'],
  ['magenta', 'pink'],
  ['violet', 'purple'],
])

/** The palette colours a text names, by word, in the order named. */
function coloursNamed(text: string): ChoiceColour[] {
  const words = text.toLowerCase().split(/[^a-z]+/)
  return [...new Set(words.flatMap((word) => COLOUR_WORDS.get(word) ?? []))]
}

export interface EyeChoice {
  readonly value: string
  readonly label: string
  /** The key that gives it, by position (`KeyQ`), or undefined where none is free: a button only. */
  readonly code: string | undefined
  /** Its button's and its progress cells' colour (`chooseColours`). */
  readonly colour: ChoiceColour
}

/** A layer's segments: id → colour (`#rrggbb`), or `''` for neuroglancer's own colour. */
type Segments = ReadonlyMap<string, string>

export interface EyeItem {
  readonly id: string
  readonly caption: string | undefined
  /** Where it opens, over the check's own camera. */
  readonly camera: NgCamera
  /** By layer name. */
  readonly segments: ReadonlyMap<string, Segments>
  /** By layer name; drawn only while the reader asks for them. */
  readonly hidden: ReadonlyMap<string, Segments>
  /** By layer name: points in the scene's units. */
  readonly points: ReadonlyMap<string, readonly (readonly number[])[]>
  /** A whole scene of its own, camera lifted out: the slow path. Undefined for the v1 shape. */
  readonly scene: NgScene | undefined
}

export interface EyeCheck {
  readonly name: string
  readonly question: string
  readonly choices: readonly EyeChoice[]
  /** The scene every v1 item is drawn on, camera lifted out (`itemScene`). */
  readonly base: NgScene
  /** `base`'s own camera: where an item opens that gives none of its own. */
  readonly camera: NgCamera
  readonly items: readonly EyeItem[]
  /** Which check this is, whoever opened it: a hash of the file's text. */
  readonly fingerprint: string
}

export type ParsedEyeCheck = { readonly check: EyeCheck } | { readonly refusal: string }

/** Thrown inside the parser only, and turned into `{ refusal }` at its edge. */
class Refusal extends Error {}

/** A declaration rather than an arrow, so that TypeScript narrows after a call. */
function refuse(message: string): never {
  throw new Refusal(message)
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Text that says something. */
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0

/** An optional field: `null` (Python's `None`) is the same as leaving it out. */
const field = (object: Json, key: string): unknown => object[key] ?? undefined

/** How many axes a state's `dimensions` names, where it names any. */
function axesOf(scene: Json): number | undefined {
  const dims = scene['dimensions']
  return isObject(dims) && Object.keys(dims).length > 0 ? Object.keys(dims).length : undefined
}

/**
 * A state's own camera, refused where it is there but cannot be sent: a `position` that is not one
 * number per axis, or a scale that is not a positive number. Left out is fine.
 */
function stateCamera(scene: Json, where: string): NgCamera {
  const axes = axesOf(scene)
  const position = field(scene, 'position')
  if (position !== undefined && !(isNumberList(position, axes) && position.length > 0)) {
    refuse(`${where}'s \`position\` is not ${axes ?? 'a list of'} numbers.`)
  }
  for (const key of ['projectionScale', 'crossSectionScale'] as const) {
    const value = field(scene, key)
    if (value !== undefined && !isPositive(value)) {
      refuse(`${where}'s \`${key}\` is not a positive number.`)
    }
  }
  return sceneCamera(scene)
}

/**
 * Every id a state's layers list, whatever their `type` (older links leave it out and neuroglancer
 * reads it off the source): written as text, and readable as a segment id. A number has been
 * rounded by `JSON.parse` before anything here sees it, and one unreadable id costs the viewer its
 * layer.
 */
function checkIds(layers: readonly unknown[], where: string): void {
  for (const layer of layers) {
    if (!isObject(layer)) continue
    const name = String(layer['name'] ?? '')
    for (const key of ['segments', 'hiddenSegments', 'equivalences'] as const) {
      const ids = layer[key]
      if (!Array.isArray(ids)) continue
      for (const entry of ids.flat()) {
        if (typeof entry === 'number') {
          refuse(
            `${where} lists a segment id as a number in "${name}" (\`${key}\`), which has lost its last digits; write ids as text.`,
          )
        }
        if (typeof entry !== 'string' || !segmentEntry(entry)) {
          refuse(
            `${where}'s ${JSON.stringify(entry)} in "${name}" (\`${key}\`) is not a segment id.`,
          )
        }
      }
    }
  }
}

/** `#rgb` or `#rrggbb`, or empty for neuroglancer's own colour. */
const COLOUR = /^(?:#[0-9a-f]{3}|#[0-9a-f]{6})?$/i

/**
 * A colour as neuroglancer stores it, lowercase `#rrggbb`: the frame compares its own colours with
 * the ones it is told, so a `#f80` would read as a change on every move.
 */
const fullColour = (colour: string): string =>
  (colour.length === 4
    ? `#${[...colour.slice(1)].map((c) => c + c).join('')}`
    : colour
  ).toLowerCase()

/** The first value listed twice, if any. */
function firstRepeat(values: Iterable<string>): string | undefined {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) return value
    seen.add(value)
  }
  return undefined
}

/**
 * Read an item file. Never throws: anything this build cannot show as written is refused in a
 * sentence naming where, since a check read only partly is a different check.
 */
export function parseEyeCheck(text: string): ParsedEyeCheck {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { refusal: 'The item file is not JSON.' }
  }
  try {
    return { check: { ...readCheck(json), fingerprint: `eye:${hashString(text)}` } }
  } catch (error) {
    if (error instanceof Refusal) return { refusal: error.message }
    throw error
  }
}

function readCheck(file: unknown): Omit<EyeCheck, 'fingerprint'> {
  if (!isObject(file)) refuse('The item file is not a JSON object.')
  if (file['version'] !== EYE_CHECK_VERSION) {
    refuse(
      `This build reads item files of version ${EYE_CHECK_VERSION}; this one says ${JSON.stringify(file['version'] ?? null)}.`,
    )
  }
  const question = file['question']
  if (!isText(question) || !question.trim()) refuse('The item file asks no `question`.')
  const named = field(file, 'name')
  const name = isText(named) && named.trim() ? named.trim() : 'Eye check'

  const rawItems = file['items']
  if (!Array.isArray(rawItems) || rawItems.length === 0) refuse('The item file has no `items`.')
  const rawBase = field(file, 'base')
  const base = rawBase === undefined ? undefined : readBase(rawBase)
  const camera = base ? stateCamera(base.scene, '`base`') : {}
  const items = rawItems.map((raw, i) => readItem(raw, i, base))
  const repeated = firstRepeat(items.map((item) => item.id))
  if (repeated !== undefined) refuse(`Two items have the id "${repeated}".`)
  // The card points the camera at a position: a zoom with none to point at would be lost unsaid.
  const unplaced = items.find((item) => {
    const own = item.scene ? item.camera : { ...camera, ...item.camera }
    return own.position === undefined && Object.keys(own).length > 0
  })
  if (unplaced !== undefined) {
    refuse(
      `Item "${unplaced.id}" opens with a zoom (its \`scale\`, its \`scene\`'s or \`base\`'s) but no \`position\`; a zoom needs a place to look at.`,
    )
  }

  return {
    name,
    question: question.trim(),
    choices: readChoices(file['choices'], question),
    base: base ? baseScene(base, items) : {},
    camera,
    items,
  }
}

function readChoices(raw: unknown, question: string): EyeChoice[] {
  if (!Array.isArray(raw) || raw.length < MIN_CHOICES || raw.length > MAX_CHOICES) {
    refuse(`An item file offers ${MIN_CHOICES} to ${MAX_CHOICES} \`choices\`.`)
  }
  const read = raw.map((choice, i) => {
    if (!isObject(choice)) refuse(`Choice ${i + 1} is not an object.`)
    const value = choice['value']
    if (!isText(value)) refuse(`Choice ${i + 1} has no \`value\` (text).`)
    const key = field(choice, 'key')
    let code: string | undefined
    if (key !== undefined) {
      code = typeof key === 'string' ? `Key${key.toUpperCase()}` : ''
      if (!EYE_CHECK_CHOICE_CODES.includes(code)) {
        refuse(
          `Choice "${value}" asks for the key ${JSON.stringify(key)}; a choice key is one of ${EYE_CHECK_CHOICE_CODES.map((c) => c.slice(3)).join(' ')}.`,
        )
      }
    }
    const asked = field(choice, 'colour')
    let colour: ChoiceColour | undefined
    if (asked !== undefined) {
      colour = CHOICE_COLOURS.find((name) => name === String(asked).toLowerCase())
      if (typeof asked !== 'string' || !colour) {
        refuse(
          `Choice "${value}" asks for the colour ${JSON.stringify(asked)}; a choice colour is one of ${CHOICE_COLOURS.join(' ')}.`,
        )
      }
    }
    const label = field(choice, 'label')
    return { value, label: isText(label) ? label : value, code, colour }
  })
  const value = firstRepeat(read.map((choice) => choice.value))
  if (value !== undefined) refuse(`Two choices have the value "${value}".`)
  const taken = read.flatMap((choice) => (choice.code ? [choice.code] : []))
  const key = firstRepeat(taken)
  if (key !== undefined) refuse(`Two choices ask for the key ${key.slice(3)}.`)
  const asked = read.flatMap((choice) => (choice.colour ? [choice.colour] : []))
  const colour = firstRepeat(asked)
  if (colour !== undefined) refuse(`Two choices ask for the colour ${colour}.`)
  // The rest take the free keys in order; past five, a choice is a button only.
  const free = EYE_CHECK_CHOICE_CODES.filter((code) => !taken.includes(code))
  const colours = chooseColours(read, question)
  return read.map((choice, i) => ({
    ...choice,
    code: choice.code ?? free.shift(),
    colour: colours[i]!,
  }))
}

/**
 * Each choice's colour (user, 2026-12-09). One the file names (`colour`) is kept; else one the
 * label names by itself ("Green" is green), unless an earlier choice has it; else the next free
 * colour in palette order — skipping any colour the question or a choice names, so that in "which
 * object does the orange piece belong to?" no "None of these" is orange. Eight choices at most, so
 * the palette always has one left, if only a named one.
 */
function chooseColours(
  choices: readonly { value: string; label: string; colour: ChoiceColour | undefined }[],
  question: string,
): ChoiceColour[] {
  const taken = new Set(choices.flatMap((choice) => (choice.colour ? [choice.colour] : [])))
  const words = (choice: { value: string; label: string }) =>
    coloursNamed(
      choice.label === choice.value ? choice.label : `${choice.label} ${choice.value}`,
    )
  const chosen = choices.map((choice) => {
    if (choice.colour) return choice.colour
    const named = words(choice)
    // "Blue or green" names no one colour.
    const colour = named.length === 1 ? named[0] : undefined
    if (colour === undefined || taken.has(colour)) return undefined
    taken.add(colour)
    return colour
  })
  const mentioned = new Set([...coloursNamed(question), ...choices.flatMap(words)])
  const free = [
    ...CHOICE_COLOURS.filter((c) => !taken.has(c) && !mentioned.has(c)),
    ...CHOICE_COLOURS.filter((c) => !taken.has(c) && mentioned.has(c)),
  ]
  return chosen.map((colour) => colour ?? free.shift()!)
}

interface BaseLayer {
  readonly type: string
  readonly local: boolean
}

type NamedLayer = Json & { readonly name: string }

interface Base {
  readonly scene: Json & { readonly layers: NamedLayer[] }
  readonly layers: ReadonlyMap<string, BaseLayer>
  readonly dimensions: number
}

function readBase(scene: unknown): Base {
  if (!isObject(scene)) refuse('`base` is not a neuroglancer state (an object).')
  const dims = scene['dimensions']
  if (!isObject(dims) || Object.keys(dims).length === 0) {
    refuse('`base` has no `dimensions`, so a position in it has no units.')
  }
  const list = scene['layers']
  if (!Array.isArray(list)) refuse('`base` has no `layers` list.')
  const layers = list.map((layer: unknown, i): NamedLayer => {
    const name = isObject(layer) ? layer['name'] : undefined
    if (!isObject(layer) || !isText(name)) refuse(`Layer ${i + 1} of \`base\` has no name.`)
    return { ...layer, name }
  })
  const repeated = firstRepeat(layers.map((layer) => layer.name))
  if (repeated !== undefined) refuse(`\`base\` has two layers named "${repeated}".`)
  checkIds(layers, '`base`')
  return {
    scene: { ...scene, layers },
    layers: new Map(
      layers.map((layer) => [
        layer.name,
        { type: String(layer['type'] ?? ''), local: isLocalSource(layer['source']) },
      ]),
    ),
    dimensions: Object.keys(dims).length,
  }
}

function readItem(raw: unknown, index: number, base: Base | undefined): EyeItem {
  if (!isObject(raw)) refuse(`Item ${index + 1} is not an object.`)
  const id = raw['id']
  if (!isText(id)) {
    refuse(
      typeof id !== 'number'
        ? `Item ${index + 1} has no \`id\`.`
        : Number.isSafeInteger(id)
          ? `Item ${index + 1}'s id is a number; write it as text ("${id}").`
          : `Item ${index + 1}'s id is a number too long to read exactly, so its last digits are already lost; write it as text where the file is made.`,
    )
  }
  const where = `Item "${id}"`
  const captioned = field(raw, 'caption')
  const caption = isText(captioned) ? captioned : undefined

  const ownScene = field(raw, 'scene')
  if (ownScene !== undefined) {
    for (const key of ['segments', 'hidden', 'points'] as const) {
      if (field(raw, key) !== undefined)
        refuse(`${where} has a \`scene\` and \`${key}\`; give one or the other.`)
    }
    const scene = readScene(ownScene, where)
    return {
      id,
      caption,
      camera: {
        ...stateCamera(scene, `${where}'s \`scene\``),
        ...readCamera(raw, where, axesOf(scene)),
      },
      segments: new Map(),
      hidden: new Map(),
      points: new Map(),
      scene: drawnScene(scene),
    }
  }

  if (!base)
    refuse(`The item file has no \`base\`, and item "${id}" has no \`scene\` of its own.`)
  const segments = readSegments(field(raw, 'segments'), 'segments', where, base)
  const hidden = readSegments(field(raw, 'hidden'), 'hidden', where, base)
  for (const layer of hidden.keys()) {
    if (segments.has(layer))
      refuse(`${where} names the layer "${layer}" in both \`segments\` and \`hidden\`.`)
  }
  return {
    id,
    caption,
    camera: readCamera(raw, where, base.dimensions),
    segments,
    hidden,
    points: readPoints(field(raw, 'points'), where, base),
    scene: undefined,
  }
}

function readCamera(item: Json, where: string, dimensions: number | undefined): NgCamera {
  const position = field(item, 'position')
  const scale = field(item, 'scale')
  if (position !== undefined && !(isNumberList(position, dimensions) && position.length > 0)) {
    refuse(`${where}'s \`position\` is not ${dimensions ?? 'a list of'} numbers.`)
  }
  if (scale !== undefined && !isObject(scale)) refuse(`${where}'s \`scale\` is not an object.`)
  const camera: { -readonly [K in keyof NgCamera]: NgCamera[K] } = position ? { position } : {}
  const scales = isObject(scale) ? scale : {}
  const unknown = Object.keys(scales).find(
    (key) => key !== 'projection' && key !== 'crossSection',
  )
  if (unknown !== undefined) {
    refuse(
      `${where}'s \`scale\` has "${unknown}"; it takes \`projection\` and \`crossSection\`.`,
    )
  }
  for (const [name, key] of [
    ['projection', 'projectionScale'],
    ['crossSection', 'crossSectionScale'],
  ] as const) {
    const value = scales[name]
    if (value === undefined) continue
    if (!isPositive(value)) refuse(`${where}'s \`scale.${name}\` is not a positive number.`)
    camera[key] = value
  }
  return camera
}

function readSegments(
  raw: unknown,
  part: 'segments' | 'hidden',
  where: string,
  base: Base,
): Map<string, Segments> {
  const out = new Map<string, Segments>()
  if (raw === undefined) return out
  if (!isObject(raw)) refuse(`${where}'s \`${part}\` is not an object of layers.`)
  for (const [layer, ids] of Object.entries(raw)) {
    const known = base.layers.get(layer)
    if (!known)
      refuse(
        `${where} names the layer "${layer}" in \`${part}\`, and \`base\` has no layer of that name.`,
      )
    if (!isSegmentationType(known.type))
      refuse(`${where} puts segments in "${layer}", which is not a segmentation layer.`)
    if (!isObject(ids))
      refuse(`${where}'s \`${part}.${layer}\` is not an object of id → colour.`)
    const segments = new Map<string, string>()
    for (const [segment, colour] of Object.entries(ids)) {
      if (!isSegmentId(segment))
        refuse(`${where}'s "${segment}" in "${layer}" is not a segment id.`)
      const text = colour ?? ''
      if (typeof text !== 'string' || !COLOUR.test(text)) {
        refuse(`${where}'s colour for ${segment} in "${layer}" is not #rrggbb.`)
      }
      segments.set(segment, fullColour(text))
    }
    out.set(layer, segments)
  }
  return out
}

function readPoints(raw: unknown, where: string, base: Base): Map<string, number[][]> {
  const out = new Map<string, number[][]>()
  if (raw === undefined) return out
  if (!isObject(raw)) refuse(`${where}'s \`points\` is not an object of layers.`)
  for (const [layer, points] of Object.entries(raw)) {
    if (!layer.trim()) refuse(`${where} puts points in a layer with no name.`)
    const known = base.layers.get(layer)
    if (known && !(known.type === 'annotation' && known.local)) {
      refuse(`${where} puts points in "${layer}", which is not a local annotation layer.`)
    }
    if (
      !Array.isArray(points) ||
      !points.every((p): p is number[] => isNumberList(p, base.dimensions))
    ) {
      refuse(`${where}'s points in "${layer}" are not lists of ${base.dimensions} numbers.`)
    }
    out.set(layer, points)
  }
  return out
}

/** A full scene for one item, checked for ids written as numbers. */
function readScene(raw: unknown, where: string): Json {
  const layers: unknown = isObject(raw) ? raw['layers'] : undefined
  if (!isObject(raw) || !Array.isArray(layers)) {
    refuse(`${where}'s \`scene\` is not a neuroglancer state.`)
  }
  checkIds(layers, `${where}'s \`scene\``)
  return raw
}

/**
 * A scene as the card hands it on: camera out (`withoutCamera`), `title` out (per item in an old
 * check's links, and outside `layers`, so a navigation every move), and prefetch off.
 */
function drawnScene(scene: NgScene): NgScene {
  const { title: _title, ...rest } = withoutCamera(scene)
  return { ...rest, prefetch: false }
}

/**
 * `base` as every v1 item is drawn on: camera lifted out (it is each item's default), prefetch
 * off, and the layers the items fill emptied — with `ignoreNullVisibleSet: false` on the
 * segmentation ones — and a local annotation layer added for points in a layer `base` lacks.
 * A layer no item names keeps whatever `base` gave it.
 */
function baseScene(base: Base, items: readonly EyeItem[]): NgScene {
  const filled = new Set(
    items.flatMap((item) => [
      ...item.segments.keys(),
      ...item.hidden.keys(),
      ...item.points.keys(),
    ]),
  )
  const layers = base.scene.layers.map((layer) => {
    if (!filled.has(layer.name)) return layer
    const { segments: _s, segmentColors: _c, annotations: _a, ...rest } = layer
    return isSegmentationType(rest['type'])
      ? { ...rest, segments: [], ignoreNullVisibleSet: false }
      : { ...rest, annotations: [] }
  })
  // Only a points layer can be missing: `readSegments` refused any other.
  for (const name of filled) {
    if (!base.layers.has(name)) {
      layers.push({
        type: 'annotation',
        name,
        source: { url: 'local://annotations' },
        annotations: [],
      })
    }
  }
  return { ...drawnScene(base.scene), layers }
}

/**
 * What one item shows: the scene, with the same layer list for every v1 item, and its camera —
 * the item's own, over `base`'s (an item with a `scene` of its own: over that scene's).
 *
 * `showHidden` adds the item's `hidden` segments. That is a change of segments only, so it goes
 * in place like a move.
 */
export function itemScene(
  check: EyeCheck,
  item: EyeItem,
  options: { readonly showHidden: boolean },
): { readonly scene: NgScene; readonly camera: NgCamera } {
  if (item.scene) return { scene: item.scene, camera: item.camera }
  const camera = { ...check.camera, ...item.camera }
  const layers = (check.base['layers'] as Json[]).map((layer) => {
    const name = layer['name'] as string
    if (Array.isArray(layer['annotations'])) {
      const points = item.points.get(name)
      return points
        ? {
            ...layer,
            annotations: points.map((point, i) => ({ type: 'point', id: `p${i + 1}`, point })),
          }
        : layer
    }
    if (!Array.isArray(layer['segments'])) return layer
    const shown = new Map([
      ...(item.segments.get(name) ?? []),
      ...((options.showHidden && item.hidden.get(name)) || []),
    ])
    if (shown.size === 0) return layer
    const colours = [...shown].filter(([, colour]) => colour)
    return {
      ...layer,
      segments: [...shown.keys()],
      ...(colours.length > 0 ? { segmentColors: Object.fromEntries(colours) } : {}),
    }
  })
  return { scene: { ...check.base, layers }, camera }
}

/* ── Verdicts ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * One item's record. `seconds` adds up the time the item was on screen, over visits, up to each
 * verdict; `at` is when the last verdict was given (ISO).
 */
export interface ItemVerdict {
  readonly verdict?: string
  readonly note?: string
  readonly at?: string
  readonly seconds?: number
}

/**
 * The `verdicts` param, read leniently: anything unreadable is no verdict rather than an error,
 * since the card must open whatever somebody pasted into the inspector, and so is a record of
 * another version. An item with no verdict, no note and no time on screen is absent.
 */
export function decodeEyeVerdicts(raw: unknown): Map<string, ItemVerdict> {
  const out = new Map<string, ItemVerdict>()
  if (typeof raw !== 'string' || !raw.trim()) return out
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return out
  }
  // A record of another version is another shape: read as none rather than misread.
  if (!isObject(json) || json['version'] !== VERDICTS_VERSION) return out
  const items = json['items']
  if (!isObject(items)) return out
  for (const [id, entry] of Object.entries(items)) {
    if (!isObject(entry)) continue
    const text = (key: string) => {
      const value = entry[key]
      return typeof value === 'string' ? value : undefined
    }
    const seconds = entry['seconds']
    const record = cleanRecord({
      verdict: text('verdict'),
      note: text('note'),
      at: text('at'),
      seconds: isPositive(seconds) ? seconds : undefined,
    })
    if (record) out.set(id, record)
  }
  return out
}

/**
 * The `verdicts` param's text: `{"version":1,"items":{id:{verdict,note,at,seconds}}}`, items in
 * id order (so the same verdicts are the same text however they were given), empty where there
 * are none. **The shape SEAM reads back from a share link** — change it only with a new version.
 */
export function encodeEyeVerdicts(verdicts: ReadonlyMap<string, ItemVerdict>): string {
  const items = [...verdicts]
    .flatMap(([id, record]) => {
      const clean = cleanRecord(record)
      return clean ? [[id, clean] as const] : []
    })
    .sort(([a], [b]) => ID_ORDER.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0))
  if (items.length === 0) return ''
  return JSON.stringify({ version: VERDICTS_VERSION, items: Object.fromEntries(items) })
}

/**
 * Text order that puts `e2` before `e10` (ties, such as `e1` and `e01`, broken by code unit), and orders ids that are numbers as numbers (numeric
 * collation compares digit runs by value, which is exact at any length without leading zeros).
 */
const ID_ORDER = new Intl.Collator('en', { numeric: true })

/**
 * A record with its empty fields dropped, or undefined where nothing is left. Time on screen alone
 * is kept: a verdict taken back keeps the time already spent, so the next one adds to it.
 */
function cleanRecord(record: ItemVerdict): ItemVerdict | undefined {
  const { verdict, note, at } = record
  const seconds = Math.round((record.seconds ?? 0) * 10) / 10
  if (!verdict && !note && !(seconds > 0)) return undefined
  return {
    ...(verdict ? { verdict, ...(at ? { at } : {}) } : {}),
    ...(note ? { note } : {}),
    ...(seconds > 0 ? { seconds } : {}),
  }
}

/**
 * Give `id` a verdict at `at`, adding `seconds` on screen since the last one, and keeping its
 * note. Taking one back is `restoreEyeVerdict`.
 */
export function withEyeVerdict(
  verdicts: ReadonlyMap<string, ItemVerdict>,
  id: string,
  change: {
    readonly verdict: string
    readonly at: string
    readonly seconds: number
  },
): Map<string, ItemVerdict> {
  const was = verdicts.get(id) ?? {}
  const next: ItemVerdict = {
    verdict: change.verdict,
    at: change.at,
    ...(was.note ? { note: was.note } : {}),
    seconds:
      (was.seconds ?? 0) +
      (Number.isFinite(change.seconds) && change.seconds > 0 ? change.seconds : 0),
  }
  return withRecord(verdicts, id, next)
}

/** Set `id`'s note; empty removes it. */
export function withEyeNote(
  verdicts: ReadonlyMap<string, ItemVerdict>,
  id: string,
  note: string,
): Map<string, ItemVerdict> {
  const { note: _old, ...rest } = verdicts.get(id) ?? {}
  return withRecord(verdicts, id, note.trim() ? { ...rest, note: note.trim() } : rest)
}

function withRecord(
  verdicts: ReadonlyMap<string, ItemVerdict>,
  id: string,
  record: ItemVerdict,
): Map<string, ItemVerdict> {
  const out = new Map(verdicts)
  const clean = cleanRecord(record)
  if (clean) out.set(id, clean)
  else out.delete(id)
  return out
}

/** `Verdicts`' columns — the CSV's, in this order. */
export function eyeVerdictsSchema(): TableSchema {
  return tableSchema(
    column('item', 'str'),
    column('verdict', 'str'),
    column('note', 'str'),
    column('at', 'str'),
    column('seconds', 'f64', 's'),
  )
}

/**
 * One row per item, in file order, judged or not — the `Verdicts` output and the CSV. A verdict
 * kept for an id the file no longer has is not listed (it stays in the param).
 */
export function eyeVerdictsTable(
  check: EyeCheck,
  verdicts: ReadonlyMap<string, ItemVerdict>,
): TableValue {
  return tableFromRows(
    eyeVerdictsSchema(),
    check.items.map((item) => {
      const record = verdicts.get(item.id)
      return {
        item: item.id,
        verdict: record?.verdict ?? null,
        note: record?.note ?? null,
        at: record?.at ?? null,
        seconds: record?.seconds ?? null,
      }
    }),
  )
}

/* ── Moving through the items ─────────────────────────────────────────────────────────────────── */

/** How many items have a verdict. */
export function judgedCount(
  check: EyeCheck,
  verdicts: ReadonlyMap<string, ItemVerdict>,
): number {
  return check.items.filter((item) => verdicts.get(item.id)?.verdict).length
}

/**
 * The next item without a verdict after `from`, wrapping round; `from` itself last, so a reader on
 * the only unjudged item stays there. Undefined when every item has one.
 */
export function nextUnjudged(
  check: EyeCheck,
  verdicts: ReadonlyMap<string, ItemVerdict>,
  from: number,
): number | undefined {
  const n = check.items.length
  for (let step = 1; step <= n; step++) {
    const at = (from + step) % n
    if (!verdicts.get(check.items[at]!.id)?.verdict) return at
  }
  return undefined
}

/**
 * Put back the verdict `id` had before one, for undo — the verdict and when it was given, as they
 * were. The time on screen spent since and the note as it is now stay: both happened whatever
 * verdict is taken back, and a note is not undone by `U`.
 */
export function restoreEyeVerdict(
  verdicts: ReadonlyMap<string, ItemVerdict>,
  id: string,
  previous: ItemVerdict | undefined,
): Map<string, ItemVerdict> {
  const { note, seconds } = verdicts.get(id) ?? {}
  return withRecord(verdicts, id, {
    ...(previous?.verdict ? { verdict: previous.verdict, at: previous.at } : {}),
    ...(note ? { note } : {}),
    ...(seconds !== undefined ? { seconds } : {}),
  })
}

/** The files `readEyeCheck` holds parsed: a few, one per Eye Check card a page may have open. */
const reads = new LruMap<string, ParsedEyeCheck>(4)

/**
 * `parseEyeCheck`, kept for the last few texts: every move and every verdict re-runs the node and
 * re-renders the card over the same file, and the same object back lets either memoise on it.
 * A few rather than one, so two cards open do not parse each other's file out of the memo.
 */
export function readEyeCheck(text: string): ParsedEyeCheck {
  let parsed = reads.get(text)
  if (parsed === undefined) reads.set(text, (parsed = parseEyeCheck(text)))
  return parsed
}
