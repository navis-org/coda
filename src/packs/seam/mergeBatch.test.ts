/**
 * The batch behind Merge, against a fake segmentation (`BatchServices`): a map from supervoxel to
 * root that a merge really changes, so each per-merge check reads what the merges before it did.
 * One test runs the live reads and the writer over a stubbed `fetch`, for the requests themselves;
 * nothing here reaches a server (`src/test/writeGuard.ts`).
 *
 * What is pinned is the plan doc's phase 5: the check before each merge at the server's now, the
 * three ways it answers, the check after, what a lost reply becomes, and that the first failure
 * stops everything after it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetCredentials } from '../../data/cave/credentials'
import type { ConfirmedMerge, EditOutcome } from '../../data/cave/edits'
import { parseGrapheneSource } from '../../data/cave/graphene'
import type { GraphLayout } from '../../data/cave/graphLayout'
import type { BatchServices } from './mergeBatch'
import { MERGES_IN_FLIGHT, prepareBatch } from './mergeBatch'
import type { PlannedMerge, ReadyPlan } from './mergePlan'
import type { MergeProgress, MergeRecordEntry } from './mergeRecord'
import type { Candidate, QueueTip } from './reviewQueue'

/** One neuron's batch: `prepareBatch` with one part. */
const prepareMerges = (
  plan: ReadyPlan,
  merges: readonly PlannedMerge[],
  options: typeof AS,
  services?: BatchServices,
) => prepareBatch([{ plan, merges }], options, services)

const GRAPHENE = parseGrapheneSource(
  'graphene://https://cave.example.org/segmentation/table/test_table',
)!
const AS = { deployment: 'https://global.example.org', token: 'test-token' }
const NEURON = '100'

/** Eight bits of layer, as FlyWire's and Aedes' tables have: a supervoxel's top byte is 1. */
const LAYOUT: GraphLayout = {
  layerBits: 8,
  bitsPerAxis: new Map([[1, 10]]),
  baseMip: 0,
  baseResolutionNm: [8, 8, 40],
}
/** Supervoxel `n`: layer 1, so the batch's check takes it for one. */
const SV = (n: string) => String((1n << 56n) + BigInt(n))

function candidate(id: string): Candidate {
  return {
    candidateId: id,
    rank: 1,
    geoRank: 1,
    volumeUm3: 1,
    l2Chunks: 2,
    minDistUm: 0.1,
    contactNm: [1, 2, 3],
    pCand: 0.5,
    conf: 0.5,
    shown: true,
  }
}

/** Piece `n` (7, 8, 9): neuron supervoxel `n1`, its own `n2`, at tip `n`. */
/** A row's tip, which these tests do not read. */
const TIP = {} as QueueTip

function merge(root: string): PlannedMerge {
  const used = { neuronId: NEURON, endUid: Number(root), candidate: candidate(root), tip: TIP }
  return {
    candidateRoot: root,
    rows: [used],
    used,
    neuron: { supervoxel: SV(`${root}1`), positionNm: [1, 2, 3] },
    candidate: { supervoxel: SV(`${root}2`), positionNm: [4, 5, 6] },
    joinsNeuron: false,
    auto: false,
  }
}

const PLAN: ReadyPlan = {
  ok: true,
  datastack: 'test',
  graphene: GRAPHENE,
  reviewedRoot: NEURON,
  currentRoot: NEURON,
  layout: LAYOUT,
  merges: ['7', '8', '9'].map(merge),
  rejected: [],
}

/** Supervoxel → root, as the server has it. Each piece's supervoxels start in their own roots. */
function segmentation() {
  const rootOf = new Map<string, string>()
  for (const root of ['7', '8', '9']) {
    rootOf.set(SV(`${root}1`), NEURON)
    rootOf.set(SV(`${root}2`), root)
  }
  let minted = 200
  const sent: ConfirmedMerge[] = []
  const reads: string[][] = []
  /** Join the two supervoxels' roots under a new one, as the server does. */
  const join = (merge: ConfirmedMerge): string => {
    const a = rootOf.get(merge.neuron.supervoxel)
    const b = rootOf.get(merge.candidate.supervoxel)
    const joined = String(++minted)
    for (const [sv, root] of rootOf) if (root === a || root === b) rootOf.set(sv, joined)
    return joined
  }
  const services: BatchServices = {
    roots: async (_, supervoxels) => {
      reads.push([...supervoxels])
      return supervoxels.map((sv) => rootOf.get(sv) ?? '0')
    },
    send: async (merge) => {
      sent.push(merge)
      const joined = join(merge)
      return { kind: 'done', operationId: `op${minted}`, newRootIds: [joined] }
    },
  }
  return { rootOf, sent, reads, services, join }
}

/** Run a batch, keeping what it said. */
async function run(
  services?: BatchServices,
  merges: readonly PlannedMerge[] = PLAN.merges,
  stopAfter = Infinity,
) {
  const record: MergeRecordEntry[] = []
  const progress = new Map<string, MergeProgress>()
  const stillOut: Promise<MergeRecordEntry | undefined>[] = []
  let asked = 0
  const result = await prepareMerges(PLAN, merges, AS, services).run({
    progress: (id, p) => progress.set(id, p),
    record: (entry) => record.push(entry),
    stopRequested: () => asked++ >= stopAfter,
    stillOut: (answer) => stillOut.push(answer),
  })
  const outcomes = record.map((e) => [e.candidateRoot, e.outcome])
  const states = [...progress].map(([id, p]) => [id, p.state])
  return { result, record, outcomes, states, stillOut }
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetCredentials()
})

