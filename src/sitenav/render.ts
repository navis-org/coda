/**
 * The navigation every documentation page carries, rendered at build time by
 * `vite/renderedPages.ts` from `SITE_PAGES`. Two markers, each naming the page it sits on by its
 * file's stem:
 *
 * - `<!--@site-nav:nodes-->`, above the footer: Previous and Next through the guides, then a row
 *   linking every page, this one marked `aria-current`.
 * - `<!--@site-nav-next:nodes-->`, in a masthead: one link to the next page, or to the editor from
 *   the last one.
 *
 * Before this the links were written into each page by hand, and they had drifted: the node guide
 * had no way on at the bottom, three mastheads' "→" pointed at the previous page, and two guides
 * were reachable only from the app. Styled by `sitenav.css`, which each page's script imports;
 * every colour in it is a `theme.css` token, which all of the pages share.
 */

import { esc } from '../datasetguide/render'
import type { SitePage } from './pages'
import { SITE_PAGES } from './pages'

/** The page a marker names, by its file's stem; a typo fails the build rather than the reader. */
function pageOf(stem: string | undefined): SitePage {
  const page = SITE_PAGES.find((p) => p.file === `${stem}.html`)
  if (!page)
    throw new Error(`No documentation page called ${stem}.html in src/sitenav/pages.ts`)
  return page
}

/** The steps either side of a page, where it is a step. */
function neighbours(page: SitePage): { prev?: SitePage; next?: SitePage } {
  const steps = SITE_PAGES.filter((p) => p.step)
  const at = steps.indexOf(page)
  if (at < 0) return {}
  return { prev: steps[at - 1], next: steps[at + 1] }
}

/** Relative, so it works from a subpath deploy. */
const href = (page: SitePage): string => `./${page.file}`

function step(page: SitePage, dir: 'prev' | 'next'): string {
  const label = dir === 'prev' ? '&larr; Previous' : 'Next &rarr;'
  return (
    `<a class="sitenav__step sitenav__step--${dir}" rel="${dir}" href="${esc(href(page))}">` +
    `<span class="sitenav__dir">${label}</span>` +
    `<span class="sitenav__title">${esc(page.title)}</span></a>`
  )
}

/** The block above a page's footer. */
export function siteNavHTML(stem?: string): string {
  const here = pageOf(stem)
  const { prev, next } = neighbours(here)
  const steps =
    prev || next
      ? `<div class="sitenav__steps">${prev ? step(prev, 'prev') : ''}${next ? step(next, 'next') : ''}</div>`
      : ''
  const all = SITE_PAGES.map((p) =>
    p === here
      ? `<li><a aria-current="page" href="${esc(href(p))}">${esc(p.title)}</a></li>`
      : `<li><a href="${esc(href(p))}">${esc(p.title)}</a></li>`,
  ).join('')
  return (
    `<nav class="sitenav" aria-label="Documentation"><div class="shell sitenav__inner">` +
    steps +
    `<ul class="sitenav__all"><li><a href="./index.html">Open Coda</a></li>${all}</ul>` +
    `</div></nav>`
  )
}

/** The masthead's one link onward: the next page, or the editor after the last. */
export function siteNavNextHTML(stem?: string): string {
  const { next } = neighbours(pageOf(stem))
  return next
    ? `<a href="${esc(href(next))}" rel="next">${esc(next.title)} &rarr;</a>`
    : `<a href="./index.html">Open Coda &rarr;</a>`
}
