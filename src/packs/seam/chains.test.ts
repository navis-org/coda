import { describe, expect, it } from 'vitest'
import type { Chain, ChainLimits, LinkCandidate, ParentFacts } from './chains'
import { CHAIN_LIMITS, ChainWalk, bestChainEstimate, isParent, parentTrees } from './chains'
import { pathKey } from './pieces'

/** A candidate: small (3 chunks) unless told otherwise, `ref` its own id. */
const cand = (
  id: string,
  conf: number | null,
  more: Partial<LinkCandidate<string>> = {},
): LinkCandidate<string> => ({ id, conf, organelle: false, l2Chunks: 3, ref: id, ...more })
/** A parent, by size. */
const big = (id: string, conf: number) => cand(id, conf, { l2Chunks: 5000 })

const SMALL: ParentFacts = { l2Chunks: 2 }

/**
 * The limits most cases here walk under: no early stop and next to no floor, so a case shows the
 * order of the whole walk. The two rules that cut a walk short have cases of their own.
 */
const EXHAUSTIVE: ChainLimits = { ...CHAIN_LIMITS, minScore: 0.001, stopScore: 1 }

/**
 * Runs a walk to the end. `found` gives what the search of a chain's **last piece** finds, keyed
 * by its whole path (`pathKey`), since a piece is searched with its path read as one object.
 */
function walk(
  found: Record<string, LinkCandidate<string>[]>,
  {
    limits = {},
    facts = SMALL,
    rejected = new Set<string>(),
  }: {
    limits?: Partial<ChainLimits>
    facts?: ParentFacts
    rejected?: ReadonlySet<string>
  } = {},
) {
  const one = new ChainWalk<string>('100', facts, { ...EXHAUSTIVE, ...limits }, rejected)
  const searched: string[] = []
  for (let chain = one.next(); chain; chain = one.next()) {
    const key = pathKey(chain)
    searched.push(key)
    one.offer(chain, found[key] ?? [])
  }
  expect(one.done).toBe(true)
  return { ...one.result(), searched }
}

describe('the parent rule (D1)', () => {
  it('is a nucleus, or enough chunks', () => {
    expect(isParent({ l2Chunks: 200 }, 200)).toBe(true)
    expect(isParent({ l2Chunks: 199 }, 200)).toBe(false)
    expect(isParent({ l2Chunks: 1, nucleus: true }, 200)).toBe(true)
    expect(isParent({ l2Chunks: null, nucleus: null }, 200)).toBe(false)
  })
})

describe('the estimate for a best chain', () => {
  it('is the benchmark’s share right at the score’s step', () => {
    expect(bestChainEstimate(0.05)).toBe(0)
    expect(bestChainEstimate(0.1)).toBeCloseTo(6 / 29)
    expect(bestChainEstimate(0.59)).toBeCloseTo(6 / 29)
    expect(bestChainEstimate(0.6)).toBeCloseTo(8 / 12)
    expect(bestChainEstimate(0.8)).toBe(1)
    expect(bestChainEstimate(NaN)).toBeUndefined()
  })

  it('never falls as the score rises', () => {
    const at = [0, 0.09, 0.1, 0.3, 0.6, 0.79, 0.8, 1].map((score) => bestChainEstimate(score)!)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })
})

