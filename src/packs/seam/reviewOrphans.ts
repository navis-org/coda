/**
 * Review Orphans: the card a de-orphaning is judged on, one row per orphan, each showing a chain
 * of merges from Find Parent Neurons (`docs/seam-deorphan-plan.md`, phase 3). The rows, the
 * verdicts and what is published are `orphanReview.ts`; the body is `ui/seam/OrphanBody.tsx`.
 *
 * **Cheap, and every write a gesture.** The cursor and the verdicts are params the body writes;
 * `evaluate` only reshapes the two tables and the params into what is published, so a verdict
 * re-keys this node and nothing upstream — except through `Rejected`, which Find Parent Neurons
 * reads by reference (`asReference`) and re-runs on when a chain is rejected, to offer the next.
 */

import { packNode } from '../../core/registry'
import { T } from '../../core/types'
import type { LayersValue, Value } from '../../core/values'
import { isTableValue, layersFrom } from '../../core/values'
import { CHAIN_FIELDS, LINK_FIELDS } from './parentTables'
import {
  REJECTED_PORT,
  chainVerdictsSchema,
  chainVerdictsTable,
  currentTable,
  decodeChainVerdicts,
  orphanRows,
  rejectedSchema,
  rejectedTable,
  cursorRow,
  shownChain,
} from './orphanReview'
import { controlSchema } from '../../data/neuroglancer/control'
import { chainContactLayer } from './scene'
import { schemaOf } from './suggestionTables'
import { MERGE_RECORD_PARAM, decodeRecord, mergesSchema, mergesTable } from './mergeRecord'
import { agree, formatNumber, plural } from '../../style/format'

/** The contact layer's name where `Layer name` is left empty. */
const LAYER_NAME = 'orphan merges'

