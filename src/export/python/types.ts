/**
 * The notebook IR, and the contract an emitter signs.
 *
 * An emitter is the third thing a node type has to say about itself, after `inferOutputs`
 * and `evaluate` — what it looks like in Python. It lives in a registry here rather than on
 * the `NodeDefinition` so a viewer's emitter can reach the UI palette, and so a type with no
 * emitter degrades to a TODO cell without anyone editing its definition.
 *
 * The cost of that choice is drift: an emitter can silently stop agreeing with the
 * `evaluate` it mirrors, and nothing type-checks the pair. `coverage.test.ts` is the
 * tripwire — every registered type must either have an emitter or say out loud that it has
 * none.
 */

import type { GraphNode } from '../../core/graph'
import type { TrimRule } from '../trimHelpers'
import type { NodeDefinition, ParamValues } from '../../core/node'
import type { AttributePart, CodaType, TableSchema } from '../../core/types'

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

export interface MarkdownCell {
  kind: 'markdown'
  source: string[]
}

export interface CodeCell {
  kind: 'code'
  source: string[]
}

export type Cell = MarkdownCell | CodeCell

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

/**
 * The modules a generated notebook may use.
 *
 * A closed set rather than free strings, because the setup cell has to be deterministic —
 * golden files are the whole test strategy here — and because the install line at the top
 * has to name the right distribution. `neuprint` is `neuprint-python` on PyPI, which is
 * exactly the kind of thing nobody remembers at the point of use.
 */
export type PyModule =
  | 'ast'
  | 'os'
  | 're'
  | 'unicodedata'
  | 'warnings'
  | 'copy'
  | 'pandas'
  | 'numpy'
  | 'neuprint'
  | 'caveclient'
  | 'pymaid'
  | 'nglscenes'
  | 'seaserpent'
  | 'navis'
  | 'navisNeuprint'
  | 'fastcore'
  | 'skeletor'
  | 'flybrains'
  | 'fishbrains'
  | 'networkx'
  | 'matplotlib'
  | 'matplotlibDates'
  | 'seaborn'
  | 'scipyCluster'
  | 'scipyDistance'
  | 'scipySpatial'
  | 'scipySparse'
  | 'umap'
  | 'pyarrow'
  | 'pyarrowParquet'
  | 'pyarrowFeather'
  | 'pyarrowCompute'
  | 'fsspec'
  | 'deltalake'
  | 'cloudvolume'

export interface ModuleSpec {
  /** Emitted verbatim when the module is imported whole. */
  statement?: string
  /** Emitted as `from <from> import a, b, c` when names have been collected. */
  from?: string
  /** PyPI distribution name, for the install comment. Absent for the standard library. */
  pip?: string
}