describe('the walk', () => {
  it('does not search an orphan that is already a parent', () => {
    const result = walk({}, { facts: { l2Chunks: 5000 } })
    expect(result).toMatchObject({ chains: [], reason: 'already a parent', searches: 0 })
  })

  it('gives the best chains in score order, not in the order they were found', () => {
    const result = walk({
      // The orphan touches a parent weakly (0.1) and a small piece strongly (0.8)…
      '100': [big('900', 0.1), cand('201', 0.8)],
      // …and that piece touches another parent strongly: 0.72 beats the 0.1 found first.
      '100/201': [big('901', 0.9)],
    })
    expect(result.chains.map((chain) => chain.path)).toEqual([
      ['100', '201', '901'],
      ['100', '900'],
    ])
    const [best] = result.chains
    expect(best).toMatchObject({ orphan: '100', parent: '901', weakest: 0.8 })
    expect(best!.score).toBeCloseTo(0.72)
    expect(best!.links).toEqual([
      { from: '100', to: '201', conf: 0.8, refs: ['201'] },
      { from: '201', to: '901', conf: 0.9, refs: ['901'] },
    ])
    expect(result.reason).toBeUndefined()
  })

  it('stops once maxChains are proven best, leaving weaker chains unsearched', () => {
    const result = walk(
      {
        '100': [big('900', 0.9), cand('201', 0.5)],
        '100/201': [big('901', 0.9)],
      },
      { limits: { maxChains: 1 } },
    )
    expect(result.chains.map((chain) => chain.parent)).toEqual(['900'])
    // 0.9 finished is above the 0.5 partial, so 201 is never searched.
    expect(result.searched).toEqual(['100'])
  })

  it('searches best-first across pieces', () => {
    const result = walk({
      '100': [cand('201', 0.9), cand('202', 0.5)],
      '100/201': [cand('301', 0.4)],
      '100/202': [],
      '100/201/301': [],
    })
    // 201 (0.9), then 202 (0.5) before 301 (0.36).
    expect(result.searched).toEqual(['100', '100/201', '100/202', '100/201/301'])
    expect(result.reason).toBe('no candidates')
  })

  it('never goes back along its own path', () => {
    const result = walk({
      '100': [cand('201', 0.9)],
      '100/201': [cand('100', 0.9), cand('201', 0.9), big('900', 0.5)],
    })
    expect(result.chains.map((chain) => chain.path)).toEqual([['100', '201', '900']])
  })

  it('refuses organelles, candidates without conf, non-objects and unsized pieces', () => {
    const result = walk({
      '100': [
        cand('201', 0.9, { organelle: true }),
        cand('202', null),
        cand('203', 0),
        cand('0', 0.9),
        cand('LC4', 0.9),
        cand('204', 0.9, { l2Chunks: null }),
      ],
    })
    // Not "nothing nearby": a size lookup that failed for every candidate reads like this.
    expect(result).toMatchObject({ chains: [], reason: 'all refused', searches: 1 })
    expect(walk({ '100': [] }).reason).toBe('no candidates')
  })

  it('searches a piece once, by its best route, and takes one chain per parent', () => {
    const result = walk({
      // Two routes to 301, and from it a parent both 201 and 301 touch.
      '100': [cand('201', 0.9), cand('202', 0.8)],
      '100/201': [cand('301', 0.9), big('900', 0.1)],
      '100/202': [cand('301', 0.9)],
      '100/201/301': [big('900', 0.9)],
    })
    // 301 by 201 (0.81) before 202 (0.8); by 202 (0.72) it is reached already, never searched.
    expect(result.searched).toEqual(['100', '100/201', '100/201/301', '100/202'])
    expect(result.chains.map((chain) => chain.path)).toEqual([['100', '201', '301', '900']])
  })

  it('takes an unsized piece with a nucleus as a parent', () => {
    const result = walk({ '100': [cand('900', 0.5, { l2Chunks: null, nucleus: true })] })
    expect(result.chains.map((chain) => chain.parent)).toEqual(['900'])
  })

  it('reads a piece listed at two ends as one step, at its best conf, keeping every listing', () => {
    const result = walk({
      '100': [
        big('900', 0.2),
        { ...big('900', 0.6), ref: 'b' },
        { ...big('900', 0.4), ref: 'c' },
      ],
    })
    expect(result.chains).toHaveLength(1)
    expect(result.chains[0]!.score).toBeCloseTo(0.6)
    expect(result.chains[0]!.links[0]!.refs).toEqual(['b', 'c', '900'])
  })

  /** A rejected chain (phase 3) is passed over, and the walk goes on to the next best. */
  it('passes over a rejected chain, still finding maxChains', () => {
    const found = {
      '100': [big('900', 0.9), big('901', 0.5), big('902', 0.4), big('903', 0.3)],
    }
    const parents = (rejected: string[]) =>
      walk(found, { rejected: new Set(rejected) }).chains.map((chain) => chain.parent)
    expect(parents([])).toEqual(['900', '901', '902'])
    expect(parents(['100/900'])).toEqual(['901', '902', '903'])
    expect(walk({ '100': [big('900', 0.9)] }, { rejected: new Set(['100/900']) }).reason).toBe(
      'rejected',
    )
  })

  /** Review Orphans keeps a rejected chain on its row: the walk lists what it finds again apart. */
  it('lists the rejected chains it finds again apart, never counting them', () => {
    const found = {
      '100': [big('900', 0.9), big('901', 0.5), big('902', 0.4), big('903', 0.3)],
    }
    const result = walk(found, { rejected: new Set(['100/902', '100/900', '100/999']) })
    expect(result.chains.map((chain) => chain.parent)).toEqual(['901', '903'])
    // Best first; one never found (`100/999`) is not listed.
    expect(result.rejected?.map((chain) => chain.parent)).toEqual(['900', '902'])
    expect(walk(found).rejected).toBeUndefined()
    // Where only rejected chains were found, the reason still says so.
    const only = walk({ '100': [big('900', 0.9)] }, { rejected: new Set(['100/900']) })
    expect([only.reason, only.rejected?.length]).toEqual(['rejected', 1])
  })

  it('scores a piece by its best usable listing, ties kept in the order listed', () => {
    const result = walk({
      '100': [
        { ...big('900', Number.NaN), ref: 'nan' },
        { ...big('900', 0.5), ref: 'a' },
        { ...big('900', 0.5), ref: 'b' },
      ],
    })
    expect(result.chains[0]!.score).toBeCloseTo(0.5)
    expect(result.chains[0]!.links[0]!.refs).toEqual(['a', 'b', 'nan'])
  })

  it('takes one chain per parent even when read without draining next', () => {
    const one = new ChainWalk<string>('100', SMALL)
    one.offer(one.next()!, [cand('201', 0.9), big('900', 0.1)])
    one.offer(one.next()!, [big('900', 0.8)])
    // Only finished chains are left, so it is done without another `next`.
    expect(one.done).toBe(true)
    expect(one.result().chains.map((chain) => chain.path)).toEqual([['100', '201', '900']])
  })

  it('does not call the budget spent on a piece it would pass over', () => {
    const result = walk(
      {
        '100': [cand('201', 0.9), cand('202', 0.8)],
        '100/201': [cand('202', 0.95)],
        '100/201/202': [],
      },
      { limits: { maxSearches: 3 } },
    )
    // 202 by 201 (0.855) first; 202 by the orphan (0.8) is reached already.
    expect(result.searched).toEqual(['100', '100/201', '100/201/202'])
    expect(result.reason).toBe('no candidates')
  })

  it('says "all refused" only where nothing could be taken', () => {
    const found = { '100': [cand('201', 0.9), cand('202', 0.9, { organelle: true })] }
    expect(walk(found).reason).toBe('no candidates')
  })

  it('reads a piece’s facts from all its listings', () => {
    const result = walk({
      '100': [cand('900', 0.8, { nucleus: null }), cand('900', 0.5, { nucleus: true })],
    })
    expect(result.chains.map((chain) => chain.parent)).toEqual(['900'])
    const organelle = walk({
      '100': [cand('201', 0.8), cand('201', 0.5, { organelle: true })],
    })
    expect(organelle.reason).toBe('all refused')
  })

  it('searches at least once, however the limits are set', () => {
    const result = walk(
      { '100': [big('900', 0.5)] },
      { limits: { maxChains: 0, maxSearches: 0 } },
    )
    expect(result).toMatchObject({ searches: 1, chains: [{ parent: '900' }] })
  })

  it('breaks ties by path, not by the order found', () => {
    const one = walk({ '100': [big('902', 0.5), big('901', 0.5)] })
    const two = walk({ '100': [big('901', 0.5), big('902', 0.5)] })
    expect(one.chains.map((chain) => chain.parent)).toEqual(['901', '902'])
    expect(two.chains).toEqual(one.chains)
  })

  describe('says why it found nothing', () => {
    it('budget, keeping a chain it had already finished', () => {
      const found = {
        '100': [cand('201', 0.9), big('900', 0.1)],
        '100/201': [cand('301', 0.9)],
      }
      const result = walk(found, { limits: { maxSearches: 2 } })
      expect(result.searched).toEqual(['100', '100/201'])
      expect(result.chains.map((chain) => chain.parent)).toEqual(['900'])
      expect(walk(found, { limits: { maxSearches: 1 } }).chains).toHaveLength(1)
      expect(walk({ '100': [cand('201', 0.9)] }, { limits: { maxSearches: 1 } }).reason).toBe(
        'budget',
      )
    })

    it('too long: a piece at the last link must be a parent', () => {
      const found = {
        '100': [cand('201', 0.9)],
        '100/201': [cand('301', 0.9)],
        '100/201/301': [big('900', 0.9)],
      }
      expect(walk(found, { limits: { maxLinks: 3 } }).chains).toHaveLength(1)
      const short = walk(found, { limits: { maxLinks: 2 } })
      expect(short).toMatchObject({ chains: [], reason: 'too long' })
      // 301 would be the second link and not a parent: never searched.
      expect(short.searched).toEqual(['100', '100/201'])
    })

    it('below floor', () => {
      const result = walk({ '100': [big('900', 0.01)] }, { limits: { minScore: 0.05 } })
      expect(result).toMatchObject({ chains: [], reason: 'below floor' })
    })
  })

  describe('stops at a confident best chain (`stopScore`)', () => {
    const found = {
      '100': [big('900', 0.6), big('902', 0.2), cand('201', 0.5), cand('202', 0.7)],
      '100/202': [],
      '100/201': [big('901', 0.9)],
    }

    it('searching nothing more, its alternatives the chains already found', () => {
      const result = walk(found, { limits: { stopScore: 0.5 } })
      // 202 (0.7) is above the 0.6 chain and is searched first; 201 (0.5) never is.
      expect(result.searched).toEqual(['100', '100/202'])
      expect(result.chains.map((chain) => chain.parent)).toEqual(['900', '902'])
    })

    it('and searches on where the best chain is below it', () => {
      const result = walk(found, { limits: { stopScore: 0.7 } })
      expect(result.searched).toEqual(['100', '100/202', '100/201'])
      expect(result.chains.map((chain) => chain.parent)).toEqual(['900', '901', '902'])
    })

    it('never at 1, which is the off switch, even for a perfect chain', () => {
      const result = walk(
        { '100': [big('900', 1), cand('201', 1)], '100/201': [big('901', 1)] },
        { limits: { stopScore: 1 } },
      )
      expect(result.searched).toEqual(['100', '100/201'])
    })

    it('by default, at 0.5', () => {
      const one = new ChainWalk<string>('100', SMALL)
      const first = one.next()!
      one.offer(first, [big('900', 0.5), cand('201', 0.4)])
      expect(one.next()).toBeUndefined()
      expect(one.done).toBe(true)
      expect(one.result().searches).toBe(1)
    })
  })

  describe('paused at its best chain (`next(upTo)`)', () => {
    const found: Record<string, LinkCandidate<string>[]> = {
      '100': [big('900', 0.4), cand('201', 0.3), big('902', 0.1)],
      '100/201': [big('901', 0.9)],
    }
    /** Runs `one` until `next(upTo)` has nothing to ask, as the node runs a turn. */
    const turn = (one: ChainWalk<string>, upTo?: number) => {
      const searched: string[] = []
      for (let chain = one.next(upTo); chain; chain = one.next(upTo)) {
        searched.push(pathKey(chain))
        one.offer(chain, found[pathKey(chain)] ?? [])
      }
      return searched
    }

    it('lists the chain taken and nothing still queued, and is not done', () => {
      const one = new ChainWalk<string>('100', SMALL, EXHAUSTIVE)
      expect(turn(one, 1)).toEqual(['100'])
      expect(one.done).toBe(false)
      // 902 (0.1) is finished and queued, but 201 (0.3) may still beat it: not listed yet.
      expect(one.soFar().chains.map((chain) => chain.parent)).toEqual(['900'])
      expect(() => one.result()).toThrow('not done')
    })

    it('resumes to the chains one unbroken walk gives', () => {
      const one = new ChainWalk<string>('100', SMALL, EXHAUSTIVE)
      const searched = [...turn(one, 1), ...turn(one)]
      const whole = walk(found)
      expect(searched).toEqual(whole.searched)
      expect(one.result()).toEqual({ orphan: '100', chains: whole.chains, searches: 2 })
    })

    it('takes the chains that cost no search before it pauses', () => {
      const one = new ChainWalk<string>('100', SMALL, EXHAUSTIVE)
      const first = one.next(1)!
      // 902 (0.3) is above the only partial chain (0.2): proven second best with no search.
      one.offer(first, [big('900', 0.4), big('902', 0.3), cand('201', 0.2)])
      expect(one.next(1)).toBeUndefined()
      expect(one.done).toBe(false)
      expect(one.soFar().chains.map((chain) => chain.parent)).toEqual(['900', '902'])
    })

    it('is done, not paused, where the budget is spent', () => {
      const one = new ChainWalk<string>('100', SMALL, { ...EXHAUSTIVE, maxSearches: 1 })
      const first = one.next(1)!
      one.offer(first, [big('900', 0.4), cand('201', 0.3), big('902', 0.1)])
      expect(one.next(1)).toBeUndefined()
      expect(one.done).toBe(true)
      // As an unbroken walk out of budget gives: the best found, proven or not.
      expect(one.result().chains.map((chain) => chain.parent)).toEqual(['900', '902'])
    })

    it('is done at the pause where the walk has nothing more to ask', () => {
      const one = new ChainWalk<string>('100', SMALL, { ...EXHAUSTIVE, stopScore: 0.4 })
      turn(one, 1)
      expect(one.done).toBe(true)
      expect(one.result().chains.map((chain) => chain.parent)).toEqual(['900', '902'])
    })
  })

  it('asks for one search at a time, and only takes the answer to it', () => {
    const one = new ChainWalk<string>('100', SMALL)
    const first = one.next()!
    expect(one.next()).toBeUndefined()
    expect(one.done).toBe(false)
    expect(() => one.offer({ ...first }, [])).toThrow()
    expect(() => one.result()).toThrow()
    one.offer(first, [])
    expect(one.next()).toBeUndefined()
    expect(one.result()).toMatchObject({ chains: [], reason: 'no candidates' })
  })
})