describe('runMerges', () => {
  it('merges in order, each checked against the root the last one made', async () => {
    const world = segmentation()
    const { result, record, outcomes } = await run(world.services)
    expect(result).toEqual({ state: 'done', currentRoots: new Map([[NEURON, '203']]) })
    expect(outcomes).toEqual([
      ['7', 'merged'],
      ['8', 'merged'],
      ['9', 'merged'],
    ])
    // Each merge was made into the root the one before made, and says which.
    expect(record.map((e) => e.neuronRoot)).toEqual([NEURON, '201', '202'])
    expect(record.map((e) => (e.outcome === 'merged' ? e.newRoot : ''))).toEqual([
      '201',
      '202',
      '203',
    ])
    expect(record[0]).toMatchObject({
      deployment: AS.deployment,
      datastack: 'test',
      reviewedRoot: NEURON,
      endUid: 7,
      operationId: 'op201',
      neuron: { supervoxel: SV('71') },
      candidate: { supervoxel: SV('72') },
    })
    // A check before and after each merge, both ends each time.
    expect(world.reads).toEqual([
      [SV('71'), SV('72')],
      [SV('71'), SV('72')],
      [SV('81'), SV('82')],
      [SV('81'), SV('82')],
      [SV('91'), SV('92')],
      [SV('91'), SV('92')],
    ])
    // What was sent is the confirmation, frozen: the caller's objects cannot change it.
    expect(world.sent.map((m) => m.candidate.supervoxel)).toEqual([
      SV('72'),
      SV('82'),
      SV('92'),
    ])
    expect(world.sent.every((m) => Object.isFrozen(m) && Object.isFrozen(m.neuron))).toBe(true)
  })

  it('sends only the merges handed to it', async () => {
    const world = segmentation()
    const { outcomes } = await run(world.services, [PLAN.merges[2]!])
    expect(outcomes).toEqual([['9', 'merged']])
    expect(world.sent).toHaveLength(1)
  })

  it('records a piece already in the neuron, sends nothing for it, and goes on', async () => {
    const world = segmentation()
    // Piece 7 is under the neuron's root before the batch starts.
    world.rootOf.set(SV('72'), NEURON)
    const { result, outcomes } = await run(world.services)
    expect(outcomes).toEqual([
      ['7', 'already-merged'],
      ['8', 'merged'],
      ['9', 'merged'],
    ])
    expect(result).toEqual({ state: 'done', currentRoots: new Map([[NEURON, '202']]) })
    expect(world.sent.map((m) => m.candidate.supervoxel)).toEqual([SV('82'), SV('92')])

    const again = segmentation()
    again.services.send = async (m) => {
      again.sent.push(m)
      const joined = again.join(m)
      // The first merge also brings piece 8 in, as a merge that bridges two pieces can.
      if (m.candidate.supervoxel === SV('72')) again.rootOf.set(SV('82'), joined)
      return { kind: 'done', operationId: 'op', newRootIds: [joined] }
    }
    const second = await run(again.services)
    expect(second.outcomes).toEqual([
      ['7', 'merged'],
      ['8', 'already-merged'],
      ['9', 'merged'],
    ])
    expect(again.sent.map((m) => m.candidate.supervoxel)).toEqual([SV('72'), SV('92')])
  })

  it('does not send a piece edited since the plan, and goes on with the rest', async () => {
    const world = segmentation()
    world.rootOf.set(SV('82'), '88')
    const { result, outcomes, record } = await run(world.services)
    expect(outcomes).toEqual([
      ['7', 'merged'],
      ['8', 'not-sent'],
      ['9', 'merged'],
    ])
    expect(record[1]!.message).toContain('88')
    expect(result.state).toBe('done')
    expect(world.sent).toHaveLength(2)
  })

  /** A graph flagged read-only answers success and keeps nothing; so can a race. */
  it('records a merge the roots do not show as made, and stops', async () => {
    const world = segmentation()
    world.services.send = async (m) => {
      world.sent.push(m)
      const joined = world.join(m)
      // Somebody else's merge lands right after ours: the pieces are not under the root we made.
      for (const [sv, root] of world.rootOf) if (root === joined) world.rootOf.set(sv, '999')
      return { kind: 'done', operationId: 'op', newRootIds: [joined] }
    }
    const { result, record, states } = await run(world.services)
    expect(record).toEqual([
      expect.objectContaining({ outcome: 'merged', newRoot: '201', neuronRoot: NEURON }),
    ])
    expect(record[0]!.message).toContain('under 999 and 999')
    // The record says merged, so the neuron's root is the one the server named.
    expect(result).toMatchObject({ state: 'failed', currentRoots: new Map([[NEURON, '201']]) })
    expect(states).toEqual([
      ['7', 'merged'],
      ['8', 'not-sent'],
      ['9', 'not-sent'],
    ])
    expect(world.sent).toHaveLength(1)
  })

  /**
   * A read-only graph answers success and keeps nothing, so both ends read fine and unmoved: the
   * server's word is not taken (audit of 77c0625, 2026-11-16), and the next plan settles it.
   */
  it('records a merge whose ends did not move as unknown, operation id in the message', async () => {
    const world = segmentation()
    world.services.send = async (m) => {
      world.sent.push(m)
      return { kind: 'done', operationId: '4217', newRootIds: ['201'] }
    }
    const { result, record } = await run(world.services)
    expect(record.map((e) => e.outcome)).toEqual(['unknown'])
    expect(record[0]).toMatchObject({ operationId: '4217' })
    expect(record[0]!.message).toContain('operation 4217')
    expect(result).toMatchObject({ state: 'failed', currentRoots: new Map([[NEURON, NEURON]]) })
  })

  it('stops when somebody else has edited the neuron, sending nothing more', async () => {
    const world = segmentation()
    for (const sv of [SV('81'), SV('91')]) world.rootOf.set(sv, '555')
    const { result, outcomes, record } = await run(world.services)
    expect(outcomes).toEqual([
      ['7', 'merged'],
      ['8', 'not-sent'],
    ])
    expect(record[1]).toMatchObject({ neuronRoot: '201' })
    expect(record[1]!.message).toContain('somebody else edited it')
    expect(result).toMatchObject({ state: 'failed', currentRoots: new Map([[NEURON, '201']]) })
    expect(world.sent).toHaveLength(1)
  })

  it('stops at a refusal, recorded with the server’s status', async () => {
    const world = segmentation()
    world.services.send = async (m) => {
      world.sent.push(m)
      return {
        kind: 'refused',
        status: 400,
        message: 'Supervoxels must belong to different objects.',
      }
    }
    const { result, record, states } = await run(world.services)
    expect(record).toHaveLength(1)
    expect(record[0]).toMatchObject({ outcome: 'failed', status: 400 })
    expect(result).toMatchObject({ state: 'failed', currentRoots: new Map([[NEURON, NEURON]]) })
    expect(result.message).toContain('Supervoxels must belong to different objects.')
    expect(states.slice(1)).toEqual([
      ['8', 'not-sent'],
      ['9', 'not-sent'],
    ])
    expect(world.sent).toHaveLength(1)
  })

  describe('a lost reply', () => {
    const lost = (world: ReturnType<typeof segmentation>, merged: boolean) => {
      world.services.send = async (m): Promise<EditOutcome> => {
        world.sent.push(m)
        if (merged) world.join(m)
        return { kind: 'unknown', message: '502 Bad Gateway' }
      }
    }

    /**
     * Both ends under one new root may be somebody else's edit landing in the same seconds: only
     * the plan's `settle`, which asks what they were under just before, tells the two apart
     * (audit of 77c0625, 2026-11-16). So the batch adopts nothing, and stops.
     */
    it('is unknown even where the roots show a merge, and stops the batch', async () => {
      const world = segmentation()
      lost(world, true)
      const { result, record, stillOut } = await run(world.services)
      expect(record.map((e) => e.outcome)).toEqual(['unknown'])
      expect(record[0]!.message).toContain('The next Submit checks')
      expect(result).toMatchObject({
        state: 'failed',
        currentRoots: new Map([[NEURON, NEURON]]),
      })
      expect(world.sent).toHaveLength(1)
      // Answered, if not usefully: nothing is still out.
      expect(stillOut).toEqual([])
    })

    /** A reply lost to a proxy's timeout can come back while the server is still writing. */
    it('is unknown where the roots have not moved: the merge can still land', async () => {
      const world = segmentation()
      lost(world, false)
      const { result, record } = await run(world.services)
      expect(record.map((e) => e.outcome)).toEqual(['unknown'])
      expect(record[0]!.message).toContain('had not moved')
      expect(result).toMatchObject({
        state: 'failed',
        currentRoots: new Map([[NEURON, NEURON]]),
      })
    })

    it('is unknown, never a merge into no object, where both ends read as root 0', async () => {
      const world = segmentation()
      lost(world, false)
      const read = world.services.roots
      let reads = 0
      world.services.roots = (g, s) =>
        ++reads === 2 ? Promise.resolve(['0', '0']) : read(g, s)
      const { result, record } = await run(world.services)
      expect(record.map((e) => e.outcome)).toEqual(['unknown'])
      expect(result.currentRoots.get(NEURON)).toBe(NEURON)
    })

    it('is unknown where the roots cannot be read', async () => {
      const world = segmentation()
      lost(world, true)
      const read = world.services.roots
      let reads = 0
      world.services.roots = (g, s) =>
        ++reads === 2 ? Promise.reject(new Error('timed out')) : read(g, s)
      const { result, record } = await run(world.services)
      expect(record.map((e) => e.outcome)).toEqual(['unknown'])
      expect(record[0]!.message).toContain('timed out')
      expect(result.state).toBe('failed')
    })

    /** A merge nobody answers: the batch stops waiting, never sends it again, and asks the roots. */
    it('is what no answer becomes, after the send time limit', async () => {
      const world = segmentation()
      world.services.send = (m) => {
        world.sent.push(m)
        return new Promise(() => {})
      }
      world.services.sendTimeoutMs = 5
      const { result, record, stillOut } = await run(world.services)
      expect(record.map((e) => e.outcome)).toEqual(['unknown'])
      expect(record[0]!.message).toContain('no answer')
      expect(result.state).toBe('failed')
      expect(world.sent).toHaveLength(1)
      // Handed on still out, after its `unknown` was recorded.
      expect(stillOut).toHaveLength(1)
    })

    /** Handed on before anything can throw, so Submit is held even where the batch then fails. */
    it('hands a merge still out on before recording, which may throw', async () => {
      const world = segmentation()
      world.services.send = () => new Promise(() => {})
      world.services.sendTimeoutMs = 5
      const handed: unknown[] = []
      const batch = prepareMerges(PLAN, PLAN.merges, AS, world.services)
      await expect(
        batch.run({
          progress: () => {},
          record: () => {
            throw new Error('The card is no longer on screen, so this could not be recorded.')
          },
          stopRequested: () => false,
          stillOut: (answer) => handed.push(answer),
        }),
      ).rejects.toThrow(/no longer on screen/)
      expect(handed).toHaveLength(1)
    })

    /** The answer that comes after all: what the caller records, operation id and all. */
    it.each<[string, EditOutcome, Partial<MergeRecordEntry> | undefined]>([
      [
        'a merge',
        { kind: 'done', operationId: '4217', newRootIds: ['201'] },
        { outcome: 'merged', newRoot: '201', operationId: '4217', neuronRoot: NEURON },
      ],
      [
        'a refusal',
        { kind: 'refused', status: 400, message: 'no' },
        { outcome: 'failed', status: 400 },
      ],
      ['nothing either way', { kind: 'unknown', message: '502' }, undefined],
    ])('hands on the late answer as %s', async (_, answer, entry) => {
      const world = segmentation()
      let answerNow: (outcome: EditOutcome) => void = () => {}
      world.services.send = (m) => {
        world.sent.push(m)
        return new Promise((resolve) => (answerNow = resolve))
      }
      world.services.sendTimeoutMs = 5
      const { stillOut } = await run(world.services)
      answerNow(answer)
      const late = await stillOut[0]
      if (entry === undefined) expect(late).toBeUndefined()
      else {
        expect(late).toMatchObject({ ...entry, candidateRoot: '7', datastack: 'test' })
        expect(late!.message).toContain('after the batch had stopped waiting')
      }
    })

    it('is what a throwing writer is read as, never “not sent”', async () => {
      const world = segmentation()
      world.services.send = async () => {
        throw new Error('boom')
      }
      const { record } = await run(world.services)
      expect(record.map((e) => e.outcome)).toEqual(['unknown'])
      expect(record[0]!.message).toContain('boom')
    })
  })

  it('stops where a check cannot be read, recording nothing and sending nothing', async () => {
    const world = segmentation()
    world.services.roots = () => Promise.reject(new Error('503'))
    const { result, record, states } = await run(world.services)
    expect(record).toEqual([])
    expect(world.sent).toEqual([])
    expect(result).toMatchObject({ state: 'failed', currentRoots: new Map([[NEURON, NEURON]]) })
    expect(states.every(([, state]) => state === 'not-sent')).toBe(true)
  })

  it('takes a short root answer as no answer', async () => {
    const world = segmentation()
    world.services.roots = async () => [NEURON]
    const { result } = await run(world.services)
    expect(result.message).toContain('answered 1 of 2')
    expect(world.sent).toEqual([])
  })

  /** What is checked, sent and recorded is taken at Merge, never read from the caller's objects. */
  it('reads what it was prepared with, not the plan’s objects as they are now', async () => {
    const world = segmentation()
    const merges = [{ ...merge('7') }]
    const plan = { ...PLAN, merges }
    const batch = prepareMerges(plan, merges, AS, world.services)
    const held = merges[0] as { neuron: unknown; candidateRoot: string; used: unknown }
    held.neuron = { supervoxel: SV('81'), positionNm: [9, 9, 9] }
    held.candidateRoot = '8'
    held.used = { endUid: 99, candidate: candidate('8') }
    ;(plan as { reviewedRoot: string }).reviewedRoot = '555'
    const record: MergeRecordEntry[] = []
    await batch.run({
      progress: () => {},
      record: (entry) => record.push(entry),
      stopRequested: () => false,
      stillOut: () => {},
    })
    expect(world.reads[0]).toEqual([SV('71'), SV('72')])
    expect(world.sent[0]!.neuron.supervoxel).toBe(SV('71'))
    expect(record[0]).toMatchObject({
      reviewedRoot: NEURON,
      candidateRoot: '7',
      endUid: 7,
      outcome: 'merged',
      neuron: { supervoxel: SV('71') },
    })
  })

  it('stops before the next merge when asked, and says so', async () => {
    const world = segmentation()
    const { result, outcomes, states } = await run(world.services, PLAN.merges, 1)
    expect(outcomes).toEqual([['7', 'merged']])
    expect(result).toMatchObject({ state: 'stopped', currentRoots: new Map([[NEURON, '201']]) })
    expect(states.slice(1)).toEqual([
      ['8', 'not-sent'],
      ['9', 'not-sent'],
    ])
  })
})

