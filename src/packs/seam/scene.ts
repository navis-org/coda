/**
 * The predicted clusters as a neuroglancer annotation layer.
 *
 * A **local** annotation layer — `local://annotations`, with the points inline — so nothing has to
 * be published, uploaded or served. That is the whole reason this display route is cheap, and it
 * is why the node emits `Layers` rather than growing a viewer of its own: the layer drops into the
 * Neuroglancer card's `Extra layers` socket beside the segmentation it is about, over the actual
 * EM, where a proofreader can already act on what they see.
 *
 * **The sampled points, not the skeleton nodes.** `labelSkeleton.ts` folds the answer back onto
 * every node, which is what the 3D view and the `cluster` node value draw; here the drawn points
 * are the honest thing to show, because they are what the model actually saw. A cloud of 338,087
 * annotations would also not draw.
 *
 * **Nanometres.** `outputDimensions` states the scale explicitly rather than hoping the viewer
 * infers it; the node refuses a skeleton in anything else (`skipReason`), so there is one unit
 * here and no conversion to get wrong.
 */

import { localAnnotationLayer } from '../../data/neuroglancer/scene'
import { CHART_INK, cycleColor, sequentialColor } from '../../style/colors'
import { clusterColor } from '../../style/encoding'
import { clusterName } from './affinityTables'
import { estimateLabel } from './reviewQueue'
import type { Chain } from './chains'
import type { LinkContact } from './parentTables'
import { pathKey } from './pieces'

/**
 * How many points one layer draws.
 *
 * Neuroglancer keeps local annotations in memory and re-uploads the buffer on each change, so a
 * scene of tens of thousands is a viewer that scrolls at a frame a second. Ten thousand is ten
 * neurons at the default `Points` — which is well past what anybody checks by eye in one frame —
 * and going over drops the tail rather than the layer, with the node saying so.
 */
export const MAX_ANNOTATIONS = 10_000

/** One neuron's drawn points, in the source's own coordinates. */
export interface ClusterPoints {
  readonly neuronId: string
  /** xyz interleaved, in nanometres — the *original* positions, not the scaled cloud. */
  readonly positions: Float32Array
  /** One per point; 0 is background. */
  readonly labels: Int32Array
}

/**
 * Gather one neuron's drawn points at their **original** coordinates.
 *
 * The scaled, centred cloud is what the encoder saw; neuroglancer has to be given where the
 * points actually are. `into` is this neuron's slice of a buffer the caller sized once — every
 * neuron contributes exactly `Points` points, so the total is known before the loop, and the
 * alternative is one array per neuron plus a concatenating copy of the whole cloud. A `subarray`
 * writes through, so taking the slice rather than a buffer and an offset costs nothing and
 * removes the arithmetic this function would otherwise have to get right.
 */
export function writeDrawnPositions(
  positions: Float32Array,
  sourceIndex: Int32Array,
  into: Float32Array,
): void {
  for (let i = 0; i < sourceIndex.length; i++) {
    const from = sourceIndex[i]! * 3
    into[i * 3] = positions[from]!
    into[i * 3 + 1] = positions[from + 1]!
    into[i * 3 + 2] = positions[from + 2]!
  }
}

export interface ClusterLayer {
  readonly layer: Readonly<Record<string, unknown>>
  /** How many points the layer holds. */
  readonly drawn: number
  /** How many points did not fit. Zero where everything was drawn. */
  readonly dropped: number
}