export const reviewOrphansNode = packNode({
  type: 'seam:reviewOrphans',
  label: 'Review Orphans',
  category: 'utility',
  cardWidth: 520,
  description:
    'A queue of orphan fragments, each with the chain of merges that would join it to its neuron, to accept or reject.',
  guide:
    'Lists each orphan from Find Parent Neurons with its best chain of merges. Click a row and a ' +
    'Neuroglancer card wired to `Current` shows the orphan, the pieces between and the parent; ' +
    'accept or reject the whole chain. Wire `Rejected` back into Find Parent Neurons’ `Review` ' +
    'so a rejected chain makes way for the next best.',
  cost: 'cheap',

  inputs: [
    // Not required: unwired, the card still publishes `Merges` (a record of real edits).
    { id: 'chains', label: 'Chains', type: T.table(schemaOf(CHAIN_FIELDS)), required: false },
    { id: 'links', label: 'Links', type: T.table(schemaOf(LINK_FIELDS)), required: false },
    // The datastack Submit merges into, and the overlay's viewer: read by the card.
    { id: 'dataset', label: 'Dataset', type: T.dataset(), required: false },
    { id: 'layers', label: 'Layers', type: T.layers(), required: false },
  ],
  outputs: [
    { id: 'verdicts', label: 'Verdicts', type: T.table() },
    /*
     * The chain being looked at, for `out.neuroglancer`'s `Control` port: its ids, which part
     * each is, and where to look. One wire, and the big viewer follows the card.
     */
    { id: 'current', label: 'Current', type: T.neurons() },
    { id: 'layers', label: 'Layers', type: T.layers() },
    /*
     * The rejected chains, for Find Parent Neurons' `Review` port, which reads it by reference —
     * from the params, through `asReference` below.
     */
    { id: REJECTED_PORT, label: 'Rejected', type: T.table() },
    // Every merge Submit has made or tried from this card, one row each (`mergesTable`).
    { id: 'merges', label: 'Merges', type: T.table() },
  ],
  params: [
    /*
     * The cursor — which orphan, which of its chains, which link the camera is on — and the
     * verdicts: written by the body, so `advanced` (off the card) and `internal` (out of the
     * "n changed" count and the overlay's rail). **Data, not presentational**: all four shape
     * `Current` or `Verdicts`.
     */
    {
      id: 'orphan',
      kind: 'string',
      label: 'Orphan',
      default: '',
      advanced: true,
      internal: true,
      help: 'The orphan the card is on. Set by clicking a row.',
    },
    {
      id: 'chain',
      kind: 'string',
      label: 'Chain',
      default: '',
      advanced: true,
      internal: true,
      help: 'Which of the orphan’s chains is shown, by its path. Set by the arrows on a row.',
    },
    {
      id: 'step',
      kind: 'int',
      label: 'Link',
      default: 1,
      min: 1,
      advanced: true,
      internal: true,
      help: 'Which merge of the chain the camera is on, 1 the orphan’s own. Set by the link buttons on a row.',
    },
    {
      id: 'verdicts',
      kind: 'string',
      label: 'Verdicts',
      default: '',
      advanced: true,
      internal: true,
      help: 'Every verdict, as `path=a` (accept), `r` (reject) or `u` (unsure). Set by the buttons and the keys.',
    },
    /*
     * The rejects handed to Find Parent Neurons (`rejectedText`), which `Rejected` publishes and its
     * `Review` reads. **Apart from `verdicts`**, and written by the card only while the search is
     * not running: a reject moves the search's key, and mid-run that would stop it and start the
     * whole walk again. Unrecorded, so an undo of a reject brings `verdicts` back and the card
     * hands the change on, rather than Ctrl+Z rewinding what was sent.
     */
    {
      id: 'sent',
      kind: 'string',
      label: 'Rejects sent',
      default: '',
      advanced: true,
      internal: true,
      unrecorded: true,
      help: 'The rejected chains handed to Find Parent Neurons. The card keeps this in step with your rejects, once the search is not running.',
    },
    /*
     * What Submit did (`mergeRecord.ts`), as on Proofread Merges, whose Submit this is: written
     * only by the batch, never by `evaluate` or a gesture, and unrecorded so undo cannot erase a
     * merge the server still holds. One record for every parent: each entry names its own.
     */
    MERGE_RECORD_PARAM,
    {
      id: 'layerName',
      kind: 'string',
      label: 'Layer name',
      default: LAYER_NAME,
      advanced: true,
      help: 'The name of the annotation layer of contacts on `Layers`.',
    },
  ],

  inferOutputs: () => ({
    verdicts: T.table(chainVerdictsSchema()),
    current: T.neurons(controlSchema()),
    layers: T.layers(),
    [REJECTED_PORT]: T.table(rejectedSchema()),
    merges: T.table(mergesSchema()),
  }),

  /*
   * What a reference wire from `Rejected` is handed, and keyed on: the rejects, from the params
   * alone — the table `evaluate` publishes on that port, or nothing where there are none.
   */
  asReference: (params, output) => {
    if (output !== REJECTED_PORT) return undefined
    const rejected = rejectedTable(String(params['sent']))
    // Nothing rejected answers as nothing wired: adding the wire alone must not re-run the search.
    return rejected.length > 0 ? rejected : undefined
  },

  evaluate: (ctx) => {
    const chains = ctx.input('chains')
    const links = ctx.input('links')
    const verdicts = decodeChainVerdicts(ctx.params.verdicts)
    const merges = mergesTable(decodeRecord(ctx.params.merges))
    if (!isTableValue(chains) || !isTableValue(links)) {
      // Not an error: `Merges` is a record of real edits, and stays readable (its operation ids
      // are how a merge is undone) whatever happens upstream.
      ctx.warn(
        'Wire both `Chains` and `Links` from a Find Parent Neurons node: the chains are the ' +
          'rows, and the links are where each merge is made.',
      )
      const partial: Record<string, Value> = {
        verdicts: chainVerdictsTable(verdicts),
        [REJECTED_PORT]: rejectedTable(String(ctx.params.sent)),
        merges,
      }
      return partial
    }
    const rows = orphanRows(chains, links)
    const row = rows[cursorRow(rows, String(ctx.params.orphan))]
    const name = String(ctx.params.layerName).trim() || LAYER_NAME
    const map = chainContactLayer(rows, name)
    if (map.dropped > 0) {
      ctx.warn(
        `${plural(map.dropped, 'merge')} past the first ${formatNumber(map.drawn)} ` +
          `${agree(map.dropped, 'is', 'are')} left off ` +
          '`Layers`: a layer that large slows the Neuroglancer card down. Every chain is still listed.',
      )
    }
    return {
      verdicts: chainVerdictsTable(verdicts),
      current: currentTable(shownChain(row, String(ctx.params.chain)), Number(ctx.params.step)),
      layers: {
        kind: 'layers',
        items: [...layersFrom(ctx.input('layers')), map.layer],
      } satisfies LayersValue,
      [REJECTED_PORT]: rejectedTable(String(ctx.params.sent)),
      merges,
    }
  },
})