/**
 * A neuron grown piece by piece: piece 9 was accepted on piece 7, so its neuron end is a
 * supervoxel of 7 — not of the neuron — until 7 is merged (`PlannedMerge.needs`).
 */
describe('a merge made onto a piece that is merged too', () => {
  const onto7: PlannedMerge = {
    ...merge('9'),
    used: { neuronId: '7', endUid: 9, candidate: candidate('9'), tip: TIP },
    parent: '7',
    needs: '7',
  }
  const TREE: ReadyPlan = { ...PLAN, merges: [PLAN.merges[0]!, onto7] }
  /** As `segmentation`, with 9's neuron end under piece 7, where the anchor found it. */
  const grown = () => {
    const world = segmentation()
    world.rootOf.set(SV('91'), '7')
    return world
  }
  const runTree = async (services: BatchServices, merges = TREE.merges, plan = TREE) => {
    const record: MergeRecordEntry[] = []
    const states: [string, string][] = []
    const result = await prepareMerges(plan, merges, AS, services).run({
      progress: (id, p) => states.push([id, p.state]),
      record: (entry) => record.push(entry),
      stopRequested: () => false,
      stillOut: () => {},
    })
    const outcomes = Object.fromEntries(record.map((e) => [e.candidateRoot, e.outcome]))
    return { result, record, states, outcomes }
  }

  /** From the tips in: 9 joins 7 short of the neuron, and the two go in with 7's merge. */
  it('joins it to that piece first, then takes the two into the neuron as one', async () => {
    const world = grown()
    const { result, record, states } = await runTree(world.services)
    expect(result).toEqual({ state: 'done', currentRoots: new Map([[NEURON, '202']]) })
    expect(record.map((e) => [e.candidateRoot, e.outcome, e.neuronRoot])).toEqual([
      ['9', 'merged', '7'],
      ['7', 'merged', NEURON],
    ])
    // 7's end was checked against the root it had with 9 on it.
    expect(record[1]).toMatchObject({ candidateRootAt: '201', newRoot: '202' })
    expect(record[0]!.candidateRootAt).toBeUndefined()
    // The record says which piece it was accepted on; the neuron's own has nothing to say.
    expect(record.map((e) => e.parentRoot)).toEqual(['7', undefined])
    // Joined, and merged once its group is in the neuron.
    expect(states.filter(([id]) => id === '9').map(([, state]) => state)).toEqual([
      'waiting',
      'sending',
      'sending',
      'joined',
      'merged',
    ])
    expect(world.sent).toHaveLength(2)
  })

  /** 7 was edited since the plan, by somebody else: neither it nor 9 is sent, and 8 goes on. */
  it('does not send it where that piece was edited, says so, and goes on', async () => {
    const world = grown()
    world.rootOf.set(SV('72'), '77')
    world.rootOf.set(SV('91'), '77')
    const trio: ReadyPlan = { ...TREE, merges: [...TREE.merges, PLAN.merges[1]!] }
    const { result, record, outcomes } = await runTree(world.services, trio.merges, trio)
    expect(outcomes).toEqual({ 7: 'not-sent', 8: 'merged', 9: 'not-sent' })
    expect(record.find((e) => e.candidateRoot === '9')!.message).toBe(
      'The pieces it is merged onto are now 77, not 7: somebody else edited them. Not sent.',
    )
    expect(result.state).toBe('done')
    expect(world.sent.map((sent) => sent.candidate.supervoxel)).toEqual([SV('82')])
  })

  /** A piece somebody else joined to another since the plan is a piece edited since it. */
  it('does not merge onto a piece somebody else joined to another since the plan', async () => {
    const world = segmentation()
    world.rootOf.set(SV('72'), '8')
    world.rootOf.set(SV('91'), '8')
    const plan: ReadyPlan = { ...PLAN, merges: [PLAN.merges[1]!, PLAN.merges[0]!, onto7] }
    const { outcomes } = await runTree(world.services, plan.merges, plan)
    expect(outcomes).toEqual({ 7: 'already-merged', 8: 'merged', 9: 'not-sent' })
  })

  /**
   * 9's merge point is on the neuron itself, so nothing about the roots stops it — but it was
   * accepted as a continuation of 7, and 7 was not merged.
   */
  it('does not send a piece whose own end is on the neuron when the piece it continues was not merged', async () => {
    const world = segmentation()
    world.rootOf.set(SV('72'), '77')
    const after7: PlannedMerge = { ...merge('9'), parent: '7' }
    const plan: ReadyPlan = { ...PLAN, merges: [PLAN.merges[0]!, after7] }
    const record: MergeRecordEntry[] = []
    await prepareMerges(plan, plan.merges, AS, world.services).run({
      progress: () => {},
      record: (entry) => record.push(entry),
      stopRequested: () => false,
      stillOut: () => {},
    })
    expect(record.map((e) => [e.candidateRoot, e.outcome])).toEqual([
      ['7', 'not-sent'],
      ['9', 'not-sent'],
    ])
    expect(world.sent).toEqual([])
    // And a list that leaves 7 out is refused before anything is read.
    expect(() => prepareMerges(plan, [after7], AS, world.services)).toThrow(
      /is made onto 7, which is not merged before it/,
    )
  })

  it('refuses, before anything is sent, a merge whose piece is not merged before it', () => {
    const world = grown()
    // The piece it is made onto is left out, and then listed after it.
    expect(() => prepareMerges(TREE, [onto7], AS, world.services)).toThrow(
      /is made onto 7, which is not merged before it/,
    )
    expect(() => prepareMerges(TREE, [onto7, TREE.merges[0]!], AS, world.services)).toThrow(
      /is made onto 7, which is not merged before it/,
    )
    expect(world.sent).toEqual([])
    expect(world.reads).toEqual([])
  })
})

