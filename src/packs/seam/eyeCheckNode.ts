/**
 * Eye Check: a list of neuroglancer scenes and one question, judged by eye, item by item, from the
 * keyboard (`docs/seam-eye-check-plan.md`). The item file and what follows from it are
 * `eyeCheck.ts`; the card is `ui/seam/EyeCheckBody.tsx`; its keys `ui/seam/eyeCheckKeys.ts`.
 *
 * **One wire into the Neuroglancer card's own Dataset socket** (user, 2026-12-08): `Dataset` is a
 * dataset that *is* the current item's scene, carried on the value (`DatasetValue.viewerScene`,
 * `data/neuroglancer/carriedScene.ts`), so the card shows it, moves between items in place and
 * points the camera with the item's own framing. No new input on the Neuroglancer card.
 *
 * **Cheap, and every write a gesture.** The item file, the cursor and the verdicts are params the
 * card writes; `evaluate` only reads the file and shapes the two outputs. Nothing here fetches:
 * an item file at a URL is read by the card on a press (a shared workflow fetches nothing by
 * itself, `docs/persistence.md`), and written into `items`.
 *
 * **The cursor, the hidden layers and the start-camera counter are `unrecorded`**: moving through
 * sixty items is not sixty edits for Ctrl+Z to step back through. They are data all the same — each
 * shapes `Dataset` — so they re-run the node like any param. The verdicts are recorded: a verdict is
 * an edit, and Ctrl+Z takes it back (the card's own `U` takes back the last one too, and moves back
 * to it).
 */

import { packNode } from '../../core/registry'
import { T } from '../../core/types'
import { carriedSceneDataset, carriedSceneSource } from '../../data/neuroglancer/carriedScene'
import type { EyeCheck, EyeItem, ParsedEyeCheck } from './eyeCheck'
import {
  decodeEyeVerdicts,
  eyeVerdictsSchema,
  eyeVerdictsTable,
  itemScene,
  readEyeCheck,
} from './eyeCheck'

/** The node's type, for the card and its keys. */
export const EYE_CHECK_TYPE = 'seam:eyeCheck'

/** What the card says where there is no item file yet. */
export const NO_ITEMS =
  'No items yet: load an item file from a link, drop one on the card, or paste one in.'

/** The check an `items` param holds, or the sentence saying why there is none. */
export function checkOf(items: unknown): ParsedEyeCheck {
  // The param itself goes to the memo, never a trimmed copy: the same string hits on identity.
  return typeof items === 'string' && items.trim() ? readEyeCheck(items) : { refusal: NO_ITEMS }
}

/** The item the cursor names, else the first. */
export function cursorItem(check: EyeCheck, id: unknown): EyeItem {
  return check.items.find((item) => item.id === id) ?? check.items[0]!
}

/**
 * What the camera is for (`CarriedScene.cameraFor`): the check, the item, and how many times
 * "back to the start camera" was pressed, so each press sends the item's camera again — and a
 * check loaded in place of another never passes for it, its item ids being the same or not.
 */
export function cameraFor(check: EyeCheck, item: EyeItem, recentre: unknown): string {
  return `${check.fingerprint}:${item.id}#${Number(recentre)}`
}

/**
 * What the zoom is for (`CarriedScene.zoomFor`): with `Reset zoom` on, each item's camera as
 * `cameraFor`; off, only "back to the start camera" sends the item's zoom again, so a zoom the
 * reader set for the task stays as they move. A fresh frame always gets the first item's.
 */
export function zoomFor(
  check: EyeCheck,
  item: EyeItem,
  recentre: unknown,
  resetZoom: unknown,
): string {
  return resetZoom === true
    ? cameraFor(check, item, recentre)
    : `${check.fingerprint}:start#${Number(recentre)}`
}

/**
 * What the segments are for (`CarriedScene.selectionFor`): with `Keep added segments` off, the
 * item, so a segment the reader double-clicked in goes when they move on; on, the check, so it stays.
 */
export function selectionFor(check: EyeCheck, item: EyeItem, keepAdded: unknown): string {
  return keepAdded === true ? `${check.fingerprint}:all` : `${check.fingerprint}:${item.id}`
}

/** The `Verdicts` output's type, the same every time. */
const VERDICTS_TYPE = T.table(eyeVerdictsSchema())

