/**
 * The same CSV as `core.uploadTable`, fetched rather than picked.
 *
 * The pair is deliberate and the difference between them is one property: **a URL is
 * reproducible and an upload is not**. So this node needs no storage at all — the graph carries
 * the address, and a colleague opening the file re-fetches it and gets the same table, which is
 * exactly the thing Upload Table cannot do. What it gives up is working at all on a file that
 * only exists on somebody's disk, or behind a login, or on a host that sends no CORS headers.
 * Neither node supersedes the other.
 *
 * ## Everything else follows from being a fetch
 *
 * **`expensive`, and this is invariant 6 in its plainest form.** The URL is a text field. Marked
 * `cheap` it would fire a request per keystroke, at whatever host was half-typed.
 *
 * **The schema is remembered per URL, not observed.** The shape is decided by a remote server
 * that inference may not call (invariant 2), which is the situation `observesOutputSchema`
 * exists for — and it is *almost* right here. What rules it out is `Text columns`: a `columns`
 * param finds its options through `schemaFrom`, which is handed the node's inputs and params
 * and deliberately not `ctx.observed`. Widening it to see the observed schema would make
 * inference resolve that param against a schema the **scheduler** cannot see when it computes
 * the provenance key and resolves `ctx.columns` — the exact desynchronisation invariant 5 is
 * about.
 *
 * So the schema goes somewhere every one of those callers can read: a module-level map keyed by
 * URL, filled by `evaluate`. Same lifetime as an observed schema — empty before the first run
 * and empty again after a reload — and the same idiom as `peekUploadSchema` one layer over,
 * including the announcement that tells the store to infer again now that it can do better.
 *
 * **`refresh` is not decoration.** Cache keys are provenance, so `evaluate` must be
 * deterministic for fixed params — and a file at a URL can change underneath one. That is the
 * hidden mutable state invariant 4 requires an explicit nonce for, exactly as the Dataset node's
 * own `refresh` does. Without it, re-running a workflow against an updated file returns the old
 * table from cache with nothing to say so.
 *
 * **A GitHub file link is rewritten rather than refused.** `rawFileUrl` turns the address bar
 * of a file on github.com into its `raw.githubusercontent.com` twin; the param keeps the pasted
 * text, so everything the user sees, shares and exports is what they typed. Every place that
 * turns the param into a URL goes through it — including the schema map's key, or one node
 * pointed at the page link and another at the raw one would each learn the same table's shape
 * separately, and the second would look unfetched.
 */

import { registerNode } from '../../core/registry'
import type { TableSchema } from '../../core/types'
import { T, columnNames, findColumn } from '../../core/types'
import { readDelimitedResponse } from '../../data/csv'
import { rawFileUrl } from '../../data/rawFileUrl'
import { reportUploadLearned } from '../../data/uploads'
import { importShapeIssues, importShapeParams, readImportShape } from '../lib/importParams'
import { uploadIsNeurons, uploadShapeSchema, uploadShapeTable } from '../lib/tableOps'

/**
 * Schemas seen at each URL this session.
 *
 * Session-scoped on purpose: it is a fact about what a server returned, not about the document,
 * so persisting it would let a saved graph claim columns nobody has fetched. Keyed by URL rather
 * than by node id — two nodes pointed at one file describe the same table, and a node deleted
 * and re-added has not learned anything new.
 */
const schemaByUrl = new Map<string, TableSchema>()

/** The address the param names, in the form that can actually be fetched. Invariant 5's idiom. */
function urlOf(params: { url?: unknown }): string {
  return rawFileUrl(String(params.url ?? ''))
}

/** Test seam, and the reason the map is not exported directly. */
export function resetFetchedSchemas(): void {
  schemaByUrl.clear()
}

