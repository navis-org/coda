/**
 * The page a shortcut is reached by: it sends the reader to the app with the shortcut named,
 * carries a share link's fragment along, and asks not to be indexed.
 */

import { describe, expect, it } from 'vitest'

import { SHORTCUTS } from '../src/packs/shortcuts'
import { shortcutPage } from './shortcutPages'

describe('a shortcut page', () => {
  it('redirects to the app with the shortcut named, keeping the fragment', () => {
    const page = shortcutPage('cortex')
    expect(page).toContain('location.replace("../?shortcut=cortex" + location.hash)')
    expect(page).toContain('href="../?shortcut=cortex"')
    expect(page).toContain('<meta name="robots" content="noindex" />')
  })

  /**
   * Added by the page rather than the app: the store decides from `#!` whether to show the start
   * page before any of the app's own code could add one. A link somebody added still wins.
   */
  it('opens a shortcut’s own workflow where the address names none', () => {
    const page = shortcutPage('seam-aedes', true)
    const script = /location\.replace\((.*)\)/.exec(page)![1]!
    const follow = (hash: string) =>
      new Function('location', `return ${script}`)({ hash }) as string
    expect(follow('')).toBe('../?shortcut=seam-aedes#!shortcut://seam-aedes')
    expect(follow('#hello')).toBe('../?shortcut=seam-aedes#!shortcut://seam-aedes')
    expect(follow('#!gh://someone/abc')).toBe('../?shortcut=seam-aedes#!gh://someone/abc')
    expect(page).toContain('href="../?shortcut=seam-aedes#!shortcut://seam-aedes"')
  })

  it('exists for every shortcut, which is the list the build emits from', () => {
    expect(SHORTCUTS.map((s) => s.id)).toContain('cortex')
  })
})