/** A chain from its path, every link at `conf`. */
function chain(path: string[], conf = 0.5): Chain<string> {
  const links = path
    .slice(1)
    .map((to, i) => ({ from: path[i]!, to, conf, refs: [`${path[i]}>${to}`] }))
  return {
    orphan: path[0]!,
    path,
    links,
    parent: path[path.length - 1]!,
    score: conf ** links.length,
    weakest: conf,
  }
}

/** A tree's joins as `piece>onto`, in order. */
const joinsOf = (tree: { joins: ReadonlyMap<string, readonly { onto: string }[]> }) =>
  [...tree.joins].flatMap(([piece, joins]) => joins.map((join) => `${piece}>${join.onto}`))

describe('the trees Submit merges', () => {
  it('turns each chain around, rooted at the parent', () => {
    const { trees, conflicts } = parentTrees([chain(['1', '5', '900'])])
    expect(conflicts).toEqual([])
    expect(trees).toHaveLength(1)
    expect(trees[0]!.parent).toBe('900')
    expect([...trees[0]!.joins]).toEqual([
      ['1', [{ onto: '5', refs: ['1>5'] }]],
      ['5', [{ onto: '900', refs: ['5>900'] }]],
    ])
  })

  it('makes one tree of every orphan on a parent, a shared link one join', () => {
    const better = chain(['1', '5', '900'], 0.9)
    const { trees } = parentTrees([chain(['2', '5', '900']), better])
    expect(trees).toHaveLength(1)
    // The better chain first, whatever the order of accepts.
    expect(trees[0]!.chains[0]).toBe(better)
    expect(joinsOf(trees[0]!)).toEqual(['1>5', '5>900', '2>5'])
    // The shared link's contact, listed by both chains, kept once.
    expect(trees[0]!.joins.get('5')).toEqual([{ onto: '900', refs: ['5>900'] }])
  })

  it('keeps every piece a piece can be merged onto, for piecesOf to choose', () => {
    // 6 hangs on 5 in one chain and on 900 in the other, the better (shorter) chain's first.
    const { trees } = parentTrees([chain(['1', '6', '5', '900']), chain(['2', '6', '900'])])
    expect(trees[0]!.joins.get('6')!.map((join) => join.onto)).toEqual(['900', '5'])
  })

  it('refuses chains that would join two parents, and keeps the rest', () => {
    const { trees, conflicts } = parentTrees([
      chain(['1', '5', '900']),
      chain(['2', '5', '901']),
      chain(['3', '7', '902']),
    ])
    expect(trees.map((tree) => tree.parent)).toEqual(['902'])
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.parents).toEqual(['900', '901'])
    expect(conflicts[0]!.chains.map((one) => one.orphan).sort()).toEqual(['1', '2'])
  })

  it('refuses a chain that passes through another chain’s parent', () => {
    const { trees, conflicts } = parentTrees([chain(['1', '900']), chain(['2', '900', '901'])])
    // Both: the chain ending at 900 would build the tree the other carries into 901.
    expect(conflicts.map((one) => one.chains.map((c) => c.orphan).sort())).toEqual([['1', '2']])
    expect(conflicts[0]!.parents).toEqual(['900', '901'])
    expect(trees).toEqual([])
  })

  it('does not hold back a chain that shares only its parent with a conflict', () => {
    const { trees, conflicts } = parentTrees([
      chain(['1', '5', '900']),
      chain(['2', '6', '900']),
      chain(['3', '6', '901']),
    ])
    expect(trees.map((tree) => [tree.parent, tree.chains.map((c) => c.orphan)])).toEqual([
      ['900', ['1']],
    ])
    expect(conflicts[0]!.chains.map((c) => c.orphan).sort()).toEqual(['2', '3'])
  })

  it('makes one tree of chains to one parent that share no piece', () => {
    const { trees } = parentTrees([chain(['1', '5', '900']), chain(['2', '6', '900'])])
    expect(trees).toHaveLength(1)
    expect(joinsOf(trees[0]!)).toEqual(['1>5', '5>900', '2>6', '6>900'])
  })

  it('joins chains that touch only through a later piece', () => {
    // 1 and 2 meet at 6, not at their orphans or first pieces.
    const { trees, conflicts } = parentTrees([
      chain(['1', '5', '6', '900']),
      chain(['2', '6', '901']),
    ])
    expect(trees).toEqual([])
    expect(conflicts[0]!.parents).toEqual(['900', '901'])
  })

  it('lists a contact two walks built apart once, by the key given', () => {
    const one = chain(['1', '5', '900'])
    const two = chain(['2', '5', '900'])
    // Each walk made its own object for the 5 → 900 contact.
    const asObjects = (list: Chain<string>) => ({
      ...list,
      links: list.links.map((link) => ({ ...link, refs: link.refs.map((ref) => ({ ref })) })),
    })
    const { trees } = parentTrees([asObjects(one), asObjects(two)], (contact) => contact.ref)
    expect(trees[0]!.joins.get('5')![0]!.refs).toEqual([{ ref: '5>900' }])
  })

  it('orders the trees by parent, whatever order the chains were accepted in', () => {
    const chains = [chain(['1', '903']), chain(['2', '901']), chain(['3', '902'])]
    const parents = (list: Chain<string>[]) =>
      parentTrees(list).trees.map((tree) => tree.parent)
    expect(parents(chains)).toEqual(['901', '902', '903'])
    expect(parents([...chains].reverse())).toEqual(['901', '902', '903'])
  })
})