/**
 * Merges on different roots go side by side, up to `MERGES_IN_FLIGHT` (user, 2026-11-20), from
 * the tips in; a root is never in two merges at once.
 */
describe('side by side', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

  /** A plan from `parentOf` (piece → the piece it is accepted on; none is the neuron). */
  function treePlan(parentOf: Record<string, string | undefined>): ReadyPlan {
    const merges = Object.entries(parentOf).map(([id, parent]): PlannedMerge => {
      const base = merge(id)
      if (parent === undefined) return base
      const used = { ...base.used, neuronId: parent }
      return { ...base, used, rows: [used], parent, needs: parent }
    })
    return { ...PLAN, merges }
  }

  /** A server that answers each read and merge a moment later, counting what is out. */
  function slowWorld(parentOf: Record<string, string | undefined>) {
    const rootOf = new Map<string, string>()
    for (const [id, parent] of Object.entries(parentOf)) {
      rootOf.set(SV(`${id}1`), parent ?? NEURON)
      rootOf.set(SV(`${id}2`), id)
    }
    let minted = 200
    let out = 0
    let most = 0
    /** Roots in a merge right now: never one twice. */
    const busy = new Set<string>()
    let clash = false
    const order: string[] = []
    const services: BatchServices = {
      roots: async (_, supervoxels) => {
        await tick()
        return supervoxels.map((sv) => rootOf.get(sv) ?? '0')
      },
      send: async (m) => {
        const pair = [rootOf.get(m.neuron.supervoxel)!, rootOf.get(m.candidate.supervoxel)!]
        if (pair.some((root) => busy.has(root))) clash = true
        for (const root of pair) busy.add(root)
        most = Math.max(most, ++out)
        await tick()
        const joined = String(++minted)
        for (const [sv, root] of rootOf) if (pair.includes(root)) rootOf.set(sv, joined)
        for (const root of pair) busy.delete(root)
        out -= 1
        order.push(m.candidate.supervoxel)
        return { kind: 'done', operationId: `op${minted}`, newRootIds: [joined] }
      },
    }
    return { rootOf, services, most: () => most, clash: () => clash, order }
  }

  const runPlan = async (
    plan: ReadyPlan,
    services: BatchServices,
    stopRequested = () => false,
  ) => {
    const record: MergeRecordEntry[] = []
    const progress = new Map<string, MergeProgress>()
    const result = await prepareMerges(plan, plan.merges, AS, services).run({
      progress: (id, p) => progress.set(id, p),
      record: (entry) => record.push(entry),
      stopRequested,
      stillOut: () => {},
    })
    return { result, record, progress }
  }

  // Two branches off the neuron, two deep: 11 ← 12 and 21 ← 22.
  const TWO = { 11: undefined, 12: '11', 21: undefined, 22: '21' }

  it('merges two branches at once, the tips first, and never a root twice', async () => {
    const world = slowWorld(TWO)
    const { result, record } = await runPlan(treePlan(TWO), world.services)
    expect(result.state).toBe('done')
    expect(world.most()).toBe(2)
    expect(world.clash()).toBe(false)
    expect(record.every((e) => e.outcome === 'merged')).toBe(true)
    // The tips joined short of the neuron, both before either branch went in.
    expect(world.order.slice(0, 2).sort()).toEqual([SV('122'), SV('222')])
    // Everything ends under the neuron's last root.
    expect(new Set(world.rootOf.values())).toEqual(new Set([result.currentRoots.get(NEURON)]))
    expect(record.at(-1)).toMatchObject({ newRoot: result.currentRoots.get(NEURON) })
  })

  /** Review Orphans' Submit: a plan per parent, one pool for all (user, 2026-12-05). */
  describe('several neurons', () => {
    const NEURONS = [NEURON, '300', '400']
    /** Neuron `n` gets a chain of three pieces, `n1` ← `n2` ← `n3`, each one onto the last. */
    function chains() {
      const tree: Record<string, string | undefined> = {}
      const plans = NEURONS.map((neuron, at) => {
        const ids = [1, 2, 3].map((k) => `${at + 1}${k}`)
        const own: Record<string, string | undefined> = {}
        ids.forEach((id, k) => (own[id] = tree[id] = k === 0 ? undefined : ids[k - 1]))
        const plan = treePlan(own)
        const merges = plan.merges.map((m) => {
          if (m.parent !== undefined) return m
          const used = { ...m.used, neuronId: neuron }
          return { ...m, used, rows: [used] }
        })
        return { ...plan, reviewedRoot: neuron, currentRoot: neuron, merges }
      })
      const world = slowWorld(tree)
      // Each chain's first piece touches its own neuron.
      NEURONS.forEach((neuron, at) => world.rootOf.set(SV(`${at + 1}11`), neuron))
      return { plans, world }
    }

    it('merges every neuron’s chain side by side, each into its own neuron', async () => {
      const { plans, world } = chains()
      const record: MergeRecordEntry[] = []
      const result = await prepareBatch(
        plans.map((plan) => ({ plan, merges: plan.merges })),
        AS,
        world.services,
      ).run({
        progress: () => {},
        record: (entry) => record.push(entry),
        stopRequested: () => false,
        stillOut: () => {},
      })
      expect(result.state).toBe('done')
      // A chain of three keeps two out (its middle piece is in both its other merges): three
      // chains, six — out of the one pool.
      expect(world.most()).toBe(6)
      expect(world.clash()).toBe(false)
      expect(record).toHaveLength(9)
      expect(record.every((e) => e.outcome === 'merged')).toBe(true)
      NEURONS.forEach((neuron, at) => {
        const now = result.currentRoots.get(neuron)!
        expect(now).not.toBe(neuron)
        for (const k of [1, 2, 3]) {
          const id = `${at + 1}${k}`
          expect(world.rootOf.get(SV(`${id}2`))).toBe(now)
          expect(record.find((e) => e.candidateRoot === id)?.reviewedRoot).toBe(neuron)
        }
      })
    })

    it('refuses, before anything is read, two neurons that would mix', () => {
      const { plans, world } = chains()
      const [first, second] = plans
      const part = (plan: ReadyPlan) => ({ plan, merges: plan.merges })
      expect(() => prepareBatch([part(first!), part(first!)], AS, world.services)).toThrow(
        /two plans in one batch/,
      )
      expect(() =>
        prepareBatch(
          [part(first!), part({ ...second!, datastack: 'other' })],
          AS,
          world.services,
        ),
      ).toThrow(/one datastack/)
      // A piece of one that is the other neuron.
      const into = { ...second!, merges: [{ ...second!.merges[0]!, candidateRoot: NEURON }] }
      expect(() => prepareBatch([part(first!), part(into)], AS, world.services)).toThrow(
        /is a neuron of this batch/,
      )
      // Two neurons under one root now, or a piece under a neuron's root now.
      expect(() =>
        prepareBatch(
          [part(first!), part({ ...second!, currentRoot: NEURON })],
          AS,
          world.services,
        ),
      ).toThrow(/both under 100 now/)
      // A piece of each under one root: landing one would carry the other into the wrong neuron.
      const shared = { ...second!, merges: [{ ...second!.merges[0]!, pieceRoot: '11' }] }
      expect(() => prepareBatch([part(first!), part(shared)], AS, world.services)).toThrow(
        /holds pieces of 100 and of 300/,
      )
      const under = { ...second!, merges: [{ ...second!.merges[0]!, pieceRoot: NEURON }] }
      expect(() => prepareBatch([part(first!), part(under)], AS, world.services)).toThrow(
        /is a neuron of this batch/,
      )
      expect(world.order).toEqual([])
    })
  })

  it('has at most eight out at once', async () => {
    // Ten branches, each a piece and one on it: the ten tips can all go, eight at a time.
    const tree: Record<string, string | undefined> = {}
    // Never `100`, the neuron: the batch refuses a piece that is a neuron of it.
    for (let i = 1; i <= 10; i++) {
      tree[`${i}1`] = undefined
      tree[`${i}6`] = `${i}1`
    }
    const world = slowWorld(tree)
    const { result, record } = await runPlan(treePlan(tree), world.services)
    expect(result.state).toBe('done')
    expect(MERGES_IN_FLIGHT).toBe(8)
    expect(world.most()).toBe(8)
    expect(world.clash()).toBe(false)
    expect(record).toHaveLength(20)
  })

  it('at a stop, waits for the merges out, records them, and sends nothing more', async () => {
    const world = slowWorld(TWO)
    let asked = 0
    // Both tips start in the first pass; the next pass's ask stops.
    const { result, record, progress } = await runPlan(
      treePlan(TWO),
      world.services,
      () => asked++ >= 1,
    )
    expect(result.state).toBe('stopped')
    expect(record.map((e) => [e.candidateRoot, e.outcome]).sort()).toEqual([
      ['12', 'merged'],
      ['22', 'merged'],
    ])
    expect(progress.get('12')!.state).toBe('joined')
    expect(progress.get('11')).toMatchObject({ state: 'not-sent' })
    expect(progress.get('21')).toMatchObject({ state: 'not-sent' })
    // The neuron did not move; the record says where each tip went.
    expect(result.currentRoots.get(NEURON)).toBe(NEURON)
    expect(record.map((e) => e.neuronRoot).sort()).toEqual(['11', '21'])
  })

  it('at a failure, lets the merge out on another branch finish, and starts nothing more', async () => {
    const world = slowWorld(TWO)
    const send = world.services.send
    world.services.send = async (m) =>
      m.candidate.supervoxel === SV('122')
        ? { kind: 'refused', status: 400, message: 'no' }
        : send(m)
    const { result, record } = await runPlan(treePlan(TWO), world.services)
    expect(result).toMatchObject({ state: 'failed', currentRoots: new Map([[NEURON, NEURON]]) })
    expect(result.message).toBe('12: Refused (400): no')
    expect(Object.fromEntries(record.map((e) => [e.candidateRoot, e.outcome]))).toEqual({
      12: 'failed',
      22: 'merged',
    })
  })

  it('when a callback throws, waits for the merge out on the other branch before rejecting', async () => {
    const world = slowWorld(TWO)
    const record: MergeRecordEntry[] = []
    const plan = treePlan(TWO)
    const run = prepareMerges(plan, plan.merges, AS, world.services).run({
      progress: () => {},
      record: (entry) => {
        if (entry.candidateRoot === '12') throw new Error('released')
        record.push(entry)
      },
      stopRequested: () => false,
      stillOut: () => {},
    })
    await expect(run).rejects.toThrow('released')
    // 22 was out beside it: its entry still reached the record before the batch let go.
    expect(record.map((e) => e.candidateRoot)).toEqual(['22'])
  })

  it('says a failure over a stop pressed while it was out', async () => {
    const world = slowWorld(TWO)
    const send = world.services.send
    world.services.send = async (m) =>
      m.candidate.supervoxel === SV('122')
        ? { kind: 'refused', status: 400, message: 'no' }
        : send(m)
    let asked = 0
    const { result } = await runPlan(treePlan(TWO), world.services, () => asked++ >= 1)
    expect(result).toMatchObject({ state: 'failed', message: '12: Refused (400): no' })
  })

  it('starts nothing more once a send fails, while its check after is still out', async () => {
    const world = slowWorld(TWO)
    const send = world.services.send
    const read = world.services.roots
    let reads122 = 0
    world.services.roots = async (graphene, supervoxels) => {
      // 12's check after its lost reply is slow: 22 answers in the meantime.
      if (supervoxels.includes(SV('122')) && ++reads122 === 2) {
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      return read(graphene, supervoxels)
    }
    world.services.send = async (m) =>
      m.candidate.supervoxel === SV('122') ? { kind: 'unknown', message: 'lost' } : send(m)
    const { result, record } = await runPlan(treePlan(TWO), world.services)
    expect(result.state).toBe('failed')
    expect(Object.fromEntries(record.map((e) => [e.candidateRoot, e.outcome]))).toEqual({
      12: 'unknown',
      22: 'merged',
    })
    // 21 was free once 22 was in, and still not started.
    expect(world.order).toEqual([SV('222')])
  })

  it('is a stop when Stop is pressed while every merge left is waiting', async () => {
    // 13 continues 11 with its end on the neuron, so it waits for 11, which was edited.
    const plan = treePlan({ 11: undefined })
    const waiting: PlannedMerge = { ...merge('13'), parent: '11' }
    const both: ReadyPlan = { ...plan, merges: [...plan.merges, waiting] }
    const world = slowWorld({ 11: undefined, 13: undefined })
    world.rootOf.set(SV('112'), '77')
    let asked = 0
    const { result } = await runPlan(both, world.services, () => asked++ >= 1)
    expect(result.state).toBe('stopped')
  })

  /** A batch stopped part way left 12 on 11; the next plan merges 11 at the root of the two. */
  it('checks a piece against the root of the pieces joined to it already', async () => {
    const world = slowWorld({ 11: undefined })
    world.rootOf.set(SV('112'), '300')
    const plan = treePlan({ 11: undefined })
    const joined: ReadyPlan = { ...plan, merges: [{ ...plan.merges[0]!, pieceRoot: '300' }] }
    const { result, record } = await runPlan(joined, world.services)
    expect(result.state).toBe('done')
    expect(record).toEqual([
      expect.objectContaining({
        candidateRoot: '11',
        candidateRootAt: '300',
        neuronRoot: NEURON,
        outcome: 'merged',
      }),
    ])
  })
})

