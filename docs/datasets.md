# Dataset nodes and what arrives with them

The family table, the companion card, auto-wiring, and the starter graphs.

## Dataset nodes

**One node per dataset, not one generic picker.** `Add ▶ Dataset ▶ MaleCNS` replaces choosing a
backend and then a dataset within it; the node arrives already pointed somewhere and asks only
for a version. The old `neuron.dataset` is still registered and `hidden`.

**The family list is static; everything that changes is live.** Node types must exist at module
load — the store resolves them the moment it deserialises the autosaved graph, so a type
registered after a listing resolved would make a saved graph visibly lose its nodes. A dataset
listing is a network call. Those cannot both be satisfied by generating nodes from the listing,
so `nodes/lib/datasetFamilies.ts` holds one static entry per family carrying _only_ presentation
(label, blurb, glyph), and versions, ROIs, schemas and counts are all read from the source. A
family Janelia adds later needs a line there; `Custom neuPrint` covers it meanwhile. Verified
against the live listing: the visible families are exactly fib19, hemibrain, male-cns, manc,
mushroombody and optic-lobe (banc and wasp3 are `hidden: True` server-side).

**An empty `version` means latest, resolved identically at infer and eval time** so the
provenance key cannot disagree with what ran. The dropdown's first option is labelled
`Latest (v1.2.3)` rather than `Latest` — an unnamed "latest" is a provenance question mark on
every shared graph. A _pinned_ version that the server no longer lists is kept, not silently
upgraded, and `validate` reports it.

`compareVersions` compares numeric segments, so `v1.2.3` > `v1.2.1` > `v1.0` and a future
`v1.10` > `v1.9`. A string sort gets today's data right by luck and that one wrong.

**"Server" means two different things and they are not interchangeable.**

|                             | means                                          | example                        |
| --------------------------- | ---------------------------------------------- | ------------------------------ |
| a dataset node's `Server`   | a neuPrint **deployment**                      | `https://neuprint.janelia.org` |
| Connections → `Base URL`    | an **override** of the URL the browser fetches | `/neuprint`                    |

`data/neuprint/servers.ts` maps a deployment to the routes worth trying. **An empty `Base URL`
is a real answer, not a synonym for the proxy**, and that distinction was a bug: the field used
to fall back to `/neuprint` when cleared, so "remove the proxy" silently meant "use the proxy"
and the field appeared to revert on its own. Empty now means work it out; naming a URL collapses
it to that one route with **no fallback**, because somebody who named a base has said where the
request goes and quietly trying elsewhere would report success for a wrong entry. The override
applies to the **default deployment only** — a Custom node names its own origin, and letting an
override capture it would send one deployment's queries to another's proxy.

A non-default deployment falls back to `/np/<encoded-deployment>/…`, served by the
`deploymentProxy` plugin in `vite.config.ts`. **That plugin refuses anything but https to a
public host** — a dev server that forwards wherever a page points it is an SSRF hole aimed at the
developer's own network. Note what that path costs in a static deploy, which is how this was
found: on GitHub Pages `/np/…` is served by nothing, so a Custom node pointed at a CORS-enabled
deployment used to fail with GitHub's own 404 without ever attempting the direct route that
would have worked.

`NeuPrintSource` takes a deployment in its constructor and every HTTP call goes through its
private `options()`. A call site that forgets the base URL does not fail; it quietly queries the
_default_ deployment and returns plausible data from the wrong server. `neuPrintSourceFor()`
registers one instance per deployment, lazily, from `inferOutputs` — synchronous and network-free,
which is what makes that safe.

### Two ⟳ on one card, and they mean different things

The card's own foot carries `⟳` beside the dataset id: that re-fetches the **listing** — versions,
labels, neuron counts — and bumps the `refresh` nonce so downstream re-runs. It is metadata,
kilobytes, and it is what makes a newly published version appear in the dropdown.

