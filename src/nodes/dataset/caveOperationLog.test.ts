/**
 * CAVE operations log.
 *
 * The bodies below are in the shape FlyWire public answered on 2026-12-07 — a pandas frame in
 * its default `{column: {rowIndex: value}}` orientation, the row index sparse, root ids as bare
 * eighteen-digit numbers and `user_id` as text — with the editors' names replaced.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ParamValues } from '../../core/node'
import { defaultParams, makeInferContext, validationMessage } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import { T, column, tableSchema } from '../../core/types'
import type { CodaType } from '../../core/types'
import type { TableValue, Value } from '../../core/values'
import { makeTable } from '../../core/values'
import { resetCache } from '../../data/cache'
import { resetCredentials, setToken } from '../../data/cave/credentials'
import { DEFAULT_CAVE_SERVER } from '../../data/cave/deployments'
import { resetLoginServices } from '../../data/cave/permissions'
import { resetCaveState } from '../../data/cave/tables'
import { installRouteFetch } from '../../test/caveStubs'
import type { StubRoute } from '../../test/caveStubs'
import '../index'
import { OPERATION_LOG_SCHEMA, editsTable } from './caveOperationLog'

const TYPE = 'cave:operationLog'
const DATASET = 'flywire_fafb_public:783'
const CG = 'prod.flywire-daf.com/segmentation/api/v1/table/flywire_public'

const A = '720575940621039145'
const B = '720575940630289397'

/** One neuron's history: a split then a merge by two editors, out of time order on the wire. */
const LOG_A = `{"operation_id":{"10":1715,"11":1710},"timestamp":{"10":1564874482915,"11":1564874248753},"user_id":{"10":"4","11":"26"},"before_root_ids":{"10":[720575940621833545],"11":[720575940630289397,720575940600000001]},"after_root_ids":{"10":[720575940615942720,720575940617044952],"11":[720575940621833545]},"is_merge":{"10":false,"11":true},"user_name":{"10":"Editor One","11":"Editor Two"},"user_affiliation":{"10":"Lab X","11":"Lab Y"}}`
/** A second neuron sharing the merge 1710, as a merge of two queried neurons does. */
const LOG_B = `{"operation_id":{"0":1710},"timestamp":{"0":1564874248753},"user_id":{"0":"26"},"before_root_ids":{"0":[720575940630289397,720575940600000001]},"after_root_ids":{"0":[720575940621833545]},"is_merge":{"0":true},"user_name":{"0":"Editor Two"},"user_affiliation":{"0":"Lab Y"}}`

const datastackRecord = readFileSync(
  join(__dirname, '..', '..', 'data', 'cave', '__fixtures__', 'datastack-flywire.json'),
  'utf8',
)

function routes(extra: Record<string, StubRoute>): string[] {
  return installRouteFetch({
    '/info/api/v2/datastack/full/': { body: datastackRecord },
    ...extra,
  })
}

function neurons(ids: readonly string[]): TableValue {
  return makeTable(tableSchema(column('neuronId', 'str')), { neuronId: [...ids] })
}

function run(
  params: ParamValues,
  table?: Value,
  warn: (m: string) => void = () => undefined,
  refresh = false,
) {
  const def = requireNodeDef(TYPE)
  return def.evaluate({
    params: { ...defaultParams(def), datastack: DATASET, ...params },
    refresh,
    input: (portId) => (portId === 'neurons' ? table : undefined),
    inputKey: () => undefined,
    column: (id) => (id === 'idColumn' ? 'neuronId' : ''),
    columns: () => [],
    inputPorts: () => [],
    outputPorts: () => [],
    resolveSource: () => {
      throw new Error('no source')
    },
    signal: new AbortController().signal,
    progress: () => undefined,
    reportFetched: () => undefined,
    warn,
    publish: () => undefined,
  }) as Promise<{ out: TableValue }>
}

function issues(params: ParamValues, inputs: Record<string, CodaType> = {}): string[] {
  const def = requireNodeDef(TYPE)
  const all = { ...defaultParams(def), datastack: DATASET, ...params }
  return (def.validate?.(makeInferContext(def, all, inputs)) ?? []).map(validationMessage)
}

beforeEach(() => {
  resetCache()
  resetCaveState()
  resetLoginServices()
  resetCredentials()
  setToken(DEFAULT_CAVE_SERVER, 'token')
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetCredentials()
})

