/**
 * The SEAM pack's ready-made workflows, opened by a shortcut (`packs/shortcuts.ts`, `workflow:
 * true`): `coda.science/seam-aedes` switches the pack on and opens the Aedes one.
 *
 * **Built from the node definitions, not stored as a file.** Every node starts from
 * `defaultParams`, so a param added later is there with its default, and a type, port or param
 * renamed later fails `shortcutWorkflows.test.ts` instead of a link that quietly opens a broken
 * workflow. Only what differs from a fresh card is written here.
 *
 * **Settings, never a session.** A workflow saved after proofreading carries its verdicts, merges,
 * extended pieces, the moments each neuron was searched at (`Searched at`) and the viewer's camera
 * and picks. None of that is copied in here: it is one reader's record, and on somebody else's
 * screen it would be a queue already half judged.
 */

import { defaultParams } from '../../core/node'
import type { DashboardLayout } from '../../core/dashboard'
import type {
  CodaGraph,
  GraphEdge,
  GraphGroup,
  GraphNode,
  NodeHint,
  Wire,
} from '../../core/graph'
import { GRAPH_FORMAT_VERSION } from '../../core/graph'
import type { ParamValues } from '../../core/node'
import { requireNodeDef } from '../../core/registry'

interface Card {
  id: string
  type: string
  /** Where it sits, in flow units. Placed by hand, so no layout pass runs over it. */
  at: readonly [number, number]
  params?: Partial<ParamValues>
  title?: string
  hints?: NodeHint[]
  size?: { width: number; height: number }
}

interface Layout {
  groups?: GraphGroup[]
  dashboard?: DashboardLayout
}

function graphOf(
  name: string,
  description: string,
  cards: Card[],
  wires: Wire[],
  layout: Layout = {},
): CodaGraph {
  const nodes: GraphNode[] = cards.map((card) => ({
    id: card.id,
    type: card.type,
    position: { x: card.at[0], y: card.at[1] },
    params: { ...defaultParams(requireNodeDef(card.type)), ...card.params } as ParamValues,
    ...(card.title ? { title: card.title } : {}),
    ...(card.hints ? { hints: card.hints } : {}),
    ...(card.size ? { size: card.size } : {}),
  }))
  const edges: GraphEdge[] = wires.map(([source, sourceHandle, target, targetHandle]) => ({
    id: `${source}:${sourceHandle}->${target}:${targetHandle}`,
    source,
    sourceHandle,
    target,
    targetHandle,
  }))
  return {
    version: GRAPH_FORMAT_VERSION,
    nodes,
    edges,
    ...layout,
    meta: { name, description },
  }
}

/*
 * **The review end both workflows share**: a review card `review` driving a Neuroglancer card
 * `viewer` (`Current` → `Control`, `Layers` → `Layers`), the two grouped and on one dashboard tab.
 */

/** The Neuroglancer card the review card drives, at `at`. */
const viewerCard = (at: readonly [number, number]): Card => ({
  id: 'viewer',
  type: 'out.neuroglancer',
  at,
  size: { width: 587, height: 736 },
})

const VIEWER_WIRES: readonly Wire[] = [
  ['dataset', 'dataset', 'viewer', 'dataset'],
  ['review', 'current', 'viewer', 'control'],
  ['review', 'layers', 'viewer', 'layers'],
]

/** A function, not a constant: `graphOf` spreads it shallowly, so a constant's arrays are shared. */
const reviewLayout = (): Layout => ({
  groups: [
    { id: 'reviewing', nodeIds: ['review', 'viewer'], title: 'User-facing review nodes' },
  ],
  dashboard: {
    tabs: [
      {
        id: 'main',
        columns: 4,
        cells: [
          { nodeId: 'review', h: 6 },
          { nodeId: 'viewer', w: 3, h: 6 },
        ],
      },
    ],
  },
})

/** The Aedes brain's datastack, where SEAM's ranker, Model E and the assessor were trained. */
const AEDES_DATASTACK = 'wclee_aedes_brain'
/** Its nucleus table, which Find Open Ends reads to mask the cell body's ends. */
const AEDES_NUCLEI = 'nuclei_v1_aedes'
/** The neuron the workflow opens on, so a first Run shows the whole chain working. */
const EXAMPLE_NEURON = '648518347477838831'

