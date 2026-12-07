/**
 * The tabs-and-rows reshaping behind the styling panel.
 *
 * Tested against the *real* `out.network` definition rather than a fixture, because the
 * thing worth guarding is the claim that reorganising its params changed nothing: every
 * control the flat rail used to show still reaches the panel, exactly once.
 */

import { describe, expect, it } from 'vitest'

import type { NodeDefinition, ParamDef, ParamValues } from '../../core/node'
import { columnsAdmit, defaultParams, makeInferContext, visibleParams } from '../../core/node'
import { T, column, tableSchema } from '../../core/types'
import { listableNodeDefs, requireNodeDef } from '../../core/registry'
import '../../nodes'
import type { CompositeRow, ParamRow } from './paramGroups'
import {
  UNGROUPED_TAB,
  bucketParams,
  facetLabel,
  groupParams,
  panelTabs,
  paramsForPanel,
  railParams,
} from './paramGroups'

const def = requireNodeDef('out.network')
const base = defaultParams(def)
const presentational = (param: ParamDef) => param.presentational === true

const composites = (rows: ParamRow[]) =>
  rows.filter((r): r is CompositeRow => r.kind === 'composite')
const rowLabels = (rows: ParamRow[]) =>
  rows.map((row) => (row.kind === 'composite' ? row.label : row.param.label))

/** Every param id the rendered tabs put on screen, in order. */
function shownIds(tabs: ReturnType<typeof groupParams>): string[] {
  const ids: string[] = []
  for (const tab of tabs) {
    for (const row of tab.rows) {
      if (row.kind === 'single') ids.push(row.param.id)
      else {
        if (row.primary) ids.push(row.primary.id)
        if (row.value) ids.push(row.value.id)
        for (const extra of row.extras) ids.push(extra.id)
      }
    }
  }
  return ids
}