/** The layer, and how much of the answer it left out. */
export function clusterLayer(neurons: readonly ClusterPoints[], name: string): ClusterLayer {
  const annotations: Record<string, unknown>[] = []
  let dropped = 0
  for (const neuron of neurons) {
    // One colour and one caption per *distinct* label on this neuron. Both are constant across
    // the thousand points of a cluster, and the layer retains every string it is given.
    const said = new Map<number, { color: string; description: string }>()
    for (let i = 0; i < neuron.labels.length; i++) {
      if (annotations.length >= MAX_ANNOTATIONS) {
        dropped += neuron.labels.length - i
        break
      }
      const label = neuron.labels[i]!
      let say = said.get(label)
      if (!say) {
        say = {
          // `src/style/encoding.ts`' own rather than a second copy of it — the rule for
          // "cluster 0 is the residual, the rest cycle the categorical palette" is written once,
          // where the Dendrogram's cut already reads it. Note this does **not** make the layer
          // agree with the 3D view: a cluster reaches that view as a `nodeValues` float on a
          // continuous ramp, which is a different picture of the same answer.
          color: clusterColor(label, 'dark'),
          description: `${neuron.neuronId} · ${clusterName(label)}`,
        }
        said.set(label, say)
      }
      annotations.push({
        type: 'point',
        // Stable and unique: neuroglancer keys annotations by id, and two points sharing one
        // leave the second undrawn with nothing to say so.
        id: `${neuron.neuronId}-${i}`,
        point: [
          neuron.positions[i * 3]!,
          neuron.positions[i * 3 + 1]!,
          neuron.positions[i * 3 + 2]!,
        ],
        props: [say.color],
        description: say.description,
      })
    }
  }
  return {
    dropped,
    drawn: annotations.length,
    layer: localAnnotationLayer(name, 'setPointMarkerSize(6.0);', annotations),
  }
}

/**
 * A scored cell's points as a neuroglancer annotation layer — twice, in two colourings.
 *
 * `clusterLayer` draws a *partition* and this half draws both a partition and a *measurement*,
 * so there are two layers rather than one two-mode layer: the score is continuous and takes the
 * sequential ramp, the fragments are categories and take cycling hues, and
 * `docs/viewers.md` is emphatic that drawing one in the other's palette reads as a claim about
 * the data. Neuroglancer already has a control for "show me the other picture" — the layer's own
 * checkbox — so handing it two layers costs a click where a mode would have cost a re-run.
 *
 * **Neither depends on `Score cutoff`.** Both are built from what the model returned, so moving
 * the cutoff changes nothing a run produced and therefore invalidates nothing (invariant 4). The
 * cutoff is a line the reader draws on the card's histogram; it is not a thing the model said.
 */
export interface ScoredPoints {
  readonly neuronId: string
  /** Which grid cell — the window's index in its neuron's tiling. */
  readonly cell: number
  /** xyz interleaved, nanometres — the points of this cell, and only this cell. */
  readonly positions: Float32Array
  /** The cell's score, in 0..1. Every point of it shares this. */
  readonly score: number
  /** One name per point, from `fragmentName`. */
  readonly fragments: readonly string[]
}

/** How a layer colours one point, and what its caption says. */
interface Colouring {
  readonly colour: (window: ScoredPoints, fragment: string) => string
  readonly describe: (window: ScoredPoints, fragment: string) => string
}

const BY_SCORE: Colouring = {
  colour: (window) => sequentialColor(window.score, 'dark'),
  describe: (window) => `${window.neuronId} · cell ${window.cell} · ${window.score.toFixed(3)}`,
}

const BY_FRAGMENT: Colouring = {
  // Cycling, not folding: these are positions in a cell, not ranked categories, and `cycleColor`
  // is the rule for a mark that keeps its own identity (CLAUDE.md, "Fold where the mark folds").
  colour: (_window, fragment) => cycleColor(fragment.endsWith('b') ? 1 : 0, 'dark'),
  describe: (window, fragment) =>
    `${window.neuronId} · ${fragment} · ${window.score.toFixed(3)}`,
}

/** The confidence layer: every cell's points on the sequential ramp. */
export function scoreLayer(windows: readonly ScoredPoints[], name: string): ClusterLayer {
  return pointLayer(windows, name, BY_SCORE)
}