/** Declaration order is the order the setup cell reads in. See `setupCell`. */
export const MODULES: Record<PyModule, ModuleSpec> = {
  ast: { statement: 'import ast' },
  os: { statement: 'import os' },
  re: { statement: 'import re' },
  unicodedata: { statement: 'import unicodedata' },
  warnings: { statement: 'import warnings' },
  copy: { statement: 'import copy' },
  pandas: { statement: 'import pandas as pd', pip: 'pandas' },
  numpy: { statement: 'import numpy as np', pip: 'numpy' },
  networkx: { statement: 'import networkx as nx', pip: 'networkx' },
  matplotlib: { statement: 'import matplotlib.pyplot as plt', pip: 'matplotlib' },
  matplotlibDates: { statement: 'import matplotlib.dates as mdates', pip: 'matplotlib' },
  seaborn: { statement: 'import seaborn as sns', pip: 'seaborn' },
  navis: { statement: 'import navis', pip: 'navis' },
  /*
   * `import navis` does **not** make this reachable — `navis.interfaces` is not imported by
   * the package root, so `navis.interfaces.neuprint.fetch_skeletons(...)` raises
   * AttributeError at the point of use. Verified against navis 2.0 rather than assumed; it is
   * the kind of failure a golden-file snapshot cannot see, because the text is perfectly
   * plausible and only the runtime disagrees.
   */
  navisNeuprint: {
    statement: 'import navis.interfaces.neuprint as neu',
    pip: 'navis',
  },
  /*
   * The only module here that is not a *translation* of what Coda did — it is the thing Coda
   * did. `navis-fastcore` is the wheel `src/pyodide/` loads, so a cell calling it runs the
   * same Rust on the same arguments, and the four nodes that emit it (`Clean Skeletons`,
   * `Clean Meshes`, `syNBLAST`, `NBLAST Matches`) are exact rather than approximate.
   *
   * navis is the more idiomatic route for some of them and is still preferred where it has a
   * real equivalent — `nblast`, `resample_skeleton` — but it does not wrap `drop_internals`,
   * the boundary-capping trio, `synblast`'s array form, or `top_matches`/`matches_above` at
   * all, and its `smooth_skeleton` is a node-count window rather than the distance kernel
   * Coda's card asks for. Emitting navis there would name a function whose argument means
   * something else.
   *
   * `fastcore` rather than `fc` as the alias: this appears once or twice in a notebook, and
   * two letters is a name a reader has to go and look up.
   */
  fastcore: { statement: 'import navis_fastcore as fastcore', pip: 'navis-fastcore' },
  /*
   * Skeletonize Meshes' cell. skeletor routes its wavefront graph work through navis-fastcore
   * when it can import it, and only then is the answer the card's: its igraph fallback breaks
   * spanning-tree ties differently. So the cell requires `fastcore` beside this.
   */
  skeletor: { statement: 'import skeletor as sk', pip: 'skeletor' },
  /*
   * Imported for its **side effect**, which is why the statement is a bare import of a package
   * nothing then names. `import flybrains` registers every fly template and every transform
   * between them into `navis.transforms.registry`, and `navis.mirror_brain(template='FLYWIRE')`
   * resolves the name out of that registry. Without the import the call raises about an unknown
   * template — a failure a golden-file snapshot cannot see, because the text reads perfectly.
   */
  flybrains: {
    statement: 'import flybrains  # noqa: F401  (registers the fly templates)',
    pip: 'flybrains',
  },
  // The same side effect for the fish templates — `Fish2` today. Which of the two a space needs
  // is `TemplateSpace.package`, generated into the manifest beside its landmarks.
  fishbrains: {
    statement: 'import fishbrains  # noqa: F401  (registers the fish templates)',
    pip: 'fishbrains',
  },
  neuprint: { from: 'neuprint', pip: 'neuprint-python' },
  /*
   * The CAVE client, for a datastack rather than a connectome server. `CAVEclient` is the only
   * name a generated cell ever needs — everything else hangs off it (`client.materialize`,
   * `client.chunkedgraph`), which is caveclient's own idiom and keeps the import line short.
   *
   * Its credential is a file rather than an environment variable: caveclient reads
   * `~/.cloudvolume/secrets/cave-secret.json`, written once by `client.auth.setup_token()`. That
   * is why no dataset cell here has a `token=` argument, unlike the neuPrint one.
   */
  caveclient: { from: 'caveclient', pip: 'caveclient' },
  /*
   * A CATMAID project — pymaid, whose distribution is `python-catmaid`. Imported whole: only the
   * generated `CodaCatmaidDataset` calls it, as `pymaid.get_partners(...)`, which says which library
   * answered in a notebook that may also hold neuprint-python's `fetch_neurons`.
   */
  pymaid: { statement: 'import pymaid', pip: 'python-catmaid' },
  /*
   * Neuroglancer scenes, for the Neuroglancer node: parse the scene a dataset publishes, edit it,
   * write it out for either viewer flavour. Pinned at 0.7, the first release that reads a scene
   * back unchanged — earlier ones fill in layer defaults (`selectedAlpha` among them, a visible
   * change) and rewrite a Seung-lab graphene layer into the other flavour on parse.
   */
  nglscenes: { from: 'nglscenes', pip: 'nglscenes>=0.7' },
  /*
   * SeaTable, through `sea-serpent` — which is the distribution name and `seaserpent` the module,
   * exactly the mismatch `neuprint-python`/`neuprint` has and the reason `MODULES` names both.
   *
   * Imported whole rather than `from seaserpent import Table`, because `Table` on its own is a
   * generic enough name in a notebook full of tables to be worth the three characters.
   */
  seaserpent: { statement: 'import seaserpent as ss', pip: 'sea-serpent' },
  /*
   * Two keys for one distribution, because a `from` import can only name one module and the
   * clustering needs `scipy.cluster.hierarchy` and `scipy.spatial.distance` both. The pip
   * line dedupes, so this is still one `pip install scipy`.
   *
   * Worth saying why SciPy at all, when Coda runs navis-fastcore: fastcore's linkage matrix
   * *is* SciPy's — checked against `scipy.cluster.hierarchy.linkage` on NBLAST-shaped
   * matrices, merge order identical across 60 trials and heights agreeing to 1.3e-15 — so
   * emitting SciPy is a translation rather than a substitution. It is also already installed
   * for anybody who has navis.
   */
  scipyCluster: { from: 'scipy.cluster.hierarchy', pip: 'scipy' },
  scipyDistance: { from: 'scipy.spatial.distance', pip: 'scipy' },
  /*
   * `cKDTree`, for `Distance between`. By name rather than whole, unlike `scipySparse` below: the one
   * thing taken out of it is the tree, and `scipy.spatial.cKDTree` written at three call sites
   * inside a helper is longer than the import it saves.
   */
  scipySpatial: { from: 'scipy.spatial', pip: 'scipy' },
  /*
   * Imported whole rather than by name, because the helper that uses it names five things out
   * of it and a `from scipy.sparse import ...` line would be the longest in the setup cell for
   * no gain. `sparse` rather than `sp`: two letters is a name a reader has to look up, which is
   * the call `fastcore` above already makes.
   */
  scipySparse: { statement: 'import scipy.sparse as sparse', pip: 'scipy' },
  /*
   * The one module here that is a **reimplementation the other way round**. Everywhere else the
   * emitted call either *is* what Coda ran (`fastcore`) or has been checked to agree with it to
   * fifteen digits (`scipyCluster`); `umap-learn` is the reference and Coda runs PAIR-code's
   * `umap-js`, because umap-learn needs numba and Pyodide ships none. So the notebook's
   * embedding is the canonical answer and the card's is the port of it, and neither is a
   * rounding error away from the other — two UMAP runs at different seeds already are not.
   * `core.embed`'s cell says so in a `NOTE` rather than leaving a reader to discover it by
   * comparing two pictures.
   *
   * `import umap` rather than `from umap import UMAP`: `umap.UMAP(...)` is how every tutorial
   * and the package's own README write it, and a notebook is read as much as it is run.
   */
  umap: { statement: 'import umap', pip: 'umap-learn' },
  /*
   * A table file — Link Table's Parquet or Feather — read the way Coda reads it: only the columns
   * asked for, and a Parquet file only in the row groups whose statistics can hold an id asked
   * about (`pq.read_table(..., filters=)`). pandas' `read_parquet` would do the first and not the
   * second, which on a connectome's synapse table is the difference between a lookup and a read of
   * the whole file. Four keys for one distribution, `scipy`'s arrangement above.
   */
  pyarrow: { statement: 'import pyarrow as pa', pip: 'pyarrow' },
  pyarrowParquet: { statement: 'import pyarrow.parquet as pq', pip: 'pyarrow' },
  pyarrowFeather: { statement: 'import pyarrow.feather as feather', pip: 'pyarrow' },
  pyarrowCompute: { statement: 'import pyarrow.compute as pc', pip: 'pyarrow' },
  // A file at an `https://` URL, opened as a file object pyarrow can read by range — pyarrow's own
  // filesystems speak `gs://` and `s3://` but not plain HTTP. The `http` extra is aiohttp, without
  // which fsspec refuses an `https://` URL at the first read.
  fsspec: { statement: 'import fsspec', pip: 'fsspec[http]' },
  /*
   * A precomputed bucket — a Neuroglancer Source, or a Custom Dataset's geometry borrowed from
   * one. `cloud-volume` is the distribution and `cloudvolume` the module, the mismatch the list
   * above keeps meeting. Its meshes and skeletons come back in nanometres, read off the bucket's
   * own `info`, which is the frame Coda holds geometry in.
   */
  cloudvolume: { from: 'cloudvolume', pip: 'cloud-volume' },
  // A Delta table read the way delta-rs reads it: `QueryBuilder` is its SQL engine, the one route
  // that applies deletion vectors and column mapping — `to_pyarrow_dataset` refuses the first and
  // reads the second's columns as nulls. Required only by a notebook that links one.
  deltalake: { from: 'deltalake', pip: 'deltalake' },
}

