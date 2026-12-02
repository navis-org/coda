# Python in the tab: NBLAST and clustering

The Pyodide bridge and its numerical capabilities. [DotMotif](dotmotif.md) extends the same
worker with local attributed-network search; that decision record covers its executor,
package loading and the alternative of remote compute.

## NBLAST, and Python in the tab

`neuron.nblast`, `Add ▸ Analysis ▸ NBLAST`. Skeletons in, a score matrix out — which is a
`MatrixValue`, so the Heatmap draws it, Normalize rescales it and Download writes the CSV,
none of which had to learn anything. The comparison is **navis-fastcore**, the Rust
implementation navis itself uses, running in the page as a Pyodide worker (`src/pyodide/`).

**This is a spike, and what it is spiking is the hosting cost rather than the algorithm.**
Every number below was measured rather than estimated — in Node against the wheel, and in
headless Chrome against `pnpm dev`.

### What it costs

| first use | raw | over the wire |
| --- | --- | --- |
| `pyodide.asm.wasm` | 9.6 MB | 3.44 MB |
| `python_stdlib.zip` | 2.5 MB | 2.5 MB |
| numpy | 2.92 MB | 2.92 MB |
| **navis-fastcore** | **1.10 MB** | **1.10 MB** |

About ten megabytes, **of which the algorithm is one** — nine tenths of that download is
CPython and numpy. That is the number to have in mind before adding a *second* Python-backed
node, and equally the reason the second one is nearly free. Measured in a browser: 2.3 s from
cold to a scored matrix, 536 ms for a 100 x 100 all-by-all once booted, 8 ms for eight neurons.

**Nothing enters the bundle.** Pyodide is not an npm dependency; the worker imports it from a
CDN at run time. `main` grew 6.3 kB — the node, its ops and the engine — and the worker is its
own 5.9 kB chunk carrying `nblast.py` inlined. Verify with `pnpm build`: `worker-*.js` should
contain `coda_dotprops`, and `main-*.js` should not match `jsdelivr` at all.

### The trap, which produces no error

**Coda's skeletons are nanometres; NBLAST's scoring matrix is micrometres.** The FCWB matrix
fastcore embeds runs out at a 40 um distance bin and past it every cell is about -10 — so a set
handed over in nm scores every pair as if no two neurons had ever been near each other,
uniformly, with nothing anywhere to say why. `NM_PER_UM` in `data/units.ts` is the
whole of the fix and `nblast.test.ts` pins it. The related limit *was* that NBLAST **across**
datasets means nothing without a template-space registration. There is a route now — geometry
carries the template space it is in, beside its units, and `checkNblastSpaces` refuses a
cross-space comparison by name and points at `Transform Neurons`.

**So geometry now carries its units, and the conversion is checked rather than assumed.**
`GeometryUnits` (`core/values.ts`) rides on `SkeletonsValue`, `MeshesValue` and `PointsValue`,
`describeValue` prints it in the node footer — `12 skeletons · 43,210 pts · nm` — and
`checkNblastUnits` refuses anything that is not `nm` before a byte is marshalled.

Three things about it are load-bearing:

- **`voxelScale` answers `undefined` where it used to answer the identity**, and that is the
  change that made the rest possible. neuPrint returns voxels; the conversion needs
  `Meta.voxelSize` *and* a unit string the table recognises, and where either is missing the old
  code fell back to a 1:1 scale — which is indistinguishable from a dataset that genuinely
  publishes 1 nm voxels. So the failure was silent and, worse, unrecoverable downstream. Now the
  absence is the information: `geometryUnitsFor` sits beside `voxelScale` and turns it into
  `nm` or `voxels`, the two kept together on invariant 3's reasoning.
- **`voxels` is a real answer, not a failure**, and absent is a third thing again. The
  coordinates in that state genuinely are voxels — nobody here knows how big one is. Absent
  means unknown, which no source produces today, so NBLAST lets it through rather than refusing
  on a fact nobody stated. Same distinction as `columnSchemaFor`'s missing-versus-empty.
- **The units print even when they are the expected ones.** A line that shows up only when
  something is wrong is a line nobody learns to look at — the same reasoning that keeps the
  matched half of `unmatchedLabels` on screen.

Note what this does *not* catch, because it is a units check rather than a scale one: the mock
connectome is honestly `nm` and merely small, an 18 um brain against a real hemibrain's 250. The
bounds sanity check that would catch that is still unwritten.

### The k-NN sibling

`neuron.nblastKnn`, `Add ▸ Analysis ▸ NBLAST k-NN`. A different *question* rather than a faster
answer to the same one: a matrix asks how alike every pair is, this asks what one neuron is most
like — which is what a similarity search, a k-NN graph and an embedding all actually want.
fastcore shortlists candidates from a coarse voxel signature and scores only those, so the cost
is `n × nCandidates` rather than `n²`. **Every score returned is an exact NBLAST value**; only
which pairs were considered is approximate. fastcore's measurement, on 163,976 neurons: recall
of the true top 20 is 0.911 at 50 candidates, 0.969 at 100, 0.990 at the default 200, 0.996 at
400, having scored 0.16% of the pairs.

**It emits a long table** — `queryId`, `targetId`, `rank`, `score`, plus a label per side when
the picker is set — because that is the shape Filter, Sort, Download and `net.build` already
take. Building the graph here would be this node deciding merge rules `net.build` owns.

- **`queryId`/`targetId`, not navis's `query`/`target`.** `isIdentifierColumn` reads a name's
  last word to decide whether a number is an identifier or a quantity, so a column called
  `query` prints body 527536 as "527,536". The Python emitter renames navis's frame to match,
  or every downstream cell would address columns that are not there.
- **`idx` is cast to int32 in Python.** fastcore returns int64, and an int64 numpy array crosses
  to JavaScript as a `BigInt64Array` — which converts without complaint and then compares equal
  to nothing. `int32From` names that case in its error.
- **Padding is dropped and counted.** A row with fewer than `k` candidates comes back filled
  with `-1` / `-inf` to keep the arrays rectangular. Carried through, that is a neighbour called
  -1 with a score of negative infinity in somebody's chart.
- **A neuron present in both sets matches itself at 1.0**, which is fastcore's behaviour with an
  explicit target and is kept rather than corrected — so "top 5" is four others for such a
  neuron. Without a target, every neuron is excluded from its own row. The guide says so.
- **`symmetry` is applied before the top-k cut**, which is why it matters more here than on a
  matrix: once only k neighbours per row survive there is no transpose left to symmetrise
  against.
- **Two different things are called `k`.** fastcore's k-NN `k` is how many matches come back;
  its dotprops `k` fits the tangent vectors. On the card they are `Matches per neuron` and
  `Tangent neighbours`, in both nodes, because two controls called k is a card nobody can use.
- **`nat.nblast` has no equivalent**, so the R emitter is a TODO that says why: the honest
  translation is `nblast_allbyall()` plus a per-row top-k, which is the n² this node exists to
  avoid.

**What it does not yet buy is scale.** The Skeletons node refuses above 500 neurons and at 500
the full matrix is about seventeen seconds, so today this earns its place on the neighbour table
and the graph rather than on speed. It is the node that is ready when the fetch ceiling moves —
which is a decision about 5,000 HTTP requests against a shared production Neo4j, not about this.

### The bridge is about calling a function, not about NBLAST

`src/pyodide/` hosts **one** Pyodide instance — a module-level singleton in `engine.ts` — and the
protocol is `callPython({ module, fn, args })`. A capability is three things and no more: a
`.py` registered in `runtime.ts`'s `MODULES`, its request and result types, and a wrapper that
calls the bridge and reads the answer by name. `nblast.ts` is the first and the one to copy;
nothing in `engine.ts`, `worker.ts` or `types.ts` changes when a second arrives.

That shape was chosen over a message type per operation because the second capability is likely
(`linkage` for a Dendrogram is the named candidate) and the alternative grows a union without
bound. **The cost it avoids is not a protocol tidy-up but a second 10 MB runtime**, which is
what a separate engine would mean.

**A capability declares its own packages**, in `MODULES`, and they are installed the first time
something calls into it. Loading numpy and the 1.1 MB fastcore wheel from `boot()` instead
would be right only for as long as every capability wanted exactly those — the next one needing
scipy would edit the boot, and one needing neither would pay for the wheel. They go in as one
`loadPackage` call rather than two awaits: numpy comes from jsDelivr and the wheel from PyPI,
so serialised the second request's DNS, TLS and slow-start all wait on the first transfer. Worth
about 285 ms of a 2.1 s cold start, measured in a browser.

Four conventions carry it, each established against the runtime rather than assumed —
`scripts/probe-nblast.mjs` exercises all of them:

- **Arguments go over as they are.** A JS object arrives in Python as a dict through `.to_py()`,
  and a typed array nested inside one arrives as a buffer `np.frombuffer` reads directly. So a
  call passes one request object, the buffers are still transferred rather than cloned, and
  there is no marshalling layer to keep in step.
- **Results are a flat dict**: scalars and **one-dimensional** arrays, with any shape carried as
  its own entry. This is the one that bites. A 2-D numpy array does not fail to convert on the
  way out — it converts to a nested plain `Array`, which for a 400 x 400 matrix is 160,000 boxed
  numbers and nothing to say it went wrong. Hence `.ravel()` and explicit `rows`/`cols`, and
  `float64From` naming that case in its error.
- **`report` is the last positional argument** of every callable, `report=None` where there is
  nothing to say. A keyword would read better and would rest on `callKwargs`, which is more of
  Pyodide's surface to depend on for no gain.
- **A type crossing the bridge is a `type`, not an `interface`.** TypeScript gives a type alias
  an implicit index signature and an interface none, so an interface is not assignable to
  `PyArg` and the call fails to compile with a message about `undefined`. Not obvious from the
  error; worth knowing before writing the second wrapper.

