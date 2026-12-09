/**
 * The SEAM pack's "See also" groups, merged by `help/seeAlso.ts` — see the note there on
 * why this is a table of groups.
 */

const groups: readonly (readonly string[])[] = [
  // The pair: a queue is read by one and worked through by the other.
  ['seam:loadMergeCandidates', 'seam:proofreadMerges'],
  // Where the current pair is looked at full size, when the card's own frame is too small.
  ['seam:proofreadMerges', 'out.neuroglancer'],
  // What the verdicts come out as, and where they go next.
  ['seam:proofreadMerges', 'out.download'],
  // Where a suggestion is looked at and acted on: the merge is made in the Neuroglancer card.
  ['seam:loadMergeCandidates', 'out.neuroglancer'],
  // The queue is a table, and narrowing it -- by `shown` or by `r` -- is a filter somebody does.
  ['seam:loadMergeCandidates', 'core.filterTable'],
  // The neurons a set covers, so their meshes can be drawn beside the tips.
  ['seam:loadMergeCandidates', 'neuron.meshes'],
  // Where the meshes come from, and where the suspected sites are looked at over the EM.
  ['seam:openEnds', 'neuron.meshes'],
  ['seam:openEnds', 'neuron.skeletonize'],
  ['seam:openEnds', 'seam:loadMergeCandidates'],
  ['seam:openEnds', 'out.neuroglancer'],
  // The chain: open ends found, then searched, then worked through.
  ['seam:openEnds', 'seam:findMergeCandidates'],
  ['seam:findMergeCandidates', 'seam:proofreadMerges'],
  // The other node that publishes this shape -- one computes the lists, the other reads them.
  ['seam:findMergeCandidates', 'seam:loadMergeCandidates'],
  // Which ends to search is a cut somebody makes, above this node and not inside it.
  ['seam:findMergeCandidates', 'core.filterTable'],
  // Which datastack's segmentation the boxes are read out of.
  ['seam:findMergeCandidates', 'dataset.cave'],
  // De-orphaning: the same two searches, run piece by piece from a fragment to its neuron.
  ['seam:findParents', 'seam:findMergeCandidates'],
  ['seam:findParents', 'seam:openEnds'],
  ['seam:findParents', 'dataset.cave'],
  // The pair: chains found by one, judged on the other.
  ['seam:findParents', 'seam:reviewOrphans'],
  ['seam:reviewOrphans', 'out.neuroglancer'],
  // The same chains read from a set SEAM computed: one searches, the other reads, both are judged.
  ['seam:loadParents', 'seam:findParents'],
  ['seam:loadParents', 'seam:reviewOrphans'],
  ['seam:loadParents', 'seam:loadMergeCandidates'],
  // Eye Check: its items are looked at in the Neuroglancer card, its answers go out as a table.
  ['seam:eyeCheck', 'out.neuroglancer'],
  ['seam:eyeCheck', 'out.download'],
  // The cards judged from the keyboard, sharing one set of letters.
  ['seam:eyeCheck', 'seam:reviewOrphans', 'seam:proofreadMerges'],
]

export default groups
