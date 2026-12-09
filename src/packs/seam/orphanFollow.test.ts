import { describe, expect, it } from 'vitest'
import { chain, withAnchors } from './__fixtures__/orphanChains'
import { readRoots } from './followEdit'
import {
  NOTHING_FOLLOWED,
  affectedBy,
  chainNow,
  chainNowAt,
  decodeFollowed,
  encodeFollowed,
  foundKey,
  followChanges,
  followReading,
  unreadAnchors,
  withReadings,
} from './orphanFollow'
import type { Followed } from './orphanFollow'

/** A chain along `path`, link `i`'s contact `t<i>` on its `from` side and `c<i>` on its `to`. */
const anchored = (path: string[]) => withAnchors(chain(path))

const followed = (retired: string[], roots: Record<string, string>): Followed => ({
  retired: new Set(retired),
  roots: new Map(Object.entries(roots)),
})

describe('a chain as it stands after an edit', () => {
  const found = anchored(['1', '2', '3', '4'])

  it('is the very chain where nothing of it was edited', () => {
    expect(chainNow(found, NOTHING_FOLLOWED)).toBe(found)
    expect(chainNow(found, followed(['9'], {}))).toBe(found)
  })

  it('follows a middle piece to the part holding both its contacts, keeping the found key', () => {
    // Piece 2 meets 1 by c0 and 3 by t1: both on 20 now.
    const now = chainNow(found, followed(['2'], { c0: '20', t1: '20' }))
    expect(now.path).toEqual(['1', '20', '3', '4'])
    expect(now.links.map((link) => [link.from, link.to])).toEqual([
      ['1', '20'],
      ['20', '3'],
      ['3', '4'],
    ])
    expect(now.broken).toBeUndefined()
    expect(foundKey(now)).toBe('1/2/3/4')
  })

  it('is broken where a split parts a piece’s two contacts', () => {
    const now = chainNow(found, followed(['2'], { c0: '20', t1: '21' }))
    expect(now.broken).toEqual({ piece: '2', reason: 'parted' })
    expect(foundKey(now)).toBe('1/2/3/4')
  })

  it('is broken where a contact is on no object', () => {
    expect(chainNow(found, followed(['2'], { c0: '0', t1: '0' })).broken).toEqual({
      piece: '2',
      reason: 'gone',
    })
  })

  it('takes, per chain, the part of a split parent that chain meets', () => {
    const a = anchored(['1', '2', '9'])
    const b = anchored(['5', '9'])
    // a meets 9 by c1, b by c0: the split put them on different parts.
    const read = followed(['9'], { c1: '91', c0: '92' })
    expect(chainNow(a, read).parent).toBe('91')
    expect(chainNow(b, read).parent).toBe('92')
  })

  it('follows the orphan by its contact out', () => {
    expect(chainNow(found, followed(['1'], { t0: '10' })).path[0]).toBe('10')
  })

  it('keeps only the contacts still on the link’s two ends, and is broken with none', () => {
    const one = anchored(['1', '9'])
    const two = {
      ...one,
      links: [
        {
          ...one.links[0]!,
          refs: ['a', 'b'].map((candSv) => ({ ...one.links[0]!.refs[0]!, candSv })),
        },
      ],
    }
    const now = chainNow(two, followed(['9'], { a: '0', b: '91' }))
    expect(now.parent).toBe('91')
    expect(now.links[0]!.refs.map((ref) => ref.candSv)).toEqual(['b'])
  })

  it('stays as found until every anchor of a retired piece is read', () => {
    expect(chainNow(found, followed(['2'], { c0: '20' }))).toBe(found)
  })

  it('is broken, unanchored, where the tables carry no supervoxels', () => {
    const bare = chain(['1', '2', '3'])
    expect(chainNow(bare, followed(['2'], {})).broken).toEqual({
      piece: '2',
      reason: 'unanchored',
    })
  })

  it('makes two neighbours an edit merged into one root one piece', () => {
    // Piece 3 merged into parent 4: both read as 40.
    const now = chainNow(found, followed(['3', '4'], { c1: '40', t2: '40', c2: '40' }))
    expect(now.path).toEqual(['1', '2', '40'])
    expect(now.links.map((link) => [link.from, link.to])).toEqual([
      ['1', '2'],
      ['2', '40'],
    ])
    expect(now.parent).toBe('40')
  })

  it('leaves no link where an edit merged the orphan straight into its parent', () => {
    const now = chainNow(found, followed(['1', '4'], { t0: '40', c2: '40' }))
    expect(now.path).toEqual(['40'])
    expect(now.links).toEqual([])
  })

  it('goes back to the found chain when an Undo reads the anchors onto the old root', () => {
    expect(chainNow(found, followed(['2'], { c0: '2', t1: '2' }))).toBe(found)
  })
})

