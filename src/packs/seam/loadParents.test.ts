/**
 * Load Parent Neurons, against real parquet bytes written by pyarrow the way SEAM is asked to
 * write a set (`__fixtures__/make_orphans.py`), served over HTTP with byte ranges as the hosted
 * directory is.
 *
 * Pinned, in order of how badly it would hurt:
 *
 *  - **root ids come back as text, exactly** (invariant 8);
 *  - the tables are the ones Find Parent Neurons publishes, and Review Orphans reads them
 *    (`orphanRows`) as it reads a finished search;
 *  - each loader takes only its own kind of set, and says which loader the other kind is for;
 *  - each thing the loader checks is said, and the rest of the set is still published.
 */

import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ID_COLUMN_NAME } from '../../core/ids'
import { defaultParams, findParam, makeInferContext } from '../../core/node'
import type { ParamValues } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import type { CodaType, TableSchema } from '../../core/types'
import { columnNames } from '../../core/types'
import type { TableValue } from '../../core/values'
import '../../nodes'
import { orphanRows } from './orphanReview'
import { CHAIN_FIELDS, LINK_FIELDS } from './parentTables'
import { peekSuggestions, resetSuggestionPeeks } from './suggestionIndex'
import { schemaOf } from './suggestionTables'

const DIR = 'src/packs/seam/__fixtures__'
const O1 = '720575940600000001'
const O2 = '720575940600000002'
const O3 = '720575940600000003'
const O4 = '720575940600000004'
const P1 = '720575940611111111'
const N1 = '720575940622222222'
const N2 = '720575940633333333'

const def = requireNodeDef('seam:loadParents')
const merge = requireNodeDef('seam:loadMergeCandidates')

function schemaOfType(type: CodaType | undefined): TableSchema {
  const schema = type && 'schema' in type ? type.schema : undefined
  if (!schema) throw new Error('the output declares no schema')
  return schema
}

let server: Server
let origin = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').replace(/^\/+/, ''))
    let bytes: Buffer
    try {
      bytes = readFileSync(`${DIR}/${name}`)
    } catch {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-length': String(bytes.length) }).end()
      return
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
    if (!range) {
      res.writeHead(200, { 'content-length': String(bytes.length) }).end(bytes)
      return
    }
    const from = Number(range[1])
    const to = Math.min(Number(range[2]), bytes.length - 1)
    res
      .writeHead(206, {
        'content-length': String(to - from + 1),
        'content-range': `bytes ${from}-${to}/${bytes.length}`,
      })
      .end(bytes.subarray(from, to + 1))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => server.close())
beforeEach(resetSuggestionPeeks)

const run = async (params: ParamValues = {}, node = def) => {
  const said: string[] = []
  const out = await node.evaluate({
    params: {
      ...defaultParams(node),
      url: `${origin}/orphans/index.json`,
      set: 'pc-test',
      ...params,
    },
    refresh: false,
    reportFetched: () => undefined,
    warn: (message: string) => said.push(message),
    publish: () => undefined,
    input: () => undefined,
    inputKey: () => undefined,
    column: () => undefined,
    columns: () => [],
    inputPorts: () => [],
    outputPorts: () => [],
    resolveSource: () => undefined as never,
    signal: new AbortController().signal,
    progress: () => {},
  } as never)
  return { out: out as Record<string, TableValue>, said }
}

/** The Set picker's values for an address, once the peek has landed. */
async function setValues(node: typeof def, address: string): Promise<string[]> {
  peekSuggestions(address)
  await vi.waitFor(() => expect(peekSuggestions(address).state).toBe('index'))
  const param = findParam(node, 'set') as unknown as {
    options: (ctx: { params: ParamValues }) => { value: string }[]
  }
  return param.options({ params: { url: address } }).map((option) => option.value)
}