// ---------------------------------------------------------------------------
// The emitter context
// ---------------------------------------------------------------------------

export interface EmitContext<P extends ParamValues = ParamValues> {
  /** The graph node being emitted, for its title, params and id. */
  node: GraphNode
  def: NodeDefinition
  /** The node's params, with the definition's defaults filled in for absent keys. */
  params: P

  /**
   * The Python variable on a **required** input port.
   *
   * The walk refuses to call an emitter whose required ports are unwired or blocked, so by
   * the time an emitter runs this cannot be missing — which is why it returns a plain
   * `string` and why no emitter needs a not-wired guard of its own. Use `input` for a port
   * declared `required: false`, where absence is a real case the emitter has to handle.
   *
   * Throws on a port the definition does not declare. That is a mistyped id, the exact bug
   * `ports.test.ts` exists for, and the walk turns the throw into a visible TODO naming it
   * rather than emitting `undefined` into somebody's notebook.
   */
  wired(portId: string): string
  /**
   * The Python variable on an **optional** input port, or undefined when it is unwired.
   *
   * Only unwired: a port wired to an upstream that is muted or emitted nothing never reaches an
   * emitter, because the walk blocks the node first (`blockedBy`), exactly as the scheduler does.
   * So an emitter may read undefined here as "nothing connected" and nothing else.
   */
  input(portId: string): string | undefined
  /** The Python variable this node's output port will be bound to. */
  output(portId: string): string
  /**
   * The node's own variable name, before any output-port suffix.
   *
   * For a single-output node this is what `output()` returns; for a multi-output one it is the
   * stem they share. An emitter binding names of its own — Profile's per-tile frames — wants
   * this rather than one of the ports, or the metrics come out as `profile_out_summary`,
   * prefixed with a port that has nothing to do with them.
   */
  readonly name: string