/** No root of the card's own merges. */
const OWN_NONE: ReadonlySet<string> = new Set()

describe('a chain through a root edited since', () => {
  const found = anchored(['1', '2', '3'])

  it('is the very chain where nothing on it is edited', () => {
    expect(chainNowAt(found, NOTHING_FOLLOWED, () => false)).toBe(found)
  })

  it('is broken as edited at the first such root, under the key it was found on', () => {
    const now = chainNowAt(found, NOTHING_FOLLOWED, (id) => id === '2' || id === '3')
    expect(now.broken).toEqual({ piece: '2', reason: 'edited' })
    expect(foundKey(now)).toBe('1/2/3')
  })

  it('asks about the roots as followed, and keeps a break the edits made', () => {
    // Piece 2 split, followed to 7: its old id is not asked about, its new one is.
    const after = followed(['2'], { c0: '7', t1: '7', c1: '3', t0: '1' })
    expect(chainNowAt(found, after, (id) => id === '2').broken).toBeUndefined()
    expect(chainNowAt(found, after, (id) => id === '7').broken?.piece).toBe('7')
    const parted = followed(['2'], { c0: '7', t1: '8', c1: '3', t0: '1' })
    expect(chainNowAt(found, parted, () => true).broken?.reason).toBe('parted')
  })
})

describe('what an announcement reads', () => {
  const a = anchored(['1', '2', '9'])
  const b = anchored(['5', '6'])

  it('reads the anchors of the chains holding a retired root, and retires their found ids', () => {
    const { retire, read } = affectedBy([a, b], NOTHING_FOLLOWED, ['9'], OWN_NONE)
    expect(retire).toEqual(['9'])
    expect(read).toEqual(['c1'])
  })

  it('finds a root a chain was followed to, and reads again the piece found under it', () => {
    const once = followed(['9'], { c1: '91' })
    const { retire, read } = affectedBy([a, b], once, ['91'], OWN_NONE)
    expect(retire).toEqual(['9'])
    expect(read).toEqual(['c1'])
  })

  it('never follows a root the card’s own merges touched', () => {
    expect(affectedBy([a, b], NOTHING_FOLLOWED, ['9'], new Set(['9']))).toEqual({
      retire: [],
      read: [],
    })
  })

  it('finds a broken chain again by the parts an Undo announces', () => {
    const three = anchored(['1', '2', '3'])
    const parted = followed(['2'], { c0: '20', t1: '21' })
    expect(chainNow(three, parted).broken).toBeDefined()
    expect(affectedBy([three], parted, ['20', '21'], OWN_NONE)).toEqual({
      retire: ['2'],
      read: ['c0', 't1'],
    })
  })

  it('reads nothing where no chain holds the root', () => {
    expect(affectedBy([a, b], NOTHING_FOLLOWED, ['77'], OWN_NONE)).toEqual({
      retire: [],
      read: [],
    })
  })

  it('reads a chain published since the edit, whose anchors no reading covered', () => {
    const once = followed(['9'], { c1: '91' })
    const late = anchored(['7', '9'])
    expect(unreadAnchors([a, late], once)).toEqual(['c0'])
    expect(unreadAnchors([a, late], NOTHING_FOLLOWED)).toEqual([])
  })

  it('keeps the last reading', () => {
    const next = withReadings(followed(['9'], { c1: '91' }), ['2'], new Map([['c1', '9']]))
    expect([...next.retired].sort()).toEqual(['2', '9'])
    expect(next.roots.get('c1')).toBe('9')
  })
})

