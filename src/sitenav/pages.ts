/**
 * The published documentation pages, in the order somebody should read them. One table for the
 * site navigation every page carries (`render.ts`) and for `vite/seo.ts`' order (the sitemap and
 * `llms.txt`), so the Next button and `llms.txt` cannot disagree about what comes after what.
 *
 * Plain data and nothing else: `tsconfig.node.json` includes this file for `vite/seo.ts`, so it
 * imports nothing. A pack's guide is listed here by hand — the registry cannot be loaded by a
 * static page — and `sitenav.test.ts` holds the row to `PackDefinition.guide`, so a new pack guide
 * left out of this table fails a test rather than shipping a page no other page links to.
 */

export interface SitePage {
  /** The page's file, beside `index.html`. */
  readonly file: string
  /** Its name in the navigation: the same words as the `?` menu's Documentation row. */
  readonly title: string
  /**
   * Whether the page is a step in the Previous/Next sequence. The changelog is listed in every
   * page's row but is not a step: nobody reads it as the chapter after a guide.
   */
  readonly step: boolean
}

export const SITE_PAGES: readonly SitePage[] = [
  { file: 'overview.html', title: 'Overview', step: true },
  { file: 'tutorial.html', title: 'Field guide', step: true },
  { file: 'nodes.html', title: 'Node guide', step: true },
  { file: 'datasets.html', title: 'Dataset guide', step: true },
  { file: 'mcp.html', title: 'MCP server', step: true },
  // A pack's guide, after the pages about Coda as a whole.
  { file: 'biophysics.html', title: 'Biophysics guide', step: true },
  // Last: nobody should meet the changelog before the pages that explain what it is changing.
  { file: 'changelog.html', title: 'Changelog', step: false },
]
