/**
 * The site navigation: its table held to the pages that are built and to the packs that have a
 * guide, and each page held to carrying it. A page missing from the table, or a page that never
 * says where it is, builds green and leaves a reader with no way on.
 */

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import '../nodes'
import '../packs'
import { registeredPacks } from '../core/registry'
import { SITE_PAGES } from './pages'
import { siteNavHTML, siteNavNextHTML } from './render'

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

/** Not documents: the editor, and the neuroglancer frame the Neuroglancer card embeds. */
const NOT_DOCUMENTS = new Set(['index.html', 'neuroglancer.html'])

describe('the site navigation table', () => {
  it('lists every page the build makes, and nothing it does not', () => {
    const built = [...read('vite.config.ts').matchAll(/new URL\('\.\/([\w-]+\.html)'/g)]
      .map((m) => m[1]!)
      .filter((f) => !NOT_DOCUMENTS.has(f))
    expect(built.length).toBeGreaterThan(0)
    expect(SITE_PAGES.map((p) => p.file).sort()).toEqual([...built].sort())
  })

  it("lists every pack's guide under the pack's own title", () => {
    const guides = registeredPacks().flatMap((p) => (p.guide ? [p.guide] : []))
    expect(guides.length).toBeGreaterThan(0)
    for (const guide of guides) {
      expect(SITE_PAGES.find((p) => p.file === guide.page)?.title).toBe(guide.title)
    }
  })

  it('is carried by every page, above its footer, naming that page', () => {
    for (const { file } of SITE_PAGES) {
      const html = read(file)
      const stem = file.replace(/\.html$/, '')
      const marker = `<!--@site-nav:${stem}-->`
      expect(html.split(marker).length - 1, file).toBe(1)
      expect(html.indexOf(marker), file).toBeLessThan(html.indexOf('<footer'))
      // Every other marker names this page too: a copied page keeps its source's name otherwise.
      for (const m of html.matchAll(/<!--@site-nav(?:-next)?:([\w-]+)-->/g)) {
        expect(m[1], file).toBe(stem)
      }
    }
  })
})

describe('the rendered navigation', () => {
  it('steps either side of a page in the middle', () => {
    const html = siteNavHTML('nodes')
    expect(html).toContain('rel="prev" href="./tutorial.html"')
    expect(html).toContain('rel="next" href="./datasets.html"')
    expect(html).toContain('<a aria-current="page" href="./nodes.html">Node guide</a>')
    expect(html.match(/aria-current/g)).toHaveLength(1)
  })

  it('has no Previous on the first page and no Next on the last step', () => {
    const steps = SITE_PAGES.filter((p) => p.step)
    const first = steps[0]!.file.replace('.html', '')
    const last = steps.at(-1)!.file.replace('.html', '')
    expect(siteNavHTML(first)).not.toContain('rel="prev"')
    expect(siteNavHTML(first)).toContain('rel="next"')
    expect(siteNavHTML(last)).not.toContain('rel="next"')
    expect(siteNavNextHTML(last)).toBe('<a href="./index.html">Open Coda &rarr;</a>')
  })

  it('gives a page that is not a step the row and no steps', () => {
    const html = siteNavHTML('changelog')
    expect(html).not.toContain('sitenav__steps')
    for (const { file } of SITE_PAGES) expect(html).toContain(`href="./${file}"`)
  })

  it("points the masthead's link at the next page", () => {
    expect(siteNavNextHTML('nodes')).toBe(
      '<a href="./datasets.html" rel="next">Dataset guide &rarr;</a>',
    )
  })

  it('refuses a page that is not in the table', () => {
    expect(() => siteNavHTML('nodse')).toThrow(/nodse\.html/)
  })
})