describe('CAVE operations log, per neuron', () => {
  it('reads each neuron once and publishes the schema it infers', async () => {
    const asked = routes({
      [`root/${A}/tabular_change_log`]: { body: LOG_A },
      [`root/${B}/tabular_change_log`]: { body: LOG_B },
    })
    const { out } = await run({}, neurons([A, B, A]))

    const def = requireNodeDef(TYPE)
    const inferred = def.inferOutputs?.(makeInferContext(def, defaultParams(def), {}))
    expect(inferred?.out).toEqual(T.table(out.schema))
    expect(out.schema).toEqual(OPERATION_LOG_SCHEMA)
    expect(asked.filter((u) => u.includes('tabular_change_log'))).toHaveLength(2)
    expect(asked.find((u) => u.includes(A))).toContain(
      `${CG}/root/${A}/tabular_change_log?filtered=true`,
    )
  })

  it('keeps the rows in time order, one per neuron an edit shaped, ids exact', async () => {
    routes({
      [`root/${A}/tabular_change_log`]: { body: LOG_A },
      [`root/${B}/tabular_change_log`]: { body: LOG_B },
    })
    const { out } = await run({}, neurons([A, B]))
    expect(out.data.operation_id).toEqual([1710, 1710, 1715])
    expect(out.data.neuronId).toEqual([A, B, A])
    expect(out.data.user_name).toEqual(['Editor Two', 'Editor Two', 'Editor One'])
    expect(out.data.operation).toEqual(['merge', 'merge', 'split'])
    // Wider than a double: quoted before parsing, so the digits survive (invariant 8).
    expect(out.data.before_root_ids?.[0]).toBe('720575940630289397, 720575940600000001')
    expect(out.data.after_root_ids?.[2]).toBe('720575940615942720, 720575940617044952')
  })

  it('publishes the time as one time column, in epoch ms', async () => {
    routes({ [`root/${A}/tabular_change_log`]: { body: LOG_A } })
    const { out } = await run({}, neurons([A]))
    // 1564874248753 is Saturday 2019-08-03, 23:17:28 UTC.
    expect(out.schema.columns.find((c) => c.name === 'timestamp')?.dtype).toBe('time')
    expect(out.data.timestamp?.[0]).toBe(1564874248753)
    expect(out.schema.columns.map((c) => c.name)).not.toContain('month')
  })

  it('keeps only the edits inside From and To', async () => {
    routes({ [`root/${A}/tabular_change_log`]: { body: LOG_A } })
    const { out } = await run({ from: '2019-08-03T23:20:00Z' }, neurons([A]))
    expect(out.data.operation_id).toEqual([1715])
  })

  it('reads a From with no zone as UTC, as its help says', async () => {
    routes({ [`root/${A}/tabular_change_log`]: { body: LOG_A } })
    const { out } = await run({ from: '2019-08-03T23:20:00' }, neurons([A]))
    expect(out.data.operation_id).toEqual([1715])
  })

  it('warns about a neuron it could not read, and keeps the rest', async () => {
    routes({
      [`root/${A}/tabular_change_log`]: { body: LOG_A },
      [`root/${B}/tabular_change_log`]: { status: 500, body: '{"message":"boom"}' },
    })
    const warnings: string[] = []
    const { out } = await run({}, neurons([A, B]), (m) => warnings.push(m))
    expect(out.length).toBe(2)
    expect(warnings.join(' ')).toContain(`1 of 2 neurons`)
    expect(warnings.join(' ')).toContain(B)
  })

  it('says so when the id column holds numbers too wide to be root ids', async () => {
    routes({})
    const wide = makeTable(tableSchema(column('neuronId', 'f64')), {
      neuronId: [7.205759406210391e17],
    })
    const warnings: string[] = []
    const { out } = await run({}, wide, (m) => warnings.push(m))
    expect(out.length).toBe(0)
    expect(warnings.join(' ')).toContain('no neuron was asked about')
  })

  it('asks again only for a neuron that failed, keeping the histories it read', async () => {
    const asked = routes({
      [`root/${A}/tabular_change_log`]: { body: LOG_A },
      [`root/${B}/tabular_change_log`]: { status: 500, body: '{"message":"boom"}' },
    })
    await run({}, neurons([A, B]))
    await run({}, neurons([A, B]), () => undefined, true)
    const reads = (root: string) => asked.filter((u) => u.includes(`root/${root}/`)).length
    expect(reads(A)).toBe(1)
    expect(reads(B)).toBe(2)
  })

  it('warns before a long wait, priced per neuron', async () => {
    const many = Array.from(
      { length: 40 },
      (_, i) => `7205759406000000${String(i).padStart(2, '0')}`,
    )
    const answers = Object.fromEntries(many.map((id) => [`root/${id}/`, { body: '{}' }]))
    routes(answers)
    const warnings: string[] = []
    await run({}, neurons(many), (m) => warnings.push(m))
    expect(warnings[0]).toMatch(/40 neurons.*about \d+ minutes/)
  })
})