**Each module runs in a namespace of its own**, a fresh `dict` handed to `runPython` as
`globals`, and the entry function is read from there. Until 2026-10-10 every module ran into the
one `py.globals`, so a private helper defined in two files was whichever loaded last:
`meshes.py` and `skeletons.py` both define `_clean_one`, and Clean Meshes followed by Clean
Skeletons raised `TypeError: _clean_one() takes 3 positional arguments but 6 were given` —
reproduced in Pyodide, along with the fix. The price is that a helper two modules need is written
in each (`_reroot_at`); no module reads another's globals, which was checked over every `.py`
before the change. The `scripts/probe-*.mjs` probes still run one module into `py.globals`, which
is the same thing when only one is loaded.

`toJs` **copies** out of the wasm heap, checked rather than assumed — so a result outlives the
proxy it came from, while every proxy taken is still destroyed where it was taken.

### Decisions worth keeping

- **`nblast.py` is a real `.py` file**, loaded with `?raw`, not a template literal. It is
  readable and diffable, and `scripts/probe-nblast.mjs` (`pnpm probe:nblast`) runs *that file*
  against *that wheel* through *the same entry point the worker calls*. vitest has no Pyodide
  and jsdom has no `Worker`, so nothing in `pnpm test` executes a line of it — which is why
  `.github/workflows/pyodide.yml` does, path-filtered to `src/pyodide/**` and pinned to the
  Pyodide version `sources.json` names. Pinned rather than `latest` so a bump is a deliberate
  change with its own diff instead of an unrelated PR going red. The probe asserts the
  *contract* and not the scores — square result, flat float64, one finite score per pair, a
  self-match of exactly 1, progress actually reported. fastcore owns the numbers; this owns
  the marshalling.
- **The square case is one `nblast_allbyall` call, so no progress is reported from inside the
  blast.** Chunking the rows to drive a bar was measured at 1.8x (50-row chunks) to 5.1x
  (10-row) the run it would be reporting on, for byte-identical scores.