registerNode({
  type: 'core.tableFromUrl',
  label: 'Table from URL',
  category: 'utility',
  description:
    'Fetch a CSV or TSV from a URL and read it as a table. A chosen id column is renamed `neuronId` and a chosen type column `type`.',
  guide:
    'Downloads a CSV or TSV file from a web address and reads it as a table. The workflow ' +
    'stores only the address, so anyone opening it gets the same table. The host has to allow ' +
    'cross-origin reads; GitHub file links are handled for you.',
  cost: 'expensive',
  inputs: [],
  outputs: [{ id: 'out', label: 'Table', type: T.table() }],
  params: [
    {
      id: 'url',
      kind: 'string',
      label: 'URL',
      placeholder: 'https://example.org/annotations.csv',
      help:
        'A CSV, TSV or semicolon-separated file. The host must allow cross-origin reads. A ' +
        'GitHub file link is read from raw.githubusercontent.com automatically.',
      default: '',
    },
    ...importShapeParams({
      read: (params) => schemaByUrl.get(urlOf(params)),
      textAdvanced: true,
    }),
    {
      id: 'refresh',
      kind: 'int',
      label: 'Refresh',
      help: 'Internal: a counter. Change it to fetch the file again, for example after the file was updated.',
      default: 0,
      min: 0,
      advanced: true,
      internal: true,
    },
  ],

  inferOutputs: (ctx) => {
    const known = schemaByUrl.get(urlOf(ctx.params))
    const shape = readImportShape(ctx)
    const shaped = uploadShapeSchema(known, shape)
    return {
      out: uploadIsNeurons(known, shape.idColumn ?? '') ? T.neurons(shaped) : T.table(shaped),
    }
  },

  /**
   * Checked at edit time, where there is no data — so this is about the *address* only.
   *
   * A bad ID column cannot be reported here: nothing has been fetched until the first run and
   * nothing again after a reload, so a check against the remembered schema would fire on every
   * load of every graph that uses this node. `evaluate` says it instead, table in hand.
   */
  validate: (ctx) => {
    const url = String(ctx.params.url).trim()
    if (!url) return ['No URL yet. Paste the address of a file into `URL`.']
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return [`"${url}" is not a valid URL. Check the address in \`URL\`.`]
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return [
        `Only http and https addresses can be fetched, and this one starts with "${parsed.protocol.replace(':', '')}". Use an https address.`,
      ]
    }
    // A warning, never a refusal — the same call `Find Neurons` makes about `limit: 0`. A page
    // served over http into an https app is blocked by the browser, but saying so is the
    // browser's job at the moment it happens, not a reason to refuse the address now.
    if (parsed.protocol === 'http:') {
      return [
        'Browsers block http addresses when this app is served over https. Use an https address if the host has one.',
      ]
    }
    // Once the URL has answered once, the same checks the upload node makes — including the
    // "not in this file" pair, which this node used to skip while its twin reported them.
    return importShapeIssues(ctx, schemaByUrl.get(urlOf(ctx.params)), 'what this URL returned')
  },

  evaluate: async (ctx) => {
    // The rewritten address from here down: it is the one that gets requested, so it is the one
    // every message about the request should name.
    const url = urlOf(ctx.params)
    if (!url) throw new Error('No URL yet. Paste the address of a CSV file into `URL`.')

    ctx.progress(0, 'fetching')
    let response: Response
    try {
      response = await fetch(url, { signal: ctx.signal, redirect: 'follow' })
    } catch (err) {
      /*
       * A browser reports a cross-origin refusal as an opaque `TypeError` with no detail — the
       * same thing `data/precomputed/transport.ts` has to work around — so a network failure
       * and a CORS failure are indistinguishable from here. Naming both beats picking one: the
       * fix for the second is completely different from the fix for the first, and a message
       * that only said "network error" would send somebody to check their wifi.
       */
      if (ctx.signal.aborted) throw err
      throw new Error(
        `Could not fetch ${url}. Either the host is unreachable or it does not allow ` +
          `cross-origin reads.`,
      )
    }

    if (!response.ok) {
      throw new Error(`${url} returned ${response.status} ${response.statusText}`.trim())
    }

    /*
     * The size tiers, the read, the parse and the "200 that parsed to nothing" refusal, all
     * from `readDelimitedResponse` — which was written to hold exactly this and named this node
     * as one of its two callers, while this node went on open-coding it. The cost of that came
     * due the moment the upload limit gained a second tier: the shared copy grew a warning and
     * a new message, and this one silently kept the old sentence with the new number in it.
     */
    const parsed = await readDelimitedResponse(
      response,
      url,
      (message) => new Error(message),
      ctx.progress,
      ctx,
    )

    const idColumn = String(ctx.params.idColumn)
    if (idColumn && !findColumn(parsed.table.schema, idColumn)) {
      throw new Error(
        `\`ID column\` is set to "${idColumn}", which is not in ${url}. Pick one of: ${columnNames(parsed.table.schema).join(', ')}`,
      )
    }

    /*
     * Remember the shape, then say so. Without the announcement the map fills but nothing
     * re-infers, so every column picker downstream stays empty until the next unrelated graph
     * edit — the "any edit at all fixes it" signature invariant 2 describes.
     */
    if (schemaByUrl.get(url) !== parsed.table.schema) {
      schemaByUrl.set(url, parsed.table.schema)
      reportUploadLearned()
    }

    ctx.progress(1)
    return { out: uploadShapeTable(parsed.table, readImportShape(ctx), ctx.warn) }
  },
})
