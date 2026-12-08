/**
 * Eye Check's done-when test (docs/seam-eye-check-plan.md, phase 5; SEAM's handoff
 * `docs/handoffs/coda-eye-check.md`, "Done when"), end to end in a real browser:
 *
 *   1. the Aedes dense eye check, converted to item file v1, made into one link by the Python
 *      `docs/eye-check.md` prints (`probe-eye-check.py`, which runs the guide's own code);
 *   2. the link opened in a fresh browser profile — it opens on the dashboard by itself;
 *   3. every item judged with keys pressed in the Neuroglancer frame, nothing else, and after each
 *      press the next item's segments and camera in the frame, with **every layer object kept**
 *      (in place — no layer rebuilt between items);
 *   4. Download CSV pressed, and the Share workflow link (In the link) copied out of the dialog;
 *   5. the guide's Python reading the verdicts back from the CSV and from the link: both equal to
 *      what was pressed.
 *
 * Reads only: Aedes EM and segmentation over CAVE, with your token. Writes nothing anywhere.
 *
 *   pnpm dev --port 5179   (in another shell)
 *   pnpm probe:eye-check --url http://localhost:5179/ \
 *     [--items <SEAM's old items.json, or an item file v1>] [--keep]
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  APP_MODULE,
  deleteProfileOnExit,
  handCaveToken,
  launchChrome,
  pollUntil,
  probeArgs,
  probeReport,
  requireCaveToken,
} from './lib/browserProbe.mjs'

const args = probeArgs()
const url = args.value('--url') ?? 'http://localhost:5179/'
const items =
  args.value('--items') ?? join(homedir(), 'Github/SEAM/data/aedes/dense/eye/items.json')
const work = mkdtempSync(join(tmpdir(), 'coda-eye-check-'))
// Gone on any exit before the browser starts; after, `deleteProfileOnExit` takes it with the profile.
let launched = false
process.on('exit', () => {
  if (!launched && !args.keep) rmSync(work, { recursive: true, force: true })
})
const HALF = join(dirname(fileURLToPath(import.meta.url)), 'probe-eye-check.py')
const python = (...rest) => execFileSync('python3', [HALF, ...rest], { encoding: 'utf8' }).trim()

// 1. The check and its link, by the guide's Python.
const checkFile = join(work, 'check.json')
console.log(python('convert', items, checkFile))
const link = python('link', checkFile, url)
console.log(`link: ${link.length} characters`)

const STORE = `(await (${APP_MODULE})('/src/store/graphStore.ts')).useGraphStore`
const PROFILE = join(work, 'profile')
const TEXT = JSON.stringify(readFileSync(checkFile, 'utf8'))
const token = requireCaveToken()
const { send, evaluate, waitFor, screenshot, close, rect, click } = await launchChrome({
  port: 9485,
  profile: PROFILE,
  width: 1600,
  height: 1000,
  args: ['--use-angle=metal', '--enable-gpu'],
})
launched = true
// The whole working folder goes with the profile: the check, the CSV, the browser's state.
if (!args.keep) deleteProfileOnExit(work, close)
else console.log(`kept: ${work} (its profile/ holds your CAVE token: delete it when done)`)
const { check: ok, finish } = probeReport()

// 2. A fresh profile, the token handed over, then the link opened as a page of its own (a
// fragment change alone is not a page load, and the link is read once per load).
await send('Page.navigate', { url })
await waitFor(`!!document.querySelector('.app .toolbar')`, 'the shell to mount')
if (!(await handCaveToken(send, token))) {
  console.error('the page did not take the CAVE token')
  process.exit(2)
}
await send('Page.navigate', { url: 'about:blank' })
await send('Page.navigate', { url: link })
await waitFor(`!!document.querySelector('.app .toolbar')`, 'the shell, from the link')
const FRAME = `document.querySelector('.ng-frame iframe')`
const VIEWER = `${FRAME}.contentWindow.viewer`
await waitFor(`!!${FRAME}?.contentWindow?.viewer`, 'the viewer, on the dashboard', { tries: 600 })
ok(
  await evaluate(`(async () => (${STORE}).getState().dashboardOpen)()`),
  'the link opens on the dashboard',
)

const EYE = `(await (${APP_MODULE})('/src/packs/seam/eyeCheck.ts'))`
const ROUND = `(xs) => [...xs].map((x) => Math.round(x * 10) / 10)`
/** The card's cursor and its verdicts (item → value), decoded by the card's own codec. */
const card = () =>
  evaluate(`(async () => {
    const node = (${STORE}).getState().graph.nodes.find((n) => n.type === 'seam:eyeCheck')
    const verdicts = ${EYE}.decodeEyeVerdicts(node.params.verdicts)
    return { item: node.params.item,
      verdicts: Object.fromEntries([...verdicts].flatMap(([id, r]) => (r.verdict ? [[id, r.verdict]] : []))) }
  })()`)

