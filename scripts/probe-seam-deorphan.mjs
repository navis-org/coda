#!/usr/bin/env node
/**
 * Find Parent Neurons against what proofreaders did: a benchmark from orphans people already
 * tried to join (`docs/seam-deorphan-plan.md`, "Phase 0", run after the build — user, 2026-11-30).
 *
 *   pnpm dev --port 5178                     # in another terminal
 *   node scripts/probe-seam-deorphan.mjs     # needs a CAVE token and a GPU
 *   node scripts/probe-seam-deorphan.mjs -- --only 648518347540043450 --out /tmp/x.json
 *
 * ## The sample
 *
 * Orphans of the Aedes antennal lobe a team proofread by hand, with what they recorded:
 * `merged` (joined to an existing neuron) or `stuck` ("couldn't extend further"). Stratified by
 * volume, 5 to 25 µm³: seven `merged` and three or four `stuck` in each of six bins. Their root
 * ids are the ones from before the proofreading.
 *
 * ## Why an old root id is a fair replay
 *
 * Find Parent Neurons searches a root that has since been edited at the last moment it stood
 * (`momentsOf` → `momentWithin`, `searchShared.ts`): the segmentation just before the first
 * edit to the orphan, so before the proofreader's merge. Nothing has to be written for that.
 *
 * ## The answer, read today
 *
 * The orphan's root today (`rootsByMajority`, a vote over its level-2 chunks) is the neuron it
 * ended up in; the chain's parent is mapped the same way. **Right** = the two land in one root
 * today. This holds for a `stuck` orphan too when somebody joined it later; where the orphan's
 * root today is still small (under `Parent from (chunks)`), there is no answer to compare with.
 * A split since can move either side, so each verdict carries the vote's share.
 *
 * Reads only. Nothing here writes to CAVE. Results go to `--out` after every orphan, so a stopped
 * run keeps what it measured; `--resume` skips orphans already there.
 *
 * ## `--together`: where the time goes
 *
 *   node scripts/probe-seam-deorphan.mjs -- --together --only <id>,<id>,…
 *
 * The orphans in **one** run, as a reader runs the node, after a warm-up run on another orphan
 * so the models are downloaded and the browser's caches are not cold. Prints the node's timing
 * report (`runClock.ts`): the sentence on the card and the console breakdown, by stage.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import {
  AEDES_DEPLOYMENT,
  APP_MODULE,
  deleteProfileOnExit,
  handCaveToken,
  launchChrome,
  probeArgs,
  requireCaveToken,
} from './lib/browserProbe.mjs'

const MERGED = [
  // 5–6 µm³
  '648518347540043450', '648518347591596478', '648518347423767047', '648518347558888058',
  '648518347532911725', '648518347595210496', '648518347533920020',
  // 6–7
  '648518347585353321', '648518347457883122', '648518347548280196', '648518347533536532',
  '648518347674718802', '648518347532439149', '648518347607675815',
  // 7–8
  '648518347640348448', '648518347529275924', '648518347570165927', '648518347630218919',
  '648518347523557282', '648518347510294164', '648518347624423742',
  // 8–10
  '648518347461944276', '648518347579556099', '648518347583342769', '648518347624840103',
  '648518347481513551', '648518347547252595', '648518347491906349',
  // 10–15
  '648518347576192652', '648518347653492036', '648518347531722004', '648518347598287751',
  '648518347557791959', '648518347641589536', '648518347584662304',
  // 15–25
  '648518347583500064', '648518347516851289', '648518347643562450', '648518347653489220',
  '648518347635747134', '648518347643474976', '648518347578216307',
]
const STUCK = [
  '648518347631220105', '648518347547890291', '648518347599717236', '648518347483607863',
  '648518347504705361', '648518347588598866', '648518347565150535', '648518347646024578',
  '648518347621698487', '648518347555129016', '648518347500357482',
  '648518347601995197', '648518347574400652', '648518347545470835',
  '648518347484945685', '648518347579736231', '648518347644920194',
  '648518347577172675', '648518347624247201', '648518347578269043',
]

const args = probeArgs()
const url = args.value('--url') ?? 'http://localhost:5178/'
const out = args.value('--out') ?? '/tmp/coda-seam-deorphan.json'
const only = args.value('--only')?.split(',').map((id) => id.trim()).filter(Boolean)
const limit = Number(args.value('--limit') ?? Infinity)
const SAMPLE = [
  ...MERGED.map((id) => ({ id, status: 'merged' })),
  ...STUCK.map((id) => ({ id, status: 'stuck' })),
].filter((one) => !only || only.includes(one.id))

const held = args.all.includes('--resume') && existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null
const results = held?.orphans ?? []
const done = new Set(results.map((row) => row.id))
const todo = SAMPLE.filter((one) => !done.has(one.id)).slice(0, limit)
const save = (extra = {}) =>
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), orphans: results, ...extra }, null, 1))

const PROFILE = '/tmp/coda-seam-deorphan-profile'
const token = requireCaveToken()
const { evaluate, waitFor, send, close, on } = await launchChrome({
  port: 9364,
  profile: PROFILE,
  args: ['--use-angle=metal', '--enable-gpu', '--enable-unsafe-webgpu'],
})
deleteProfileOnExit(PROFILE, close)
await send('Page.navigate', { url })
await waitFor('Boolean(document.querySelector("#root"))', 'the app')
if (!(await handCaveToken(send, token))) {
  console.error('the page did not take the CAVE token')
  process.exit(2)
}
await send('Page.reload')
await waitFor('Boolean(document.querySelector("#root"))', 'the app')

// The workflow `coda.science/seam-orphans` opens, run up to Find Parent Neurons.
await evaluate(`(async () => {
  const load = ${APP_MODULE}
  const [builtins, registry, schedMod, workflows, rootIds] = await Promise.all([
    load('/src/data/builtins.ts'),
    load('/src/data/source.ts'),
    load('/src/core/scheduler.ts'),
    load('/src/packs/seam/workflows.ts'),
    load('/src/data/cave/rootIds.ts'),
  ])
  await load('/src/nodes/index.ts')
  builtins.registerBuiltinSources()
  const template = workflows.aedesOrphans()
  const column = (table, name) => (table && table.data[name]) || []
  window.__deorphan = {
    rootIds,
    // Several orphans in one run, as a reader runs the node: what the timing report is about.
    async runMany(ids) {
      const graph = {
        ...template,
        nodes: template.nodes.map((node) =>
          node.id === 'ids' ? { ...node, params: { ...node.params, ids: ids.join(',') } } : node,
        ),
      }
      const scheduler = new schedMod.Scheduler({ resolveSource: (rid) => registry.getSource(rid) })
      const started = performance.now()
      await scheduler.run(graph, { mode: 'full', targets: ['parents'] })
      return {
        seconds: (performance.now() - started) / 1000,
        state: scheduler.info('parents').state,
        error: scheduler.info('parents').error ?? null,
        warnings: [...scheduler.warnings('parents')],
      }
    },
    async run(id) {
      const graph = {
        ...template,
        nodes: template.nodes.map((node) =>
          node.id === 'ids' ? { ...node, params: { ...node.params, ids: id } } : node,
        ),
      }
      // One scheduler per orphan: nothing an earlier orphan left (moments, memos) is shared.
      const scheduler = new schedMod.Scheduler({ resolveSource: (rid) => registry.getSource(rid) })
      const started = performance.now()
      await scheduler.run(graph, { mode: 'full', targets: ['parents'] })
      const seconds = (performance.now() - started) / 1000
      const info = scheduler.info('parents')
      const chains = scheduler.output('parents', 'chains')
      const links = scheduler.output('parents', 'links')
      const rows = []
      for (let i = 0; i < (chains ? chains.length : 0); i++) {
        const path = column(chains, 'path')[i]
        const confs = []
        for (let j = 0; j < (links ? links.length : 0); j++) {
          if (column(links, 'path')[j] === path && column(links, 'listing')[j] === 1) {
            confs.push(column(links, 'conf')[j])
          }
        }
        rows.push({
          rank: column(chains, 'rank')[i],
          path,
          parent: column(chains, 'parent')[i],
          parentL2: column(chains, 'parent_l2')[i],
          parentBy: column(chains, 'parent_by')[i],
          links: column(chains, 'links')[i],
          score: column(chains, 'score')[i],
          weakest: column(chains, 'weakest')[i],
          reason: column(chains, 'reason')[i],
          searches: column(chains, 'searches')[i],
          confs,
        })
      }
      return {
        seconds,
        state: info.state,
        error: info.error ?? null,
        warnings: [...scheduler.warnings('parents')],
        chains: rows,
      }
    },
    // Where each root is today, by a vote over its chunks, and how big that root is.
    async today(roots) {
      const options = { deployment: ${JSON.stringify(AEDES_DEPLOYMENT)} }
      const votes = await rootIds.rootsByMajority('wclee_aedes_brain', { pinned: Date.now() }, roots, options)
      const graphene = await rootIds.grapheneFor('wclee_aedes_brain', options)
      const now = [...new Set([...votes.values()].map((v) => v.root))]
      const sizes = await rootIds.l2ChunkCounts(graphene, now, options)
      return Object.fromEntries(
        roots.map((root) => {
          const v = votes.get(root)
          return [root, v ? { root: v.root, share: v.share, l2: sizes.get(v.root) ?? null } : null]
        }),
      )
    },
  }
  return true
})()`, 10 * 60 * 1000)

if (args.all.includes('--together')) {
  const details = []
  on('Runtime.consoleAPICalled', (event) => {
    const text = (event.args ?? []).map((a) => a.value ?? '').join(' ')
    if (text.startsWith('Find Parent Neurons:')) details.push(text)
  })
  const warm = args.value('--warm') ?? '648518347532911725'
  console.log(`warm-up on ${warm}…`)
  const w = await evaluate(`window.__deorphan.runMany(${JSON.stringify([warm])})`, 30 * 60 * 1000)
  console.log(`  ${w.state} in ${w.seconds.toFixed(0)} s`)
  details.length = 0
  const ids = todo.map((one) => one.id)
  console.log(`${ids.length} orphans in one run…`)
  const got = await evaluate(`window.__deorphan.runMany(${JSON.stringify(ids)})`, 60 * 60 * 1000)
  close()
  console.log(`  ${got.state} in ${got.seconds.toFixed(0)} s${got.error ? ': ' + got.error : ''}`)
  for (const line of got.warnings) console.log(`  warning: ${line}`)
  for (const line of details) console.log(`  ${line}`)
  process.exit(0)
}

for (const [i, one] of todo.entries()) {
  let row
  try {
    row = await evaluate(`window.__deorphan.run(${JSON.stringify(one.id)})`, 30 * 60 * 1000)
  } catch (error) {
    row = { seconds: null, state: 'probe-error', error: String(error), warnings: [], chains: [] }
  }
  results.push({ ...one, ...row })
  save()
  const best = row.chains.find((c) => c.path)
  console.log(
    `${String(i + 1).padStart(2)}/${todo.length} ${one.id} ${one.status.padEnd(6)} ` +
      `${row.state} ${row.seconds?.toFixed(0) ?? '—'} s  ` +
      (best
        ? `${row.chains.filter((c) => c.path).length} chains, best ${best.score?.toFixed(3)} → ${best.parent} (${best.parentBy}, ${best.links} links)`
        : `no chain: ${row.chains[0]?.reason ?? row.error ?? '—'}`),
  )
}

// Today's roots for every orphan and every parent found, in one pass.
const roots = [
  ...new Set(results.flatMap((r) => [r.id, ...r.chains.filter((c) => c.parent).map((c) => c.parent)])),
]
const today = await evaluate(`window.__deorphan.today(${JSON.stringify(roots)})`, 20 * 60 * 1000)
close()

const PARENT_CHUNKS = 200
for (const r of results) {
  const truth = today[r.id]
  r.truth = truth
  r.answerable = Boolean(truth && truth.l2 !== null && truth.l2 >= PARENT_CHUNKS)
  for (const c of r.chains) {
    const mapped = c.parent ? today[c.parent] : null
    c.today = mapped
    c.right = Boolean(r.answerable && mapped && mapped.root === truth.root)
  }
}
save({ today })

// The summary.
const f = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(d))
const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : NaN
}
for (const status of ['merged', 'stuck']) {
  const group = results.filter((r) => r.status === status)
  const answerable = group.filter((r) => r.answerable)
  const withChain = group.filter((r) => r.chains.some((c) => c.path))
  const top = answerable.filter((r) => r.chains.find((c) => c.path)?.right)
  const any = answerable.filter((r) => r.chains.some((c) => c.right))
  console.log(
    `\n${status}: ${group.length} orphans, ${answerable.length} in a large root today, ` +
      `${withChain.length} with a chain`,
  )
  console.log(
    `  right parent: best chain ${top.length}/${answerable.length}, any chain ${any.length}/${answerable.length}`,
  )
  console.log(`  median time ${f(median(group.map((r) => r.seconds)), 0)} s`)
}
const chains = results.flatMap((r) => (r.answerable ? r.chains.filter((c) => c.path) : []))
const right = chains.filter((c) => c.right)
const wrong = chains.filter((c) => !c.right)
console.log(
  `\nchain score, right vs wrong (answerable orphans): median ${f(median(right.map((c) => c.score)), 3)} ` +
    `(n=${right.length}) vs ${f(median(wrong.map((c) => c.score)), 3)} (n=${wrong.length})`,
)
console.log(
  `weakest link, right vs wrong: median ${f(median(right.map((c) => c.weakest)), 3)} vs ${f(median(wrong.map((c) => c.weakest)), 3)}`,
)
console.log(`\nwritten to ${out}`)