- **Cancel terminates the worker rather than interrupting Python.** Interrupting needs
  `setInterruptBuffer`, which needs a `SharedArrayBuffer`, which needs COOP/COEP headers, which
  GitHub Pages cannot set and which this app has no service worker to fake. Measured: abort
  lands in 153 ms, and the next run re-boots in 1.4 s because the ten megabytes are cached by
  then. The same missing headers are why it is **single-threaded** — `get_num_threads()` is 1 —
  so fastcore's headline multi-core speed is not available here whatever the backend.

  **What that costs, measured** (2026-11-10, `fc.drop_internals` on a 3.7 M-face Aedes neuron at
  the card's defaults): 5.5 s natively on 14 cores, **46.6 s natively on one thread**, **98 s in
  Pyodide**. So the headers are worth about 8.5x and wasm itself about 2x, and the first of those
  is the one worth knowing: the gap is overwhelmingly threads, not the runtime. `os.cpu_count()`
  is 1 inside Pyodide and passing `threads=4` changes nothing (94 s), so the wheel is not
  secretly able to either — lifting this needs a threaded Pyodide build **and** a threaded wheel
  **and** the headers, not just the headers.

  The lever that is available is the work itself: at `n_rays=8` the same call is **43.6 s** and
  keeps 3,076,278 faces against 3,106,753 — a 1% difference in the surface for 2.2x the speed —
  and `iterations=2` is 66.8 s for a surface within 0.2%.
- **Nothing is guarded that fastcore already handles.** Checked against the wheel rather than
  assumed: it clamps `k` to the point count, resamples a multi-rooted fragment with both roots
  surviving, and accepts a one-point neuron. So `dotpropSetFrom` drops nothing — a filtered set
  would put every label after the dropped neuron on the wrong row.
- **The score matrix says it is a similarity.** `MatrixValue.measure` (`'similarity' |
  'distance' | 'count'`) is the machine-readable half of `valueLabel`, and it exists because
  clustering needs *distances*: somebody has to know to invert, and in the consumer that is a
  special case per producer. Optional, and absent means unknown — Pivot genuinely cannot say,
  since its cells are whatever aggregation was picked — so a consumer asks and carries on when
  nobody answered. Only NBLAST sets it today.
- **No param is presentational**, which is unusual enough here to be worth saying. Every one
  changes the scores, `Label by` included: the labels are part of the matrix that leaves the
  port, not a way of drawing it.
- **The wheel tag is not Pyodide-specific.** `pyemscripten_2026_0_wasm32` is the emscripten ABI
  tag and Pyodide 314.x's lock declares `abi_version: 2026_0`. `sources.json` pins both, because
  a Pyodide bump that moves the ABI needs a wheel built against it.
- **CORS was checked with an `Origin` header, and that mattered.** `files.pythonhosted.org`
  sends no CORS headers at all to a bare `curl -I` and `access-control-allow-origin: *` to a
  request carrying `Origin` — so the wheel loads in a browser, which the obvious check says it
  does not. Same shape as the `/api/roimeshes` HEAD-vs-GET finding. jsdelivr is open either way.

### A package that failed to load, and nothing saying so (2026-11-16)

**Pyodide's `loadPackage` does not throw for a package it could not load.** It catches each
package's failure, writes `The following error occurred while loading pandas:` and the reason to
its error stream — `console.error`, unless the caller passes `errorCallback` — and resolves. Read
off the shipped `pyodide.asm.mjs` (v314.0.5, `loadPackageInner`).

Coda passed no `errorCallback`, so a download that broke off went by in silence. A module that
imports its packages on first use — `cutoutSummary` installs its vendored files inside the first
call — then ran, was kept in `namespaces`, and failed on every later call for the session:
`ModuleNotFoundError: No module named 'pandas'`, with Pyodide's advice to call `micropip`, on
Find Merge Candidates, after a long wait at "opening the segmentation". The symptom names a package; the
cause was a request. Seen three times in one day, twice in a probe and once in the app, with
every file in place on the CDN and its checksum matching each time it was asked for by hand. **What
makes the request fail was not found**: the episodes lasted a few minutes each and were slow as
well as failing (one end took 187 s, against nine).

`pyodide/loadPackages.ts` passes `errorCallback`, asks once more after a short pause where a
package failed — a failed package is not marked loaded, so the second ask fetches only what is
missing — and then throws with Pyodide's own reason, before the module's source is run or kept.
The sentence it listens for is Pyodide's wording from one build, so the outcome is checked as
well: a package named from the lock file must be in `loadedPackages` afterwards. (A wheel by URL
cannot be checked that way.) The card says when it is trying again, and every line of the error
stream still reaches the console — reading the stream must not be what hides a `URI mismatch`. So the next call
starts from the download again, where before only a reload did.

Checked in Chrome with the pandas request failed on purpose (CDP `Fetch.failRequest`, on the
page's session — a dedicated worker's requests are intercepted there, and `Network.setBlockedURLs`
does not reach them): two attempts, then `Python could not load what this needs (numpy · scipy ·
pandas · SEAM cutout and ranker). The following error occurred while loading pandas: Failed to
fetch …`; the same on a second call; and a normal answer on the third, once the request was let
through, with no reload.

### What is not settled

The CDN is a third-party runtime dependency this app otherwise does not have; the wheel is
1.1 MB and could sit in `public/` while the runtime is still borrowed. And the honest way to
price the whole thing is not "ten megabytes for NBLAST" but "ten megabytes for a numerical
backend" — `linkage` (the Dendrogram TODO) and the landmark transforms (`warp.py`) have both
since landed on it, and geodesic distances, Strahler for morphometrics and "custom nodes using
Python" all come out of the same download. Judged as one node it is disproportionate; judged as a backend it
is cheap. That is the decision the spike exists to inform.

**The second capability has now landed and the prediction held.** Clustering (below) is
`linkage.py` plus a wrapper plus a line in `MODULES`, and it costs **2 ms** on a runtime that
has already run NBLAST — measured, against 366 ms for the first module, which is almost
entirely its `import numpy` / `import navis_fastcore`. Its packages cost **0 ms**, being the
same two. So the honest price of the *third* Python-backed node is a few kilobytes of source,
and the ten megabytes stays a one-off for the backend rather than a tax per capability.

### The first capability that could not come here, and the number that decided it

`core.embed` is UMAP, and it is **JavaScript**. Not a preference: `umap-learn` requires `numba`,
numba requires LLVM, and Pyodide ships neither — checked against the pinned v314.0.5 lock rather
than recalled, 356 packages with no `numba`, `llvmlite`, `pynndescent` or `umap-learn` in them.
There is no download budget at which that node could have been the eighth row of `MODULES`.

The road not taken is worth pricing, because it is the one somebody will reach for next.
**scikit-learn is in the lock**, with t-SNE, PCA, MDS and spectral embedding, every one of them
taking `metric='precomputed'` — for **scipy's 14.0 MB plus scikit-learn's 4.4 MB**, measured off
the CDN. That is nearly twice the whole existing backend, and it would break the
seven-identical-rows property above: every capability in that run declares numpy and one 1.1 MB
wheel, which is what makes the second through seventh nearly free.

**A scipy row has since landed, and it did not cost the row after it.** `cutoutSummary` declares
numpy, scipy and pandas — about 19 MB with the dependencies — because it vendors SEAM's
`summarize_cutout`, whose exact distance transform is scipy's and whose return value is a
DataFrame (see *Vendoring* below). The claim above that the *next* row would inherit the cost is
the part that was wrong: `loadPackage` runs once per module on the first call that names it, so
a graph that never searches for merge candidates never fetches any of it, and nothing else's
first call changed. What remains true is the sentence's real point — a capability that wants
scipy is not nearly free, and should say so on its own row rather than be folded into the run.

So that is the test a scipy capability has to pass, and UMAP still fails it: scikit-learn buys a
general-purpose embedder where `cutoutSummary` buys the one function a fitted ranker was
calibrated on, which cannot be ported without the features drifting.

So the second compute backend is `src/umap/`, in the same eslint boundary group as this one and
for the same reason. What it costs in *fidelity* is recorded in [nodes-tables.md](nodes-tables.md): nothing
there can make the claim the next section makes about fastcore and SciPy.

## Clustering: Linkage, Cut Tree, Dendrogram

`cluster.linkage`, `cluster.cut` (both `Add ▸ Analysis`) and `out.dendrogram`
(`Add ▸ Visualisation`). NBLAST answers how alike every pair is; these answer what the
*groups* are. `NBLAST → Linkage → Cut Tree → Dendrogram` is the chain, and each arrow is a
separate act rather than a step of one: the tree is computed once and expensively, the cut is
somebody trying a number and looking at the picture, and the picture is free.

The comparison is **navis-fastcore** again — `fc.linkage`, `fc.leaf_order` — through the same
Pyodide bridge, as the second capability on it.

### The value kind, and why not a table

`LinkageValue` (`core/values.ts`) carries SciPy's `Z` ravelled, the labels, the leaf order and
optionally a cut. It is its own `CodaType`, on **`LayoutValue`'s exact argument**: a linkage is
not data about neurons, it is a tree computed *for* one particular set of them. As a table of
`[a, b, height, size]` it would accept any four numeric columns, need four pickers to
configure, and be silently destroyed by a Sort upstream of whatever drew it — none of which a
reader would connect to the wrong picture they got.

The socket takes the matrix hue and the one shape that family had left (`ring`). A sixth
chromatic family would fail the all-pairs colourblind gate; see `colors.ts`.

**`clusters` is optional on the value, and absent means _not cut_ rather than _one cluster_** —
the distinction `MatrixValue.measure` draws. `cluster.cut` sets it, which is what lets a
Dendrogram wired *after* a Cut colour its branches by group with no second input and no column
picker.

### Verified against the reference rather than assumed

Four findings, each of which was a wrong answer before it was checked. All were established
against scipy 1.15.3, R 4.4.1 and the real fastcore wheel, not recalled.

- **fastcore's linkage _is_ SciPy's.** Merge order identical on every one of 60 trials across
  the five methods, heights agreeing to 1.3e-15, and `fc.leaf_order` identical to
  `scipy.cluster.hierarchy.leaves_list` on 20/20 random matrices. That is what makes the
  notebook export a translation rather than a second implementation to keep in step, and it is
  worth knowing before anyone reaches for a hand-rolled clustering here.
- **`centroid` and `median` produce non-monotonic trees, and are not offered.** Measured on
  random NBLAST-shaped matrices, 25 observations, 40 trials: `centroid` inverted in **39 of
  40** and `median` in **40 of 40**, where `ward`, `average`, `complete`, `single` and
  `weighted` inverted in none. A merge below its own child cannot be drawn honestly — and both
  are defined on *squared Euclidean* distances, which `1 - NBLAST score` is not, so they were
  offering a wrong answer as well as an undrawable one. Their absence is also what makes the
  cut below sound: on a monotonic tree, row order *is* ascending height order.
- **`fcluster(..., 'maxclust')` is the wrong function for "give me k groups".** It finds the
  lowest height leaving *at most* k clusters, so on six observations in three tied pairs it
  answers three clusters for k = 2, 4 and 5 alike. `cut_tree(Z, n_clusters=k)` undoes the last
  k − 1 merges and returns exactly k, which is what `cutByCount` does — and the two agreed on
  every one of 300 comparisons across the five methods offered, against 45 disagreements in 120
  across the two that are not. A spinner marked "Clusters: 4" that yields 3 with nothing saying
  why is the silent surprise this codebase exists to avoid.
- **R's `hclust` mapping, all five, through both implementations on one matrix**:
  `ward`→`ward.D2`, `average`, `complete`, `single`, `weighted`→`mcquitty`, reproducing the
  merge heights and the leaf order exactly. `ward.D` is the older variant of Ward's criterion,
  disagrees on the same data, and errors nowhere.

### Cluster numbers are ours; the partition is SciPy's

**Clusters are numbered left to right as the dendrogram draws them**, so cluster 1 is the
leftmost group and the column reads against the picture. That is a deliberate divergence, and
it costs nothing: SciPy's own two cut functions do not agree with *each other* on numbering, so
there was never a convention to match — only a partition, which does match exactly. Both
exporters renumber (three lines of pandas, one of R) so the notebook and the canvas agree.

### Two bugs a browser found, and jsdom could not

Both were invisible to a green suite of 2,498 tests, and both are the class this codebase keeps
being caught by. They are recorded at length because the *symptom* points nowhere near the
cause in either case.

- **A matrix of counts becomes negative distances, and the tree draws off the card.** `auto`
  reads a matrix that says nothing as similarities, so an Adjacency of raw synapse counts gives
  `1 - 77 = -76`. fastcore clusters negative distances without complaint; the viewer then
  normalises against a maximum it is nowhere near, and the brackets project to **x = 42,423 on
  a 550-pixel card**. Nothing throws, nothing logs, the node goes green, and the caption's
  counts are all correct — the drawing is simply not there. The comment that used to sit on
  `transformFor` predicted the opposite symptom ("it comes out inverted rather than subtly
  off"), which is exactly why the guess is now *checked*: `checkLinkageDistances` scans the
  cells before anything is marshalled and names the two fixes, which are opposite — counts want
  a Normalize upstream, un-normalised NBLAST scores want the switch back on at the NBLAST node.
- **A selection held as labels lit two thirds of the tree.** Leaf labels are whatever named the
  matrix, and `NBLAST → Label by: type` makes them repeat — fourteen neurons, five distinct
  names. A branch was drawn as selected when *every leaf under it* was in the selected set, so
  picking one three-leaf clade lit every branch that happened to share a name with it. The
  caption said "3 selected" throughout, which is why no assertion on it would have caught this.
  The selection now holds **observation indices**, which are unique by construction; the cost
  is `core.selectOne`'s trade, that a position is not an identity — and it is forced rather
  than chosen, since a tree offers no stabler handle for a leaf, only a less honest one.

### The traps

- **The matrix is copied before it crosses the bridge**, and this is the one that would have
  been a live bug. `callPython` *transfers* every typed array in a call's arguments — right for
  the point buffers NBLAST builds and drops — and this one is the upstream node's own cached
  result. Transferred, it is detached: the Heatmap an inch away redraws empty, the scheduler's
  cache holds a zero-length array, and nothing connects either to the node that ran. 500 × 500
  is 2 MB, which is what the copy costs.
- **A square matrix is not necessarily over one population.** NBLAST with a Target set of equal
  size is perfectly square, and clustering it would treat row 3 and column 3 as one observation
  because they share an index. `checkLinkageInput` compares the row and column labels and
  refuses, naming that case — the only check in the module that is about meaning rather than
  arithmetic.
- **`as.dist` reads the _lower_ triangle where `squareform` reads the upper.** Identical on a
  symmetric matrix and the transpose of each other on one that is not, which is exactly the
  `Symmetry: none` case. The R emitter says so rather than quietly disagreeing with the
  notebook.
- **SciPy's `dendrogram(orientation=)` is named for where the _root_ goes, not the leaves**, so
  Coda's "leaves on the right" is `'left'`. R's `horiz` was measured rather than read: reading
  `par("usr")` back, `horiz = TRUE` runs the height axis from 0.568 down to −0.022, i.e. root at
  the left and leaves on the right, so both map with no flip. Getting either backwards produces
  a mirrored picture that looks perfectly reasonable.

### The second output is most of a clustermap

`Linkage` emits `Ordered` as well as `Tree`: the input matrix with rows and columns permuted
into leaf order. Wired to the **existing** Heatmap that is the block-diagonal picture, with no
new drawing, no second colour scale to keep in step, and one permutation of a `Float64Array` to
pay for it. It is the *scores* reordered rather than the distances the tree was built from —
what somebody wants to look at is the matrix they have, arranged so its structure shows.

### The drawing

`DendrogramViewer` is **SVG rather than canvas**, which is the opposite of `ScatterViewer`'s
call and for the opposite reason: a scatter is fed by an embedding of a whole dataset, where
this is bounded by `MAX_LEAVES_DRAWN` and, well before it, by what a reader can take in — past
`LEAVES_WARN` the caption says `structure only` rather than the card saying nothing at all.
What SVG buys
is the whole export path free (`ViewerActions` clones the live `<svg>`), hit testing on every
branch with no quadtree, and labels the browser lays out.

- **Clicking a bracket selects the leaves under it**, which is the gesture the drawing exists
  for — a clade is exactly the thing somebody wants to pull out and look at in 3D, and it is the
  one selection a table cannot express because it is a fact about the tree. The range is exact
  rather than approximate: the leaf order is a depth-first walk, so every subtree is a
  *contiguous run* of it and a click is `order.slice(first, last + 1)` however many thousand
  leaves hang off it. **What is stored is positions, not names** — see the browser findings
  above — so both exporters map indices back to labels, and R's do it one-based.
- **A branch selects; it does not cut.** The cut lives one node upstream where it is a stored
  number everything downstream can see. A viewer that also cut would be a second answer to the
  same question with nothing saying which won.
- **Colours cycle past the eighth cluster, and the caption says `colours repeat`.** Everywhere
  else here a ninth category takes the achromatic Other colour, because in a legend a repeated
  hue claims two series are the same thing. A dendrogram is the case that rule does not fit:
  clusters sit in leaf order along one axis, so two sharing a hue are visibly far apart and the
  number in the table is the identity — where greying everything past eight leaves a
  twenty-cluster cut with no picture at all. Admitted rather than hidden, on the `labels
  thinned` idiom, which the same caption also carries.
- **Geometry is in unit space** (`dendrogramLayout.ts`, headless), so orientation is a
  projection at the end rather than two layouts that can disagree.

### Newick, because a `Z` matrix is not a file anyone can open

A linkage exports as **Newick** by default — read by iTOL, FigTree, ete3, ape, dendropy and
Biopython — with the linkage matrix itself offered as CSV for going back into SciPy or R.

**Branch lengths are differences, not heights**, and that is the trap: a Newick branch is the
edge *below* a node, so it is the parent's merge height minus this node's. Writing the absolute
height instead produces a file that parses, draws, and is wrong in a way only a scale bar
reveals. Verified with biopython rather than by eye — it reads the output back ultrametric,
every root-to-leaf distance equal to the top merge, and each pair's path distance exactly twice
its merge height. Labels carrying `(`, `)`, `,`, `:`, `;` or a space are quoted with an internal
quote doubled, since `SMP001(a)` would otherwise close a clade mid-name.

### Getting back to neurons: the two bridges

`cluster.selectedToNeurons` and `cluster.clustersToNeurons`, both `Add ▸ Transform`. A
`LinkageValue` knows its leaves only by **label**, because that is all a `MatrixValue` axis
carries — so a Dendrogram's `Selected` and a Cut Tree's `Clusters` are tables of *names*, and
everything that draws neurons wants `T.neurons()`. These cross that gap.

**Two registrations over one operation** (`lib/labelsToNeurons.ts`), which is unusual enough
here to say out loud. They take the same inputs, run the same function and emit the same shape;
what differs is the name, what the input socket says, and one edit-time warning. The case for
two is discoverability — somebody holding a Cut Tree looks for a node named after what they
have — and the cost is paid once rather than as two implementations that drift.

**Matched locally, never queried.** The neurons come from a table already on the canvas, so a
clade of three cell types resolves to the neurons that were *clustered* rather than to every
neuron of those types in the connectome. That is a different question and `IDs from Label` is
the node that asks it. With no Neurons wired the labels are read as neuron ids, which is what
they are unless NBLAST was told to label by something else.

Four things in it that each produce a plausible wrong table:

- **Matched as text**, the `String(cell)` rule `joinTables` follows. An NBLAST labelled by body
  id produces the *string* `"722817260"` against an `i64` column, so comparing by value fails on
  the default wiring rather than on an exotic one. Both exporters cast into a scratch key for
  the same reason — a plain `left_on`/`right_on` merges nothing at all there, with no error.
- **The neuron table drives order and count.** One label naming six neurons gives six rows,
  which is the point when the labels are types; a repeated label takes the first row rather than
  the cross product, which `drop_duplicates` and `distinct` reproduce.
- **Every column survives**, with a collision suffixed as `Join` does. Visible on a real graph:
  a neuron table's own `size` puts the Clusters table's `size` through as `size_c`.
- **A wrong `Match on` is otherwise silent** — an empty table with every count correct. The card
  says `4 labels · 0 neurons · ⚠ 4 matched nothing`, derived from the run for the reason
  `unmatchedLabels` is: there is no channel from `evaluate` to a badge that survives a result
  being restored from cache.

**Known gap: `Skeletons` does not carry extra columns.** It fetches from the dataset, so a
`cluster`/`color` put on a neuron table does not survive `Clusters to Neurons → Skeletons → 3D
View` — the picker there reads `color (missing)`. Neuroglancer takes the neuron table directly
and is unaffected. Closing it means joining the input table's extra columns onto the fetched
attributes, which is a change to a fetch node every graph uses and has not been made.

### `literal`: colours somebody else already chose

A fifth `ColorMode`, opt-in per node via `colorParams({ allowLiteral: true })`, offered today by
Neuroglancer, the 3D view, the Network Viewer and the Scatter. The cells **are** the colours.

**It exists because `categorical` cannot reproduce a dendrogram.** `resolveColor` ranks values
by frequency so the commonest takes the leading slot, then folds everything past eight into one
achromatic bucket. `clusterColor` assigns `(cluster - 1) % 8`, by number, cycling — so the two
agree only by luck, and "colour Neuroglancer by cluster" hands the biggest group the hue the
first group was drawn in. Hence `out.dendrogram`'s `Selected` carries a **`color`** column
beside its `cluster`, and something has to be able to honour it.

- **`clusterColor` is shared** between the viewer and the node. Two copies is a tree whose
  branches disagree with the neurons it sent to a 3D view; the node reaches into `src/ui` for
  it, which is the licence `out.neuroglancer` already takes for `resolveColor`.
- **The emitted hex is the _dark_ palette, pinned.** `evaluate` must be deterministic
  (invariant 4) and a cache key does not change when somebody flips the theme, so resolving from
  `currentMode()` would go stale with nothing to invalidate it. Dark because that is where the
  colours are going — neuroglancer renders on black. The cost, stated: on a light canvas the
  tree's own branches take the light ramp, a shade off the hex in the column.
- **`cluster` and `color` are always present**, 0 and the achromatic ink where nothing has cut
  the tree. A schema that gained and lost them as a Cut Tree came and went would silently empty
  every picker pointing at them — `neuron.connectivity`'s rule for its own `hop` and `direction`.
- **A cell that is not a colour goes grey rather than being coerced.** `#rgb`, `#rrggbb` and
  `#rrggbbaa` only; a column of cell types under this mode is a mistake, and hashing the text
  into a hue would produce a picture that looks deliberate.
- **No legend.** A hex is not a name, so every swatch would be labelled with the colour beside
  it.
- Both exporters carry a third companion (`<tree>_clusters`, `NULL`/`None` from Linkage and the
  cut from Cut Tree), since neither SciPy's `Z` nor R's `hclust` has anywhere to put a cut. The
  palette is read off `clusterColor` rather than transcribed — an emitter may reach `src/ui`,
  which is half of why the emitter registry is separate from the node definitions.

### What it costs, and what is not verified

**+18.6 kB raw / +6.1 kB gzipped on the main chunk**, measured against a build of the same tree
with the feature absent (976.00 → 994.59 kB). The Pyodide worker grew 9.5 → 13.1 kB, carrying
both `.py` files inlined; `main-*.js` still matches `jsdelivr` nowhere. Well under this
codebase's bar for a lazy boundary (the exporters, at 17.6 kB gzipped).

Clustering is **free next to the comparison it follows**: measured in Node against the real
wheel, 400 observations in 2–4 ms and 2,000 in 33 ms, against roughly seventeen seconds to score
500 neurons in the first place. `scripts/probe-linkage.mjs` (`pnpm probe:linkage`) runs
`linkage.py` against that wheel through the same entry point the worker calls and asserts the
*contract* — one merge fewer than observations, flat float64, `order` as int32 rather than the
int64 numpy holds it in, heights ascending, no merge referencing a later cluster — plus one
structural check on a planted two-block matrix, which is the cheapest thing that would catch a
matrix handed over transposed or as similarities where distances were meant.

### What was checked in a real browser

Headless Chrome over CDP against `pnpm dev`, driving a shared-link graph of
`Mock hemibrain → Find Neurons → Skeletons → NBLAST → Linkage → Cut Tree → Dendrogram` with the
ordered matrix going to a Heatmap. That is also the only place the **worker runs two Python
modules in one session**, which nothing in the suite covers: NBLAST boots the runtime and
clustering arrives into it, both landing inside two seconds.

Verified: fourteen leaves and thirteen brackets, merge heights to scale, both orientations
(labels rotated under `down`, all fourteen inside the plot in both), the three clusters coloured
with the branches *above* the cut in neutral grey, the caption, the styling rail in the overlay,
a click lighting exactly the clade under it and nothing else, and no console errors. Both bugs
above came out of this pass.

The **light theme** was driven too, and comes out of the palette rather than out of a literal:
surface `#fcfcfb`, the three cluster hues from the light categorical ramp, `#898781` above the
cut and `#52514e` on the labels — all through `currentMode()`, `CHART_INK` and `seriesColor`,
which is the only reason a viewer computing hex in JS survives a theme switch at all.

What has **not** been looked at is a tree at the few-hundred-leaf end, where the label thinning
actually bites, and the `Ordered` matrix beside a Heatmap at a size where the blocks matter.

## Four more capabilities, and what the sixth one cost

`nblast` → `linkage` → `warp` → **`skeletons`, `meshes`, `matches`**, plus `synblast` inside
`nblast.py`. The claim `runtime.ts` makes about the second capability being nearly free has now
been tested five times, and it holds: `MODULES` is seven identical rows, because everything Coda
asks Python for lives in the one 1.1 MB wheel it already pins. A graph that resamples skeletons
without ever scoring anything pays the same ten megabytes the first NBLAST would have; a graph
that does both pays it once.

**DotMotif is the eighth row and the exception** ([dotmotif.md](dotmotif.md)): networkx, lark,
grandiso and dotmotif, all pure Python and none of them shared, so its first use pays its own
download whatever else the graph has run. **`seamWindows` is the ninth and the other kind of
exception** — numpy alone, no wheel at all — which is why it sits outside that run in `MODULES`
rather than inside it. See below.

**Measured on this build.** The Pyodide worker chunk went 20.1 kB → 47.6 kB, carrying the three
new `.py` files inlined. `main-*.js` still matches `jsdelivr` nowhere, and `np.frombuffer`,
`navis_fastcore` and `resample_skeleton` appear in the worker chunk and in no other. The node
definitions and their ops added 12.9 kB to `nodes-*.js` and the eight new emitters 11.7 kB
across the two exporter chunks — neither of which is on the Python side of anything.

## SEAM windows: the first capability whose working code Coda did not write

`seamWindows` cuts a neuron's mesh into the 15 µm windows a SEAM model takes
([seam-model-a-plan.md](seam-model-a-plan.md)). Its two working files, `seam/canonical.py` and
`seam/scan.py`, are **byte-identical copies** of SEAM's own, hashes and commit in
`src/pyodide/seam/VENDORED.md`.

**They are copies rather than a port on purpose, and the reason is not laziness.** SEAM's
invariant 3 is that training and inference build the model's input through *one* function, and
its invariant 11 keeps that function numpy-only precisely so the same file can run in CPython for
training and here for inference. A TypeScript reimplementation is the drift those rules exist to
prevent, and it is undetectable from this side: a window built slightly differently still scores
plausibly. SEAM verified the premise rather than assuming it — `canonical.py` gives bit-identical
output under Pyodide and CPython for the same mesh and seed.

**A fifth convention, for a module that needs more than one file.** `scan.py` does
`from . import canonical`, and the bridge runs one source per module with no import machinery. So
`PyModule.vendored` carries the extra sources, `runtime.ts` seeds them into the module's globals
as `__vendored__`, and `seamWindows.py` assembles them into a real `seam` package in
`sys.modules`. Transport in the runtime, policy in the module — the runtime does not learn a
package name or a file order. Two consequences worth knowing: a module that reads `__vendored__`
without declaring it fails at **call** time rather than load time, and the sources sit in the
worker chunk rather than the app bundle, which is the whole reason they are not `?raw` imports in
the wrapper.

### A sixth convention: a slice, for code that cannot be copied whole

`cutoutSummary` vendors **two** runs of SEAM: `summarize_cutout` (what is in a box of
segmentation around an open end) from `negatives.py`, and `pool_features` plus `GeometricRanker`
(the features, and the logistic score over them) from `candidates.py`. Neither could be a
byte-identical whole-file copy like the two above — `negatives.py` imports `cave`, `paths` and
`pre_edit`, and `candidates.py` imports `paths`.

**The score no longer crosses with the features, and that is this repository's one deliberate
break with invariant 11.** SEAM's production ranker became a LightGBM forest on 2026-11-11, and
LightGBM is a compiled extension with no Pyodide build — so the eleven features are still built
here by SEAM's own `pool_features`, and the forest is walked in TypeScript by
`src/packs/seam/treeRanker.ts`. `GeometricRanker` stays vendored and stays the thing the logistic
sets are scored with; it is simply no longer what production uses.

The break is real and is not pretended away: a traversal written twice can drift, and nothing
like `pnpm vendor:seam` covers the TypeScript half. What stands in for it is that the format is
declarative and the scorer is checked against **LightGBM's own predictions** on 991 vectors,
including every split threshold. The end state is upstream — a numpy-vectorised traversal in
`candidates.py` over the forest as arrays, which the vendor check would then cover like anything
else — and that ask is in `docs/seam-suggestions-plan.md`.

So it takes the two functions **verbatim but not whole**, and `pnpm vendor:seam` is what
makes that claim checkable — it re-cuts the run from `negatives.py` by the markers that bound it
and byte-compares, refusing by name if SEAM moves them. A sha256 cannot pin a subset of a file
the way the table in `VENDORED.md` pins the copies; the script does that job instead, and in one
respect does it better, since a hash detects a local edit where the script detects a local edit
*and* upstream movement.

**What the script does not catch**, and it is worth knowing before relying on it: a run that
acquires a *new* module-level dependency upstream — another constant, a helper — is cut away
silently and surfaces as a `NameError` in a browser. `pnpm probe:cutout-summary`'s CPython leg
is what would see it, because it imports the cut file on its own.

The right end state is for SEAM to put those functions in a numpy-only module of their own, as
`canonical.py` and `scan.py` already are; then the slice becomes an ordinary hash-pinned copy
and the script goes. That ask is recorded in
[seam-suggestions-plan.md](seam-suggestions-plan.md).

### What the cutout summary and the search cost, measured

Pyodide against CPython on the same 188×188×134 box (the real Aedes cutout, 14,424 supervoxels
over 900 roots), `pnpm probe:cutout-summary`:

| | CPython | Pyodide |
| --- | --- | --- |
| scipy's exact EDT, with `return_indices` | 166 ms | 190 ms |
| the whole summary, warm | — | **~560 ms** |

And the search over it, which is what a caller actually runs:

| | |
| --- | --- |
| `coda_candidate_pool`, warm | **~0.56 s** |
| the same call, first in a worker | ~2.5 s |
| `coda_pool_sizes` | two expressions; does not register |

A first call carries scipy's and pandas' own imports inside its clock — `started` is taken
before the vendored modules are `exec`'d — so it is **paid once per worker, not per open end**.
That is the correction worth carrying twice over: a cold reading priced the feature step at
1.2 s and the whole search at 2.3 s, and both are about a quarter of that warm. Fetching the box
is the larger half of an end's real price (~1.2 s), so **an end costs about 1.75 s** and a
caller should keep one worker across a neuron's ends.

**The search was one crossing, and is now three** (2026-11-14). It used to be
`coda_candidate_search`: the summary, the features and the score together, because each step's
output is the next one's input and none is useful alone. SEAM then replaced its logistic fit with
a LightGBM forest on eleven features, and two of the eleven — `l2c` and `l2x` — are log counts of
level-2 chunks that come from an authenticated chunkedgraph read. **The roots to ask about are
not known until the features have been computed**, so no ordering of the work gets the counts
first, and the pool has to cross unranked whatever else is decided. LightGBM has no Pyodide build
either, so the scoring went with it.

So: `coda_candidate_pool` (box in, the whole unranked pool out), `l2ChunkCounts`
(`data/cave/rootIds.ts`), then `coda_pool_sizes` (the counts in by **position**, `l2c`/`l2x` out
through the vendored `size_features`), with the forest, the sort, the cut and the `geo_rank`
numbering in `packs/seam/treeRanker.ts` and `packs/seam/rankPool.ts`. The TypeScript still
computes no feature — `coda_pool_sizes` exists precisely so that the two `log10` expressions stay
vendored, since a feature computed slightly differently still ranks.

Checked against SEAM's own ranking for a real open end (`pnpm probe:candidate-search`): SEAM's
exact order, every `geo_score` to 1e-4, `min_dist_um` to 1e-5 µm and the contact point per axis
to 1e-6 nm. **Note the published list is post-own-tip** — SEAM moved that rule upstream in the
same set — so the probe ranks, cuts at `top_k` and then applies `ownTipRule`: 538 in the pool,
100 after the cut, 9 after the rule, which is SEAM's list exactly.

The end state is an upstream numpy `score_trees`, which would put the whole ranker back inside
invariant 11; `docs/seam-suggestions-plan.md` records the ask.

**Two ways to get the rank key wrong, and they fail differently.** The published `geo_score` is
a rank *key* — lower is better, `-score`, and still so under the forest, which the set's own
numbers say even though its manifest line reads "the booster's raw score". Publishing the raw
score and sorting *that* descending
is the same ordering, so it gets every rank right and every score's sign wrong; sorting the rank
key the wrong way reverses the list outright. The probe compares both the order and the scores
for that reason, and runs the reversal as an assertion rather than describing it.

**The heap is the open question, not the clock.** `return_indices=True` returns a float64
distance plus three int32 index planes — 95 MB for a box this size — and the ravel inside the
vendored code allocates another 38 MB, so one call peaks near 180 MB. The probe reports 547 MB
of wasm heap after four summaries, and wasm never returns heap to the OS. The dialog already
reports this figure and **Stop** terminates the worker, which is the only reclaim
([ui-shell.md](ui-shell.md)); what is not measured is the growth per call over a search of many
ends.

### What a window costs, measured

Two real FlyWire v783 neurons — `720575940621522189` and `720575940628857210` — through
`pnpm probe:seam-windows`, on an M-series laptop:

| | faces | windows | fetch | tiling | per window | across the bridge |
| --- | --- | --- | --- | --- | --- | --- |
| a dense one | 359,564 | 32 | 1.2–4.1 s | 0.46 s | **118–122 ms** | 4.7 MB |
| a large one | 1,170,692 | 543 | 1.2–2.1 s | 1.45 s | **43.5 ms** | 80 MB |

**The per-window cost is not per window.** The two differ 2.7×, and the tiling is not why — that
is 1.2–1.4 µs a face on both, timed separately in `seamWindows.py` for exactly this question.
`FaceGrid.crop` reads the 27 cells around a centre, so a dense neuron with few windows pays more
per window than a sprawling one with many. Taking faces-per-window as *total faces ÷ windows* —
a proxy for the crop, not the crop itself — two points give roughly 26 ms of resampling plus
8 µs per face in range. **That is a two-point solve of a two-parameter model, so it is a shape
rather than a constant**; a third neuron, and summing `len(grid.near(centre))` instead of the
proxy, would make it a measurement.

**The fetch is per neuron, not per window.** FlyWire public ignores a bbox on a mesh request —
SEAM's `geometry.window_mesh` filters fragments client-side by the boxes in their names — so the
neuron is fetched once and the windows are local crops. `cave/meshes.ts` has the fetch measured
over sets of 25: 132 fragments, 0.51 MB compressed, 1.59 s. Decoded, those two neurons are
6.5 MB and 21.2 MB.

**What it sets for whatever uses this.** A large neuron is about a minute end to end once
inference is added (~49 ms a window, [ml.md](ml.md)), so a set is minutes: a `warnOverWait`
priced over the set, with a cap on **windows** as the lever — which is why `runSeamWindows` takes
`limit` and the node decides it. Window building and inference are the same order (25 s against
27 s), so neither is the one to optimise. And 80 MB crossing the bridge for one neuron means a
caller should run a neuron at a time rather than accumulate; a third of that is `sourceNm`, which
is derivable from the points and the centres if it ever bites.

### Two probes, because one of them cannot run in CI

`pnpm probe:seam-windows` is the measurement above: real meshes, a CAVE token, a dev server and a
browser. `pnpm probe:seam-windows-py` is the contract — an icosphere, no network, no credential —
and it is the one in `pyodide.yml`. That split exists because the workflow fires on every change
under `src/pyodide/**`, and for a while it fired on these three files while checking nothing in
them. What the contract probe asserts above all else is that the vendored package *assembles*:
if `from . import canonical` fails there is no partial answer, every window is gone, and nothing
a type checker sees would have caught it.

### The one protocol change in five capabilities

`PyArg` gained `Uint32Array`, for triangle indices. That is the first time the wire has moved
since `nblast.ts` was written, and it is worth being precise about how small it is: `engine.ts`
collects transferables with `ArrayBuffer.isView`, which already covered it, so the change is one
member of a union and one reader (`uint32From`). Nothing about "a capability is a `.py`, its
types and a wrapper" changed.

The reason it was needed rather than worked around: `MeshGeometry.indices` is a `Uint32Array`,
and every face argument in fastcore's mesh module wants numpy's `uint32`. Narrowing to `Int32Array`
on the way over would have bought a cast on both sides to deliver the same bits.

**It gained `Uint16Array` on 2026-11-11, and that one is about memory rather than meaning.** A
box of segmentation (`VoxelIndex`) is millions of voxels naming a few thousand objects, so its
index fits in sixteen bits and the wide form is half zeroes. Here that is not a transient: the
copy lands in a heap that is never given back, so a needless 12 MB is permanent for the life of
the worker. `readLabelBox` sends whichever width names its table, the Python asks for no dtype
on the way in — naming one would widen the array straight back out — and it refuses a table too
big for the width that arrived, since every index past the width has already wrapped onto a
different object. Cutting one 66-candidate tip's patches went from a 220 MB peak to 201 MB.

### Two more protocol changes: a second worker, and an answer in two parts (2026-11-18)

Both came out of Find Merge Candidates' speed work (`docs/seam-suggestions-plan.md`, "The search's
network, measured apart and through the node"), and both are general.

**A lane is a worker, and a module's lanes are a list.** `engine.ts` holds one worker per lane, made
on first use, and `lanesOf` names the lanes a module may use: `assessorPatches` runs on
`'assessor'` alone, `cutoutSummary` on `'main'` and `'pool'`, every other module on `'main'`. **A
module holding state between calls has exactly one lane**, because the cutter leaves a labelled box
in its heap (and `seamWindows` its tiling): a call routed elsewhere would load a fresh copy and
still answer, from a module with no box open. `pythonGeneration`, which tells such a caller its
worker went, throws for a spread module. Each lane is torn down alone, so a Cancel on one leaves
the others; the memory readout sums the heaps and `stopPython` stops every idle one. The price of a
lane is a heap and one boot (~1.5 s with numpy alone, cached download) — which a caller can move off
its critical path, as Find Merge Candidates does with `readyAssessorPatches` under the model
download. A new lane is warranted where two bridges' calls run concurrently and one holds state,
or where one module with no state is the bottleneck.

**A module with no state may be spread** (2026-12-01). The pool measure, ~0.7 s of numpy an end,
was the most used resource of Find Parent Neurons with two orphans walked at once (busy 75% of the
run, `docs/seam-deorphan-plan.md`, "Speed"), so `cutoutSummary` overflows onto `'pool'`. Each call
goes to the less busy lane (`laneFor`): its calls waiting, plus one while it has no worker yet, and
`'main'` on a tie. So `'pool'` boots only once `'main'` holds two calls (one running, one queued, of any module), not for
the pool-sizes call a single search meets beside its next measure, and its boot (scipy and pandas
on top of numpy, not yet measured) is paid by a call that would otherwise have waited for two. A
Cancel still tears down the whole lane its call landed on, so where a spread call lands decides
which other calls a Cancel takes with it.

**A partial result.** A Python function may call `report(fraction, note, {...})`: the dict is
converted exactly as the final result is (`toJs({ dict_converter })`, so a `uint64` array arrives
as a `BigUint64Array`), posted as its own `partial` reply, and handed to `CallOptions.onPartial`.
The wrapper reads it with the same `uint64From` and friends as the final answer. It exists because
the call is synchronous inside the worker, so `report` is the only way anything leaves mid-call:
`coda_candidate_pool` hands over its pool's roots before its organelle measure, and the level-2
counts start under it. **Neither `onProgress` nor `onPartial` may throw** — both run in the worker's
message handler, where a throw is an uncaught page error that neither settles nor fails the call.
A bridge that cannot use a partial should drop it and let the final result's own checks speak
(`cutoutSummary.ts`' `poolFrom`).

### syNBLAST: the same matrix, a different question

`neuron.synblast`, `Add ▸ Analysis ▸ syNBLAST`. Synapses in, a score matrix out — the same
`MatrixValue` NBLAST produces, on the same scale, out of the same embedded FCWB lookup table
with the dot product fixed at 1 because a connector has no direction. So the Heatmap, Linkage,
Dendrogram, NBLAST Matches and Download all took it with nothing new to learn, which is the
third time that has now paid off.

**What differs is the shape of the input, and that is where all the work is.** A
`SkeletonsValue` is already one item per neuron with one attribute row each; a `PointsValue` is
one flat cloud with one row per *synapse* and the neuron in a column. So `synblastOps.ts` groups
first, and every consequence is recorded there:

- **First-appearance order**, not sorted. Both backends answer neuron by neuron today, which is
  precisely why the test fixture is deliberately interleaved — a grouping written as "start a
  new group when the id changes" passes on real data and is wrong.
- **The key is the id as text.** Invariant 8 doing real work rather than ceremony: two CAVE root
  ids differing in the last two digits are one key once either has been through a float64, which
  is a matrix row silently comparing two neurons at once.
- **A neuron with no synapses has no group**, which is the *opposite* of `dotpropSetFrom`'s rule
  and not an inconsistency: there the item list is the neuron list and dropping one
  desynchronises the labels, whereas here the group list and the labels are built from the same
  groups.
- **An orphan connector gets a row called `(no id)`** rather than being dropped, because dropping
  changes what the matrix is a comparison of and there is no channel that survives a cached
  result to say so.
- **The label is read at a group's first point.** A `type` column is constant within a neuron by
  construction, so the choice is invisible where it is used as intended and predictable where it
  is not.

`by_type` is on by default and goes **off** when the polarity picker is cleared, rather than
staying on and comparing every connector against every other — which is `by_type=False` wearing
a label that says otherwise.

### Clean Skeletons and Clean Meshes: four operations, one crossing

Two nodes, `neuron.cleanSkeletons` and `neuron.cleanMeshes`, each folding four optional fastcore
operations into a single call. One call rather than four nodes for two reasons, and the second
is the load-bearing one: every extra crossing re-marshals every point, and **the order is the
part that is easy to get wrong**. Heal before anything that walks the tree; smooth before
resampling, because the Gaussian's kernel is a distance and gives the same answer at any node
density; strip internal membrane before anything that moves a vertex, because it is the only
step that reads the original geometry.

Resample and downsample are **one enum**, not two switches. That is a structural way of saying
"mutually exclusive" — there is no state in which both ran, because there is one field holding
one of three values.

Downsample has since **moved to Simplify Skeletons** (below). The option stays on Clean
Skeletons for a card that already holds it — declared `EnumOption.retired`, so the picker offers
it only while it is the stored value and the assistant's catalogue never lists it, it runs exactly
as before, and `validate` says where it went — because dropping it would turn an old workflow
into a silent pass-through. `retired` replaced an `options` function testing the stored value,
which cost the param its plan validation and catalogue listing: nothing can check a
function-valued enum statically.

Three things about them are worth knowing before changing either:

- **The item count never changes**, and both `skeletonsFromResult` and `meshesFromResult` refuse
  a result where it did. A neuron that resampled to nothing stays in the collection as an empty
  one, because `SkeletonsValue` promises one attribute row per item *in the same order* and a
  set that came back one shorter puts every label after it on the wrong neuron — and draws.
- **The two silent failures are re-indexing failures**, one per node, and neither raises.
  `resample_skeleton` mints fresh node ids from `max + 1` and `downsample_skeleton` returns the
  originals with gaps, so `skeletons.py`'s `_reindex` is what turns them back into row numbers —
  parents that were not re-based still draw, as a neuron whose branches have been shuffled. On
  the mesh side the equivalent is a face index that is no longer local to its own mesh, which
  renders as a cloud of stray triangles between two neurons. The probes assert both.
- **Distances are micrometres on the card and nanometres on the wire**, and the multiplication
  happens in `cleanOps.ts` rather than in Python — the opposite split from NBLAST's, deliberately.
  There the points are converted; here they are left exactly as they are and the *controls* are
  scaled, so nothing round-trips through a second scale. `checkCleanUnits` refuses voxel
  coordinates, but **only where a distance is actually in play**: keeping every Nth node counts
  hops and means the same thing in either unit.
- **A healing bridge's two ends are a decision, not a detail.** `Bridge from` is fastcore's
  `heal_skeleton` `method`, crossing as the word it spells: `ALL` considers every node of both
  fragments and so finds the genuinely shortest join, which can land in the *middle* of a
  neurite; `LEAFS` lets a bridge start and end only on a leaf or a root, so a fragment that broke
  mid-cable reattaches end to end. The difference is measured in `probe-skeletons.mjs` on a
  T-shaped forest — `ALL` takes a 2 µm bridge onto the middle node, `LEAFS` 2.24 µm onto an end —
  because the shared fixture's two fragments meet leaf to root and every method bridges the same
  pair there. SEAM's tip pipeline heals with `LEAFS` and a 1 µm cap for exactly this reason: a
  bridge landing mid-neurite invents a branch point where an open end should be, and two of
  thirteen misses in its own review were a 3–4 µm healing edge sitting where the tip was. The
  default stays `ALL`, with `absentMeans: 'ALL'` so a graph saved before the control existed keeps
  what it did.

**`detail` is dropped wherever the face count could have moved.** Not only because the triangle
count would be stale — `detailNote` reads `decimated` as *"this source publishes one level of
detail, so meshes were simplified on arrival to fit the triangle budget — raise Detail on the
Meshes node"*, every clause of which is false about a mesh somebody decimated here on purpose.
Two levels of detail in one collection is no level of detail; so is a level that has been
overwritten. Same call `stackGeometry` makes.

**Drop internal membrane is the one that changes a number rather than a picture.** A neuron mesh
out of EM segmentation carries an enormous amount of surface folded *into* the cell rather than
bounding it, so any area or volume taken from a raw one is wrong by a lot. It is also by a wide
margin the expensive step — a ray cast per face per pass — and it requires **outward winding**,
which nothing checks because there is nothing cheap to check it against: an inward-wound mesh
comes back empty and an inconsistently wound one quietly loses healthy membrane. Coda's meshes
arrive outward-wound from every source and `mirrorGeometry` reverses each triple straight back,
so the node states the requirement rather than testing for it.

### Simplify Skeletons: a subset comes back, not geometry

`neuron.simplifySkeletons` prunes twigs (`navis.prune_twigs`) and then thins, with one of three
methods: every Nth node (`downsample_skeleton`), Ramer–Douglas–Peucker (`simplify_rdp`) or
Visvalingam–Whyatt (`simplify_vw`). It is a node of its own rather than more steps on Clean
Skeletons because **none of its operations moves a node or makes one**. That changes what
crosses the bridge and what survives the trip:

- **The result is `keep` and `parents`, not points.** `coda_simplify_skeletons` returns which
  neuron-local rows survived, in their original order, and their parents as rows of the
  survivors. `simplifyOps.skeletonsFromKeep` gathers positions, radii, `compartments`, a computed
  `split` and `nodeValues` through that one list. Clean Skeletons has to drop the last two because
  a resample mints new nodes; here each survivor *is* the node the label was computed for, in the
  same place. Tags on survivors stay put, and a tag on a removed node is snapped to the nearest
  survivor (the `snappedTags` rule).
- **Prune before thinning.** A twig is measured along the cable as traced, and thinning first
  cuts its corners and makes it shorter than it is.
- **Twig length is cable length**, passed to `prune_twigs` as `weights`. Without weights fastcore
  counts each edge as 1, and the threshold becomes a number of nodes.

Two things about `prune_twigs` were found by running it, and the docstring states neither:

- **`mask` is per node, and `True` means *may be pruned*.** The docstring reads as the opposite
  ("mask nodes that should not be pruned"). The walk starts at the twig's tip, works back towards
  the branch point, and stops at the first node that may not go. Measured on the docstring's own
  seven-node example: a mask that is `True` only at the tip removes the tip alone. So the soma is
  protected by setting it `False`. When the soma is a twig's tip, which is where it sits if it is
  not the root, that twig is kept whole; when it sits part way along a twig, the twig is cut back
  to it.
- **An unbranched fragment is all twig.** fastcore never treats a root as a tip, but a cable with
  no branch point is removed whole once it is shorter than the threshold. A neuron that arrived
  unbranched would come back empty, and protecting the root alone would shrink it to one node. So
  every component with no branch point is masked `False` (`_unbranched`, from fastcore's
  `connected_components`). This is recomputed on every pass, because pruning a tree's last short
  side branch leaves it unbranched.

`Repeat` is navis' `recursive=True`: the loop runs until a pass removes nothing. The soma goes to
all three thinning calls as `preserve`; roots, branch points and leaves survive those calls by
fastcore's own rule. The VW threshold is an area, so the card's µm² becomes nm² by multiplying by
10⁶, not 10³. The emitted notebook says so.

**The notebook is the same computation, checked rather than argued.** `coda_prune_twigs` in the
Python helpers repeats both protections, and every array stays in row numbers, so the thinning
calls take the pruned rows as ids. The three Simplify cells from `everything.ipynb`, run under
navis 2.0 with the pinned wheel, kept exactly the rows `coda_simplify_skeletons` keeps on the same
neuron, under all three methods. The R side is a TODO pointing at the notebook, as for both
cleaning nodes: R has no RDP or VW thinning for skeletons.

### NBLAST Matches: the bridge between the two shapes

`neuron.nblastMatches` takes a matrix and returns the long table every other node wants —
`query`, `target`, `rank`, `score` — in three modes that are `top_matches`, `matches_above` and
`count_matches`. It works on **any** `MatrixValue`, not only NBLAST's; the name is a compromise
for the palette, and its `guide` says the general case out loud.

**It does not have to cross the bridge, and that is stated on the node rather than hidden.** At
Coda's matrix sizes a partial sort is microseconds of JavaScript, and fastcore's implementation
exists for matrices tens of gigabytes wide. What it buys is *parity*: `percentage` is a band
around each group's **own** best value rather than a quantile of the matrix, and `skip_self` is
the **diagonal** rather than a comparison of names. Both are decisions somebody would otherwise
re-make slightly differently, and a match table that disagrees with navis by a rule nobody wrote
down is worse than one that is a few milliseconds slower. `probe-matches.mjs` is the only probe
in the family that asserts *numbers*, against a brute-force count written from those definitions.

Three smaller decisions:

- **The value column is `score` whatever the matrix called its cells.** Naming it from
  `valueLabel` was the first shape and breaks invariant 3 — the label is data, so `inferOutputs`
  cannot know it, and a schema promising `score` where the run produced `nblastScore` breaks
  every downstream picker the moment somebody presses Run. The exporter could not know it either.
- **`query` / `target` rather than `queryId` / `targetId`.** A matrix has no attribute table; its
  labels are strings, and might be cell types. `knnSchema` can type its id columns from the
  source's own `neuronId` because it has two `SkeletonsValue`s to read; this has nothing.
- **`n` is clamped, not raised on.** fastcore refuses `n` above the scanned axis, and the user
  set "top 20" on a card that cannot see how wide the matrix is until it runs.

### Three more probes

`probe-skeletons.mjs`, `probe-meshes.mjs` and `probe-matches.mjs` (`pnpm probe:skeletons` etc.),
plus a syNBLAST section in `probe-nblast.mjs`, all wired into `.github/workflows/pyodide.yml`
behind the same `src/pyodide/**` path filter. Each runs the real `.py` against the real wheel
through the same entry point the worker calls.

They divide the work with the vitest files rather than duplicating them: the probe owns whether
fastcore resampled correctly and whether the marshalling survived the trip, and the `.test.ts`
owns whether the right buffers went over and the right neurons came back. Neither can do the
other's job — vitest has no Pyodide, and a probe has no scheduler.

## Skeletonize Meshes: skeletor, trimmed to the calls it makes into fastcore

`neuron.skeletonize`, `Add ▸ Transform ▸ Skeletonize Meshes`, module `skeletonize.py`. skeletor's
wavefront skeletonizer, and the measurement that decided how it got here.

**skeletor itself could not come.** It needs scipy (14.0 MB as a Pyodide wheel), pandas with its
date libraries (4.9 MB), trimesh and networkx from PyPI (Pyodide's own networkx pulls in 7 MB of
matplotlib), igraph (1.1 MB), and **ncollpyde, which has no wasm build at all** and is imported at
the top of `skeletor.post`, which `import skeletor` imports. About 22 MB on top of the runtime, and
then one package that cannot load. But with navis-fastcore installed, skeletor's wavefront path
calls fastcore for every graph step — unique edges, components, the BFS, level-set components,
vertex contraction, dotprops, the spanning tree, the orientation — and every one of those is in
the 0.13.2 wheel Coda already pins. So the module is that path with trimesh and pandas cut out:
the same two packages as every other capability, **nothing to download** on a runtime that has
run anything else.

A TypeScript port was the other option, and it lost on one point: the RNG. skeletor picks seeds
with `np.random.seed(1985)` and `np.random.choice`, and with numpy present the module draws the
identical stream (a local `RandomState`, so the worker's global generator is never reseeded). With
the same seeds and the same fastcore calls in the same order, **the answer is skeletor's node for
node** — positions and parents exactly, radii to within 1e-12, across waves, step sizes and every
radius aggregation. A port could only have matched with `origins` pinned on both sides.

**The code is contributed under MIT by skeletor's copyright holder**, and the header says so.
skeletor is GPL-3; checked by blame before copying, the files drawn from are effectively one
author's (three lines in `wave.py` by another contributor, none of them substantial).

Three places it departs from skeletor, each on purpose and each run by the parity probe:

- **Unreferenced vertices are dropped first.** skeletor makes each into a lone root of radius 0,
  and a decimated mesh routinely carries them. Compacting *in order* is what leaves every other
  node unchanged: seeds depend on a component's size, components are ordered by their lowest
  vertex, and neither moves.
- **`Min fragment size`** removes whole pieces below a vertex count the same way, before anything
  else runs, so what is left is skeletor's answer for the mesh holding only the larger pieces.
  Pruning the trees afterwards would not be.
- **A skeleton with no positive edge weight does not raise.** skeletor's guard takes the minimum
  of the positive weights, which is an error on an empty array — a lone triangle at step size 2 is
  one node with no edges.

Two numpy replacements for what skeletor did otherwise, both measured as identical: `np.unique`
with an axis becomes a `lexsort` (about five times faster at a million rows), and the pandas
groupby becomes `bincount` and `reduceat` — pandas' mean is Kahan-summed, so a radius may differ
in the last bit, and the quantiles interpolate linearly as pandas does.

**Two of skeletor's callers clean its answer, and the node offers both.** navis'
`mesh2skeleton` removes every one-node twig hanging off a branch point, and then —
unconditionally — gives every radius-0 non-root node half its parent's radius. fafbseg's
`skeletonize_neuron(shave_skeleton=True)` first removes, repeatedly, terminal segments of at most
two nodes or holding an edge of 1 µm or more (never one of ten nodes or more), then runs the same
bristle pass. So the card has `Shave` and `Fix zero radii` as a separate toggle, a radius fix not
being a shave; both default on, as in navis, and both off is skeletor's answer.

**`Shave` is four published recipes, not a severity ramp.** navis' `shave` went three-valued in
27a93c477: `"bristles"` is the one-node pass alone, which is all `shave=True` used to do, and
`True` now runs that and then `_shave_variable` — every *terminal twig* (leaf up to the first
branch point) shorter than twice the median radius of the ten nodes rootwards of that branch
point. The reasoning is that a false tip on a thick process is a twig running from the axis out to
the surface, so its length is about the radius of the branch it comes off: under any fixed prune,
and visible only relative to local thickness. Coda's `twigs` is that pair and `bristles` the old
behaviour, kept because the card's value is saved in a graph — a word that quietly started
shaving twigs would change every skeleton anybody had already made. `twigs` and `thorough` are
**two independent extensions of `bristles`**: fafbseg's pass holds nothing of navis' radius-based
one, so Thorough keeps twigs Twigs removes, and there is no ordering between them for a test to
assert. `probe-skeletonize.py` therefore drives both of its loops off `_SHAVES` — so a fifth mode
cannot be added without a parity line — and holds each mode against the code it was taken from:
on skeletor's example mesh, off 1,260 nodes, bristles 1,051, twigs 1,022, thorough 659, each
matching navis or fafbseg node for node. The twig walk is hand-vectorised rather than
`fc.break_segments` filtered the way navis does it, because that call hands back a Python list of
arrays; the walk compacts its live set each step, so it costs the total twig length rather than
the longest walk times the number of leaves. The 1 µm is fafbseg's and tuned on fly, so it is an
advanced control (`Long edge`), shown wherever it is read — `thorough`, and `Clean up soma`'s
shave around the soma — and, like the soma radius, refused on voxel coordinates by
`checkCleanUnits` (`usesDistance`). Three things the parity probe found worth
holding against the originals rather than a reading of them: **navis never treats a root as a
branch point**, whatever its children, so a twig off a root is not a bristle; fafbseg's long-edge
test covers **the segment's end node too**, whose edge is not part of the segment; and at
fafbseg's own 1 µm neither the long-edge rule nor the ten-node cap changes anything on skeletor's
example mesh, so the probe also compares at 200 and 150 nm, where both do. Each is checked against
navis' `mesh2skeleton` and fafbseg's shave loop run on a navis neuron as fafbseg writes it, and
the notebook's `coda_tidy_skeleton` against the module — which is the check that matters most, the
notebook's shave chain being a second implementation that fails *open*: a mode its `if` ladder did
not know would have skipped the shave entirely and still produced a plausible neuron.

**The soma: labelled from the source, cleaned up on request, detected as a last resort.**
`MeshGeometry.soma` is the source's soma position in the mesh's frame — neuPrint's
`somaLocation` scaled from voxels (with discovery now raced beside the rows, since nothing else on
the mesh path waited for the scale), a CAVE nucleus table through `somataFor`, `quiet` and
tolerated, with FlyWire's public `nuclei_v1` now declared; the mock's skeleton root. It is a point,
so Mirror flips it and every spline warp warps it in the same crossing as the vertices
(`gatherPositions` appends it, `withPositions` puts it back), and Clean Meshes carries it. The
node snaps it to the nearest node within the soma radius on a tree reaching beyond it, labels
that node SWC 1 and roots the tree there (`parents_from_edges(roots=)` roots only that
component). Measured on six public FlyWire neurons against `nuclei_v1`:

- **The soma "hairball" is mostly not a soma problem.** The mesh's edges are short (99th
  percentile under 0.5 µm) and the skeleton's long (99th percentile 2–6 µm, up to 10 µm), across
  the whole dense arbour: a level set winding through broad or membrane-filled stretches collapses
  to a centroid far from its neighbours. The soma is where it is worst. Penalising length in the
  spanning tree removed about a tenth of the long edges; decimating first helped somewhat; Clean
  Meshes' internal-membrane drop took most of the axon with it on these meshes, which is its own
  bug to chase. Splitting oversized rings is the open line.
- **Collapsing the soma alone makes a star**, every piece of the tangle re-attached to one node.
  What works is the collapse *plus* fafbseg's shave restricted to twigs lying wholly within three
  soma radii (`_SOMA_SHAVE_REACH`) — restricted to twigs ending *at* the soma it left most of them.
  Nodes within 6 µm of the nucleus went 463→61, 741→256, 267→56, 777→404, 626→257, 267→93, the
  soma node keeping two to eight exits; the cost is real short twigs near the soma on the two
  neurons whose arbour lies beside it, which is why it is opt-in.
- **FlyWire somas carry the nuclear envelope as an internal shell**, so the nucleus position sits
  50–640 nm from the nearest vertex — on the shell, not the cell surface. The soma region is
  therefore every vertex within an *absolute* radius connected to the nearest one through the
  ball (`_soma_region`), the connectivity keeping a passing neurite out; a radius relative to the
  nearest vertex measured nothing.
- **The clean-up also drops the mesh pieces lying wholly inside the soma radius**
  (`_drop_soma_debris`), before the collapse. At the card's default `Min fragment size` of 0,
  separate trees within 3 µm of the nucleus went 94→4, 14→2, 129→2, 18→3, 13→1, 4→1, and nodes
  within 3 µm 328→48 and 676→52 on the worst two. It also repaired the collapse itself on two of
  the six: there the vertex nearest the nucleus lay on the nuclear envelope, so the soma region
  was the envelope and the soma node came out with no neurite attached; with the envelope dropped
  it seeds on the cell. A piece reaching outside the radius stays, as it may be a neurite.
- **Labelling alone snaps only onto a tree reaching outside the soma radius** (`_nearest_row`,
  through the same `_debris` rule as the clean-up, fallback included). Snapping to the nearest
  node anywhere, at `Min fragment size` 0, put the label on a 7-node, 0.3 µm piece on one of the
  six, the cell's tree unrooted; with the rule it lands on each neuron's largest tree, 0.1–0.7 µm
  from the nucleus, with nothing removed.
- **The widest node lands 2–8 µm from the nucleus** on all six: beside the soma every time, in it
  only sometimes. So `Detect soma` labels and roots but never collapses — collapsing around it
  pulled one neuron's arbour into a star.

**The cost is linear in vertices** and a warning rather than anything stronger. Measured in
Pyodide on skeletor's example mesh subdivided to 26k–1.7M vertices: 0.35 µs a vertex plus
0.39 µs a vertex per wave, so a 1.7M-vertex mesh is 1.3 s at one wave. `skeletonizeOps` prices it
slightly high (0.4 + 0.45) and warns past `WAIT_WARN_SECONDS`, naming the decimation controls
upstream. The node deliberately has no decimation of its own: that is Clean Meshes' `Keep faces`.

**Two probes, because neither can do the other's job.** `pnpm probe:skeletonize-parity`
(`probe-skeletonize.py`) runs the module beside skeletor in CPython, where skeletor installs and
this wheel does not; it blocks `fastremap` as Pyodide lacks it (skeletor gives the same answer
with or without it). `pnpm probe:skeletonize` (`probe-skeletonize.mjs`) runs it in Pyodide in CI:
a tube must come back as one tree running its length at the tube's radius, an empty mesh keeps
its slot, parents are local and precede their children, every radius aggregation and shave the
card offers runs, and a soma — placed, collapsed, detected, beside debris — comes back a root on
the cell's tree.

**The notebook calls skeletor** (`sk.skeletonize.by_wavefront`), after `coda_mesh_pieces` does
the two clean-up steps above, and requires navis-fastcore beside it: without fastcore, skeletor's
igraph fallback breaks spanning-tree ties differently. Executed against the module, the emitted
cell matches at both a zero and a non-zero fragment threshold. R is a TODO; the natverse has no
wavefront skeletonizer.

## A seventh function, not a seventh module

The Heatmap node's `clustering` order is `coda_cluster_order` in `linkage.py` — the same file,
the same two packages, a new function beside `coda_linkage_run`. It is not that function with a
different matrix: Linkage reads its input *as* the distances, where this reads each row as a
vector across the columns and clusters rows by the distance between vectors — seaborn's
clustermap, and what "sort a connectivity matrix by clustering" means. The three metrics are
written in numpy because scipy is not among the packages the bridge loads, and that is the part
that needed checking: `scripts/probe-heatmap-order.py` runs the file in plain CPython (the
first probe that needs no Pyodide, so it is a `.py` beside the `.mjs` ones) and compares against
`pdist` to 1e-9 and `leaves_list(linkage(pdist(x)))` for identity, both axes, five methods,
three metrics.

Two deliberate departures, both recorded in [nodes-tables.md](nodes-tables.md): a non-finite cell is read as
zero, and a constant or zero vector — no correlation, no cosine — goes to distance 1 from
everything rather than the `NaN` that makes scipy's `linkage` refuse the whole matrix.

The call sits in a **`cheap`** node, which invariant 6 says has to be a decision. It is: the call
is local, it runs only when `clustering` is chosen, and the boot is paid once a session. What a
cancelled call costs is the same as everywhere on the bridge — `engine.ts` tears the worker down
on abort, so the next call re-boots.
