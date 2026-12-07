/**
 * Chains as the walk would give them, for the tests of Review Orphans: its pure half
 * (`orphanReview.test.ts`) and its card (`ui/seam/orphanBody.test.tsx`).
 */

import type { Chain } from '../chains'
import type { LinkContact } from '../parentTables'

/** A contact at `x` along the x axis, of a 3-chunk candidate. */
const contact = (x: number, more: Partial<LinkContact> = {}): LinkContact => ({
  endUid: 1,
  conf: 0.5,
  contactNm: [x, 0, 0],
  minDistUm: 0.1,
  candSv: null,
  tipSv: null,
  l2Chunks: 3,
  nucleus: null,
  source: null,
  rank: null,
  tipNm: null,
  q: null,
  r: null,
  pTip: null,
  organelle: null,
  ...more,
})

/** A chain along `path`, every link at conf 0.5 with one contact, link `i` at x = `i`. */
export function chain(path: string[], score = 0.25): Chain<LinkContact> {
  return {
    orphan: path[0]!,
    path,
    links: path
      .slice(1)
      .map((to, i) => ({ from: path[i]!, to, conf: 0.5, refs: [contact(i)] })),
    parent: path.at(-1)!,
    score,
    weakest: 0.5,
  }
}

/**
 * `found` with a supervoxel on both sides of every contact, as the search publishes them for a
 * follow (`orphanFollow.ts`): link `i`'s `tipSv` is `sv(i, 'tip')`, its `candSv` `sv(i, 'cand')`.
 */
export function withAnchors(
  found: Chain<LinkContact>,
  sv: (link: number, side: 'tip' | 'cand') => string = (link, side) =>
    `${side === 'tip' ? 't' : 'c'}${link}`,
): Chain<LinkContact> {
  return {
    ...found,
    links: found.links.map((link, i) => ({
      ...link,
      refs: link.refs.map((ref) => ({ ...ref, tipSv: sv(i, 'tip'), candSv: sv(i, 'cand') })),
    })),
  }
}