describe('Load Parent Neurons', () => {
  it('is expensive, as anything that fetches is', () => {
    expect(def.cost).toBe('expensive')
  })

  it('promises Find Parent Neurons’ two tables before anything is read', () => {
    const out = def.inferOutputs!(makeInferContext(def, defaultParams(def), {}))
    expect(columnNames(schemaOfType(out.chains))).toEqual(columnNames(schemaOf(CHAIN_FIELDS)))
    expect(columnNames(schemaOfType(out.links))).toEqual(columnNames(schemaOf(LINK_FIELDS)))
  })

  it('reads a clean set into the tables Review Orphans reads, ids exact', async () => {
    const { out, said } = await run()
    expect(said).toEqual([])
    const chains = out['chains']!
    const links = out['links']!
    // Each published column under the schema it promised (invariant 3).
    expect(columnNames(chains.schema)).toEqual(columnNames(schemaOf(CHAIN_FIELDS)))
    expect(chains.data[ID_COLUMN_NAME]).toEqual([O1, O1, O2, O3])
    expect(chains.data['path']![0]).toBe(`${O1}/${P1}/${N1}`)
    expect(chains.data['rank']).toEqual([1, 2, 1, null])
    expect(chains.data['searched']).toEqual([true, true, true, true])
    expect(links.length).toBe(5)
    // An empty `source` is the set's version.
    expect(new Set(links.data['source'])).toEqual(new Set(['set:pc-test-0123abcd']))

    const rows = orphanRows(chains, links)
    expect(rows.map((row) => row.orphan)).toEqual([O1, O2, O3])
    expect(rows[0]!.chains.map((chain) => chain.parent)).toEqual([N1, N2])
    expect(rows[0]!.chains[0]!.links[0]!.refs).toHaveLength(2)
    expect(rows[0]!.chains[0]!.links[0]!.refs[0]!.candSv).toBe('88001')
    expect(rows[2]).toMatchObject({ chains: [], reason: 'no candidates', searched: true })
  })

  it('lists one row per orphan the manifest names in Neurons', async () => {
    const { out } = await run()
    const neurons = out['neurons']!
    expect(neurons.kind).toBe('neurons')
    expect(neurons.data[ID_COLUMN_NAME]).toEqual([O1, O2, O3])
    expect(neurons.data['chains']).toEqual([2, 1, 0])
    expect(neurons.data['best']).toEqual([0.6, 0.8, null])
  })

  it('says what is wrong with a damaged set, and publishes the rest', async () => {
    const { out, said } = await run({ set: 'pc-damaged' })
    const text = said.join(' ')
    expect(text).toMatch(/2 chains disagree with their own row/)
    expect(text).toMatch(/1 orphan’s chains were not in score order/)
    expect(text).toMatch(/1 chain is missing a step/)
    expect(text).toMatch(/1 link contact has no supervoxel/)
    expect(text).toMatch(/not in `listing` order/)
    // Counted from the files as read: the chains left out are said apart, not counted again.
    expect(text).toMatch(/chains says 99 and 6 were read/)
    expect(text).not.toMatch(/orphans says/)
    const chains = out['chains']!
    // The bad path is left out; O1's chains come best first.
    expect(chains.data['path']).not.toContain(`${N2}/${N1}`)
    expect(chains.data['path']!.slice(0, 2)).toEqual([`${O1}/${P1}/${N1}`, `${O1}/${N2}`])
    expect(chains.data['rank']!.slice(0, 2)).toEqual([1, 2])
    // An orphan whose every chain was left out is still listed, saying why.
    const rows = orphanRows(chains, out['links']!)
    for (const orphan of [O4, O3]) {
      // O4's only chain disagrees with its row; O3's is missing its step in the links.
      expect(rows.find((row) => row.orphan === orphan)).toMatchObject({
        chains: [],
        reason: 'every chain in the set was left out: see the card’s warnings',
      })
    }
    expect(text).toMatch(/1 chain is missing a step in the links file.*Left out/)
    // An orphan the manifest names and the files do not: listed, with no chain, and said.
    expect(text).toMatch(/1 orphan the manifest names has no row in the chains file/)
    expect(rows.at(-1)).toMatchObject({
      orphan: '720575940600000005',
      chains: [],
      reason: 'not in the set’s chains file',
    })
    // A link's contacts come best first, whatever order the file held them in.
    const first = rows.find((row) => row.orphan === O1)!.chains[0]!.links[0]!
    expect(first.refs.map((ref) => ref.conf)).toEqual([0.8, 0.5])
    expect(first.conf).toBe(0.8)
  })
})