describe('prepareMerges', () => {
  /** A merge `confirmMerge` refuses: supervoxel 0 is no object. */
  const bad: PlannedMerge = {
    ...merge('7'),
    candidate: { supervoxel: '0', positionNm: [1, 2, 3] },
  }
  /**
   * A root id as an end (audit of 77c0625): the server maps it to itself, retired or not, so the
   * per-merge check would pass it. Layer 2 here; a root is the top layer, refused the same way.
   */
  const notSupervoxel: PlannedMerge = {
    ...merge('8'),
    candidate: { supervoxel: String((2n << 56n) + 82n), positionNm: [1, 2, 3] },
  }
  it.each<[string, ReadyPlan, PlannedMerge[]]>([
    ['a merge this plan did not make', PLAN, [merge('7')]],
    ['one listed twice', PLAN, [PLAN.merges[0]!, PLAN.merges[0]!]],
    [
      'one confirmMerge refuses',
      { ...PLAN, merges: [PLAN.merges[0]!, bad] },
      [PLAN.merges[0]!, bad],
    ],
    [
      'an end that is not a supervoxel',
      { ...PLAN, merges: [PLAN.merges[0]!, notSupervoxel] },
      [PLAN.merges[0]!, notSupervoxel],
    ],
    ['merges from a plan with no id layout', { ...PLAN, layout: undefined }, [PLAN.merges[0]!]],
  ])('refuses %s before anything is sent', (_, plan, merges) => {
    const world = segmentation()
    expect(() => prepareMerges(plan, merges, AS, world.services)).toThrow()
    expect(world.sent).toEqual([])
    expect(world.reads).toEqual([])
  })

  it('runs once', async () => {
    const world = segmentation()
    const batch = prepareMerges(PLAN, PLAN.merges, AS, world.services)
    const on = {
      progress: () => {},
      record: () => {},
      stopRequested: () => false,
      stillOut: () => {},
    }
    await batch.run(on)
    await expect(batch.run(on)).rejects.toThrow('runs once')
    expect(world.sent).toHaveLength(3)
  })
})