The node's foot below it carries `cached 3d ago ⟳`, which is about the **downloaded data**: the
neuron index behind Explore and Find Neurons, the region outlines, the roll-ups. Different size,
different lifetime, different button. `no cache` when none of it has been downloaded, which is the
state a dataset node sits in until something asks it for neurons. See
[core.md](core.md#the-dataset-card-asks-the-cache-instead-because-it-fetched-none-of-it) for why
that one has to peek at the cache rather than report what it fetched.

### The population checkboxes, and the default that was removed once already

A neuPrint dataset node carries three: **Traced only**, **Typed only**, **Superclass only**. Each
says the dataset means fewer neurons than the server labels as one — which matters because
neuPrint gives the `:Neuron` label to any body above a synapse threshold or carrying a name, so
hemibrain is **186,061** rows and most of that is untraced fragments.

| Filter | Column | Test |
| --- | --- | --- |
| `traced` | `status` | `= 'Traced'` |
| `typed` | every column whose name **ends** in `type` | non-empty |
| `superclass` | `superclass` | non-empty |

**They are OR-ed.** Ticking a second box lets *more* rows through, not fewer: `traced` plus
`typed` means proofread **or** named, which is the union somebody auditing a dataset for real
neurons is asking for. ANDing them would answer "proofread and named", a set neither box states.
The `PopulationFilter` type is where that decision is recorded, and every reader joins the list
the same way — `populationCypher` at the server, `populationRows` on a table already in memory,
`pyPopulationMask` and `rPopulationPredicate` in an exported document.

**`typed` matches a suffix, not a substring**, and that decides whether the filter works at all.
Every column that *assigns* a type is named for what assigns it — `type`, `flywireType`,
`hemibrainType`, `mancType` — while the columns that merely *describe* one carry the word in the
middle. male-CNS publishes per-cell-type neurotransmitter predictions, and a column like
`celltypePredictedNt` is populated for very nearly every neuron; folded into the OR, one of those
makes Typed only pass every row. That is the worst failure available here — the control is on, the
card says so, and the count does not move.

**Defaults are per family, not per backend** (`DatasetFamily.population`). Hemibrain arrives with
`typed`, male-CNS with `superclass`; every other family arrives with none, and so does
`Custom neuPrint`, which is pointed at nothing when it is added. The useful starting population is
a judgement about the dataset — hemibrain is thoroughly typed and publishes no `superclass` at
all — and the table is only a *default*, written in at node creation and read back off the params
from then on, so it can change without touching a graph anybody saved.

#### Why this is safe where the old `Traced` default was not

`FindNeuronsRequest` used to carry a `statuses` field defaulting to `Traced`, drawn as a **Status**
box on Find Neurons. It was removed because it reached backends with no `status` column —
filtering a CAVE datastack on a field it does not publish, and returning nothing at all for a
value nobody chose. Four things keep this version out of that:

- **Gated on the backend.** `DatasetBackend.population` is set on neuPrint and nowhere else, so
  the boxes do not exist on a CAVE or CATMAID card. CAVE spells the same ideas `super_class` and
  `cell_type`; CATMAID has no segmentation to proofread.
- **Dropped again per dataset.** `resolvePopulation` removes any filter whose columns this
  dataset does not publish, so the query returns too *many* rows rather than none — the direction
  somebody can see — and `populationIssues` warns on the node. When every filter is dropped the
  warning says so explicitly, because with an OR that means the whole clause vanishes and the
  entire dataset comes through under two ticked boxes.
- **Asked once per dataset,** not once per query. Restating it on every Find Neurons below is how
  two of them come to disagree.
- **An explicit `status` row wins.** `findNeuronsCypher` drops the `traced` disjunct when any
  filter row names `status`, and all four emitter spellings repeat the rule. ANDing them instead
  turns `status is Assign` under a traced dataset into zero rows. Note it removes only that
  disjunct: with `typed` also on, the rest of the group stands and the row simply ANDs.

#### A schema that has not arrived is not a schema without these columns

`schemasFor` is a synchronous peek that also *starts* the fetch (invariant 2), and until it lands
it hands back the source's own fallback — the canonical columns, which carry `status` and `type`
and no `superclass`. Read as the dataset's schema that says male-CNS publishes no superclass,
which is false and stops being false a moment later: a box greys itself and a warning appears,
both for a fact nobody has looked up yet.

`discoveredNeuronSchema` draws the distinction by comparing the answer to `source.schemas` **by
identity** — the contents are legitimately identical for a dataset that publishes only the
canonical columns, so a contents comparison would call its real schema unknown forever. Undefined
is the safe answer at both call sites: the card leaves every box enabled and `populationIssues`
says nothing. It is also why the card does **not** memoise that lookup — `source` and `datasetId`
are stable across the pass discovery finishes on, so a memo keyed on them would hold the
pre-discovery answer for the life of the node.

#### Absent, and why it is not the default

**Absent is off, whatever the default is.** Those describe different nodes rather than
conflicting. `defaultParams` writes a default in when a node is *created* and never runs over
`deserializeGraph`, so a graph saved before these params existed holds no key for them — and it
queried every `:Neuron` when it was built. Reading absent as the declared default would change
what somebody else's published graph returns, and its provenance key with it, on nothing more
than opening the file.

That leaves absent as a *third state*, and it cannot be allowed to reach a card. The convention
for a default-`true` boolean is `params.x !== false` — which is also what `ParamField` does,
falling back to `param.default` when the value is not a boolean — so widget and `evaluate`
normally agree. These read `=== true` instead, and the two spellings differ on exactly one input:
absence. Left alone, an old saved hemibrain graph would draw a **ticked Typed only over a query
that filters nothing**. `ParamBase.absentMeans` is the fix and `deserializeGraph` applies it,
writing the `false` in as the document is read; a node built by `addNode` always has the key, so
nothing else is touched. It is deliberately not a general backfill of declared defaults — that
would reach saved files and miss every starter graph, fixture and hand-built test node, which is
the trap `findNeuronsRows.ts` describes.

#### Where the controls are drawn, and what the card reports

The three checkboxes are `advanced`, so they live in the **inspector**. The card carries one line
instead:

```
Using Traced only · Typed only
```

That is a deliberate reversal of where this started. Three checkboxes was most of a 268px card's
vertical space spent on controls nobody touches twice, where what a reader of somebody else's
graph needs is the one fact they decide — which neurons everything downstream is about. Being
`advanced` also puts them in the card's own `… N more (N changed)` hint, which is the standard way
a node says it has settings elsewhere and which already names them in its tooltip.

**The line reports what is *applied*, not what is ticked** (`populationSummary`). A box ticked for
a column this dataset does not publish is dropped before the query is built, so naming it here
would be a false claim about the neurons downstream. That box's honest channel is
`populationIssues`, which names it on the node and says the run returns more rows than it looks
like: the card says what is happening, the warning says what is not. With nothing narrowing there
is no line at all — an empty one saying nothing is happening is noise on a card that has four
other things to say.

`DatasetBody` places that line itself, and it has to: a node with a body of its own gets an empty
`visibleParams`, so `CodaNodeView` draws no generic param rows and anything the body does not
place is on no card at all. That is the same fact that used to mean the checkboxes had to be
placed by hand; being `advanced` now states the intent rather than relying on the body's silence.

#### Which queries they reach

`neuronSetRequest`, which exists as a projection separate from `datasetRequest` precisely so the
answer is a list somebody wrote down rather than whatever object spread happened to carry:

| Reached | Not reached | Why not |
| --- | --- | --- |
| Find Neurons, IDs from Label | Input IDs | Narrowing a paste of ids deletes the rows somebody named |
| Explore, Match Cell Types (locally) | Skeletons, Meshes, Synapses | Keyed by id, one step further downstream |
| | Connectivity, Paths, Adjacency | The far end of a `ConnectsTo` is matched as a bare node on purpose: a partner may be a `Segment` below the neuron threshold, and excluding those under-reports total synapse weight |
| | Dataset Summary | It describes the dataset, and carries its own `Status` control |

**The neuron index is never narrowed on the wire.** It is downloaded and cached whole and
`narrowPopulation` narrows it on load, so a dataset read two ways shares a single 26 MB table
instead of keying two. That narrowing is itself memoised per (index, population), and for a
sharper reason than saving the scan: `searchIndexFor` memoises Explore's ~24 MB haystack in a
`WeakMap` keyed by table **identity**, so a fresh `TableValue` per call would have the node
rebuild that haystack on every Run and the card build a second one beside it for the same rows. That keeps Explore's promise intact at the seam — the index still *is* the
whole dataset — and it is why the Explore card reads the filters off the dataset **type** rather
than the value: the card loads before any Run, and a value-side read would list 186,061 rows on a
fresh session and a fraction of that after the button.

### One escape hatch per backend, and where somebody starts

**`Custom neuPrint`, `Custom CAVE` and `Custom CATMAID` are one kind of thing**, and
`CUSTOM_DATASET_NODES` in `datasetFamilies.ts` is the list of them. They are deliberately *not*
families — a family is a dataset Coda ships an entry for, and the whole point of these is the one
it does not — but three surfaces have to treat them alike: the New menu offers one under each
backend's heading, the canvas tints their cards through `backendForNodeType`, and a share
advisory names the credential a recipient will need. Each of those was a hand-written `if` per
backend before, and **CATMAID's was missing from all three**, which is what a missing menu item
looks like: a menu.

Nothing in that table is presentation. The label and the blurb come off the `NodeDefinition`,
which is where they already are and the only place they can stay in step with the card.

**The New menu's headings are backends, not sources**, and the distinction only became visible
when a second CATMAID instance shipped. It grouped on `sourceId` for as long as the two
coincided — every neuPrint family is on the `neuprint` source — but a CATMAID source is keyed on
the *server*, so `dataset.catmaid.l1` arrived under a second heading of its own reading
`CATMAID (l1em.catmaid.virtualflybrain.org)`, next to the `CATMAID` one holding FAFB and the
escape hatch. What the heading answers is which backend a reader is looking at. The label is
`BACKENDS[backend].label` falling back to a source's, because the mock's is deliberately empty
and its group keeps the `Mock connectome` heading it has always had.

**`Custom CATMAID`'s Project is a dropdown rather than a text field**, which is the one place it
departs from its neuPrint twin, and the reason is what an id *is* on each backend. A neuPrint
dataset id is a name somebody reads off a paper (`hemibrain:v1.2.1`); a CATMAID project id is a
bare integer whose meaning is positional — `1` is FAFB on VFB and something else on a lab server —
so asking for one typed is asking somebody to go and read it out of the CATMAID web UI first.
`/projects/` is a plain GET a browser can make anonymously, so the list is simply available. It is
`Custom CAVE`'s Materialization dropdown arrived at from the same constraint, and it carries the
same two rules: **a stored value is kept as an option while the list is unknown** (per-instance,
so absent on *every* reload) — offered *plainly* there and only labelled `(not listed)` once the
server has actually answered without it, which is the looking-versus-not-here distinction
`uploadBody` records — and **the three empty states are said apart**: not listed yet, a server
that lists none, and nothing picked. There is deliberately no "Latest": a project has no
ordering, so empty means *unchosen* and `validate` says so rather than resolving one.

Its Annotations socket and edge-set params are read off `BACKENDS.catmaid` rather than written
out, so this node and the family node cannot part company about what a CATMAID dataset offers.
Both are absent today. `catmaidServerLabel` is its own two lines rather than `serverLabel`, which
is neuPrint's and normalises anything it cannot parse — an empty field included — to
`neuprint.janelia.org`: naming the wrong server in a message about a server is worse than naming
none.

**+3.08 kB raw / +1.02 kB gzipped on the main chunk**, measured against a build of `HEAD` in a
clean worktree.

**`Custom CAVE`'s Datastack completes rather than picks**, which is the same listing pressed into
a different control, and the difference from `Custom CATMAID`'s Project above is worth stating
because the obvious move is to make it a third dropdown. A CATMAID project id is positional and a
materialization is a number CAVE mints, so for both of those the server's list is the whole option
space. A datastack name is not: this node exists for the datastack Coda ships no spec for, a
private one need not appear in any listing at all, and `evaluate` deliberately does not check the
name it was given against one. So the field stays free text with a filterable list under it — a spelling
aid over a control that still takes anything — which is also what makes its three empty states
harmless rather than something to word around: no token, a login token whose seven days are up,
and the first render of every session, all of which a `select` would draw as a card that had
forgotten what the graph says. The listing needs the credential, and answers what the account may
*view* rather than what it can query today, so the peek behind it is gated on having one; see
[backends-cave.md](backends-cave.md#the-datastack-listing-is-a-fact-about-the-credential-so-its-peek-is-gated-on-one).
It is **not** filtered against `DATASTACK_SPECS` — a shipped datastack works from this card, the
spec simply winning over the settings on it, and `validate` says exactly that in words, where
dropping those names would leave the field disagreeing with the count the Connections panel prints
from the very same request.

**`Custom CAVE`'s first field is its Global server**, because every field below it is answered by
that deployment: the completions, the materialization list and the token that asks for both. It is
**inspector-only**, where `Custom neuPrint`'s and `Custom CATMAID`'s Server are on the card: nearly
every datastack anybody reaches for is on the default deployment, so on the card it would be a row
that almost never changes above the three that always do. Its default is the URL
rather than empty, so a graph saved before the field existed reads as the default deployment —
which is where every such graph was. The card publishes `publishedCaveSourceId(server)` as its source, so a
node wired below it learns the deployment from the wire; see
[backends-cave.md](backends-cave.md#a-deployment-is-a-global-server-and-each-has-its-own-token).

The mechanism is `StringParam.suggestions`, which is a general control rather than this node's:
`EnumParam.options`' contract exactly — synchronous, network-free, asked on every render — drawn
by `ComboField`, a text field with a filterable list portalled under it. That replaced a
`<datalist>`, which filters on what the field already holds, so a field showing a chosen name
offered only that name. `TextField.list` stays what it was, the *caller's* `<datalist>`, because `Edit Table` draws several column fields over one set of
options and a list per field multiplies a wide pivot's few thousand columns by the rows on the
card.

**The neuron table and its id column are on that card; the connection view is not.** The line
between them is `validate`'s. This node refuses to say anything useful — "name a table listing
this datastack's neurons, or wire an Annotations source" — until the first of them is set, and the
inspector is closed by default, so as `advanced` params these left the card asking for something
that had no field on it. The id column comes with it because the two are one decision, which the
node's own guide already spells as one sentence, and because a card asking for half a pair reads
as finished when it is not. Nothing similar is true of the connection view: not naming one is an
ordinary configuration whose whole consequence is that Connectivity declines, said on the node
that declines.

**A dataset node with no `NODE_BODIES` entry loses the foot, not a field** — and `dataset.cave`
had none for a month. A body is a lookup keyed by node type; a node that is not in it falls back
to the generic param band, which draws exactly the same questions, so the card looked finished.
What it silently did not draw is everything `DatasetBody` puts *under* the fields: the resolved
`datastack:materialization`, the ⟳ that re-fetches the metadata, and the **Edge data** button —
which is the only door to `EdgeSetPanel` anywhere in the app, `edgeSetId` and `edgeSetName` being
`internal` params no inspector row renders. So the CAVE escape hatch declared the two params,
carried `edgeSetIssues` in `validate` and `edgesFrom` in `evaluate` from the day it was added, and
an attached edge set could not be reached from it at all. The history is the tell rather than a
judgement: `dataset.cave` shipped in August, the body was given to `dataset.neuprint` in a
September pass whose message is *solve some inconsistencies*, and that pass measured this card's
`cardHeight` at **231** — the bodyless card — and moved on.

The fix is the entry, plus the half that would let it happen again: **the field band is asked of
the definition rather than listed by id.** `DatasetBody` rendered `[server, dataset, version]`,
which is a list every dataset node has to be *remembered* in; it calls `cardParams` now — the
shared rule in `ui/params/paramGroups.ts` that the generic band uses and that nine other bodies
already import for exactly this reason, whose own comment records the failure it exists to stop.
The three existing cards are unmoved by construction: a family node's non-`advanced` params are
`version` alone, the neuPrint hatch's are `server` and `dataset` in that order. Custom CAVE's are
its four, which is what `caveDatastackField.test.tsx` already asserted — against a selector that
matched the *generic* band, which is how that test stayed green while the card lost its foot, and
which is now the body's row alone so that it cannot again.

Two things came with it. **The foot's server line is asked of the backend**
(`DatasetBackend.serverLabel`) rather than of a function the component happened to import. It read
`serverLabel`, which is *neuPrint's* and resolves anything it cannot parse — an empty field
included — to `neuprint.janelia.org`: a Custom CAVE graph saved before that node grew its Server
field stores no value at all, so the one line naming a deployment named the wrong backend's. A
generic scheme-strip in the UI was the first fix and is wrong in the other direction — it keeps a
pasted `global.daf-apis.com/info/` whole, where `normaliseCaveServer` drops it to the origin — so
the dispatch sits on the table that already holds `edgeSets`, `acceptsAnnotations` and
`population`, and `catmaidServerLabel` moved there out of `nodes/dataset/index.ts` rather than
staying a third private copy of *normalise, then strip*. A function member among flags is the
price; a fourth definition of a fact three `data/` modules already state is the thing it buys off.
And the card is `DATASET_CARD_WIDTH` like every other dataset card: at the default 232 it was 16px
narrower than the Description credit hanging directly under it, which is `DATASET_CARD_WIDTH`'s
own rule read backwards. Re-measured in a browser on a cold session with no credentials, the way
`DATASET_CARD_HEIGHTS` is: **371 × 248**, three readings, against the same probe reproducing the
recorded 231 exactly on the unchanged card. `dataset.catmaid` is still bodyless and would gain the
first two of the three — `DatasetBackend.edgeSets` is false there, so not the button.

**`DatasetFamily.starter` decides where somebody *begins*, and nothing else.** Absent means yes;
`starter: false` on Optic Lobe, FIB-19 and Mushroom Body keeps them out of the New menu and off
the start page's dataset rail. The node is registered either way, `Add ▸ Dataset` lists all of
them, and a saved graph holding one opens unchanged — this is not a judgement on the dataset but
on how long the first decision should be. One flag read by both surfaces rather than a filter in
each, because they build the *same* graph through `buildStarter`; a family offered in one and not
the other is a split that ends up depending on which file was edited last.

Both tests **name the three** rather than asserting `starter !== false`, which would be the menu
checked against the expression it is built from — an assertion that passes whatever the table
says.

**`hidden: true` keeps a superseded type loading without offering it.** Registration is what
makes a saved file load (an unregistered type renders as "Unknown node" and drops its params);
listing is a separate question. `listableNodeDefs()` is what the add surfaces read, `allNodeDefs()`
stays complete.

**Node bodies opt into expanding.** `NodeBodyEntry.expandable` is off by default: a dataset body
is a preview and two fields, so a fullscreen overlay of it is whitespace, and its button would sit
exactly where a viewer's does. Explore Dataset and the Description card set it; the dataset nodes do not.

The preview at the top of a dataset node is a **placeholder** — a specimen silhouette, not a
rendering of the data — but it occupies the space a real one will take. Six drawings cover every
dataset and a seventh is never required: the glyph is keyed to a coarse anatomical kind declared
in the family table, with `specimen` as the fallback, so a dataset added tomorrow is never blank.
Same rule as the node glyphs, same reason — and the paths now live beside them in
`ui/glyphs.ts`, because the browser thumbnail and `nodes.html` draw the same silhouettes. The
design record for *why* a glyph is a species and a coarse anatomical kind stayed in
`DatasetPreview.tsx`; only the coordinates moved.

### The SEAM nodes follow the root, not the materialization

A CAVE dataset's materialization is the moment every *query* through it is read at. Three SEAM
nodes read the segmentation for one neuron at a time, and for them the neuron decides the moment
instead ([seam-live-plan.md](seam-live-plan.md)): a root minted after the pinned materialization
names nothing at it, and one replaced before it names nothing either. Measured on 2026-11-17 with
the Dataset on "Latest" (564) and a root edited that morning: Find Open Ends found no nucleus row,
and Find Merge Candidates found its own neuron in none of the ten boxes.

- **Find Open Ends** reads the nucleus table live (`somataLive`), each root at a moment it is
  current — now, or the last moment before it was replaced.
- **Find Merge Candidates** and **Find Parent Neurons** keep a moment per neuron in `Searched at`, a
  run record ([core.md](core.md#a-run-record-is-a-param-the-run-writes-and-the-key-leaves-out)),
  and read every box of that neuron at it. By default (`Search at` = Present) that is the present
  once per page load; Saved moment keeps it across reloads
  ([seam-live-default-plan.md](seam-live-default-plan.md)).
- **Proofread Merges** tells no time of its own: the currency check and Submit's plan read at the
  server's now.

The Dataset still supplies the datastack, and on a datastack with no chunkedgraph — root ids that
never move — its materialization's moment is the one used. Everything else below a Dataset is
unchanged: a pinned materialization is still what a table, a synapse query or a mesh is read at.

## A datasource is not a dataset

`Neuroglancer Source` (`dataset.ngsource`) sits in this directory and in the Dataset menu, and it
is not one of the things above. A dataset is a **connectome**: neurons with types and statuses,
connectivity, regions, a published viewer state, a version to pin. A **datasource** is a single
address holding a single kind of data — what a neuroglancer layer's `source` box names. Paste one
and `Meshes` can fetch from it, with `Input IDs` supplying the segment ids, because there is no
neuron table to pick them out of.

**It emits `Dataset` anyway, and the socket is labelled `Datasource`.** `Meshes`, `Skeletons` and
`ROI Meshes` all take a Dataset socket and resolve `dataset.sourceId` out of the registry, so a
datasource that emits one plugs into all three with no change to any of them. The distinction
lives in the socket's *label*, where somebody reading the canvas needs it, rather than in a second
type nothing could enforce anything with — a `datasource` kind assignable to `dataset` would let
exactly the same wires be made.

**`SourceCapabilities` is what keeps it honest.** `meshes`, `skeletons`, `neuronIndex` and
`roiMeshes` are gated from the same `info` — a segmentation names its mesh directory, its skeleton
directory and its segment properties in one document, so the probe learns all four at once and
each node refuses on its own card. Most segmentations name no skeleton directory at all, which is
the ordinary answer rather than an edge case. `roiMeshes` needs only a mesh directory: it once
needed a sidecar too, which left a nameless bucket of region shells unfetchable by anything, so a
nameless one now says `regionsById` and the region picker takes typed segment ids instead — see
[backends-cave.md](backends-cave.md#segment-properties-and-what-they-unlock).

**A source with segment properties stops needing Input IDs.** The sidecar is a neuron index, so
Explore can browse it and Find Neurons can query it — locally, through the same
`preparedRows`/`compileLabelMatch` helpers CAVE and CATMAID use, which is what stops three
backends disagreeing about whether `LC.*` matches `LPLC1`. Without one, the ids come from an Input
IDs node and the refusal says so, naming what the source publishes instead.

**Connectivity is the one thing left that refuses at Run rather than on the card.**
`fetchConnectivity` and `fetchAdjacency` are *required* members of `DataSource`, so
`PrecomputedSource` implements them by throwing — a message rather than an empty table, which
under a green node would read as a connectome with nothing connected. There is no capability for
`sourceSupports` to gate on, so the refusal lands late. The deeper fix is to make the pair
optional and add a `connectivity` capability, exactly as `fetchRoiCounts`/`roiCounts` were split
when the second backend arrived (see the account in `data/source.ts`). `findNeurons` used to be in
this paragraph and no longer is: it is answered from the sidecar, and gated by `neuronIndex`.

**The source is registered lazily, by URL.** `precomputedSourceFor` is `neuPrintSourceFor`
one-for-one: nodes resolve a source out of the global registry, so a node pointing at a bucket
needs a registered source for that bucket, and the only moment that can happen is when something
asks. Hence no entry in `builtins.ts` — there is no default bucket the way there is a default
neuPrint deployment. The key is the canonical spelling, so `precomputed://gs://b/p`, `gs://b/p/`
and `gs://b/p|neuroglancer-precomputed:` share one instance; two instances would re-probe the same
`info` and give two nodes different dataset ids for one directory, which downstream reads as two
datasets.

**It emits a second thing, and that is why it is worth one node rather than two.** The `Layers`
output is a neuroglancer layer object pointed at the same URL, for the Neuroglancer node's
`Extra layers` socket — a brain shell, a second dataset's segmentation, somebody's own annotation
source. One node because the two outputs answer the same question ("what is at this address") and
a second node would ask for the URL twice; the layer-only params are all `advanced`, so the card
stays the one field that has to be right.

**More than one layer chains.** An input port takes exactly one wire (`core/graph.ts`), so
`Datasource → Datasource → Neuroglancer` is how two layers reach one scene, in wiring order. That
is `Stack`'s answer to the same constraint rather than a new idiom, and it is why the node has a
`Layers` **input** as well as an output.

**The settings blob is merged last, so your keys win.** Anything neuroglancer accepts —
`objectAlpha`, `segmentDefaultColor`, a shader — is reachable without this node growing a control
for it, including the keys it generates itself. A field that could not override `name` would be an
arbitrary exception somebody has to discover. Bad JSON is reported on the card rather than at Run,
because it is the one field here whose mistake is a typo: a missing brace contributing nothing
silently looks exactly like a setting neuroglancer ignored.

**Segment ids stay text on the way out.** Invariant 8 does not stop at Coda's edge — an
eighteen-digit id put through `Number` selects a different neuron in somebody else's viewer, with
nothing to say so. The layer's `source` is the canonical `precomputed://gs://…` spelling too,
which is why `parseNgSource` keeps the location in its own scheme: a layer pointed at
`storage.googleapis.com` would work only where Coda's own proxy decisions do.

**Two dataset producers on a canvas means auto-wiring stops**, and that is the right answer rather
than a regression — see the section below for the rule and why counting nodes is what it counts.
With a connectome and a mesh bucket both on the canvas, which one a newly added `Meshes` node
should read is a real question, and the editor has no way to answer it.

**`cheap`, with the fetch memoised including its failures.** It resolves metadata and nothing
else, so switching a URL updates the downstream column pickers without waiting for a Run — but
the one thing anybody edits on it is a text field, which is invariant 6's hazard. `probe.ts` holds
one small `info` per URL and holds the failure too, so a URL that 404s is asked once rather than
once per edit-time peek. What remains is one request per committed edit, because each distinct URL
is its own key; that is the trade `Custom CAVE` already makes for a hand-typed datastack, held
down by the string param's debounce. `retry` is the way back from a *transient* failure and is
passed only from `evaluate`, which runs on an explicit Run.

**The capability default is optimistic and the override narrows it.** `capabilities.meshes` is
`true` on the source and `capabilitiesFor` answers `{ meshes: false }` once the probe says the URL
holds an image stack or a segmentation with no mesh directory. Backwards-looking at first glance,
and it is `capabilityOf`'s own rule: an unresolved source refuses nothing. A pessimistic default
would put "This data source has no meshes" on a perfectly good `Meshes` node for the first second
of every load. A probe that *failed* returns `undefined` rather than `false`, because "nobody could
read this" and "there are no meshes here" are different, and the node holding the URL is already
reporting the first.

## Attribution: the Description companion

Every published dataset node arrives with a `dataset.description` card wired to it. A connectome
is years of someone's reconstruction work published with a request for attribution, and a picker
labelled "MaleCNS" gives no hint of that — so the credit is **on the canvas by default and has to
be dismissed**, rather than being available somewhere and never looked for.

**The text is neuPrint's, not ours.** `/api/dbmeta/datasets` publishes a markdown blurb per
dataset — a summary, the project landing page, companion viewers, and the papers to cite — which
`DatasetInfo.description` has always carried and nothing rendered. Restating any of it in the
family table would be a second copy that goes stale the day a dataset adds a citation, and would
be simply absent for `Custom neuPrint`, which can point at a deployment this build has never
heard of.

**The card shows the blurb, and for CAVE one thing more.** No dataset id, no version, no neuron
counts: it sits directly under the node that feeds it, so every one of those would repeat
something an inch away, and the card is narrow. The three _absences_ are said apart, though —
"publishes no description" is a fact about the dataset, while "has not listed its datasets yet" is
a state the card is passing through, and one message for both makes a card that is about to fill
itself look like one that never will.

**The exception is CAVE, and it is an exception because CAVE is the backend whose configuration is
Coda's.** A datastack does not describe its own roles — `spec.ts` decides which table is the
neurons, which is the cell types, which the synapses — so those four bindings are an editorial
decision taken in a source file the user cannot see. Every other backend's roles are self-evident
from the data. Here they were visible nowhere in the app at all, and the question that exposed it
has no other answer: *why are there no cell types on BANC?* Because no annotation table is
configured for it.

So `CaveSource.codaReads` appends a short list — neurons, annotations, connectivity, synapses and
morphology — under a **Coda reads this datastack as:** heading. Four properties, each deliberate:

- **It is marked as Coda's**, because the paragraph above it is not. The card exists to carry the
  publisher's words and a reader has no other way to tell where the quotation stops.
- **An unbound role is a line, not an omission.** "Annotations — none configured; wire an
  annotation source for cell types" is the entire point; a list that silently skipped the role
  nobody configured would answer the easy question and not the one being asked.
- **It says which mechanism, not just which table.** `valid_connection_v2` is named as a view
  aggregated server-side, where a datastack without one reads "counted from `synapses_v3`" — which
  is why connectivity there is slower, following the same precedence `synapsesFor` applies.
- **It reports what is *configured*, not what answered today.** The morphology row names the flat
  segmentation bound to this materialization (`DatastackSpec.flat`) or says the graphene route,
  and it says so from the spec rather than by probing the bucket. Probing would put a request per
  datastack behind the dataset picker, and the answer would then be about the network rather than
  about the datastack — which is the opposite of what every other row on this list means. It is
  per **version**: 783's bucket is not 630's.

Base markdown only, `**` and backticks. This text renders through the same path as a blurb from
whatever deployment a Custom node points at, and `parseMarkdown`'s extended kinds are opt-in for
the reason [gotchas.md](gotchas.md) records.

**`companion` is on the `NodeDefinition`, and `addNodeWithCompanion` is the only way in.** See
`core/companion.ts`. Three properties, each of which would be worse than having no card at all if
lost:

- **A suggestion, not a fixture.** Delete it and it stays deleted — nothing repairs the graph on
  a later edit. `Add ▶ Dataset ▶ Description` is how it comes back.
- **On add, never on load.** The store's `addNode` and `buildStarter` call it; deserialisation
  does not. A saved file that grew a node every time it opened would be unusable.
- **One undo step.** Both nodes and the edge go in through a single `commit`, and the selection
  stays on the node that was actually asked for.

**The synthetic families opt out** via `DatasetFamily.synthetic`. There is nobody to cite for a
connectome generated in the browser on load, and a credit card with no credit on it devalues the
ones that mean something. Note the knock-on in tests: a mock starter has one fewer node than a
neuPrint one, which is why `explore.test.tsx` still finds Explore Dataset's expand button first.

**No outputs, which is the one deliberate departure from the `out.*` viewers.** Those pass their
input through so they can be dropped mid-chain; this is an annotation hanging off a dataset node,
and an output socket would invite wiring a pipeline through the credits.

**`cheap`, and `evaluate` usually fetches nothing.** The body draws from `peekDataset`, so the
text appears as soon as the listing lands whether or not anything has run — that is what makes it
an annotation rather than a result. `evaluate` only calls `listDatasets` when the peek is empty,
because `listDatasets` re-fetches on every call and this node runs on the same cheap pass as the
dataset node that has just done it.

### Rendering someone else's markdown

`core/markdown.ts` parses a subset to an AST; `MarkdownView.tsx` turns that into React elements.

**The AST is the security boundary, and it is why there is no markdown dependency.** Every
library in that shape emits an **HTML string**, so safety rests on a sanitiser being configured
correctly and staying that way. Here raw HTML in a blurb is a `text` node that React escapes, and
`safeHref` refuses any scheme outside http/https/mailto — so a hostile description cannot become
markup by construction rather than by configuration. `markdown.test.ts` covers the refusals;
`descriptionBody.test.tsx` covers that the _render_ path agrees.

Two parsing details that real data forced:

- **Link targets are scanned with paren depth, not to the first `)`.** DOIs and wiki URLs carry
  balanced parens, and truncating one yields a link that silently 404s.
- **`safeHref` strips whitespace and control characters before testing the scheme and returns the
  original.** `java\tscript:` is a scheme browsers accept and a naive test does not; stripping
  before rather than after errs towards refusing.

A refused link degrades to its label as plain text. Dropping it would hide that anything had been
written there.

## Auto-wiring the Dataset socket

A node added with a `Dataset` input arrives already wired to the dataset on the canvas, when
there is exactly one to wire it to. `core/autowire.ts`, applied in the store's `addNode` inside
the same `commit` as `addNodeWithCompanion` — so the node, its companion and the wire are one
undo step. Nearly every query node opens with the same question, and on a one-dataset canvas
that wire is a gesture with no decision in it.

**`dataset` sockets only, and that is the whole of it.** A dataset handle is a fact about the
_workspace_ — this graph is about hemibrain — where a table is a step in a pipeline. One table on
a canvas means a canvas half built, so guessing there would wire a new node to whatever happened
to be lying nearest, which is worse than an empty socket precisely because it looks deliberate.

**Counted over dataset _nodes_, never over resolved dataset ids.** Reading two nodes that both
resolve to `hemibrain:v1.2.1` as "one dataset" is tempting and unsafe: a node left on `Latest`
publishes no dataset id until the listing lands (invariant 2), so on a fresh tab two nodes
pointing at _different_ connectomes are indistinguishable — which is exactly the moment the wrong
guess would be made, and the moment nothing on screen could explain it. Two candidates means the
socket is left empty.

**On add, never on load and never as a repair.** Same rule and same reasoning as `companion.ts`:
a saved graph must reproduce itself exactly, and a socket somebody unplugged stays unplugged.
Deleting one of two datasets does not retro-wire what is left.

**`duplicateSelection` is deliberately not routed through it.** Duplicating already declines to
copy edges from outside the selection — a clone must not silently inherit inputs — and a clone
that arrives wired to something its original was not would be that same surprise by another
route.

The one visible interaction is with the palette's link-drag, which adds the node and then
connects it: the auto-wire lands first and `addEdge` evicts it if the drag was aimed at the same
socket, so the two agree by construction. A drag from a _table_ output onto, say, Connectivity
now fills both of its inputs at once.

## The chain a dataset needs in front of it

A neuPrint dataset carries its cell typing as properties on the neuron, so `Dataset ▸ Explore` is
a browser you can read. A CAVE datastack does not: the labels live in a table, and browsing
FlyWire without an annotation chain is browsing a list of eighteen-digit root ids.

That chain — six cards, two rows meeting at a Join — was written once, as the bespoke FlyWire
starter graph (then `examples/starters.ts`), **and stayed there**. So the same dataset answered the
same question two ways depending on which menu you came through: `New ▸ FlyWire FAFB` opened it
fully typed, the Workflow Wizard opened it on root ids, and the assistant — whose catalogue is
generated from the registry — could not know the chain existed at all and emitted a lone dataset
node every time.

It is now `DatasetFamily.annotationChain` (`nodes/lib/annotationChain.ts`): which nodes, which
params, which wires, which port takes the dataset as a reference, and which column the fold
produces. Having **two** members is what keeps the mechanism honest — the tests are asked of every
family that declares one, so a rule that happens to hold only for the six-card version fails in the
suite rather than in a browser, and `foldChain` grew its one-card rule (a frame around a single
node hides nothing and costs a click) because BANC arrived and asked for it. **Only the origin and the step belong to the builder.** That line was first drawn in the wrong
place: "placement" was left to each of them, and both promptly invented structure the declaration
knew and did not state — the starter keyed absolute coordinates on the chain's internal ids with a
fallback that stacked an unmatched card on top of another, and the wizard derived a row from the
list index, which fills column-major and *interleaves the two arms*, the transpose of what its own
comment claimed. A row is a fact about the chain (a structured source down the top, a free-form one
along the bottom, meeting at a join); an origin and a step are facts about a canvas. So `ChainNode`
carries `row`, and a card's column is its dataflow depth, read off the chain's own `links` by the
placement every builder goes through (`layout/columns.ts`) — `join` is third on its row and fourth
in the dataflow. `chainLinks` and `foldChain` went the declaration's way for the same reason: how a chain *attaches* — the two reference edges, the output wire — and that it folds are
not placement either, and were written out twice. So did its caption, `AnnotationChain.caption`.

Four things worth keeping.

**The catalogue note is generated from it, not written beside it.** `datasetChainNote` renders the
declaration into `NodeDefinition.catalogueNote` — the sibling `ParamBase.catalogueNote` had been
missing, and for the same reason that one exists: everything the assistant is told is derived from
the registry, so a fact with nowhere to be declared is a fact the model never learns. Measured on
`gemma4:31b-cloud`, five runs each side: **0/5 → 5/5 on FlyWire, and 0/5 → 5/5 on BANC** — the
one-card chain is not the easy case it looks like, since without the note the model never reaches
for `annotation.caveTable` at all. A first draft wrote the chain as
prose — *"wired in that order"* — which is wrong, because this is not an order but two rows meeting
at a join; generating from `links` is what makes that impossible to get wrong twice.

**It is deliberately not baked into the node.** Two of FlyWire's six are `expensive` — one fetches
a third-party file from GitHub, one does a supervoxel lookup per neuron — and a third reads a CAVE
table of about a million rows. A dataset node doing all that with nothing on the canvas to say so
is un-inspectable and un-switchable, which is the opposite of what a node-graph editor is for.
Folded into one frame it buys the same first screen while hiding nothing.

**A demo build leaves it off — except where the demoed node *is* the dataset**, and both halves
were found by a test rather than by reasoning. The node guide's demo links rank candidate
workflows by inference issues, and a FlyWire workflow carrying its chain is genuinely better typed
than a synthetic one: six more cards are six more ports to find a clean fit on. So
`core.filterTable`'s "Open in a workflow" link silently moved to FlyWire, where opening it
downloads a 139k-row file, reads that million-row table, and asks for a CAVE token, to demonstrate
*filtering a table*. Scoring cannot see that, because cost is not an inference issue;
`BuildOptions.annotationChain` is the narrowing, and it is the same narrowing `demo.ts` already
makes on the other axis with `scorable`.

**Turning it off everywhere was wrong in the other direction**, though, and the page that catches
it is the one this same work edited: `demo.ts`'s own rule is that a dataset node's demo is the
graph the wizard would have produced had somebody answered its first question that way, so
`dataset.flywire`'s link opened a bare card beside prose saying the wizard opens this dataset with
the full setup in front of it. The argument for leaving the chain off belongs to the **append**
branch, where the node has nothing to do with FlyWire; on the **containment** branch it has
everything to do with it. `ownDataset` is the one predicate, and `workflowFor`'s memo key carries
the flag so one builder serves both.

**The reason lives on the chain**, as `AnnotationChain.why`. A note saying the built-in typing is
stale, beside a chain that no longer fetches the replacement, is exactly the drift the shared
declaration exists to stop.

**A chain's ids are local to it, which only matters once two are on one canvas.** The wizard's
cross-dataset path builds one per dataset, and `annotations`, `combine` and `join` are ids two
declarations can both use — FlyWire and BANC both call their first card `annotations`, of two
different node types. `prefixChain` rewrites a whole chain rather than threading a prefix through
`chainLinks`, `foldChain` and the caption, which would be three places that must agree how a prefix
is spelled; the first dataset keeps the bare ids, so a single-dataset graph is unchanged. The
failure it prevents is silent: `assembleGraph` keys nodes by id, so the second `join` replaces the
first and both sets of wires land on whichever survived.

That path is also why a chain is built for *every* dataset in a comparison rather than only the one
being browsed. `Match Cell Types` takes a **Dataset** and reads its whole annotated table, so a
FlyWire node without its chain has no type column for the mapper to match on.

### A bare node that looks right says where its labels came from

Both builders put the chain in, but a FlyWire node arrives on its own by every other route: the
palette, the canvas **+**, the command palette, an assistant or MCP plan that skipped the catalogue
note, a paste, a file saved earlier. That node does not *look* broken. With nothing on its
Annotations port the backend reads the datastack's own `hierarchical_neuron_annotations`, an
outdated cut of the file the chain fetches, so the table shows plausible types on most neurons.
What it lacks only shows up when somebody goes looking for a type that is not there. BANC and
minnie65 are the other case: a bare node there shows root ids with no names, which is visibly
incomplete. So the difference is declared, as `AnnotationChain.staleBuiltin` (what the built-in
labels lack, as a clause), and only FlyWire declares it.

**minnie65 and BANC later opted in for the other reason**, as `AnnotationChain.unlabelled`: each
keeps its typing in CAVE tables of its own, so nothing on a bare node there misleads, but nothing
on it says that one card fixes it either — the chain is a declaration nobody can find from the
node. The same line and button, worded for absence ("No cell types without annotations: …").
Opt-in, because a warning on every drop claims a bare node is wrong, which is a per-dataset call —
though every chain shipped today declares one reason or the other, so none stays silent.

Three options were weighed against that and not taken:

- **Bringing the chain in on every add**, as a companion. It still misses plans, pastes and
  saved files, and it drops six cards, two of them `expensive`, on every drag.
- **Reading nothing when unwired.** That trades a plausible wrong answer for an obvious empty
  one, but it takes the table away from people who use it on purpose.
- **Changing the fallback to fetch the file.** The node would hide the work, which is the
  reason the chain is not baked into the node (above).

What was built is a warning worked out from the wiring, so it reaches every route including old
files, plus a fix on the same card:

- **`familyChainHint` (was `familyStaleLabels`) is the one predicate.** It returns a `validate` line carrying its fix
  (`ValidationLine`, `NodeIssue.fix`), so a button cannot appear without its warning, and one
  wire removes both. `validate` is the right channel: its lines are `warning` severity and block
  nothing. The line is said on **every** return of `validate`, including before the version
  listing has arrived: it depends only on the wiring, and a warning that shows up a second after
  the card is one people learn to distrust.
- **The button is drawn under the sentence, not in the body.** The first version put it in
  `DatasetBody`, and a card draws its issue line *after* the body, so the fix sat above the
  problem it answered. `NodeIssue.fix` is general: a store action by name (`IssueFix.action`),
  never a callback, since a definition is headless and frozen and every edit is already a store
  action classified in `lock.test.ts`. `IssueFixButton` draws it on the card and in the inspector.
- **The warning names the table**, read off the shipped datastack spec rather than typed a second
  time, and says it is outdated. "Might be stale" gives a reader nothing to check.
- **Any wire on the port stands it down**, not only this chain's. A table somebody wired in on
  purpose is their decision.
- **The fix is `attachChain`** (`wizard/attachChain.ts`). It uses the builders' own `chainLinks`,
  `foldChain` and `withChainCaptions`, with ids from `prefixChain` under a fresh prefix, since the
  canvas may already hold a chain. It is one undo step and frozen under the lock.
- **It places the folded frame, not the cards.** The first version put the cards in their columns
  ending one gap left of the dataset, so that unfolding would cover nothing. A folded box is drawn
  at its members' top-left, so that put the box four columns out, with a long wire across empty
  canvas. Now the frame and its caption go one card gap left of the dataset, level with it, which
  is where the wizard's own layout pass puts the frame. Unfolding then spreads the cards over the
  dataset, as it does in a wizard graph, and an Arrange tidies it. Where the frame would land on
  something, it moves *down* (`dodgeDelta`). **Nothing already on the canvas moves**, and it does
  not arrange: a button that re-lays somebody's graph to add six cards is a button pressed once.

Not measured yet: the warning line and its button make a bare FlyWire card taller than the 282
`DATASET_CARD_HEIGHTS` records for CAVE. That number places the Description companion on add, so
it wants re-measuring in a browser.

## The type columns a family publishes

`DatasetFamily.typeColumns`: every column naming a cell type, **including the ones written in
another dataset's namespace** — maleCNS carries `type`, `hemibrainType`, `flywireType` and
`mancType`, and those cross-references are what a correspondence is made of. One reader today, the
wizard's cross-dataset arms, which pre-fill `Match Cell Types`' per-dataset pickers; those are
empty by default and `validate` refuses an empty one by name, so without this a generated
comparison arrives with a red card.

**A default a reader can see and change, never hidden behaviour** — decision 3 in
[comparative.md](comparative.md) declined to move any of this into `src/data` for exactly that
reason, and this is that decision written as a declaration rather than as a source capability. It
is written into the node at creation and read back off the params from then on.

**Absent means nobody has made this judgement**, which is a third thing from `['type']`: BANC's
arrive from a pivot whose column names are the datastack's own `classification_system` values
rather than anything this build can know. That leaves the picker empty, and the card says which dataset needs columns picked — the honest answer,
and better than a guessed name that is dropped for not existing and reads as a schema that has not
arrived.

Names are matched against the **annotated** neuron schema, so a family whose typing comes through
`annotationChain` names the columns that chain publishes — FlyWire's are `cell_type` and
`hemibrain_type`, the two the published file carries, rather than the `type` its Combine Columns
derives from them. A mapping wants both namespaces apart; the combined column is the first of the
two under another name.

One thing this does not fix, and it is ordinary rather than a bug: a neuPrint neuron's columns past
the core set are *discovered*, so a freshly-built mapper warns `Missing column(s): hemibrainType,
flywireType, mancType` until the schema lands. That is the multi-column picker keeping a chosen
column rather than substituting, and it clears on the first peek.

## Starter graphs are the wizard's output

`wizard/starters.ts` — what `New ▸ <dataset>` and the start page's dataset rail both build,
through one `buildStarter(spec)`. **A starter is a Workflow Wizard answer**: the dataset,
*Interactive Search*, *Neuron table only*, and a Table — plus Neuroglancer where the source
publishes a scene, asked through `sourceCan`, the same ceiling `familyCan` reads — and with it the
Description companion and, for FlyWire, BANC and minnie65, the dataset's annotation chain:

```text
Dataset ─┬─▸ Explore ──(Selected)─┬─▸ Table
         └────────────────────────┴─▸ Neuroglancer
```

Three things are said differently from the wizard's own answer, and each is a `BuildOptions` field
rather than a branch in the starter: **`dataset`**, the spec's own node type and params — a pinned
version, a custom server, or a custom dataset node (`dataset.neuprint`, `dataset.cave`,
`dataset.catmaid`) that is no family at all, which is also where its source comes from for
`exploreTagColumn`; **`overview: false`**, so the hints stay, docked to the two cards somebody has
to act on, while the paragraph saying the wizard built this from four answers goes, since nobody
opening `New ▸ hemibrain` was asked any; and **its name and description**, which the starter sets
on the graph it gets back ("Browsing hemibrain…"). And it arrives with the wizard's one layout
pass: `loadStarter` raises `arrangeRequest` after the open, under the wizard's own remembered
preference (`wizardArrange`), because its positions are arithmetic nobody chose.

One builder, so a starter cannot answer a question the wizard also asks differently — which is how
`New ▸ FlyWire` once opened typed while the wizard opened the same dataset on root ids (see the
chain section above). So FlyWire's Table reads **`Selected`**, like every starter's: an empty
search is the whole dataset, 165,122 rows on male-CNS, and a first Run pushing that into a table
teaches the wrong thing about what to wire. And `selection` and `page` arrive **empty**: the
Explore *widget* writes both, so a starter carrying either would ship whoever built it's browsing
position, and `defaultParams` supplies both.

**The chain captions are on the chain** (`AnnotationChain.caption`), and the wizard places them for
any chain that declares one, under the same switch as the hints. **Directly under the folded box,
the same width as it**, read off `collapsedView` — which stores nothing, so a hard-coded corner
would drift the day `GROUP_PADDING` or `COLLAPSED_SIZE` moved, silently, into a note overlapping the
box it annotates. A one-card chain is not folded (BANC's), so its caption goes under the card, at
the card's width. Both heights were measured: FlyWire's note clipped its last line by 4px at 300
once the Berg _et al._ sentence was added, so it is 320; BANC's CAVE table card draws 265 tall on a
cold session, so a fixed 220 drop put the note 45 units inside it, and the card declares that
height (`cardHeight`) and the caption goes `CAPTION_GAP` under it. The note names its card
(`GraphNode.captionOf`), so an arrange carries it with the chain — see
[canvas-layout.md](canvas-layout.md#a-chain-caption-is-carried-the-same-way-and-it-is-the-one-note-that-moves).

**BANC's labels need no `DatastackSpec.annotations` entry, and cannot have one.** That spec joins
through the datastack's own `neurons.table`, and `codex_annotations` is a reference table into
`cell_representative_point` — not BANC's `backbone_proofread`. The chain is where the wiring lives,
which is also why the Description card on a plain BANC dataset says "Annotations — none
configured". `Pivot on` is its whole configuration: `codex_annotations` is long-format — one row
per (neuron, `classification_system`, `cell_type`) — so the kinds become the columns, 1,994,371
rows across 32 kinds folding to 158,250 neurons, and `cell_type` arrives renamed to `type`.

**minnie65's chain reads a *view*, and names its columns.** MICrONS types its cells across about
nine tables — the volume-wide metamodel and its corrections, the column census, the m-type
predictions, proofreading status — and the AIBS view `aibs_cell_info` already applies their
precedence, one row per nucleus (144,120 at v1822, ~30 MB and ~6 s whole). So the chain is one
`CAVE table` card, and two things were needed for it. `annotation.caveTable` now reads a view
through the **view endpoint** — asked as a table it 404s, which reads as a missing table — and
refuses `Pivot on` there, which only a table supports. **Every column is kept** (`Columns` empty),
and the view's columns are **learned from its first read**. They were named at first
(`broad_type, cell_type, mtype, visual_area, dendrite_cleaned, axon_cleaned, axon_strategy`),
because a view is never sampled at edit time (`cave/tables.ts`: an aggregating one can take minutes
to answer one row), so naming them was the only way the pickers had a schema. Two costs retired
that. The seven chips wrap the card to **396 px** against the 265 its `cardHeight` floor declares,
and the starter's one arrange measures it before they have wrapped, so the caption landed **46 px
inside** the card (268 and 13 px clear with none, measured in headless Chrome). And the selection
was one somebody had to know to widen. Emptying the list alone was measured wrong: `everyColumn`
asked only for the sample a view never gets, so the schema stayed unknown **after** a Run too, and
`type` and `mtype` never reached a picker. `learnedColumns` (`annotations/caveTable.ts`) keeps the
columns any read naming none comes back with — the persistent cache's included — and announces
them through `reportAnnotationsLearned`. The sample still wins where there is one, so a table's
schema does not move under its pickers when a read lands. The price is pickers empty until the
first read: a Run for the dataset, the gallery's own read for the gallery. The labels are the **EM names as
published** (`23P`, `5P-ET`, `BC`, `MC`…) — never mapped onto transcriptomic subclasses, a claim no
MICrONS table makes. The booleans arrive as `'t'`/`'f'` text. `typeColumns` is `type` and `mtype`.
See [cortex.md](cortex.md).

Each step answers a question somebody would otherwise have to discover, and every one is pinned
by `wizard/starters.test.ts`:

- **`raw.githubusercontent.com`, not the `github.com/…/raw/…` address the repository's own UI
  hands you.** That one answers `302` with `access-control-allow-origin:` **present and empty**,
  and a browser CORS-checks every hop of a redirect chain — so it never reaches the host that
  answers `200` with `*`. Measured from a real page origin: the first throws
  `TypeError: Failed to fetch`, the second returns 31,718,491 characters.
- **Combine Columns**, because the type has to arrive in a column *called* `type` before anything
  reads it in words — the connectivity tables, Explore Dataset's chips, Neuron Profile's roll-ups all address it
  by literal name (`annotationColumn`). The coalesce is about **precedence**, not coverage, and
  the measurement is the reason to say so: on the published file `cell_type` covers 137,720 of
  139,248 neurons and `hemibrain_type` 33,271, but only **2** neurons have the second and not the
  first — so `[cell_type, hemibrain_type]` gains two rows and decides the nomenclature for the
  rest. Reaching for coverage means naming more columns: adding `supertype` and `cell_class` takes
  it to 139,166, with 82 carrying nothing at all.
- **Update root IDs**, because the published file is a snapshot and a root id is retired by any
  proofreading edit. Without it the rows whose ids have moved on join to nothing, and the dataset
  merely reads as under-annotated — which is the failure `data/cave/rootIds.ts` exists to
  announce.
- **Group By, folding `tag` with `join text`**, because `neuron_information_v2` is one row per
  (neuron, tag) and everything downstream wants one row per neuron. It is not a tidy-up:
  `joinTables` takes the **first** matching row for a repeated key — deliberately, so a
  many-to-many join cannot multiply the table being annotated — so without the fold a neuron
  carrying eight community tags shows exactly one of them, with nothing saying so. The
  aggregation is distinct and in first-appearance order, which is what a table two people have
  annotated the same way needs.
- **The Join rather than an annotation chain**, because a chain makes the later source **win** a
  collision rather than sit beside it. `left`, so a neuron nobody has tagged still comes through.
- **`Columns: pt_root_id, tag`** on the CAVE table. Everything else in `neuron_information_v2` is
  bookkeeping — a point, a supervoxel, a user id, a timestamp — that would otherwise arrive in
  every neuron table and in every column picker downstream. It has a second effect worth knowing:
  `peekColumns` answers a **wide** table's columns from the ref alone, so naming them is what lets
  `tag` be known at edit time with no fetch, where an empty `Columns` is `undefined` by design.
- **The Dataset is wired *back* into Update root IDs and into the CAVE table, and both are
  reference edges.** Two edges between one pair in opposite directions, twice; `topoSort` sees
  only the dataflow half of each. It is the placement `cave.updateRootIds` was given a reference
  port for, and the test asserts `cyclic` is empty so a regression there shows up as a starter
  rather than as a unit test nobody connected.

**`Additional tags` is pointed at `join_tag`, and the name is derived rather than typed.**
`groupByTable` names an aggregate `<agg>_<column>`, so the starter reads it back through
`aggColumnName` — a literal would be that rule stated in a second place, and getting it wrong is
entirely silent, since a wrong `Additional tags` does not fail, it just draws no tag row. The
other half of the pairing is `JOIN_SEPARATOR`: the aggregation joins with it and `splitTags`
splits on it.

**Every starter now answers the same question, off the schema rather than off the backend.**
`exploreTagColumn` in `nodes/lib/annotationChain.ts` — asked by the starters and the wizard
alike, which used to answer it two ways, so `New ▸ CATMAID` opened with a tag row and the wizard's
Interactive Search on the same dataset without one — points `Additional tags` at a column literally named
`annotations` where the source publishes one, which is CATMAID and nothing else: a neuron there
has exactly one name and any number of annotations, and the annotations are where the lineages,
the hemisphere, the clusterings and the papers are. Both CATMAID datasets would otherwise open
with that whole bag drawn nowhere. **Setting the param is the only way to do it** — `tagColumn`
is `optional`, and `resolveColumn` never gives an optional picker its declared default, because
on an optional picker empty is a *choice* (`out.scatter`'s `idColumn: ''` is exactly that). So
raising the default would either do nothing or, made required, fall through rule 3 to "the first
compatible column" and put a name column of tags on every neuPrint dataset.

**The FlyWire starter carries one warning on a cold session: `Column "join_tag" is gone` on Explore Dataset.** It is
the documented conflation in `annotationSchemaFrom`, which answers the same `undefined` for an
unwired socket and for a chain whose columns are not known yet — so `withAnnotations` falls back
to the *datastack's own* labels, and a chain replaces those, which makes the fallback a schema
that is known and known to be wrong. `join_tag` is not in it, so `validateColumnParams` reports
the drift it exists to report. The chain's schema arrives once `Table from URL` has run (its schema
is session-scoped and keyed by URL), so the badge clears on the first Run and returns on reload.

Worth stating why it has not been fixed here, because the obvious fix is not obviously an
improvement: making the neuron schema *unknown* under an unresolved chain would empty every
column picker on a CAVE dataset until the first Run, where today they offer the datastack's own
columns — which on this graph largely **are** the right names, since the published TSV and the
datastack agree on `cell_class`, `super_class` and the rest. Telling the two states apart needs
the dataset type to say "a chain is wired" separately from carrying its schema, which is a change
to a seam every CAVE graph reads. `wizard/starters.test.ts` pins the warning *exactly*, so a second
issue fails the test rather than hiding behind this one.

**Checked in a real browser**, over CDP against `pnpm dev`, on six starters (the synthetic optic
lobe, neuPrint's Optic Lobe and hemibrain, FlyWire, BANC and CATMAID FAFB), each as placed and again
after the arrange pass it now requests. No card overlaps another in any of the twelve, and after
the arrange both captions sit directly under their hosts — FlyWire's under the folded box at the
box's width, BANC's under its CAVE table card, 16 units below each. Two findings got it there:

- **A caption did not follow its chain through the arrange**, since notes never move. Fixed by
  carrying it
  ([canvas-layout.md](canvas-layout.md#a-chain-caption-is-carried-the-same-way-and-it-is-the-one-note-that-moves)).
- **A dataset card's Description overlapped it on neuPrint**, as placed and after the arrange —
  and on a dataset node added by hand, so it was never a starter's doing. It is placed a gap under
  the card's height now, floored by the declared one
  ([canvas-layout.md](canvas-layout.md#a-companion-is-placed-with-its-host-not-after-it)).

## Custom Dataset: a dataset assembled from parts

`connectome:customDataset` (`src/packs/connectome/customDataset.ts`). A neuron table, an edge list,
a synapse table and geometry, each wired from wherever it lives — a sheet, a local Parquet file, a
public bucket — and published as one `Dataset` that every query node reads as it reads neuPrint's.
The source behind it is `CompositeSource` (`src/data/custom/`), which answers each question from
the part that can. The help page, `src/packs/connectome/help/customDataset.md`, is the reader's
side of what follows.

### Two ids, because inference cannot see content

Every cache, capability gate and reference port keys on `(sourceId, datasetId)`, and two neuron
tables with the same columns are indistinguishable to inference. So the type carries a **layout
id** — which sockets are wired and where each geometry part delegates, nothing about content —
registered from `inferOutputs` and answered by `capabilitiesFor`, so a capability is right before
a Run. `evaluate` mints a **build id**, `<layout id>/<hash of the inputs' provenance keys>` — the
neuron table's key hashed with its id column, and the card's Name alongside, since the same
table keyed by two columns is two tables and the same parts under two names are two datasets —
and that is what queries are answered for. A `reference` port reads the type, sees a layout id, and is
refused: what a Custom Dataset holds is only known once it has run. `data/custom/layout.ts` holds
the argument in full.

### The neuron table is the annotations channel

The table, its id column renamed `neuronId` and read as text, travels on the value as
`annotations` — the channel a CAVE datastack's wired chain already uses — so Find Neurons, Explore
and every label downstream work with nothing learning this dataset is different. With no table,
the neurons are every id the edge list mentions (`edgeListNeurons`, cached per loaded set, since
the connectivity funnel asks for the index on every hop).

### Geometry is borrowed, by an ordinary wire

Meshes and Skeletons take any `Dataset` and delegate under **its** dataset id, the ids passed
through. An ordinary wire rather than a reference, because a reference hands over a type, which
for a family node on "Latest" names no dataset until its listing lands. What it costs is two
dataset producers on the canvas, so a query node added later is not auto-wired, and
`autoWireDataset` leaves this node's own sockets alone. The attribute table is **rebuilt** from the
neuron table (`morphologyAttributes`), never passed through: a delegate's `type` beside a neuron
table's `cell_type` breaks invariant 3. A thumbnail walks the parts in socket order, on past one
that answers nothing and never asking the same source twice — which is also why
`PrecomputedSource` gained `fetchCoarseGeometry`: a Neuroglancer Source never needed one alone,
having no neuron list for Explore to browse, and as a Custom Dataset's part every tile was blank.

### Edge lists and synapse tables are read by the question, not the node

The node reads nothing, so it stays `cheap`. A wired edge list is **registered** as a loader
(`data/edges/wired.ts` → `provideEdgeSet`) under an id minted from the input's provenance key and
the columns, and the connectivity funnel builds it on the first question — whole, into the same
compact edge set an import makes, then held for the tab. Three rules:

- **A loader holds only what a rebuild reads.** V8 gives every closure made in one scope the same
  context, so each loader is built in a function of its own — a file's reference, a table's three
  columns. Built where the whole input was in scope, it pinned the whole table.
- **A shared build carries nobody's signal.** Two nodes asking at once share one read; each
  caller's Cancel stops its own wait, and the read is aborted when nobody is left (`WiredBuild`).
- **The store owns "load or refuse"** (`requireEdgeSet`), because only the store knows which tier
  an id names and the two refusals differ in remedy: re-import, or run the node again.

A synapse table is **never read whole**: a question reads the rows naming its neurons, from a
table file through Read Rows' own lookup with the lookup column's block index built automatically
(`data/custom/synapses.ts`). With no edge list, connectivity is the synapse table's rows counted
per pair — the one whole read a synapse table gets, two id columns, warned about above ten million
rows. A row is one connection (`links`). There is no template space and no confidence, a table
being able to say neither, and one position per synapse, so Synapses Between leaves `polarity`
empty rather than claim the end `Location` asked for.

### The card is the generic band, and `whenWired` is what keeps it short

There is no body. Each socket's pickers are drawn only once it is wired — `ParamBase.whenWired`,
whose rules are in [adding-a-node.md](adding-a-node.md), the Custom Dataset being its first user —
and pickers are optional, defaulting to `pre`/`post`/`weight` on the edge list and CAVE's names on
the synapse table, asking with a guess (`suggestEdgeColumns`, an axis's name) rather than
substituting. Voxel size and Carry columns are inspector-only.

**No imported edge set**: the Edge data button is a body's, and a wired Link Table file covers the
same need while saying where it came from on the canvas. Its demo is curated
(`wizard/curated.ts`), since the search fills every optional socket from one table.

### In a notebook

Python only: the node becomes a `CodaCustomDataset` and every query below it calls a method on
it, the table files `CodaTableFile`s read by row group, a Neuroglancer Source a `CodaPrecomputed`.
R lists the types in `NO_EMITTER`. See *The Custom Dataset half* in [export.md](export.md).
