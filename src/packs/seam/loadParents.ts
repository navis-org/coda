/**
 * Load Parent Neurons: read a set of parent chains SEAM computed for a list of orphans, and
 * publish the `Chains` and `Links` tables Find Parent Neurons publishes
 * (`docs/seam-orphan-sets-plan.md`). It is to Find Parent Neurons what Load Merge Candidates is to
 * Find Merge Candidates: the same queue, searched on a cluster rather than in the browser.
 *
 * - **Read-only.** It fetches files over HTTP and nothing else; the merges are Review Orphans'
 *   Submit, with the reader's own token.
 * - **A reject moves to the next listed chain, nothing more** (user, 2026-12-09). The set holds
 *   up to K chains per orphan and no search runs here, so Review Orphans' `Rejected` socket has
 *   nothing to feed.
 * - **Roots edited since the set** are marked by the card and refused by Submit, as for Load Merge
 *   Candidates.
 */

import { packNode } from '../../core/registry'
import { T } from '../../core/types'
import { CHAIN_FIELDS, LINK_FIELDS } from './parentTables'
import { orphanNeuronsSchema, parseParentSet, readParentSet } from './parentSet'
import { fileUrl } from './suggestionSet'
import { chosenManifest, setAddressIssues, setOptions } from './setAddress'
import { rowsIssues, rowsOf, rowsParam } from './setRows'
import { openOverHttp } from './suggestionRead'
import { schemaOf } from './suggestionTables'

/** The address a reader pastes when they have nothing else — the hosted Aedes directory. */
const PLACEHOLDER =
  'https://flyemdev.mrc-lmb.cam.ac.uk/flyconnectome/coda/orphans/aedes/index.json'

export const loadParentsNode = packNode({
  type: 'seam:loadParents',
  label: 'Load Parent Neurons',
  category: 'query',
  description:
    'Reads a set of parent chains SEAM computed for a list of orphans — for each orphan, the pieces of segmentation that lead from it to the neuron it belongs to — as the tables Review Orphans takes.',
  guide:
    'Reads chains from orphan fragments to their parent neurons, computed ahead of time by ' +
    'SEAM, from a published set. Each chain is an orphan, the pieces that join it to a large ' +
    'neuron, and a score. Nothing is computed here and nothing is written: wire Chains and ' +
    'Links into Review Orphans to accept chains and submit the merges.',
  cost: 'expensive',

  outputs: [
    { id: 'chains', label: 'Chains', type: T.table(schemaOf(CHAIN_FIELDS)) },
    { id: 'links', label: 'Links', type: T.table(schemaOf(LINK_FIELDS)) },
    { id: 'neurons', label: 'Neurons', type: T.neurons(orphanNeuronsSchema()) },
  ],
  params: [
    {
      id: 'url',
      kind: 'string',
      label: 'Suggestions',
      default: '',
      placeholder: PLACEHOLDER,
      help: 'The address of a directory of sets, or of one set’s manifest. A directory is read through its `index.json`, which is filled in for you if you paste the directory itself. Pick which of its sets to read in `Set`.',
    },
    {
      // Never `visibleIf` the address is an index: whether it is one is known only once the peek
      // lands, and a hidden param drops out of the key (see Load Merge Candidates).
      id: 'set',
      kind: 'enum',
      label: 'Set',
      default: '',
      options: (ctx) => setOptions(ctx.params.url, 'parents'),
      help: 'Which of the directory’s sets of parent chains to read. A card holds the set it was pointed at, so a newer one appearing in the directory changes nothing until you pick it. Leave empty when `Suggestions` is one set’s manifest.',
    },

    rowsParam('orphans'),
  ],

  inferOutputs: () => ({
    chains: T.table(schemaOf(CHAIN_FIELDS)),
    links: T.table(schemaOf(LINK_FIELDS)),
    neurons: T.neurons(orphanNeuronsSchema()),
  }),

  validate: (ctx) => [...setAddressIssues(ctx.params, 'parents'), ...rowsIssues(ctx.params)],

  evaluate: async (ctx) => {
    ctx.progress(0, 'reading the set')
    const manifest = await chosenManifest(
      String(ctx.params.url),
      String(ctx.params.set),
      'parents',
      ctx.signal,
    )
    const set = parseParentSet(manifest.json, manifest.url)
    const orphans = rowsOf(ctx.params, set.orphans, 'orphans', ctx.warn)
    const built = await readParentSet(
      set,
      openOverHttp((file) => fileUrl(set, file)),
      {
        signal: ctx.signal,
        onProgress: (fraction, note) => ctx.progress(fraction, note),
        ...(orphans ? { orphans } : {}),
      },
    )
    for (const warning of built.warnings) ctx.warn(warning)
    return { chains: built.chains, links: built.links, neurons: built.neurons }
  },
})