/** The partition layer: the two sides of each cell's own bipartition, in two hues. */
export function fragmentLayer(windows: readonly ScoredPoints[], name: string): ClusterLayer {
  return pointLayer(windows, name, BY_FRAGMENT)
}

function pointLayer(
  windows: readonly ScoredPoints[],
  name: string,
  how: Colouring,
): ClusterLayer {
  const annotations: Record<string, unknown>[] = []
  let dropped = 0
  for (const window of windows) {
    const count = window.positions.length / 3
    for (let i = 0; i < count; i++) {
      if (annotations.length >= MAX_ANNOTATIONS) {
        dropped += count - i
        break
      }
      const fragment = window.fragments[i] ?? `${window.cell}a`
      annotations.push({
        type: 'point',
        id: `${window.neuronId}-${window.cell}-${i}`,
        point: [
          window.positions[i * 3]!,
          window.positions[i * 3 + 1]!,
          window.positions[i * 3 + 2]!,
        ],
        props: [how.colour(window, fragment)],
        description: how.describe(window, fragment),
      })
    }
  }
  return {
    dropped,
    drawn: annotations.length,
    layer: localAnnotationLayer(name, 'setPointMarkerSize(6.0);', annotations),
  }
}

/**
 * One suggestion as neuroglancer sees it: where to look, and what to merge with what.
 *
 * Two points per suggestion rather than one. The **tip** is where the neuron stops, which is
 * where a proofreader's eye goes; the **contact** is where the candidate touches it, which is
 * where the merge is made. They can be micrometres apart, and a layer drawing only one of them
 * makes the reader hunt for the other.
 */
export interface Suggestion {
  readonly neuronId: string
  /** SEAM's row key for the tip. Not an id — it names a row, not a neuron. */
  readonly endUid: number
  readonly tipNm: readonly [number, number, number]
  readonly contactNm: readonly [number, number, number]
  /** The piece SEAM proposes merging in. */
  readonly candidateId: string
  /** SEAM's `q` for the first candidate, in 0..1 — undefined on a table that carries none. */
  readonly q: number | undefined
  /** SEAM's `r`, for the caption alone, rounded (`estimateLabel`). */
  readonly r: number | undefined
}

/**
 * The suggestions as a point layer.
 *
 * **Coloured by `q`, on the sequential ramp** — the number the card orders the queue by, so the
 * point that looks strongest here is the one that sits highest there. The tip and the contact of
 * one suggestion share that colour; what tells them apart is the caption, since a second hue
 * would read as a second quantity.
 *
 * **`r` is in the caption only, rounded, as an estimate** (SEAM, 2026-11-18). It is a staircase of
 * a few steps over `q`, and was the colour before: it tied thousands of tips and claimed two
 * decimals its steps do not have.
 */
export function suggestionLayer(
  suggestions: readonly Suggestion[],
  name: string,
): ClusterLayer {
  const annotations: Record<string, unknown>[] = []
  let dropped = 0
  for (const item of suggestions) {
    if (annotations.length + 2 > MAX_ANNOTATIONS) {
      dropped += 2
      continue
    }
    const colour = sequentialColor(item.q ?? 0, 'dark')
    const said = [
      `${item.neuronId} · tip ${item.endUid}`,
      item.q === undefined ? '' : `q ${item.q.toFixed(3)}`,
      item.r === undefined ? '' : `${estimateLabel(item.r)} right (estimate)`,
    ]
      .filter(Boolean)
      .join(' · ')
    annotations.push({
      type: 'point',
      id: `${item.neuronId}-${item.endUid}-tip`,
      point: [...item.tipNm],
      props: [colour],
      description: `${said} · the tip`,
    })
    annotations.push({
      type: 'point',
      id: `${item.neuronId}-${item.endUid}-contact`,
      point: [...item.contactNm],
      props: [colour],
      description: `${said} · merge with ${item.candidateId}`,
    })
  }
  return {
    dropped,
    drawn: annotations.length,
    layer: localAnnotationLayer(name, 'setPointMarkerSize(8.0);', annotations),
  }
}