/*
 * What the card makes of the file, from its own code: the name it shows, the answers that have
 * keys, and per item the scene and camera it hands the viewer (`itemScene`) — so any item file v1
 * is checked as the card reads it, camera from `base` and points included.
 */
const read = await evaluate(`(async () => {
  const m = ${EYE}
  const round = ${ROUND}
  const read = m.parseEyeCheck(${TEXT})
  if (!('check' in read)) return { refusal: read.refusal }
  const check = read.check
  if (check.items.some((item) => item.scene))
    return { refusal: 'an item has a scene of its own; this probe measures the in-place shape (one base, every item on its layer list)' }
  return {
    name: check.name,
    answers: check.choices.flatMap((c) => (c.code ? [{ value: c.value, code: c.code }] : [])),
    items: check.items.map((item) => {
      const { scene, camera } = m.itemScene(check, item, { showHidden: false })
      const segments = {}
      const points = {}
      // As the frame holds them: a listed-but-hidden \`!id\` is not drawn, and coordinates are float32.
      const f32 = (xs) => round([...xs].map(Math.fround))
      for (const layer of scene.layers ?? []) {
        if (Array.isArray(layer.segments))
          segments[layer.name] = layer.segments.map(String).filter((id) => !id.startsWith('!')).sort()
        if (Array.isArray(layer.annotations))
          points[layer.name] = layer.annotations.map((a) => JSON.stringify(f32(a.point))).sort()
      }
      return { id: item.id, segments, points, camera: { ...camera,
        ...(camera.position ? { position: f32(camera.position) } : {}) } }
    }),
  }
})()`)
if (read.refusal) {
  console.error(`the card refuses the item file: ${read.refusal}`)
  process.exit(2)
}
const { answers } = read
ok(answers.length > 0, `the check has answers with keys (${answers.map((a) => a.code.slice(3)).join(' ')})`)

/** The frame's segments, points and camera, and the card's cursor, in one read. */
const FRAMESTATE = `(async () => {
  const round = ${ROUND}
  const v = ${VIEWER}
  const node = (${STORE}).getState().graph.nodes.find((n) => n.type === 'seam:eyeCheck')
  const out = { item: node.params.item, layers: {}, camera: { position: round(v.navigationState.position.value),
    projectionScale: v.projectionScale.value, crossSectionScale: v.crossSectionScale.value } }
  for (const m of v.layerManager.managedLayers) {
    const g = m.layer?.displayState?.segmentationGroupState?.value
    const local = m.layer?.localAnnotations?.annotationMap
    out.layers[m.name] = { kept: m.layer?.__eyeKept === true,
      segs: g ? [...g.visibleSegments].map(String).sort() : null,
      points: local ? [...local.values()].map((a) => JSON.stringify(round(a.point))).sort() : null }
  }
  return out
})()`

/**
 * Until the card is on `want` and the frame shows it: its segments in every layer, its points
 * and its camera. Milliseconds from `t0`, or Infinity after 20 s.
 */
async function settleOn(want, t0 = Date.now()) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  for (;;) {
    const s = await evaluate(FRAMESTATE)
    const shown =
      (s.item || read.items[0].id) === want.id &&
      Object.entries(want.segments).every(([n, segs]) => same(s.layers[n]?.segs, segs)) &&
      Object.entries(want.points).every(([n, pts]) => same(s.layers[n]?.points, pts)) &&
      Object.entries(want.camera).every(([k, value]) => same(s.camera[k], value))
    if (shown) return { ms: Date.now() - t0, kept: Object.values(s.layers).every((l) => l.kept) }
    if (Date.now() - t0 > 20000) return { ms: Infinity, kept: false }
    await sleep(25)
  }
}

ok((await settleOn(read.items[0])).ms !== Infinity, 'the first item shows in the frame')
// Into the frame, as a reader would, and every layer object marked: a rebuilt one has no mark.
const box = await rect('.ng-frame')
await click(box.left + box.width * 0.25, box.top + box.height * 0.5)
await sleep(500)
// Every layer built before it is marked: one still loading would read as rebuilt.
await waitFor(`${VIEWER}.layerManager.managedLayers.every((m) => m.layer)`, 'every layer built')
await evaluate(
  `(() => { for (const m of ${VIEWER}.layerManager.managedLayers) m.layer.__eyeKept = true; return true })()`,
)
// The reader fits the zoom to the task: it must stay as they move (`Reset zoom` off, the default).
const ZOOM = { projectionScale: 7777, crossSectionScale: 3.5 }
await evaluate(
  `(() => { const v = ${VIEWER}; v.projectionScale.value = ${ZOOM.projectionScale}; v.crossSectionScale.value = ${ZOOM.crossSectionScale}; return true })()`,
)
/*
 * On the second item the reader adds a segment, as a double-click would: it must go on the next
 * move (`Keep added segments` off), or that item's segments never match and the move never settles.
 * Not on the first: there the frame takes what it was told from neuroglancer's own fragment, which
 * already lists the pick, so it would go without the fix (`toldByNavigation`).
 */