export const eyeCheckNode = packNode({
  type: EYE_CHECK_TYPE,
  label: 'Eye Check',
  category: 'utility',
  cardWidth: 420,
  description:
    'Judge a list of neuroglancer scenes by eye, one question each, from the keyboard.',
  guide:
    'Takes an item file — scenes and one question with its answers, usually written by an agent ' +
    'and opened from a link — and shows one item at a time in a Neuroglancer card wired to ' +
    '`Dataset`. The answer keys give a verdict and move on; moving between items changes the ' +
    'scene in place, so nothing already loaded is fetched again. The verdicts go back as a CSV ' +
    'or inside a shared link.',
  cost: 'cheap',

  inputs: [],
  outputs: [
    // The current item's scene, for the Neuroglancer card's own Dataset socket.
    { id: 'dataset', label: 'Dataset', type: T.dataset() },
    // One row per item in file order, judged or not: the CSV's rows.
    { id: 'verdicts', label: 'Verdicts', type: T.table() },
  ],
  params: [
    {
      id: 'items',
      kind: 'string',
      label: 'Items',
      default: '',
      advanced: true,
      internal: true,
      bookkeeping: true,
      help: 'Internal: the item file, as JSON text. The card writes it when you load, drop or paste a file.',
    },
    {
      id: 'itemsUrl',
      kind: 'string',
      label: 'Items from',
      default: '',
      advanced: true,
      placeholder: 'https://…, gh://…, gs://…',
      help: 'Where the item file can be read. The card reads it when Load is pressed, never by itself.',
    },
    {
      id: 'item',
      kind: 'string',
      label: 'Item',
      default: '',
      advanced: true,
      internal: true,
      unrecorded: true,
      help: 'Internal: the item on screen. Set by the card and its keys.',
    },
    {
      id: 'showHidden',
      kind: 'boolean',
      label: 'Show hidden layers',
      default: false,
      advanced: true,
      internal: true,
      unrecorded: true,
      help: 'Internal: whether the items’ hidden segments are drawn.',
    },
    {
      id: 'recentre',
      kind: 'int',
      label: 'Back to start',
      default: 0,
      min: 0,
      advanced: true,
      internal: true,
      unrecorded: true,
      bookkeeping: true,
      help: 'Internal: how many times the camera was sent back to the item’s start.',
    },
    {
      id: 'resetZoom',
      kind: 'boolean',
      label: 'Reset zoom',
      default: false,
      help: 'Set the 2D and 3D zoom to each item’s own as you move to it. Off, the zoom you chose stays; Back to start sets the item’s again.',
    },
    {
      id: 'keepAdded',
      kind: 'boolean',
      label: 'Keep added segments',
      default: false,
      help: 'Keep the changes you make to the segments in the viewer, added or taken out, as you move to the next item. Off, each item shows only its own segments.',
    },
    {
      id: 'verdicts',
      kind: 'string',
      label: 'Verdicts',
      default: '',
      advanced: true,
      internal: true,
      bookkeeping: true,
      help: 'Internal: every verdict and note. Set by the card and its keys.',
    },
  ],

  inferOutputs: () => {
    // Registered before anything downstream is validated: an unregistered source is assumed able.
    carriedSceneSource()
    return { dataset: T.dataset(), verdicts: VERDICTS_TYPE }
  },

  validate: (ctx) => {
    const read = checkOf(ctx.params.items)
    return 'refusal' in read ? [read.refusal] : []
  },

  evaluate: (ctx) => {
    const read = checkOf(ctx.params.items)
    if ('refusal' in read) throw new Error(read.refusal)
    const { check } = read
    const item = cursorItem(check, ctx.params.item)
    const { scene, camera } = itemScene(check, item, {
      showHidden: ctx.params.showHidden === true,
    })
    return {
      dataset: carriedSceneDataset(check.fingerprint, check.name, scene, camera, {
        cameraFor: cameraFor(check, item, ctx.params.recentre),
        zoomFor: zoomFor(check, item, ctx.params.recentre, ctx.params.resetZoom),
        selectionFor: selectionFor(check, item, ctx.params.keepAdded),
      }),
      verdicts: eyeVerdictsTable(check, decodeEyeVerdicts(ctx.params.verdicts)),
    }
  },
})