describe('groupParams over out.network', () => {
  it('produces the declared tabs, in the declared order', () => {
    const tabs = groupParams(def, base, presentational)
    expect(tabs.map((t) => t.id)).toEqual(['node', 'link', 'layout'])
    expect(tabs.map((t) => t.label)).toEqual(['Node', 'Link', 'Layout'])
  })

  it('shows every param the flat rail did, and no more', () => {
    // `railParams`, not a copy of its filter. This restated the rule inline, which meant the rail
    // could grow a clause — `ownControls` did exactly that — and this test would go on comparing
    // the sidebar against a rule the rail no longer followed.
    // Both read `paramsForPanel`, so the sidebar's Filter tab — a data group — is on the rail too.
    const rail = railParams(def, base).map((p) => p.id)
    expect([...shownIds(groupParams(def, base, paramsForPanel(def)))].sort()).toEqual(
      [...rail].sort(),
    )
  })

  it('shows each param exactly once', () => {
    const ids = shownIds(groupParams(def, base, presentational))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('leaves nothing ungrouped, so the Other tab never appears', () => {
    expect(groupParams(def, base, presentational).map((t) => t.id)).not.toContain(UNGROUPED_TAB)
  })

  it('keeps the selection out, exactly as the rail did — it is not presentational', () => {
    expect(shownIds(groupParams(def, base, presentational))).not.toContain('selection')
  })
})

describe('composite rows', () => {
  const tabs = groupParams(def, base, presentational)
  const node = tabs.find((t) => t.id === 'node')!
  const link = tabs.find((t) => t.id === 'link')!

  it('collapses colour’s three params into one labelled row', () => {
    const colour = composites(node.rows).find((r) => r.key === 'nodeColor')!
    expect(colour.label).toBe('Colour')
    expect(colour.primary?.id).toBe('nodeColorMode')
    // Default mode is categorical, so the column picker is the visible value, not the swatch.
    expect(colour.value?.id).toBe('nodeColorBy')
    // …and the palette hangs off the same row as an extra, because which colours and which
    // column are one decision called "colour".
    expect(colour.extras.map((p) => p.id)).toEqual(['nodePalette'])
  })

  it('drops the palette from the row for a mode that cycles nothing', () => {
    const flat = groupParams(def, { ...base, nodeColorMode: 'constant' }, presentational)
    const colour = composites(flat.find((t) => t.id === 'node')!.rows).find(
      (r) => r.key === 'nodeColor',
    )!
    expect(colour.extras).toHaveLength(0)
  })

  it('swaps the column picker for the swatch when the mapping says constant', () => {
    const flat = groupParams(def, { ...base, nodeColorMode: 'constant' }, presentational)
    const colour = composites(flat.find((t) => t.id === 'node')!.rows).find(
      (r) => r.key === 'nodeColor',
    )!
    expect(colour.value?.id).toBe('nodeColor')
  })

  it('hangs a size range off its column picker rather than making three rows', () => {
    const size = composites(node.rows).find((r) => r.key === 'nodeSize')!
    expect(size.label).toBe('Size')
    expect(size.primary?.id).toBe('nodeSizeBy')
    expect(size.extras.map((p) => p.id)).toEqual(['nodeSizeMin', 'nodeSizeMax'])
    expect(size.extras.map(facetLabel)).toEqual(['min', 'max'])
  })

  it('reads a row label off the primary, not off whichever member came first', () => {
    expect(rowLabels(node.rows)).toEqual(['Colour', 'Size', 'Shape', 'Border', 'Label'])
    expect(rowLabels(link.rows)).toEqual(['Colour', 'Width', 'Arrows', 'Label'])
  })

  it('hangs link opacity off the link colour row rather than giving it one of its own', () => {
    const colour = composites(link.rows).find((r) => r.key === 'edgeColor')!
    expect(colour.extras.map((p) => p.id)).toEqual(['edgeOpacity'])
    expect(colour.extras.map(facetLabel)).toEqual(['opacity'])
  })

  it('leaves a param with no composite as a row of its own', () => {
    const arrows = link.rows.find((r) => r.kind === 'single' && r.param.id === 'arrows')
    expect(arrows).toBeTruthy()
  })

  it('drops a composite row entirely when every member is hidden', () => {
    // `iterations` is the only layout extra visible under the default force layout; switching
    // to circular hides all three, leaving the algorithm picker alone.
    const circular = groupParams(def, { ...base, layout: 'circular' }, presentational)
    const layout = composites(circular.find((t) => t.id === 'layout')!.rows)[0]!
    expect(layout.extras).toHaveLength(0)
    expect(layout.primary?.id).toBe('layout')
  })

  it('follows visibleIf into the extras, so only the current algorithm’s knobs show', () => {
    const fromColumns = groupParams(def, { ...base, layout: 'columns' }, presentational)
    const layout = composites(fromColumns.find((t) => t.id === 'layout')!.rows)[0]!
    expect(layout.extras.map((p) => p.id)).toEqual(['xColumn', 'yColumn'])
  })

  it('offers the prefuse layout its own knobs, the component one first', () => {
    /*
     * `partition` leads because it is not a tuning detail — on a fragmented graph it is the
     * difference between a picture and a pile, worth more than the choice of force law by an
     * order of magnitude (the table is in `prefusePositions`).
     *
     * It is nonetheless `advanced`, like every param on this node but `layout`: the card draws
     * one control and `network.test.ts` pins that. Burying it costs nothing now that prefuse is
     * the default and its own default is `separate` — the control exists to turn the good
     * behaviour *off*, which is inspector work.
     */
    const prefuse = groupParams(def, { ...base, layout: 'prefuse' }, presentational)
    const layout = composites(prefuse.find((t) => t.id === 'layout')!.rows)[0]!
    expect(layout.extras.map((p) => p.id)).toEqual(['partition', 'springLength'])
  })

  it('keeps ForceAtlas2’s knobs off the prefuse layout, which shares none of them', () => {
    /*
     * `seed`, `barnesHut` and `weightInfluence` are graphology's settings and mean nothing to
     * prefuse. `iterations` is the interesting one: it *would* apply, and it is kept off
     * anyway because its default of 220 is ForceAtlas2's. Prefuse anneals relative to the pass
     * count, so 220 stretches the cooling curve rather than refining — measured at 0.376 in
     * 1,126ms against 0.431 in 536ms for its own default of 100.
     */
    const prefuse = groupParams(def, { ...base, layout: 'prefuse' }, presentational)
    const layout = composites(prefuse.find((t) => t.id === 'layout')!.rows)[0]!
    const ids = layout.extras.map((p) => p.id)
    expect(ids).not.toContain('seed')
    expect(ids).not.toContain('barnesHut')
    expect(ids).not.toContain('weightInfluence')
    expect(ids).not.toContain('iterations')
  })
})

describe('shape is the same control on both viewers that have it', () => {
  /*
   * The scatter's shape channel was a bare `shapeBy` column picker, written before the network
   * needed one; both now come from `shapeParams`, so a reader who learns the control on one
   * viewer knows it on the other. Pinned because the two are independent call sites and the
   * only thing keeping them identical is that neither grew its own spelling.
   */
  const scatter = requireNodeDef('out.scatter')

  const shapeRow = (definition: NodeDefinition, params: ParamValues) => {
    const tabs = groupParams(definition, params, presentational)
    const rows = tabs.flatMap((tab) => tab.rows)
    return composites(rows).find((row) => row.primary?.id.endsWith('ShapeMode'))
  }

  it('offers the same modes on both', () => {
    const network = def.params?.find((p) => p.id === 'nodeShapeMode')
    const point = scatter.params?.find((p) => p.id === 'pointShapeMode')
    expect(network?.kind).toBe('enum')
    expect(point?.kind).toBe('enum')
    const modes = (param: ParamDef | undefined) =>
      param?.kind === 'enum' && Array.isArray(param.options)
        ? param.options.map((option) => option.value)
        : []
    expect(modes(network)).toEqual(['constant', 'categorical'])
    expect(modes(point)).toEqual(['constant', 'categorical'])
  })

  it('swaps the mark picker for a column picker under `by category`, on both', () => {
    /*
     * The `visibleIf` pair that lets one slot hold whichever control currently applies — the
     * same arrangement `colorParams` uses, which is why they render alike. Asserted on `value`
     * rather than `extras`: a composite's value members share one slot by design.
     */
    for (const [definition, prefix] of [
      [def, 'node'],
      [scatter, 'point'],
    ] as const) {
      const values = defaultParams(definition)
      const constant = shapeRow(definition, { ...values, [`${prefix}ShapeMode`]: 'constant' })
      expect(constant?.value?.id).toBe(`${prefix}Shape`)
      const categorical = shapeRow(definition, {
        ...values,
        [`${prefix}ShapeMode`]: 'categorical',
      })
      expect(categorical?.value?.id).toBe(`${prefix}ShapeBy`)
    }
  })

  it('generates the overrides companion the legend writes into, on both', () => {
    expect(def.params?.some((p) => p.id === 'nodeShapeOverrides')).toBe(true)
    expect(scatter.params?.some((p) => p.id === 'pointShapeOverrides')).toBe(true)
  })
})

describe('link colour offers no sequential mode', () => {
  /*
   * Measured, not preferred: the blue ramp's receding end is 1.46:1 on the dark surface, and
   * clamping it to clear 3:1 drops adjacent steps to ΔL 0.047 against a 0.06 floor. Fine for
   * an area mark, unusable for a hairline. If someone adds it back, this is the tripwire.
   */
  const mode = (def.params ?? []).find((p) => p.id === 'edgeColorMode')!

  it('offers a constant and a category, and nothing driven by magnitude', () => {
    const options = mode.kind === 'enum' && Array.isArray(mode.options) ? mode.options : []
    // The two endpoint modes are identity, not magnitude: a link borrows the colour of the
    // node at one of its ends, so it lands on a palette slot somebody already validated.
    expect(options.map((o) => o.value)).toEqual([
      'constant',
      'categorical',
      'sourceNode',
      'targetNode',
    ])
    expect(options.map((o) => o.value)).not.toContain('sequential')
  })

  it('still offers it for nodes, which are area marks', () => {
    const nodeMode = (def.params ?? []).find((p) => p.id === 'nodeColorMode')!
    const options =
      nodeMode.kind === 'enum' && Array.isArray(nodeMode.options) ? nodeMode.options : []
    expect(options.map((o) => o.value)).toContain('sequential')
  })

  it('defaults links to the ink they have always been drawn in', () => {
    expect(mode.default).toBe('constant')
    const constant = (def.params ?? []).find((p) => p.id === 'edgeColor')!
    expect(constant.default).toBe('muted')
  })
})

describe('groupParams safety net', () => {
  const stub = (
    params: ParamDef[],
    groups?: NodeDefinition['paramGroups'],
  ): NodeDefinition => ({
    type: 'test.stub',
    label: 'Stub',
    category: 'visualisation',
    cost: 'cheap',
    ...(groups ? { paramGroups: groups } : {}),
    params,
    evaluate: () => ({}),
  })

  const plain = (id: string, group?: string): ParamDef => ({
    id,
    kind: 'boolean',
    label: id,
    default: false,
    ...(group ? { group } : {}),
  })

  it('collects a param the definition forgot to group, rather than losing it', () => {
    const tabs = groupParams(
      stub([plain('a', 'x'), plain('stray')], [{ id: 'x', label: 'X' }]),
      {},
    )
    expect(tabs.map((t) => t.id)).toEqual(['x', UNGROUPED_TAB])
    expect(shownIds(tabs)).toContain('stray')
  })

  it('does the same for a param naming a group that does not exist', () => {
    const tabs = groupParams(stub([plain('a', 'ghost')], [{ id: 'x', label: 'X' }]), {})
    expect(tabs.map((t) => t.id)).toEqual([UNGROUPED_TAB])
  })

  it('keeps a tab out of the panel when everything in it is filtered away', () => {
    const tabs = groupParams(
      stub([plain('a', 'x')], [{ id: 'x', label: 'X' }]),
      {},
      () => false,
    )
    expect(tabs).toHaveLength(0)
  })

  it('does not merge same-named composites living in different tabs', () => {
    // Both the node and the link half call their row "Label"; sharing a key must not move a
    // control into the wrong tab.
    const shared = (id: string, group: string): ParamDef => ({
      ...plain(id, group),
      composite: { key: 'label', role: 'primary', label: 'Label' },
    })
    const tabs = groupParams(
      stub(
        [shared('a', 'x'), shared('b', 'y')],
        [
          { id: 'x', label: 'X' },
          { id: 'y', label: 'Y' },
        ],
      ),
      {},
    )
    expect(tabs.map((t) => t.rows.length)).toEqual([1, 1])
    expect(shownIds(tabs)).toEqual(['a', 'b'])
  })
})

/**
 * The panel's promise, checked against every node that opts into it.
 *
 * Presentational-only is what makes a styling panel safe to touch, and `affectsData` is the
 * deliberate, *visible* way out of it. A node that quietly admitted a data param to an
 * ordinary tab would go stale with nothing on screen saying why — which is exactly the
 * confusion `ParamGroup.affectsData` exists to prevent, so the absence of a flag has to be a
 * claim something checks rather than an omission nobody notices.
 */
describe('the panel admission rule, over every grouped node', () => {
  const grouped = listableNodeDefs().filter((d) => (d.paramGroups ?? []).length > 0)

  it('covers more than one node, or this proves nothing', () => {
    expect(grouped.length).toBeGreaterThan(1)
  })

  for (const node of grouped) {
    it(`${node.type} admits only presentational params outside a declared data tab`, () => {
      const dataTabs = new Set(
        (node.paramGroups ?? []).filter((g) => g.affectsData).map((g) => g.id),
      )
      const admits = paramsForPanel(node)
      for (const param of node.params ?? []) {
        if (!admits(param)) continue
        if (dataTabs.has(param.group ?? '')) continue
        expect(param.presentational, `${node.type}.${param.id}`).toBe(true)
      }
    })

    it(`${node.type} places every panel param in a declared tab`, () => {
      // Anything ungrouped still reaches the panel, in a trailing "Other" tab — the right
      // safety net, and the wrong home for a control that has one.
      const known = new Set((node.paramGroups ?? []).map((g) => g.id))
      const admits = paramsForPanel(node)
      for (const param of node.params ?? []) {
        if (!admits(param)) continue
        expect(known.has(param.group ?? ''), `${node.type}.${param.id}`).toBe(true)
      }
    })
  }
})

// ---------------------------------------------------------------------------

/**
 * The card's half of the same bucketing.
 *
 * `compare.connectivity` is why the card tabs at all: four settings per dataset behind an arity
 * param, so its band is linear in something the user sets. These pin the two things that make
 * the arrangement work rather than merely exist — that the arity control is in the tab a fresh
 * card opens on, and that turning the arity down takes the tabs with it.
 */
describe('bucketParams over compare.connectivity, the card filter', () => {
  const compare = requireNodeDef('compare.connectivity')
  const card = (p: ParamDef) => !p.advanced
  const at = (datasetCount: number) =>
    bucketParams(compare, { ...defaultParams(compare), datasetCount }, card)

  it('opens with a Settings tab and one per dataset', () => {
    expect(at(2).map((b) => b.label)).toEqual(['Settings', 'Dataset 1', 'Dataset 2'])
    expect(at(4).map((b) => b.label)).toEqual([
      'Settings',
      'Dataset 1',
      'Dataset 2',
      'Dataset 3',
      'Dataset 4',
    ])
  })

  /*
   * The first bucket is the one the card selects by default, and `datasetCount` is what brings
   * the other tabs into existence — behind `Dataset 3` it would be a control you need in order
   * to reach the tab hiding it.
   */
  it('keeps the arity control in the first tab', () => {
    expect(at(4)[0]!.params.map((p) => p.id)).toEqual(['datasetCount', 'minWeight'])
  })

  it('drops a dataset tab when the arity comes back down', () => {
    expect(at(4)).toHaveLength(5)
    expect(at(2)).toHaveLength(3)
    // Nothing is stranded: every visible card param is in exactly one tab.
    const shown = at(2).flatMap((b) => b.params.map((p) => p.id))
    const params = { ...defaultParams(compare), datasetCount: 2 }
    const flat = visibleParams(compare, params)
      .filter(card)
      .map((p) => p.id)
    expect([...shown].sort()).toEqual([...flat].sort())
    expect(new Set(shown).size).toBe(shown.length)
  })

  /*
   * The rule that keeps the strip off cards nobody asked for: the card draws one only past two
   * tabs. `out.viewer3d` has no generic rows at all and `out.network` has one, in one group.
   */
  it.each([
    ['out.viewer3d', 0],
    ['out.network', 1],
  ])('leaves %s alone, at %i bucket(s)', (type, expected) => {
    const def = requireNodeDef(type)
    expect(bucketParams(def, defaultParams(def), card)).toHaveLength(expected)
  })
})

describe('which controls a generic surface draws', () => {
  const param = (over: Partial<ParamDef>): ParamDef =>
    ({ id: 'p', kind: 'boolean', label: 'P', default: false, ...over }) as ParamDef

  const defOf = (params: ParamDef[], over: Partial<NodeDefinition> = {}): NodeDefinition =>
    ({ type: 't', label: 'T', params, ...over }) as NodeDefinition

  it('draws presentational params and refuses the rest', () => {
    // A rail that could edit a data param would restyle a result into being wrong: the whole
    // promise of these surfaces is that touching them never marks the graph stale.
    const def = defOf([
      param({ id: 'colour', presentational: true }),
      param({ id: 'minWeight' }),
    ])
    expect(railParams(def, {}).map((p) => p.id)).toEqual(['colour'])
  })

  /** Written by a widget, reachable in the inspector, advertised nowhere (`ParamBase.internal`). */
  it('draws no internal param, presentational or in a data group', () => {
    const def = defOf(
      [
        param({ id: 'colour', presentational: true }),
        param({ id: 'recent', presentational: true, internal: true }),
        param({ id: 'cursor', group: 'tune', internal: true }),
      ],
      { paramGroups: [{ id: 'tune', label: 'Tune', affectsData: true }] },
    )
    expect(railParams(def, {}).map((p) => p.id)).toEqual(['colour'])
    expect(
      railParams(requireNodeDef('seam:proofreadMerges'), {}).map((p) => p.id),
    ).not.toContain('recent')
    expect(railParams(requireNodeDef('out.neuroglancer'), {}).map((p) => p.id)).not.toContain(
      'view',
    )
  })

  it('draws a data group the node declares, since that is the node opting its knobs in', () => {
    // The dashboard cell only ever gets this rail, so without it a node's deliberately exposed
    // data controls — Split Axon/Dendrite's thresholds, a heatmap's order — reach no cell.
    const def = defOf(
      [
        param({ id: 'colour', presentational: true }),
        param({ id: 'threshold', group: 'tune' }),
        param({ id: 'minWeight', group: 'plain' }),
      ],
      {
        paramGroups: [
          { id: 'tune', label: 'Tune', affectsData: true },
          { id: 'plain', label: 'Plain' },
        ],
      },
    )
    expect(railParams(def, {}).map((p) => p.id)).toEqual(['colour', 'threshold'])
  })

  it('puts Split Axon/Dendrite’s controls on its rail, flow and the synapse toggle included', () => {
    const def = requireNodeDef('neuron.splitCompartments')
    expect(railParams(def, {}).map((p) => p.id)).toEqual([
      'method',
      'flowThresh',
      'splitVal',
      'heal',
      'flow',
      'showSynapses',
    ])
    // Label propagation swaps flow's knobs, and flow's value switch, for its own.
    expect(railParams(def, { method: 'propagation' }).map((p) => p.id)).toEqual([
      'method',
      'heal',
      'weighting',
      'alpha',
      'maxIter',
      'tol',
      'probability',
      'showSynapses',
    ])
    // A split by ROI tests each node on its own, so it has no heal and no per-node value.
    expect(railParams(def, { method: 'roi' }).map((p) => p.id)).toEqual([
      'method',
      'inside',
      'volumes',
      'margin',
      'showSynapses',
    ])
    expect(railParams(def, { method: 'tag' }).map((p) => p.id)).toEqual([
      'method',
      'heal',
      'axonTags',
      'dendriteTags',
      'showSynapses',
    ])
  })

  it('honours visibleIf, so a hidden control is not drawn somewhere else', () => {
    const def = defOf([
      param({ id: 'a', presentational: true }),
      param({ id: 'b', presentational: true, visibleIf: (v) => v['a'] === true }),
    ])
    expect(railParams(def, { a: false }).map((p) => p.id)).toEqual(['a'])
    expect(railParams(def, { a: true }).map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('draws nothing for a node whose body is already a control surface', () => {
    /*
     * `ownControls`. Without it, expanding Neuron Topology drew its seventeen presentational
     * params in the header *and* in the card a few pixels below — the same pager, the same layer
     * toggles, the same six sliders, twice. The failure is entirely visual, which is why the
     * rule is asserted here as arithmetic rather than left to a surface nobody can render in
     * jsdom: the card mounts a WebGL canvas.
     */
    const params = [param({ id: 'colour', presentational: true })]
    expect(railParams(defOf(params), {})).toHaveLength(1)
    expect(railParams(defOf(params, { ownControls: true }), {})).toHaveLength(0)
  })

  it('is what Neuron Topology declares, and what no ordinary viewer does', () => {
    // Both directions: the flag reaching a plain viewer would silently strip its only controls.
    expect(requireNodeDef('out.topology').ownControls).toBe(true)
    expect(railParams(requireNodeDef('out.topology'), {})).toHaveLength(0)
    for (const type of ['out.barChart', 'out.heatmap', 'out.table', 'out.viewer3d']) {
      expect(
        requireNodeDef(type).ownControls,
        `${type} should not claim its own controls`,
      ).toBe(undefined)
      expect(railParams(requireNodeDef(type), {}).length).toBeGreaterThan(0)
    }
  })
})

describe('the 3D View’s per-node colour modes', () => {
  it('offers by compartment and by node value on skeletons, with the ramp under the second', () => {
    const def = requireNodeDef('out.viewer3d')
    const mode = def.params?.find((p) => p.id === 'skeletonColorMode')
    if (mode?.kind !== 'enum' || !Array.isArray(mode.options))
      throw new Error('expected options')
    expect(mode.options.map((o) => o.value)).toEqual(
      expect.arrayContaining(['compartment', 'nodeValue']),
    )
    const shown = visibleParams(def, {
      ...defaultParams(def),
      skeletonColorMode: 'nodeValue',
    }).map((p) => p.id)
    expect(shown).toEqual(expect.arrayContaining(['skeletonNodeValue', 'skeletonColorRamp']))
    expect(shown).not.toContain('skeletonColorBy')
    // Points have no per-node values to colour by.
    const points = def.params?.find((p) => p.id === 'pointColorMode')
    if (points?.kind !== 'enum' || !Array.isArray(points.options))
      throw new Error('expected options')
    expect(points.options.map((o) => o.value)).not.toContain('nodeValue')
  })
})

describe("the styling sidebar asks a param's columns (`whenColumns`)", () => {
  // The card and the inspector ask `paramShown`; the sidebar is where `Log X` and `Aspect`
  // mostly live, so it has to ask too, or a date axis offers a log scale that does nothing.
  const scatter = requireNodeDef('out.scatter')
  const axesTab = (x: string) => {
    const params = { ...defaultParams(scatter), x, y: 'n' }
    const ctx = makeInferContext(scatter, params, {
      in: T.table(tableSchema(column('when', 'time'), column('k', 'f64'), column('n', 'i64'))),
    })
    const tabs = panelTabs(scatter, params, 'auto', (p) => columnsAdmit(p, scatter, ctx))
    const axes = tabs.find((t) => t.id === 'axes')
    return axes ? axes.rows.flatMap((r) => (r.kind === 'single' ? [r.param.id] : [])) : []
  }

  it('drops Log X and Aspect for a time X, and keeps them for a number', () => {
    expect(axesTab('when')).not.toContain('xLog')
    expect(axesTab('when')).not.toContain('aspect')
    expect(axesTab('k')).toEqual(expect.arrayContaining(['xLog', 'aspect']))
  })
})