describe('the param', () => {
  it('round-trips, and reads anything else as nothing followed', () => {
    const one = followed(['9', '2'], { c1: '91' })
    const back = decodeFollowed(encodeFollowed(one))
    expect([...back.retired]).toEqual(['2', '9'])
    expect([...back.roots]).toEqual([['c1', '91']])
    expect(encodeFollowed(NOTHING_FOLLOWED)).toBe('')
    expect(decodeFollowed('')).toBe(NOTHING_FOLLOWED)
    expect(decodeFollowed('{oops')).toBe(NOTHING_FOLLOWED)
    expect(decodeFollowed(3)).toBe(NOTHING_FOLLOWED)
  })
})

describe('reading the roots', () => {
  const OPTIONS = { deployment: 'https://cave.test' }
  const services = (roots: string[]) => ({
    graphene: () => Promise.resolve({} as never),
    roots: () => Promise.resolve(roots),
  })

  it('answers each supervoxel’s root, and asks nothing for none', async () => {
    const read = await readRoots('ds', ['a', 'b'], OPTIONS, services(['1', '0']))
    expect(read).toEqual({
      ok: true,
      roots: new Map([
        ['a', '1'],
        ['b', '0'],
      ]),
    })
    expect(await readRoots('ds', [], OPTIONS, services([]))).toEqual({
      ok: true,
      roots: new Map(),
    })
  })

  it('says why, where the answer is short', async () => {
    const read = await readRoots('ds', ['a', 'b'], OPTIONS, services(['1']))
    expect(read.ok).toBe(false)
  })
})

describe('what a reading changed', () => {
  const a = anchored(['1', '2', '9'])
  const b = anchored(['5', '6'])

  it('counts the chains that stand otherwise, and those it broke', () => {
    const before = followed(['9'], { c1: '9' })
    expect(followChanges([a, b], before, followed(['9'], { c1: '91' }))).toEqual({
      changed: 1,
      broken: 0,
    })
    expect(followChanges([a, b], before, followed(['9'], { c1: '0' }))).toEqual({
      changed: 1,
      broken: 1,
    })
    // A suggested edit that did not happen: the reading puts the contact where it was.
    expect(followChanges([a, b], NOTHING_FOLLOWED, before)).toEqual({ changed: 0, broken: 0 })
  })
})

describe('what a reading writes', () => {
  const a = anchored(['1', '2', '9'])

  it('writes nothing for an announcement that moved no chain, and always lands a catch-up', () => {
    expect(
      followReading([a], NOTHING_FOLLOWED, ['9'], new Map([['c1', '9']]), true).next,
    ).toBeUndefined()
    const moved = followReading([a], NOTHING_FOLLOWED, ['9'], new Map([['c1', '91']]), true)
    expect(moved).toMatchObject({ changed: 1, broken: 0 })
    expect(moved.next?.roots.get('c1')).toBe('91')
    const late = followReading([a], followed(['9'], {}), [], new Map([['c1', '9']]), true)
    expect(late.next?.roots.get('c1')).toBe('9')
  })

  it('breaks a chain with no supervoxels on a certain edit, never on a suggested one', () => {
    const bare = chain(['5', '9'])
    // A layer swapped by hand: the anchored chain reads back onto 9, so 9 is not retired.
    const swapped = followReading(
      [a, bare],
      NOTHING_FOLLOWED,
      ['9'],
      new Map([['c1', '9']]),
      false,
    )
    expect(swapped.next).toBeUndefined()
    const split = followReading([bare], NOTHING_FOLLOWED, ['9'], new Map(), true)
    expect(split).toMatchObject({ changed: 1, broken: 1 })
  })
})