/**
 * Proofreading an Aedes neuron for false splits: its open ends found, ranked, searched and
 * reviewed — the workflow the pack's author proofreads with (2026-11-27).
 *
 * Meshes → a decimating Clean Meshes (so the next is quicker) → one that drops internal membranes,
 * which took SEAM's tips found from 96% to 99% (`docs/seam-suggestions-plan.md`) → Find Open Ends
 * with the nucleus table → a Sort on `e_tip` → Find Merge Candidates → Proofread Merges, with a
 * Neuroglancer card the review card drives and the dotted wire back that lets Extend search an
 * accepted piece's own ends. The two review cards share a dashboard tab, which is where the note
 * sends the reader.
 *
 * **Both models' `Allow model download` are ticked**, so the first Run fetches them without
 * stopping to ask; the Run itself is the reader's, and nothing runs on opening.
 */
export function aedesProofreading(): CodaGraph {
  return graphOf(
    'Proofread Aedes',
    'Open ends of an Aedes neuron, the merge candidates SEAM ranks for each, and the review card. ' +
      'Put a root ID into Input IDs and press Run, then review on the dashboard.',
    [
      {
        id: 'dataset',
        type: 'dataset.cave',
        at: [427, -700],
        params: { datastack: AEDES_DATASTACK },
      },
      {
        id: 'ids',
        type: 'neuron.inputIds',
        at: [375, -267],
        params: { ids: EXAMPLE_NEURON },
        hints: [
          {
            text: 'Define the ID we want to proofread. Can come from other sources. Multiple IDs are also possible.',
            tone: 'tip',
          },
        ],
      },
      {
        id: 'meshes',
        type: 'neuron.meshes',
        at: [771, -287],
        hints: [{ text: 'Fetch neuron mesh.', tone: 'tip' }],
      },
      {
        id: 'decimate',
        type: 'neuron.cleanMeshes',
        at: [1099, -287],
        params: { rays: 8, ratio: 0.2 },
        hints: [{ text: 'Decimate first so the clean-up step is faster.', tone: 'tip' }],
      },
      {
        id: 'clean',
        type: 'neuron.cleanMeshes',
        at: [1427, -287],
        params: { dropInternals: true },
        hints: [
          {
            text: 'Dropping internal membranes helps produce a cleaner skeleton for Aedes.',
            tone: 'tip',
          },
        ],
      },
      {
        id: 'ends',
        type: 'seam:openEnds',
        at: [1755, -287],
        params: { download: true, prune: 2, nucleusTable: AEDES_NUCLEI },
        hints: [
          {
            text: 'Find the open ends (skeleton tips + point affinity transformer) and score their likelihood that they are missing a piece.',
            tone: 'tip',
            side: 'top',
          },
        ],
      },
      {
        id: 'sort',
        type: 'core.sort',
        at: [2083, -287],
        params: { column: 'e_tip', descending: true },
        hints: [
          {
            text: 'Sorting brings promising tips to the front. You could also use a `Filter Table` or a `Sample` node to subset to e.g. the top N tips.',
            tone: 'tip',
          },
          { text: 'Sort tips such that the most promising tips come first.', side: 'top' },
        ],
      },
      {
        id: 'search',
        type: 'seam:findMergeCandidates',
        at: [2411, -287],
        params: { download: true, chunkCacheMb: 1024 },
        hints: [
          {
            text: 'Run the assessor to find and rank potential continuations at each tip.',
            tone: 'tip',
          },
        ],
      },
      {
        id: 'review',
        type: 'seam:proofreadMerges',
        at: [2739, -645],
        params: { autoMinQ: '.3' },
        size: { width: 557, height: 735 },
        hints: [
          {
            text: 'This node lets the user assess candidates and submit accepted merges.',
            tone: 'tip',
          },
        ],
      },
      viewerCard([3392, -665]),
      {
        id: 'note',
        type: 'note.text',
        at: [1283, -859],
        params: {
          text: 'Put your neuron into "Input IDs", then press run. For reviewing merge candidates, open the Dashboard (grid symbol in the top left or `D` keyboard shortcut ).',
        },
        size: { width: 450, height: 123 },
      },
    ],
    [
      ['dataset', 'dataset', 'meshes', 'dataset'],
      ['ids', 'neurons', 'meshes', 'neurons'],
      ['meshes', 'meshes', 'decimate', 'in'],
      ['decimate', 'out', 'clean', 'in'],
      ['clean', 'out', 'ends', 'meshes'],
      ['dataset', 'dataset', 'ends', 'dataset'],
      ['ends', 'tips', 'sort', 'in'],
      ['sort', 'out', 'search', 'tips'],
      ['dataset', 'dataset', 'search', 'dataset'],
      ['search', 'tips', 'review', 'tips'],
      ['search', 'candidates', 'review', 'candidates'],
      ['dataset', 'dataset', 'review', 'dataset'],
      // The dotted wire: which accepted pieces to extend. A reference, so not a cycle.
      ['review', 'extended', 'search', 'review'],
      ...VIEWER_WIRES,
    ],
    reviewLayout(),
  )
}