/**
 * A chunkedgraph's log for `operation_details` to answer from: ids `1..last`, one edit a minute
 * from `LOG_START`, every twentieth id a gap (about the 5% FlyWire has; off the index's grid, as
 * FlyWire's gaps are), odd ids merges, and two
 * editors. Answers only the ids asked for, in the server's spelling of a time — Python's, with
 * microseconds — and the login service answers an email beside each name, as the real one does.
 */
const LOG_START = Date.parse('2024-01-01T00:00:00Z')
const MINUTE = 60_000
const ROOT = 720575940621039145n
const GAP = 7
const at = (id: number) => LOG_START + id * MINUTE
const pythonTime = (ms: number) =>
  new Date(ms).toISOString().replace('T', ' ').replace('Z', '000+00:00')

function stubLog(
  last: number,
  options: {
    failIds?: (ids: number[]) => boolean
    usersFail?: boolean
  } = {},
): { asked: string[]; idsRead: () => number } {
  const asked: string[] = []
  let idsRead = 0
  const answer = (body: string, status = 200) =>
    Promise.resolve({
      ok: status < 300,
      status,
      statusText: '',
      text: () => Promise.resolve(body),
    } as Response)
  vi.stubGlobal('fetch', (url: string) => {
    const text = String(url)
    asked.push(text)
    if (text.includes('/info/api/v2/datastack/full/')) return answer(datastackRecord)
    if (text.endsWith('/auth_info')) {
      return answer(JSON.stringify({ login_url: 'https://auth.example/sticky_auth' }))
    }
    if (text.startsWith('https://auth.example/sticky_auth/api/v1/user?id=')) {
      if (options.usersFail) return answer('{"message":"down"}', 503)
      return answer(
        JSON.stringify([
          { id: 4, name: 'Editor One', pi: 'Lab X', email: 'one@example.org' },
          { id: 26, name: 'Editor Two', pi: 'Lab Y', email: 'two@example.org' },
        ]),
      )
    }
    const ids = /operation_details\?operation_ids=%5B([\d,]*)%5D/.exec(text)?.[1]
    // The chunkedgraph refuses a request past about 1,700 characters of URL (see the module).
    if (ids !== undefined && text.length > 1_700) return answer('<html>502</html>', 502)
    if (ids !== undefined) {
      const wanted = ids.split(',').map(Number)
      if (options.failIds?.(wanted)) return answer('{"message":"boom"}', 500)
      idsRead += wanted.length
      const records = wanted
        .filter((id) => id >= 1 && id <= last && id % 20 !== GAP)
        .map((id) => [
          String(id),
          {
            timestamp: pythonTime(at(id)),
            user: id % 3 === 0 ? '26' : '4',
            roots: [`ROOT${id}`],
            ...(id % 2 === 1 ? { added_edges: [[1, 2]] } : { removed_edges: [[1, 2]] }),
          },
        ])
      // Root ids written as the server writes them, bare and wider than a double.
      const body = JSON.stringify(Object.fromEntries(records)).replace(
        /"ROOT(\d+)"/g,
        (_, id) => String(ROOT + BigInt(id as string)),
      )
      return answer(body)
    }
    return answer('{"message":"unexpected request"}', 404)
  })
  return { asked, idsRead: () => idsRead }
}

const iso = (ms: number) => new Date(ms).toISOString()
const expectedIds = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => from + i).filter((id) => id % 20 !== GAP)