/**
 * The live services over a stubbed `fetch`: the checks ask `roots_binary` at the server's now (no
 * timestamp), and the merge goes as the writer sends it, with the token.
 */
describe('the live requests', () => {
  it('reads at the server’s now and writes once, with the reader’s token', async () => {
    const asked: string[] = []
    let merged = false
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(`${init.method ?? 'GET'} ${url}`)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-token')
      if (url.includes('/merge')) {
        merged = true
        return new Response('{"operation_id":"4217","new_root_ids":["201"]}', { status: 200 })
      }
      const roots = merged ? [201n, 201n] : [100n, 7n]
      return new Response(BigUint64Array.from(roots).buffer, { status: 200 })
    })
    const record: MergeRecordEntry[] = []
    const result = await prepareMerges(PLAN, [PLAN.merges[0]!], AS).run({
      progress: () => {},
      record: (entry) => record.push(entry),
      stopRequested: () => false,
      stillOut: () => {},
    })
    expect(result).toEqual({ state: 'done', currentRoots: new Map([[NEURON, '201']]) })
    expect(record).toEqual([
      expect.objectContaining({ outcome: 'merged', operationId: '4217' }),
    ])
    const table = 'https://cave.example.org/segmentation/api/v1/table/test_table'
    expect(asked).toEqual([
      `POST ${table}/roots_binary`,
      `POST ${table}/merge?int64_as_str=1&priority=True`,
      `POST ${table}/roots_binary`,
    ])
  })
})