const [pickLayer] = Object.keys(read.items[0].segments)
const listed = (at) => read.items[at]?.segments[pickLayer] ?? []
const pick = read.items
  .flatMap((item) => item.segments[pickLayer] ?? [])
  .find((id) => !listed(1).includes(id) && !listed(2).includes(id))
async function addPick() {
  await evaluate(
    `(() => { const m = ${VIEWER}.layerManager.managedLayers.find((l) => l.name === ${JSON.stringify(pickLayer)}); m.layer.displayState.segmentationGroupState.value.visibleSegments.add(${pick}n); return true })()`,
  )
  await waitFor(
    `${VIEWER}.layerManager.managedLayers.find((l) => l.name === ${JSON.stringify(pickLayer)}).layer.displayState.segmentationGroupState.value.visibleSegments.has(${pick}n)`,
    'the added segment',
  )
}

// 3. Every item answered by key, pressed in the frame: each keyed answer in turn.
const pressed = {}
const moves = []
let picked = false
// After each press, the card on the next item and the frame showing it — `settleOn` asks both.
for (const [i, item] of read.items.entries()) {
  // Only with a move after it onto an item listing that layer, so the move checks it.
  if (i === 1 && pick && read.items[2]?.segments[pickLayer]) {
    await addPick()
    picked = true
  }
  const answer = answers[i % answers.length]
  const letter = answer.code.slice(3)
  const press = { code: answer.code, key: letter.toLowerCase(), windowsVirtualKeyCode: letter.charCodeAt(0) }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...press })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...press })
  pressed[item.id] = answer.value
  const next = read.items[i + 1]
  if (!next) break
  // Each item's place, with the reader's zoom kept.
  const moved = await settleOn({ ...next, camera: { ...next.camera, ...ZOOM } })
  moves.push(moved)
  if (moved.ms === Infinity || !moved.kept) {
    ok(false, `moving to ${next.id}: ${moved.ms === Infinity ? 'never showed' : 'a layer rebuilt'}`)
    console.log(await screenshot(`eye-check-${next.id}`))
    break
  }
}
// The last answer has no move after it: wait for the card to hold it.
const last = read.items.at(-1).id
await pollUntil(async () => (await card()).verdicts[last] === pressed[last], null, 'the last answer')
const total = read.items.length
ok(same((await card()).verdicts, pressed), `all ${total} items answered from the keyboard, each as pressed`)
if (total > 1) {
  ok(
    moves.length === total - 1 && moves.every((m) => m.kept),
    `every move in place: ${moves.length} moves, every layer object kept, the reader's zoom kept${picked ? ', their added segment dropped' : ''}`,
  )
  const ms = moves.map((m) => m.ms).sort((a, b) => a - b)
  console.log(
    `per move: median ${ms[ms.length >> 1]} ms, slowest ${ms.at(-1)} ms (to the item's segments, points and camera)`,
  )
} else console.log('one item: no move to measure')

// 4. The CSV, by the card's button, and the Share workflow link, by the dialog.
const downloads = join(work, 'downloads')
mkdirSync(downloads)
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads })
ok(
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.eye-check button')].find((b) => b.textContent === 'Download CSV')
    button?.click()
    return !!button
  })()`),
  'Download CSV pressed',
)
const csvOf = () => readdirSync(downloads).find((f) => f.endsWith('.csv'))
await pollUntil(async () => csvOf() !== undefined, null, 'the CSV download')
const csvFile = csvOf()
console.log(`the CSV: ${csvFile}`)

await evaluate(`(() => { document.querySelector('[data-tour="share"]').click(); return true })()`)
await waitFor(`!!document.querySelector('input[aria-label="Shareable link"]')?.value`, 'the share link')
const shared = await evaluate(`document.querySelector('input[aria-label="Shareable link"]').value`)
console.log(`shared link: ${shared.length} characters`)

// 5. The guide's Python, reading both back.
const back = JSON.parse(python('read', read.name, join(downloads, csvFile), shared))
ok(same(back.csv, pressed), 'the guide’s Python reads the pressed verdicts from the CSV')
ok(same(back.link, pressed), 'the guide’s Python reads the same verdicts from the Share workflow link')

console.log(await screenshot('eye-check-done'))
await close()
finish('is the dev server running on --url, and the CAVE token current?')

/** Whether two id → value records hold the same pairs, in whatever order. */
function same(a, b) {
  const pairs = (record) => JSON.stringify(Object.entries(record).sort())
  return pairs(a) === pairs(b)
}