describe('a part of the set (`Rows`)', () => {
  it('reads only the orphans in its rows, in every output', async () => {
    const { out, said } = await run({ rows: '2-3' })
    expect(said).toEqual([])
    expect(out['chains']!.data[ID_COLUMN_NAME]).toEqual([O2, O3])
    expect(new Set(out['links']!.data[ID_COLUMN_NAME])).toEqual(new Set([O2]))
    expect(out['neurons']!.data[ID_COLUMN_NAME]).toEqual([O2, O3])
  })

  it('says how many rows lie past the end, and refuses what it cannot read', async () => {
    const { out, said } = await run({ rows: '3-5' })
    expect(out['chains']!.data[ID_COLUMN_NAME]).toEqual([O3])
    expect(said.join(' ')).toMatch(/2 rows past the end of the set, which lists 3 orphans/)
    await expect(run({ rows: 'ten' })).rejects.toThrow(/`Rows` cannot read “ten”/)
    const issues = def.validate!(
      makeInferContext(def, { ...defaultParams(def), rows: '5-2' }, {}),
    )
    expect(issues.join(' ')).toMatch(/`Rows` cannot read “5-2”/)
  })

  it('still checks the whole set against its manifest, and the rest only for its rows', async () => {
    const { said } = await run({ set: 'pc-damaged', rows: '1' })
    const text = said.join(' ')
    expect(text).toMatch(/chains says 99/)
    // O1's own: its chains out of order, a contact with no supervoxel; nothing of O2's or O3's.
    expect(text).toMatch(/not in score order/)
    expect(text).not.toMatch(/disagree with their own row|missing a step|has no row/)
  })
})

describe('one directory, two kinds of set', () => {
  it('offers each loader only its own kind', async () => {
    const address = `${origin}/orphans/index.json`
    expect(await setValues(def, address)).toEqual(['pc-test', 'pc-damaged'])
    expect(await setValues(merge, address)).toEqual(['rv2', 'pc-unkinded'])
  })

  it('refuses a set whose index is wrong about its kind, naming the right loader', async () => {
    // Neither loader sends the reader to the other: both say how to fix the index.
    await expect(run({ set: 'pc-unkinded' }, merge)).rejects.toThrow(
      /index lists “pc-unkinded” as a set of merge candidates.*"kind": "parent-chains"/s,
    )
    await expect(run({ set: 'pc-unkinded' })).rejects.toThrow(
      /lists “pc-unkinded” as a set of merge candidates.*needs `"kind": "parent-chains"`/s,
    )
  })

  it('refuses the other kind by name, on the card and on a run', async () => {
    await expect(run({ set: 'rv2' })).rejects.toThrow(
      /merge candidates; read it with Load Merge/,
    )
    await expect(run({ set: 'pc-test' }, merge)).rejects.toThrow(
      /parent chains; read it with Load Parent Neurons/,
    )
    const manifest = `${origin}/orphans/pc-test/manifest.json`
    await expect(run({ url: manifest, set: '' }, merge)).rejects.toThrow(/Load Parent Neurons/)
    peekSuggestions(manifest)
    await vi.waitFor(() => expect(peekSuggestions(manifest).state).toBe('single'))
    const issues = merge.validate!(
      makeInferContext(merge, { ...defaultParams(merge), url: manifest }, {}),
    )
    expect(issues.join(' ')).toMatch(/read it with Load Parent Neurons/)
  })

  it('reads a single manifest given directly', async () => {
    const { out } = await run({ url: `${origin}/orphans/pc-test/manifest.json`, set: '' })
    expect(out['chains']!.length).toBe(4)
  })
})