describe('CAVE operations log, every edit', () => {
  it('reads exactly the window, sampling for its ends rather than reading from the start', async () => {
    const log = stubLog(60_000)
    const { out } = await run({ source: 'all', from: iso(at(31_234)), to: iso(at(32_345)) })
    expect(out.data.operation_id).toEqual(expectedIds(31_234, 32_345))
    expect(out.data.timestamp?.[0]).toBe(at(31_234))
    expect(out.data.operation?.slice(0, 2)).toEqual(['split', 'merge'])
    expect(out.data.after_root_ids?.[0]).toBe(String(ROOT + 31_234n))
    expect(out.data.neuronId?.[0]).toBeNull()
    expect(out.data.before_root_ids?.[0]).toBeNull()
    // Six samples to index sixty thousand ids, a round or two to narrow each end, then the window.
    expect(log.idsRead()).toBeLessThan(4_000)
  })

  it('names each editor from the login service, and keeps no email', async () => {
    const log = stubLog(1_000)
    const { out } = await run({ source: 'all', from: iso(at(101)), to: iso(at(105)) })
    expect(out.data.user_id).toEqual(['4', '26', '4', '4'])
    expect(out.data.user_name).toEqual(['Editor One', 'Editor Two', 'Editor One', 'Editor One'])
    expect(out.data.user_affiliation?.[1]).toBe('Lab Y')
    expect(JSON.stringify(out.data)).not.toContain('@')
    expect(log.asked.filter((u) => u.includes('/user?id='))).toHaveLength(1)
  })

  it('reads on past the last id it had indexed when the window ends now', async () => {
    stubLog(12_345)
    const warnings: string[] = []
    const { out } = await run({ source: 'all', from: iso(at(12_000)) }, undefined, (m) =>
      warnings.push(m),
    )
    expect(out.data.operation_id).toEqual(expectedIds(12_000, 12_346))
    expect(warnings).toEqual([])
  })

  it('warns about a batch it could not read, and keeps the rest', async () => {
    // Only the contiguous run holding 2,501 fails; the samples that found the window do not.
    stubLog(10_000, { failIds: (ids) => ids.includes(2_501) && ids[1] === ids[0]! + 1 })
    const warnings: string[] = []
    const { out } = await run(
      { source: 'all', from: iso(at(2_000)), to: iso(at(3_000)) },
      undefined,
      (m) => warnings.push(m),
    )
    expect(out.data.operation_id).not.toContain(2_501)
    expect(out.data.operation_id).toContain(2_001)
    expect(warnings.join(' ')).toMatch(/\d+ operation ids could not be read.*boom/)
  })

  it('keeps the edits when the names cannot be looked up, and says so', async () => {
    stubLog(1_000, { usersFail: true })
    const warnings: string[] = []
    const { out } = await run(
      { source: 'all', from: iso(at(101)), to: iso(at(105)) },
      undefined,
      (m) => warnings.push(m),
    )
    expect(out.data.user_id).toEqual(['4', '26', '4', '4'])
    expect(out.data.user_name).toEqual([null, null, null, null])
    expect(warnings.join(' ')).toContain('names could not be looked up')
  })

  it('fails loudly on a time it cannot read, rather than reading an empty log', async () => {
    routes({
      '/operation_details': {
        body: '{"5000":{"timestamp":"Tue, 02 Jul 2019 20:50:38 GMT","user":"4","roots":[]}}',
      },
    })
    await expect(run({ source: 'all', from: '2024-01-01' })).rejects.toThrow(
      /Operation 5000's time.*not one Coda can read/,
    )
  })

  it('reads a log smaller than the index spacing, in requests the server accepts', async () => {
    stubLog(3_000)
    const warnings: string[] = []
    const { out } = await run({ source: 'all' }, undefined, (m) => warnings.push(m))
    expect(out.data.operation_id).toEqual(expectedIds(1, 3_001))
  })
})

describe('CAVE operations log, on the card', () => {
  it('asks for neurons unless reading every edit', () => {
    expect(issues({}).join(' ')).toContain('Wire a table of neurons')
    expect(issues({ source: 'all' })).toEqual([])
    expect(issues({ source: 'all' }, { neurons: T.table() }).join(' ')).toContain('Unwire it')
    expect(issues({}, { neurons: T.table() })).toEqual([])
  })

  it('refuses a time it cannot read, and a window that is empty', () => {
    expect(issues({ source: 'all', from: 'last tuesday' }).join(' ')).toContain('not a time')
    // A browser reads `12` as December 2001; only ISO 8601 is taken, and `now` is the open end.
    expect(issues({ source: 'all', from: '12' }).join(' ')).toContain('not a time')
    expect(issues({ source: 'all', from: '2024-06-01 12:00', to: 'NOW' })).toEqual([])
    expect(issues({ source: 'all', from: '2024-02-01', to: '2024-01-01' }).join(' ')).toContain(
      'not before',
    )
  })

  it('builds an empty table in the same schema', async () => {
    expect((await editsTable([])).schema).toEqual(OPERATION_LOG_SCHEMA)
  })
})