  /** Inferred type on an input port. */
  inputType(portId: string): CodaType | undefined
  /** Table schema on an input port, when it carries one. */
  schema(portId: string): TableSchema | undefined
  /**
   * Attribute schema for a type that carries one but is not a table — a Network's nodes or
   * edges, Skeletons, Points.
   *
   * Forwarded from `InferContext` beside `schema` rather than left to each emitter, which is the
   * rule `emit.ts` states where it delegates: `schemaOf` has no branch for a network, so an
   * emitter reaching one otherwise writes `attributeSchema(ctx.inputType(port), 'nodes')` by
   * hand, and the next one writes it again slightly differently.
   */
  attributes(portId: string, part?: AttributePart): TableSchema | undefined

  /**
   * A column param, resolved exactly as `evaluate` resolves it.
   *
   * Invariant 5 applies here for the same reason it applies there: an emitter reading
   * `params.someColumn` directly would put a name in the cell that the run never used.
   */
  column(paramId: string): string | undefined
  columns(paramId: string): string[]

  /** Declare a module this cell needs. Names are for `from x import ...` modules. */
  require(module: PyModule, ...names: string[]): void
  /** Declare a generated helper function this cell calls. */
  helper(name: string): void

  /**
   * Lines saying this node has no Python equivalent, and why.
   *
   * Returned in place of code. Every gap in the translation goes through here rather than
   * being left out, so a notebook is never quietly shorter than the graph it came from.
   */
  todo(message: string): string[]
  /**
   * A note the cell carries alongside working code — an approximation, a caveat. Nothing for
   * `undefined`, so a plan's optional note needs no guard.
   */
  note(message: string | undefined): string[]
}

/** Lines of Python. One node, one cell. */
export type Emitter<P extends ParamValues = ParamValues> = (ctx: EmitContext<P>) => string[]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * A generated Python function, emitted into the notebook's helper cell when something asks
 * for it.
 *
 * This is where the algorithms with no library equivalent live — Coda's neuron search, the
 * connectivity traversal's dedupe rules. They are inlined rather than imported from a
 * companion package because the notebook has to stand on `neuprint-python + pandas + navis`
 * and nothing else.
 */
export interface HelperSpec {
  name: string
  /** Other helpers this one calls. Pulled in transitively. */
  needs?: string[]
  /** Modules the body uses. */
  requires?: Array<[PyModule, ...string[]]>
  source: string[]
  /**
   * `'methods'` for a class of which a document carries only the methods it calls, and only the
   * `needs` those methods name. See `trimHelpers.ts`.
   */
  trim?: TrimRule
}
