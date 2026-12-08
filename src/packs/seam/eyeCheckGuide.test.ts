/**
 * `docs/eye-check.md` against the code: SEAM's agents build checks and read verdicts back from what
 * that guide prints, so what it prints must load. The link below was made by the guide's own Python
 * (`coda_link(eye_check_workflow(check))`), not by Coda: it pins that the recipe and Coda's reader
 * agree on the packing.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { deserializeGraph } from '../../core/graph'
import { decodePacked, parseShareFragment } from '../../data/share/fragment'
import '../../nodes'
import { EYE_CHECK_TEXT } from './__fixtures__/eyeCheckItems'
import { decodeEyeVerdicts, encodeEyeVerdicts } from './eyeCheck'
import { checkOf, EYE_CHECK_TYPE } from './eyeCheckNode'

const GUIDE = readFileSync(new URL('../../../docs/eye-check.md', import.meta.url), 'utf8')

/** The guide's fenced `json` blocks, in order. */
const jsonBlocks = [...GUIDE.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!)

/** Made by the guide's Python from a check of two items, `i1` and `i2`, in one segmentation layer. */
const PYTHON_LINK =
  'https://coda.science/#!c1.lVPLkpwwDPyVKeXKZoB5wiVVySVblT8Ic_BgBVwBm2CzM4Ti3yPZTMLW7iUXY7ek7raQJ3jB3iqjIU8iaNEJyCfQokXIoRqUxE1ZY_kT5gi0kWgh_z6BkhQNeARu7DjZomhzHPHLAnfGKueJJ7hDHkcw0ko0nehFaxlWDnkDU_FwUbCNwuvTtlg7KIACvwa0LuQV8Gw3rlZ2YzRuNA690Z98UlkbVaIt2Coxi2YIZCNjc_QK04agCxVdhWWEglK1qNmMDec7E53xKc4orS2As8d3sN-M7Qk7L9hM30aMdLPFCnfKq1qsSMOJcJX1hSniAWuGvgxQ12Np2m5wKPPttrK0XLc-b_YSvouLgpK-RCWBJMgs9_AlvDml8eF0yPbxMU0OaZqcM1_04Ud22iVHomXWx-9j4iRKo93Fd-4hkP6PQBb7ImYmy8y_jNCLwtu_CTKD--j_Y9UIXWL_doj25_fGiHpMpURwH592kqpsbW7fuPGfRQ-56wck3QhQVuv5xYRTfZ9X0xyAr0LLhmEpHA2GY5Oir9CtTPvzm0QWksLWVyN6ye5K0wytJt1dBKZDHQxFUGLTBDf8rp7XL6qG_Mg9-htYJG-Qp0v0Ms9_AA'

/** The item ids a text reads as, or the sentence refusing it. */
function itemIds(items: unknown): string[] | string {
  const read = checkOf(items)
  return 'check' in read ? read.check.items.map((item) => item.id) : read.refusal
}

/** The guide's block holding `marker`. */
function block(marker: string): string {
  const found = jsonBlocks.find((one) => one.includes(marker))
  if (found === undefined) throw new Error(`docs/eye-check.md has no json block with ${marker}`)
  return found
}

/** A loaded workflow as the guide describes it: the check wired into a viewer, on a dashboard. */
function expectGuideWorkflow(json: string) {
  const { graph, warnings } = deserializeGraph(json)
  expect(warnings).toEqual([])
  const check = graph.nodes.find((node) => node.type === EYE_CHECK_TYPE)!
  expect(graph.nodes.map((node) => node.type)).toEqual([EYE_CHECK_TYPE, 'out.neuroglancer'])
  expect(graph.edges).toHaveLength(1)
  expect(graph.dashboard?.open).toBe(true)
  expect(graph.dashboard?.tabs[0]?.cells.map((cell) => cell.nodeId)).toEqual(['check', 'view'])
  // The layer bar on, so the reader can switch a layer off to see past it.
  expect(
    graph.nodes.find((node) => node.type === 'out.neuroglancer')?.params['showLayerBar'],
  ).toBe(true)
  return check
}

describe('the Eye Check guide', () => {
  it('prints a link recipe whose links Coda opens, item file and all', async () => {
    const ref = parseShareFragment(PYTHON_LINK.slice(PYTHON_LINK.indexOf('#')))
    if (ref.kind !== 'packed') throw new Error(`read as ${ref.kind}`)
    const check = expectGuideWorkflow(await decodePacked(ref.blob))
    expect(itemIds(check.params['items'])).toEqual(['i1', 'i2'])
    // An 18-digit id written by Python arrives as the same text.
    expect(check.params['items']).toContain('"720575940621522189"')
  })

  it('prints Python that writes and reads that packing', () => {
    // PYTHON_LINK is frozen output, so the Python it came from is held here: an edit to any of
    // these makes links Coda cannot open, or a reader that cannot open Coda's.
    const python = [...GUIDE.matchAll(/```python\n([\s\S]*?)```/g)].map((m) => m[1]!).join('\n')
    for (const part of [
      'zlib.compressobj(level=9, wbits=-15)',
      'base64.urlsafe_b64encode(packed).decode().rstrip("=")',
      'site + "#!c1." +',
      '"params": {"items": json.dumps(check',
      'zlib.decompress(raw, wbits=-15)',
      'base64.urlsafe_b64decode(blob + "=" * (-len(blob) % 4))',
      'n["type"] == "seam:eyeCheck"',
      '"showLayerBar": True',
      'json.loads(node["params"].get("verdicts")',
    ]) {
      expect(python, part).toContain(part)
    }
  })

  it('prints a workflow that loads, with an item file in it', () => {
    const filled = block('"nodes"').replace(
      '"<the item file, as a JSON string>"',
      JSON.stringify(EYE_CHECK_TEXT),
    )
    const check = expectGuideWorkflow(filled)
    expect(itemIds(check.params['items'])).toEqual(itemIds(EYE_CHECK_TEXT))
  })

  it('prints an item file of the shape the card reads', () => {
    expect(itemIds(block('"question"').replaceAll('…', 'x'))).toEqual(['e01'])
  })

  it('prints the verdict record the card writes, and reads it back the same', () => {
    const record = block('"verdict": "yes"')
    const read = decodeEyeVerdicts(record)
    expect(Object.fromEntries(read)).toEqual(JSON.parse(record).items)
    // Written back, it is the printed record minified: same order, same fields, nothing added.
    expect(encodeEyeVerdicts(read)).toBe(JSON.stringify(JSON.parse(record)))
  })
})
