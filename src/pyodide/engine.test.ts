import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkerReply } from './types'

/**
 * A stand-in for the Python worker: it records what it is sent and lets a test answer as the
 * real one does. The engine is otherwise only exercised through a browser, since every bridge's
 * test mocks `callPython`.
 */
class FakeWorker {
  static made: FakeWorker[] = []
  readonly sent: unknown[] = []
  terminated = false
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>()
  constructor() {
    FakeWorker.made.push(this)
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  postMessage(message: unknown) {
    this.sent.push(message)
  }
  terminate() {
    this.terminated = true
  }
  reply(data: WorkerReply) {
    for (const listener of this.listeners.get('message') ?? []) listener({ data })
  }
  /** The calls sent, apart from the init message and the memory readout's questions. */
  calls(): unknown[] {
    return this.sent.filter((one) => (one as { call?: unknown }).call)
  }
  /** The id of the last call sent, as the engine numbered it. */
  lastCallId(): number {
    return (this.calls().at(-1) as { id: number }).id
  }
}

beforeEach(() => {
  FakeWorker.made = []
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('document', { baseURI: 'http://localhost/' })
  vi.resetModules()
})
afterEach(() => vi.unstubAllGlobals())

const load = () => import('./engine')
const call = (module: string) => ({ module, fn: 'f', args: [] })

/**
 * **A module holding state has one lane.** The cutter holds a labelled box in its worker's heap,
 * so every call to it must land on the same worker — and one that did not would still answer,
 * from a fresh copy of the module with no box open. Only a module whose calls leave nothing
 * behind is spread over two.
 */
describe('which worker a module runs on', () => {
  it('runs the cutter on its own worker, the pool measure on two, and everything else on main', async () => {
    const { lanesOf } = await load()
    expect(lanesOf('assessorPatches')).toEqual(['assessor'])
    expect(lanesOf('cutoutSummary')).toEqual(['main', 'pool'])
    expect(lanesOf('nblast')).toEqual(['main'])
  })

  it('boots the second worker only once two calls wait on main', async () => {
    const { callPython } = await load()
    void callPython(call('cutoutSummary'))
    void callPython(call('cutoutSummary'))
    expect(FakeWorker.made).toHaveLength(1)
    void callPython(call('cutoutSummary'))
    expect(FakeWorker.made).toHaveLength(2)
    // Booted, `pool` is now the less busy of the two: the next goes there too.
    void callPython(call('cutoutSummary'))
    const [main, pool] = FakeWorker.made
    expect(main!.calls()).toHaveLength(2)
    expect(pool!.calls()).toHaveLength(2)
  })

  it("counts every module's calls waiting on main, not only the spread one's", async () => {
    const { callPython } = await load()
    void callPython(call('seamWindows'))
    void callPython(call('seamWindows'))
    void callPython(call('cutoutSummary'))
    expect(FakeWorker.made).toHaveLength(2)
    expect(FakeWorker.made[1]!.calls()).toHaveLength(1)
  })

  it('answers a call on the second worker, and a Cancel there leaves main', async () => {
    const { callPython } = await load()
    const onMain = [callPython(call('seamWindows')), callPython(call('seamWindows'))]
    const answered = callPython(call('cutoutSummary'))
    const pool = FakeWorker.made[1]!
    pool.reply({ id: pool.lastCallId(), kind: 'done', result: { rows: 3 } })
    await expect(answered).resolves.toEqual({ rows: 3 })

    const control = new AbortController()
    void callPython(call('seamWindows'))
    const cancelled = callPython(call('cutoutSummary'), { signal: control.signal })
    expect(pool.calls()).toHaveLength(2)
    control.abort()
    await expect(cancelled).rejects.toThrow('Aborted')
    expect(FakeWorker.made.map((one) => one.terminated)).toEqual([false, true])
    const main = FakeWorker.made[0]!
    main.reply({ id: (main.calls()[0] as { id: number }).id, kind: 'done', result: {} })
    await expect(onMain[0]).resolves.toEqual({})
  })

  it('refuses to name a generation for a module spread over two workers', async () => {
    const { pythonGeneration } = await load()
    expect(pythonGeneration('assessorPatches')).toBe(0)
    expect(() => pythonGeneration('cutoutSummary')).toThrow('more than one worker')
  })

  it('makes one worker per lane, and a Cancel on one leaves the other', async () => {
    const { callPython } = await load()
    const control = new AbortController()
    const search = callPython(call('cutoutSummary'), { signal: control.signal })
    void callPython(call('assessorPatches'))
    expect(FakeWorker.made).toHaveLength(2)
    control.abort()
    await expect(search).rejects.toThrow('Aborted')
    expect(FakeWorker.made.map((one) => one.terminated)).toEqual([true, false])
  })
})

/**
 * **A partial result is handed over and the call stays open** until `done`. Settling on the
 * partial would answer the caller with half a result; dropping the pending entry would lose the
 * final one.
 */
describe('a partial result', () => {
  it('reaches `onPartial` without settling the call, and the final answer still arrives', async () => {
    const { callPython } = await load()
    const partials: unknown[] = []
    let settled = false
    const answer = callPython(call('cutoutSummary'), { onPartial: (one) => partials.push(one) })
    void answer.then(() => (settled = true))
    const worker = FakeWorker.made[0]!
    const id = worker.lastCallId()
    worker.reply({ id, kind: 'partial', result: { candRoot: BigUint64Array.of(7n) } })
    await Promise.resolve()
    expect(partials).toEqual([{ candRoot: BigUint64Array.of(7n) }])
    expect(settled).toBe(false)
    worker.reply({ id, kind: 'done', result: { rows: 1 } })
    await expect(answer).resolves.toEqual({ rows: 1 })
  })

  it('is dropped once the call has ended', async () => {
    const { callPython } = await load()
    const onPartial = vi.fn()
    const answer = callPython(call('cutoutSummary'), { onPartial })
    const worker = FakeWorker.made[0]!
    const id = worker.lastCallId()
    worker.reply({ id, kind: 'done', result: {} })
    await answer
    worker.reply({ id, kind: 'partial', result: {} })
    expect(onPartial).not.toHaveBeenCalled()
  })
})