/** One line to draw: a merge's two points, in nanometres, and the piece it belongs to. */
export interface MergeLine {
  readonly id: string
  /** The segment the line is drawn with: shown while it is, hidden while it is not. */
  readonly segment: string
  readonly fromNm: readonly number[]
  readonly toNm: readonly number[]
  readonly color: string
  readonly description: string
}

/**
 * Each merge as a line from the neuron's point to the candidate's — the two places the merge is
 * made — so the reader confirming it sees where, not only which pieces. Local and in nanometres,
 * like `suggestionLayer`; a Submit is one neuron's merges, far below `MAX_ANNOTATIONS`.
 *
 * **Each line is linked to its piece** (`segments`, `linkedSegmentationLayer` naming the layer the
 * pieces are in, `filterBySegmentation`), so neuroglancer draws a line only while its piece is
 * shown. Unticking a piece — or hiding it in the viewer — hides its line with no change to this
 * layer, and only a changed segment list or a local layer's annotations is something the viewer
 * sets in place (`inPlaceChanges`); any other change to a layer is a re-navigation that rebuilds
 * every layer and re-centres the camera.
 */
export function mergeLineLayer(
  lines: readonly MergeLine[],
  name: string,
  /** The layer the pieces are in; without one the lines are drawn unlinked, every one shown. */
  segmentationLayer: string | undefined,
): Readonly<Record<string, unknown>> {
  const layer = localAnnotationLayer(
    name,
    'setLineWidth(3.0); setEndpointMarkerSize(6.0);',
    lines.map((line) => ({
      type: 'line',
      id: line.id,
      pointA: [...line.fromNm],
      pointB: [...line.toNm],
      segments: [line.segment],
      props: [line.color],
      description: line.description,
    })),
  )
  return segmentationLayer === undefined
    ? layer
    : {
        ...layer,
        linkedSegmentationLayer: { segments: segmentationLayer },
        filterBySegmentation: ['segments'],
      }
}

/** One orphan's chains, as `chainContactLayer` draws them. */
interface OrphanChainsDrawn {
  readonly orphan: string
  readonly chains: readonly Chain<LinkContact>[]
}

/**
 * Review Orphans' map: one point per merge of the chains of **the orphan the card is on**, at its
 * best contact — the chain in view in the ink's primary step, the orphan's other chains in the
 * muted one. Nothing where the card is on no orphan.
 *
 * **One orphan's, not every orphan's** (user, 2026-12-05): drawn for all of them, the points of
 * a few hundred orphans sat around the one being judged and read as its own. The layer changes
 * with the cursor, which a local layer's annotations may: the viewer sets them in place
 * (`inPlaceChanges`), as it does `mergeLineLayer`'s.
 *
 * **Never coloured by verdict**: the verdicts are on the card's rows. Achromatic, so it never
 * reads as one of the scene's three part hues.
 */
export function chainContactLayer(
  row: OrphanChainsDrawn | undefined,
  /** The chain in view: one of the row's. */
  shown: Chain<LinkContact> | undefined,
  name: string,
): Readonly<Record<string, unknown>> {
  const marker = 'setPointMarkerSize(8.0);'
  if (!row) return localAnnotationLayer(name, marker, [])
  const ink = CHART_INK.dark
  // One orphan's chains: a few dozen points at most, far below `MAX_ANNOTATIONS`.
  const annotations = row.chains.flatMap((chain, rank) =>
    chain.links.flatMap((link, step) => {
      const at = link.refs[0]?.contactNm
      return at
        ? {
            type: 'point',
            id: `${pathKey(chain)}#${step + 1}`,
            point: [...at],
            props: [chain === shown ? ink.primary : ink.muted],
            description: `${link.from} → ${link.to} (orphan ${row.orphan}, chain ${rank + 1})`,
          }
        : []
    }),
  )
  return localAnnotationLayer(name, marker, annotations)
}
