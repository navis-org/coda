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
