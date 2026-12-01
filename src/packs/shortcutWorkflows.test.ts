/**
 * A shortcut's workflow is code that names node types, ports and params by string. A rename in
 * any of them would not fail to compile — it would open a workflow with a wire or a setting
 * quietly missing, from a link somebody bookmarked. This is what notices.
 */

import { describe, expect, it } from 'vitest'

import { deserializeGraph, serializeGraph } from '../core/graph'
import { inferGraph } from '../core/inference'
import { inputPorts, outputPorts } from '../core/ports'
import { packOfType, requireNodeDef } from '../core/registry'
import '../nodes'
import { SHORTCUTS } from './shortcuts'
import { SHORTCUT_WORKFLOW_IDS, shortcutWorkflow } from './shortcutWorkflows'

const withWorkflow = SHORTCUTS.filter((one) => one.workflow)

describe('a shortcut’s workflow', () => {
  it('exists for exactly the shortcuts that say they open one', () => {
    expect([...SHORTCUT_WORKFLOW_IDS].sort()).toEqual(withWorkflow.map((one) => one.id).sort())
    expect(shortcutWorkflow('cortex')).toBeUndefined()
  })

  describe.each(withWorkflow.map((one) => [one.id, one] as const))('%s', (id, entry) => {
    const graph = shortcutWorkflow(id)!

    it('is marked as the shortcut’s own, so a second visit finds it', () => {
      expect(graph.meta?.shortcut).toBe(id)
    })

    it('loads as written: no warning, no wire dropped, no setting lost', () => {
      const { graph: read, warnings } = deserializeGraph(serializeGraph(graph))
      expect(warnings).toEqual([])
      expect(read.edges).toHaveLength(graph.edges.length)
      expect(read.meta?.shortcut).toBe(id)
      // A group or dashboard cell naming a card that is not there is dropped on load, silently.
      expect(read.groups).toEqual(graph.groups)
      expect(read.dashboard).toEqual(graph.dashboard)
      for (const node of graph.nodes) {
        const after = read.nodes.find((one) => one.id === node.id)!
        expect(after.type, node.id).toBe(node.type)
        expect(after.params, node.id).toEqual(node.params)
        expect(after.hints, node.id).toEqual(node.hints)
        // Every param written is one the card has: a renamed one would be carried, unread.
        const known = new Set((requireNodeDef(node.type).params ?? []).map((p) => p.id))
        for (const param of Object.keys(node.params)) {
          expect(known.has(param), `${node.id}.${param}`).toBe(true)
        }
      }
    })

    it('wires only ports its cards have', () => {
      const byId = new Map(graph.nodes.map((node) => [node.id, node]))
      for (const edge of graph.edges) {
        const from = byId.get(edge.source)!
        const to = byId.get(edge.target)!
        const outs = outputPorts(requireNodeDef(from.type), from.params).map((p) => p.id)
        const ins = inputPorts(requireNodeDef(to.type), to.params).map((p) => p.id)
        expect(outs, edge.id).toContain(edge.sourceHandle)
        expect(ins, edge.id).toContain(edge.targetHandle)
      }
    })

    it('uses only nodes its shortcut switches on, or ones always offered', () => {
      for (const node of graph.nodes) {
        const pack = packOfType(node.type)
        if (pack !== undefined && !pack.startsWith('core')) {
          expect(entry.packs, node.type).toContain(pack)
        }
      }
    })

    it('has no cycle, and asks the reader for nothing but a neuron', () => {
      const result = inferGraph(graph)
      expect(result.cyclic).toEqual([])
      const errors = Object.entries(result.nodes).flatMap(([node, types]) =>
        types.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => `${node}: ${issue.message}`),
      )
      expect(errors.filter((line) => !line.startsWith('ids:'))).toEqual([])
    })

    it('infers without an error once an ID is in place', () => {
      // A workflow may open with Input IDs empty (`seam-orphans`): its error then hides the rest.
      const filled = {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.type === 'neuron.inputIds'
            ? { ...node, params: { ...node.params, ids: '1' } }
            : node,
        ),
      }
      const errors = Object.entries(inferGraph(filled).nodes).flatMap(([node, types]) =>
        types.issues
          .filter((issue) => issue.severity === 'error')
          .map((i) => `${node}: ${i.message}`),
      )
      expect(errors).toEqual([])
    })
  })
})
