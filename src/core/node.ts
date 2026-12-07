/**
 * The node contract.
 *
 * A node definition is declarative data plus two pure-ish functions:
 *
 *   inferOutputs(ctx)  — edit time, no data, no network. Runs on every graph mutation,
 *                        so it must be fast and must never throw. Produces output types
 *                        (including column schemas) that drive link validation and the
 *                        column pickers in the UI.
 *   evaluate(ctx)      — run time. Receives realised input values, returns output values.
 *
 * Keeping these separate is what lets the editor feel responsive and knowledgeable
 * before a single query has been sent.
 */

import type { DataSource } from '../data/source'
import type { CompanionSpec } from './companion'
import type { NodeHint } from './graph'
import { ID_COLUMN_NAME } from './ids'
import type { AttributePart, CodaType, DType, Kind, TableSchema } from './types'
import { attributeSchema, columnsOfType, findColumn, schemaOf } from './types'
import { inputPorts, outputPorts } from './ports'
import type { Value } from './values'

/**
 * Cheap nodes re-run automatically while you drag a slider. Expensive nodes go stale
 * and wait for an explicit Run — they hit the network or chew serious CPU, and we are
 * pointed at a shared production Neo4j.
 */
export type NodeCost = 'cheap' | 'expensive'

/**
 * Node categories, in palette order.
 *
 * `transform` rather than `table` because a "Table" category next to a `Table` *type* reads
 * as the same thing and isn't; `visualisation` rather than `output` because those nodes are
 * viewers that also pass data through, so "output" implied a dead end.
 */
export type NodeCategory =
  'dataset' | 'query' | 'transform' | 'analysis' | 'visualisation' | 'utility'

/** One entry of `PortDef.feeds`. */
export interface PortFeed {
  /** The consumer's node type. */
  type: string
  /** The consumer's input. Defaults to its only input; the registry test refuses the ambiguity. */
  port?: string
  /** What the pairing is for, as a clause: "to rank downstream partner types by synapses". */
  when: string
  /** The consumer's params, set as a plan would set them. */
  params: Readonly<Record<string, ParamValue>>
  /**
   * This node's params the entry applies under, where it depends on them — Connectivity's
   * partner column is `post*` downstream and `pre*` upstream. Rendered after `when` and checked
   * against this node's declared options, where prose in `when` is checked by nothing.
   */
  ifParams?: Readonly<Record<string, ParamValue>>
}

export interface PortDef {
  id: string
  label?: string
  /** Declared type. For outputs this is the fallback when `inferOutputs` says nothing. */
  type: CodaType
  /** Inputs only. Unconnected required inputs block execution. Defaults to true. */
  required?: boolean
  /**
   * Inputs only. This port names a node rather than consuming its output.
   *
   * **It creates no ordering dependency**, so it is excluded from `topoSort` and from
   * `wouldCreateCycle`, and the scheduler never waits on it. That is what lets a node sit
   * *between* a dataset and itself — `CAVE table → Dataset` needs to know which datastack to
   * read out of, and wiring the dataset in makes two edges between one pair in opposite
   * directions, which is a cycle at node granularity even though nothing circular is being
   * computed.
   *
   * **What makes it sound is a property of the upstream node, not a promise from this one**: a
   * dataset node's *identity* is a function of its params alone — `T.dataset(family.sourceId,
   * resolveDatasetId(family, params.version), …)` — and only the annotations *schema* comes from
   * an input. So the thing a reference reads is knowable without running, or even inferring,
   * anything downstream of it. Inference resolves the type by inferring the source node **with no
   * inputs of its own**, which cannot recurse and yields exactly the identity, without the
   * annotations schema. That is the honest answer as well as the terminating one: a node cannot
   * read the annotations it is about to supply.
   *
   * So it is deliberately **narrow — a Dataset socket that takes the identity only**, not a
   * general "information edge". Synthesising a value from a type is defensible only because we
   * know what a dataset identity is; there is no second kind asking for it.
   *
   * `evaluate` receives a `DatasetValue` built from that type, carrying no annotations, and the
   * provenance key takes the type's hash in place of the upstream node's key — so changing the
   * dataset's version re-keys this node and changing its annotations does not, which is right
   * because this node never reads them.
   *
   * **A second kind, on the same condition**: a source that declares
   * `NodeDefinition.asReference` hands over what that returns instead, and is keyed on it. The
   * condition is unchanged — a function of the source's params alone — and it is the source that
   * states it, so a reader cannot ask for more than the source can know without running.
   */
  reference?: boolean
  /**
   * Inputs only: the node whose output belongs here, and which output of it.
   *
   * Not a constraint — nothing refuses another producer, and a hand-built table of the right
   * shape is a legitimate thing to wire. It is a **fact the ports cannot state**: two nodes
   * compose because one makes what the other consumes, and `isAssignable` ignores schema, so
   * `Table{?} → Table{?}` says nothing at all about which pair those are.
   *
   * Measured on `compare.connectivity`'s Labels ports, where the answer is `compare.matchTypes`
   * and nothing else can supply it. Asked to build a three-dataset comparison, a model wired
   * each Connectivity's own neuron table into Labels and never added the mapper: **0/5**. With
   * this declared and rendered in the assistant catalogue, **7/10**. Three cheaper spellings of
   * the same fact were tried first and are recorded in `assistant/catalogue.ts` — declaring the
   * port's schema, rendering the node's `guide`, and a `[from …]` tag on the port line all
   * measured 0/5 or 1/5. What worked is a whole sentence, on its own line, saying what to do.
   *
   * **`port` defaults to this port's own id**, which is the common case and the one that made a
   * bare `producedBy: string` look sufficient. It is not: `neuron.partnerVectors` wants the same
   * declaration on a port called `labels`, fed by `compare.matchTypes`' `labels1` — so the pair
   * is what the field has to hold, or the second member cannot be written down at all.
   *
   * Both halves are checked against the registry by `assistant.test.ts`, not by `registerNode`,
   * since a producer may register after its consumer.
   */
  producedBy?: { type: string; port?: string }
  /**
   * Outputs only: a node this output is commonly wired into, what for, and how to set it up.
   *
   * `producedBy` from the other end, and for the other half of the same gap. That one names the
   * node an *input* needs; this names what a general-purpose consumer should be told about *this*
   * output's columns — which the consumer cannot say itself without learning about every
   * producer. Found on Bar Chart: a model charting "top partner types" off Connectivity counted
   * rows through a Group By, and the fix that measured (`weight` straight into the chart) named
   * `postType` and `weight` in Bar Chart's own description, where a table of anything arrives.
   * So the pairing lives here, on the node whose columns it names.
   *
   * Not a constraint and not a default — nothing is wired or set because of it. The assistant
   * catalogue renders each entry as a sentence under the ports (`feedLines`), and
   * `assistant.test.ts` checks it against the registry: the consumer and its input exist, every
   * param is one it declares, and every column-valued param names a column this port carries.
   *
   * **Declare the other reading of the request too.** With only the ranking entry, a request to
   * count rows per partner type charted `weight` 5 of 5 — one recipe on the page beats the
   * request, conditioned or not. Adding the count as a Group By entry beside it made that 5 of 5
   * `n` with the ranking still 10 of 10. Numbers in `docs/assistant.md`.
   */
  feeds?: readonly PortFeed[]
  /**
   * Inputs only: this port and the others naming the same group are **alternatives**, and at
   * most one of them may be wired.
   *
   * Not the same statement as `required: false`. Three optional ports normally *compose* —
   * `neuron.connectivity`'s `neurons` and `labels` both add something — and every automatic
   * wiring pass in this codebase reads them that way, filling each port that has a compatible
   * source. `core.embed` is the first node where they do not: a score matrix, a feature table
   * and a k-NN table are three ways of arriving at one k-NN graph, and nothing makes "the
   * matrix wins" a defensible rule.
   *
   * Found by building it. The node guide's **Open in a workflow** link is generated by
   * `wizard/demo.ts`, which appends the node to whatever port already carries a compatible
   * value — so for `core.embed` it wired all three from one neuron table and the demo opened
   * on the node's own refusal. `demo.test.ts` holds the general form.
   *
   * It is a **declaration a node makes**, not a constraint the canvas enforces: wiring a second
   * one by hand is reported by the node's own `validate`, where the message can say which port
   * to disconnect and why. The same split `producedBy` makes — a fact the ports cannot state,
   * rather than a rule that refuses.
   */
  exclusiveGroup?: string
  /**
   * The kinds this socket can hold, where `type` is `T.any()` because `CodaType` cannot spell
   * the union. Legal **only** on an `any` port — `registerNode` refuses it anywhere else, since
   * a second statement beside a concrete type is a second statement that can disagree.
   *
   * `any` on these ports never meant *anything*. `Mirror Neurons`, `Transform Neurons` and
   * `Stack Neurons` want skeletons, meshes or points; `Split Neurons` wants two of those three;
   * `Select One` and `For Each` want something steppable. Each already had the real list, as the
   * predicate its own `validate` refuses on — so this field takes **that same array**, never a
   * transcription of it, and the list stays one array per set.
   *
   * What reads it, and the asymmetry between the two sides:
   *
   * - **On an input it filters, and it refuses.** `socketAccepts` rejects a kind outside the set,
   *   which is what stops the drop-a-wire-on-empty-canvas palette offering `Mirror Neurons` as
   *   the first answer for a `Linkage` (it was, above both `Cut Tree` and `Dendrogram`), what
   *   dims the socket during a drag it cannot take, and — since a round later — what
   *   `checkConnection` refuses on. It shipped as a declaration only, on `producedBy`'s
   *   precedent, and that was wrong here: those two are not *kind* facts and never drove a
   *   socket's appearance, where this one draws the port as **Geometries** and a violet ring you
   *   can drop on a `Dataset` socket is a picture the behaviour contradicts.
   * - **On an output it only draws.** The backwards drag deliberately skips every `any` output,
   *   declared set or not, on the argument `buildNodeItems` states: a pass-through cannot
   *   *originate* a kind, so offering one answers the question with a node that needs the same
   *   question asked again behind it. Declared there so an unwired `Mirror` reads violet in and
   *   violet out rather than changing material halfway across its own card.
   *
   * **List the kinds as they arrive, not as they are consumed.** The set is intersected with
   * what a wire carries *before* any widening, so a set that takes tables has to name `neurons`
   * as well — which is why `ITERABLE_KINDS` has four members and not two.
   */
  kinds?: readonly Kind[]
  /**
   * Inputs and outputs: this `T.any()` really does mean *anything*, and nobody has to check.
   *
   * The counterpart to `kinds`, and it exists because absence otherwise says two things — "this
   * port takes everything" and "nobody has audited this port yet". `sockets.test.ts` sweeps the
   * registry for a bare `T.any()`, and while the exemption was an allow-list in that test file
   * you could delete the `kinds` off `Mirror Neurons`, add its name to the list, and ship a green
   * build. Here it is the port's own statement, in the file where the reason for it is.
   *
   * `out.download` is the only holder: its input takes whatever is wired and its output passes
   * whatever it was given. `registerNode` refuses it beside a concrete type or beside `kinds`,
   * both of which would be the port saying two things. It changes no behaviour — a declared-
   * anything port and an undeclared one filter and draw identically — which is the point: it is
   * a statement about the *author*, not about the wire.
   */
  anyKind?: true
}

/**
 * A run of ports repeated N times, where N is the value of one of the node's params.
 *
 * Ports are variadic; **params are not**. That asymmetry is deliberate and is the whole reason
 * this stayed small. A node needing a setting per repeat declares it to `max` as ordinary params
 * and hides the surplus with `visibleIf` — hidden params are excluded from the provenance key
 * (invariant 4), so a picker sitting past the current count cannot stale a run. Making params
 * variadic as well would have meant a second, parallel expansion in `normalizeParams`, the
 * inspector and every column resolver.
 *
 * **Declarative rather than a `(params) => PortDef[]` callback**, and that is not a style
 * preference. Two questions are asked about ports with no node and therefore no params in hand:
 * `typesWithReferenceInputs` scans the whole registry once to decide whether a graph can contain
 * a reference edge at all, and `isReferencePort` answers about a port id during a link drag. A
 * callback is opaque to both — the first would have to invent params for every registered type,
 * and the second would have to guess which arity produces the id it was handed. A spec can be
 * expanded at `max` instead, which covers every id that could ever exist, and that is what
 * `allInputPorts` is for.
 *
 * Ids are the template id with a **1-based** index appended: `dataset` becomes `dataset1`,
 * `dataset2`. 1-based because the index is user-facing — it is in the port's label and in the
 * inspector — and "Dataset 0" reads as a bug. Registration checks that no two ports can collide
 * at `max`, which also catches the subtle case of a template id that itself ends in a digit.
 */
export interface PortGroupDef {
  /**
   * The `int` param whose value is the number of repeats. Also the discriminator: a slot with
   * `repeat` is a group, one without is a plain port.
   *
   * A param rather than a count derived from which ports happen to be wired, because a port set
   * that is a function of the edges is not saved anywhere, cannot be undone, and would not reach
   * the provenance key. As a param it is all three for free.
   *
   * **The param also carries the range.** It must declare `min` and `max`, and `registerNode`
   * refuses a group whose param does not — so the spinner the user turns and the expansion in
   * `core/ports.ts` read one pair of numbers rather than two written independently. `min` is at
   * least 1: a group that can vanish entirely is a port that should have been `required: false`.
   */
  repeat: string
  /**
   * The ports repeated per index, in order.
   *
   * A list rather than a single port so a group can repeat a *tuple* — `Compare Connectivity`
   * takes an edge list and a labels table per dataset, and wants them adjacent on the card
   * (`edges1, labels1, edges2, labels2`) rather than in two runs of one.
   */
  ports: readonly PortDef[]
  /**
   * The id each index carried **before** this group was variadic, by position.
   *
   * For a node that grew a repeat where it used to have a fixed pair: `Stack Tables` was `top`
   * and `bottom`, and is now `in1 … inN`. Without this, every stored edge into either socket
   * names a port the node no longer has, and `deserializeGraph` drops it with a warning — on
   * share links and `.coda.json` files that cannot be re-saved. There is no migration pass to
   * put it in instead: `storedParams` records why a load-time rewrite is the wrong tool, and an
   * edge is worse than a param there, since the wizard, the fixtures and thirty tests build
   * edges by hand and would never come through one.
   *
   * So it is a fact about the *port*, carried on the resolved port and read by `healHandle`.
   * Position, not an alias list: index 1 answers to `formerIds[0]`. Only meaningful on a group
   * repeating a single template — `registerNode` refuses it on a tuple, where "the id at index
   * 2" names two ports and the array cannot say which.
   */
  formerIds?: readonly string[]
}

/** One entry in a node's `inputs`/`outputs`: either a port or a run of them. */
export type PortSlot = PortDef | PortGroupDef

/**
 * A port after groups have been expanded — what every consumer actually iterates.
 *
 * Carries where it came from, because two callers need it and would otherwise re-derive it by
 * parsing the id: the card groups a run's rows visually, and `autoWireDataset` fills at most one
 * port per group rather than pointing every Dataset input of a comparison node at the same
 * dataset.
 */
export interface ResolvedPort extends PortDef {
  /**
   * Set on a port expanded out of a `PortGroupDef`. `base` is the template's own id — the thing
   * `expandPort` suffixes — so a group repeating a *tuple* can say which of its ports this is
   * without a `startsWith` test on the resolved id, which would also match a later port whose
   * name happens to share the prefix.
   */
  group?: { repeat: string; index: number; base: string }
  /**
   * The id this port had before its group became variadic — see `PortGroupDef.formerIds`.
   *
   * Read by `healHandle` alone, and only for a handle that matches nothing. Never by anything
   * that addresses a port: there is exactly one live id and it is `id`.
   */
  formerId?: string
}

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

export interface EnumOption {
  value: string
  label: string
  /**
   * A qualifier drawn after the label, in brackets — "not by region" on an edge property. Kept
   * apart from the label so a chip can cut the *label* to fit its card and keep this whole: it is
   * the part that changes what the choice means, and an ellipsis over it hides exactly that. A
   * dropdown row and a tooltip show both, through `optionText`.
   */
  note?: string
  /**
   * Why this option is no longer offered — "moved to Simplify Skeletons". A retired option stays
   * in the list so a card that already holds it loads, validates and runs exactly as before; it is
   * offered only to that card (`offeredOptions`), never in the assistant's catalogue, and a plan
   * naming it is refused. Static on purpose: a function-valued `options` that tested the stored
   * value would hide the whole list from plan validation and the catalogue.
   */
  retired?: string
  /**
   * The pack whose node makes this option mean anything — "peak voltage" is Simulate's. Offered
   * only while that pack is offered (the Plugins switches), except to a card already holding it,
   * where hiding the stored value would read as it being dropped. Headless code declares it; the
   * param field, which knows the switches, applies it.
   */
  pack?: string
}

/**
 * The options offered for a value chosen anew: every live one, and a retired one only to the card
 * already holding it (`current`, one value or a `multiEnum`'s list) — with the reason as its
 * note, so the card says where the option went. The one statement of `retired`'s rule; the
 * catalogue and the error listings read it with no `current`.
 */
export function offeredOptions(
  options: readonly EnumOption[],
  current?: unknown,
): EnumOption[] {
  if (!options.some((option) => option.retired)) return options as EnumOption[]
  return options
    .filter((option) => !option.retired || holds(current, option.value))
    .map((option) => (option.retired ? { ...option, note: option.retired } : option))
}

/**
 * The retired option `value` names, if any — one value, or any of a `multiEnum`'s list. For a
 * caller that must refuse a value chosen anew (a plan), where `offeredOptions` is the picker's half.
 */
export function retiredIn(
  options: readonly EnumOption[],
  value: unknown,
): EnumOption | undefined {
  return options.find((option) => option.retired && holds(value, option.value))
}

/** Whether a stored value — one string, or a `multiEnum`'s list — is or includes `option`. */
function holds(value: unknown, option: string): boolean {
  return Array.isArray(value) ? value.includes(option) : value === option
}

/** An option as one line of text — the label, then its note in brackets. */
export function optionText(option: EnumOption): string {
  return option.note ? `${option.label} (${option.note})` : option.label
}

interface ParamBase {
  id: string
  label: string
  /** Tooltip / inspector help text. */
  help?: string
  /** Hide from the compact in-node body; show only in the inspector. */
  advanced?: boolean
  /**
   * Machinery rather than a setting: a value some widget writes, which nobody sets by hand.
   *
   * The nonces (`refresh`, bumped by a reload button — see invariant 4) and the pagers (`page`,
   * written by a pager as you browse). It stays a real param, saved and reachable in the
   * inspector, because the escape hatch is sanctioned; what the flag buys is that nothing
   * *advertises* it. Without it a dataset card reads `… 1 more` about a nonce, and turning a
   * page in Profile makes its card claim a parameter was changed.
   *
   * Not a synonym for `advanced`. `Rows per page` sits beside `page` and is inspector-only for
   * space, but it is somebody's preference and stays countable.
   */
  internal?: boolean
  /**
   * Written without an undo step — a viewer recording where somebody is looking, many times a
   * gesture, which Ctrl+Z should not have to rewind through first; or a record of writes made to a
   * server, which Ctrl+Z must not be able to erase (`seam:proofreadMerges`'s `merges`). Saved in the
   * document like any param. `setParam` reads it, so a writer cannot forget it. Undo and redo step
   * around it: the write is carried into every history snapshot, so no step restores an old value.
   * It auto-runs only where it is not `presentational`, i.e. where it can change a result.
   */
  unrecorded?: boolean
  /**
   * **A record the run keeps**, not a setting: what the node decided while it ran, written back
   * into the document through `ctx.record` so the next run — after a reload too — answers the
   * same. The card's ⟳ (the store's `refreshNode`) empties it. `core/runRecord.ts`.
   *
   * For a node whose answer depends on *when* it is asked, where the moment has to be in the
   * document: `seam:findMergeCandidates` reads the live segmentation, and a review card below it saves
   * verdicts naming the candidates it found — searched again at a new "now" after a reload, they
   * could name nothing (`docs/seam-live-plan.md`). It keeps the moment it searched each neuron
   * at, and the neurons are only known while it runs, so the record can only be written after
   * the run has begun — by the store, through `SchedulerHost.onRecord`, from every surface that
   * runs it (the dashboard too, where no card is mounted).
   *
   * **Declare it `presentational`, `unrecorded` and `internal` as well** — `registerNode` refuses
   * it otherwise. Presentational, because it is out of the key: written mid-run, in the key it
   * would re-key the node and everything below it, and run them again, for a record of what they
   * had just done. That bends invariant 4's wording — a record *is* read by `evaluate` — and
   * holds by construction instead: the same key means the same upstream, so the same things to
   * record, and an entry, once written, is what the run that wrote it used. The ways it changes
   * otherwise are the ⟳, which moves the node's key as it empties the record
   * (`Scheduler.renewNode`), so a run deciding on the old record is stopped rather than adopted,
   * and an edit by hand, which `internal` keeps off the card. Unrecorded, because undo must not
   * take back what a run did. A run outside the store (the MCP server, `rerunInput`)
   * writes nothing, so `evaluate` must still answer a record that lacks what it is about to add.
   */
  runRecord?: boolean
  /** Conditional visibility, evaluated against the node's current params. */
  visibleIf?: (params: ParamValues) => boolean
  /**
   * Drawn only while this input port carries a wire — on the card and in the inspector alike.
   *
   * For a node with several optional sockets, each with its own settings: the Custom Dataset's
   * synapse pickers mean nothing until a synapse table is wired, and drawn beside every other
   * socket's they made a card taller than the graph around it. `visibleIf` cannot say this — it
   * sees params, never wiring — and a node body would be a whole card to say one thing.
   *
   * **Display only, and deliberately not `visibleIf`'s other half:** a param hidden this way stays
   * in the provenance key (`normalizeParams` knows nothing of wiring), which costs nothing — an
   * unwired socket's settings reach no `evaluate` — and keeps the key a function of params alone.
   * `registerNode` refuses a port the node does not declare. `true` names a column picker's own
   * `from` port, which is nearly always the one meant.
   *
   * Read by the card, its `… N more` count and the inspector. Not by a node **body**, which is
   * handed no wiring — `paramFold.test.tsx` refuses the flag on a type with one — nor by the
   * readers that list params rather than draw them (the assistant catalogue, help figures, a
   * frame's exposed params), which is deliberate: a hidden control is still a setting.
   */
  whenWired?: string | true
  /**
   * Drawn only while a column picked in the `columns`/`column` param `param` has one of `dtypes`
   * — `whenWired`'s rule, asked of the columns rather than of the wiring, and read in the same
   * places (`paramShown`). For a setting that means something only for some kinds of column:
   * Group By's `Time bucket`, which applies to the time columns it groups by.
   *
   * A picked column whose type is not known yet counts as matching, so the control shows while
   * the schema is on its way rather than appearing only after a run.
   *
   * **Display only**, as `whenWired` is: hidden, it stays in the provenance key, so `evaluate`
   * must ignore it where no such column is picked — which is what "applies to those columns" says.
   */
  whenColumns?: { readonly param: string; readonly dtypes: readonly DType[] }
  /**
   * Affects only how a result is *displayed*, never what `evaluate` returns.
   *
   * Excluded from the provenance key, so changing a heatmap's colour scale or a table's
   * page size does not mark the node stale — and, more importantly, does not invalidate
   * everything downstream of it. Setting this on a param that does change the output would
   * mean stale results silently surviving an edit, so only mark viewer knobs.
   */
  presentational?: boolean
  /**
   * This param names something held in *this browser* rather than in the document, and the noun
   * for it — "an uploaded table", "uploaded meshes".
   *
   * Content-addressed in IndexedDB, so a `.coda.json` and a share link both arrive without it.
   * The declaration is here rather than as a list of node types in the share dialog because the
   * class already has three members and a hand-kept list had two: `shareAdvisories.ts` twenty
   * lines below its own post-mortem of exactly this bet — a hardcoded "neuPrint token" that
   * "became a wrong instruction the day a CAVE one shipped", fixed by deriving it.
   *
   * The value is the filename, which is the only part of this anybody can act on; the noun is
   * what stands in when the param is empty.
   */
  browserStored?: string
  /**
   * Which tab of a grouped styling panel this param belongs to, naming an entry in the node's
   * `paramGroups`. Opt-in per node: a definition declaring no groups keeps the flat list, so
   * adding this changed nothing for any node that has not asked for it.
   */
  group?: string
  /** Marks this param as one facet of a composite visual property. See `CompositeRef`. */
  composite?: CompositeRef
  /**
   * How a value for this param is *written*, for a param whose stored shape its `kind` does not
   * convey. Rendered by the assistant catalogue beside the param it belongs to.
   *
   * Two kinds of param need one. The **opaque** kinds, where the stored shape says nothing —
   * an `ids` param is a `string[]` and nothing about that says
   * whether an entry is a column name, a `field\u0000value` pair or a JSON object, so a model can
   * add the node and wire it and not configure it. Declared **here, on the param**, rather than
   * as a paragraph in the shared prompt: the prose is then deleted with the param and renamed
   * with it, where a prompt naming `neuron.findNeurons.filters` goes on confidently instructing
   * a model about a param that no longer exists, with nothing failing. Same argument
   * `CompositeRef` makes below about param metadata living on the definition.
   *
   * And the **dynamic-enum** kinds, where the kind conveys the shape but the catalogue cannot
   * name the legal values: `renderParam` prints `(options depend on the input)` for a
   * function-valued `options`, so a model adding the node has no vocabulary at all. Worth a
   * note only where that vocabulary is *closed and known to the type* — `operatorVocabulary()`
   * on the two filter nodes. An ROI list or a materialization has no static union to write.
   *
   * Kept under `lean`, unlike `help`: `help` says what a setting *means*, which a plan can be
   * refused for ignoring but not for not knowing. This is the only thing that makes the param
   * writable at all, so dropping it would leave a catalogue that lists a param nothing can set.
   *
   * Generate it rather than transcribing it wherever the shape has an encoder — see
   * `findNeurons.ts`, which builds its example by calling `encodeRows`.
   */
  catalogueNote?: string
  /**
   * What a **stored** node that has no key for this param meant, when that is not the default.
   *
   * For a param added to a node type that already existed, "absent" is a third state, and it is
   * not the same as the default: `defaultParams` writes the default in when a node is *created*
   * and never runs over `deserializeGraph`, so a document without the key was written by a build
   * where the control did not exist — and it meant whatever the node did before it was added.
   *
   * Left unset, absent is read as the default, which is right for the ordinary case: every context
   * is built through `withDefaults`, which fills it, and `ParamField` falls back the same way, so
   * the card and `evaluate` agree. Set, `deserializeGraph` writes this value in as the document is read,
   * which is what keeps them agreeing when the two answers differ. Without it the widget shows
   * the default while a reader spelling absence as off returns something else — a checkbox that
   * lies about the query under it, on somebody else's saved graph.
   *
   * Only meaningful on a stored document. A node built by `addNode` always has the key.
   */
  absentMeans?: ParamValue
  /**
   * The id this param used to have, whose stored value it inherits on load.
   *
   * `PortGroupDef.formerIds` for the other half of a node's saved state, and the argument is the
   * same one: `normalizeParams` reads only *declared* params, so renaming an id does not migrate
   * a stored value, it **ignores** it — silently, and the value is whatever somebody typed. Both
   * Stack nodes went from a fixed `topLabel`/`bottomLabel` pair to a repeated `label{n}`, and
   * those labels are a column of data rather than a preference.
   *
   * Read by `storedParams` at load, **before** `absentMeans`, and the old key is consumed rather
   * than left beside the new one — a rename moves a value, so a document that keeps both would
   * grow a fossil that outlives every reader of it. A stored value under the *new* id always
   * wins: a document written by this build has nothing to migrate.
   *
   * Like `absentMeans`, only meaningful on a stored document — `addNode` and `defaultParams`
   * never come through the loader, which is why this is a declaration rather than a migration
   * pass (see `storedParams`).
   */
  formerId?: string
}

/**
 * One facet of a composite visual property.
 *
 * An encoding arrives as several params — a colour is a mapping mode, a column and a constant
 * — because that is what the graph has to *store*. On screen it is one property with one
 * label, which is how every styling panel worth using presents it. `key` binds the facets
 * together; `role` says which control of the row each one becomes.
 *
 *  - `primary` — how the property is driven: colour's mapping enum, size's column picker, a
 *    label's on/off switch.
 *  - `value` — what it is driven *by*. Several params may claim this and be separated by
 *    `visibleIf`, which is exactly how a colour offers a column picker or a swatch but never
 *    both at once.
 *  - `extra` — modifiers belonging to the property without defining it, like a size range.
 *
 * This is metadata about how params relate, not about how they are drawn, which is why it
 * lives on the definition rather than in a UI-side registry: deriving it from the
 * `<prefix>ColorMode` naming convention would be string-matching a factory's output, and rots
 * the first time an encoding is written by hand.
 */
export interface CompositeRef {
  key: string
  role: 'primary' | 'value' | 'extra'
  /** Row label. Read from the `primary` member; a fallback is taken from any other. */
  label?: string
  /** Short label for this one control inside the row, e.g. "min". Mostly for extras. */
  facet?: string
}

/** A tab in a grouped styling panel. */
export interface ParamGroup {
  id: string
  label: string
  /**
   * The params in this tab change what the node *returns*, not merely how it is drawn.
   *
   * A grouped panel otherwise shows presentational params only, which is what makes it safe
   * to touch — restyling never invalidates a result. A tab that breaks that promise has to
   * say so, and this is what a panel reads to say it: editing these marks the node stale and
   * re-runs everything downstream.
   */
  affectsData?: boolean
}

export interface NumberParam extends ParamBase {
  kind: 'number' | 'int'
  default: number
  min?: number
  max?: number
  step?: number
  /**
   * Draw it as a range slider rather than as a number field.
   *
   * Opt-in, and only sensible where the number is a *proportion* somebody adjusts by feel and
   * watches the result of — an opacity, not a limit or a budget. A slider needs both bounds to
   * mean anything, so one without `min` and `max` falls back to the field.
   */
  slider?: boolean
}

export interface StringParam extends ParamBase {
  kind: 'string'
  default: string
  placeholder?: string
  multiline?: boolean
  /**
   * Completions for a field that takes free text but usually takes one of a known set.
   *
   * Drawn as a filterable list under a text field (`ComboField`) rather than as a `select`, which
   * is the whole distinction from `EnumParam`: the value is still anything you can type. That is what a name
   * *not* on the list has to stay — Custom CAVE exists for the datastack Coda ships nothing for,
   * its listing needs a token that expires in a week, and the reply has not landed on the first
   * render of any session. A select would empty in all three cases, which reads as the card
   * having forgotten what the graph says.
   *
   * Same contract as `EnumParam.options`: **synchronous and network-free**, for `inferOutputs`'
   * reason (invariant 2) — it is asked on every render, so a fetch here is a request per
   * keystroke. A source that has to fetch answers from a peek and re-infers through
   * `reportSourceLearned`, which is what fills the list a beat later.
   *
   * Empty and undefined mean the same thing to the widget: no popup, an ordinary text field.
   *
   * **No identity contract**: a fresh array per call is fine. The widget filters only while its
   * list is open, over a few hundred names at most.
   *
   * An entry may be a `SuggestionOption`, which says more than its name. See `Suggestion`.
   */
  suggestions?: (ctx: InferContext) => Suggestion[]
  /**
   * The value a wire supplies in place of this field, when one does.
   *
   * For a field that a socket overrides, such as a CAVE node's `Datastack` beside its reference
   * Dataset port. Without this the field stayed editable and showed its own stale text while the
   * node read the wire. That is a control which does nothing and gives no sign of it. Answered,
   * the widget draws `value` in a disabled field with `why` as its tooltip.
   *
   * **Drawing only, and the stored value is untouched.** The `EnumParam.empty` rule: a wire
   * removed has to leave the field as it was left, and writing the wire's answer into the param
   * would make wiring an edit, an undo step and a change to the provenance key.
   *
   * Same contract as `suggestions`: synchronous and network-free. Undefined means the field is
   * the field's. While it answers it wins over `chips` and `suggestions` too, which draw nothing
   * worth editing beside a value nobody can edit.
   */
  supplied?: (ctx: InferContext) => { value: string; why: string } | undefined
  /**
   * The value is a comma-separated list, drawn as removable chips with a field to add one.
   *
   * **Storage stays a string**, which is the point of this rather than a `columns` or `multiEnum`
   * param. The string is what saved graphs already hold, what the cache key hashes, and what the
   * node and its emitters split. An array would need a load-time migration for every stored graph
   * to say the same thing.
   *
   * `suggestions` supplies the options, and the adder stays free text for `suggestions`' reasons.
   * Not with `multiline`, which `registerNode` refuses: a textarea draws no chips.
   * A chip whose name the list lacks is marked missing only once the list is non-empty, since an
   * empty list is one that has not landed.
   */
  chips?: boolean
}

/**
 * A `StringParam.suggestions` entry that says more than its name.
 *
 * `mark` is a one- or two-character kind drawn muted *before* the label, so a list mixing two
 * kinds of thing reads as a column down the left edge rather than a word at the ragged end of each
 * row. `kind` is the word it abbreviates: the row's tooltip, and what a screen reader hears in
 * place of the glyph. Drawn by the combo list only; a chip list draws the inherited `note`
 * instead, and ignores `mark`.
 */
export interface SuggestionOption extends EnumOption {
  mark?: { text: string; kind: string }
}

/**
 * One `StringParam.suggestions` entry: a bare name, or an option when it needs a mark or a note.
 * **Both are drawing only** — a pick writes `value` and the filter matches `value` alone.
 */
export type Suggestion = string | SuggestionOption

/** A `Suggestion` as the option it stands for; a bare name is its own label. */
export function suggestionOption(entry: Suggestion): SuggestionOption {
  return typeof entry === 'string' ? { value: entry, label: entry } : entry
}

/**
 * A `StringParam.chips` value as its entries: comma-separated, trimmed, blanks dropped.
 *
 * The one reader of that grammar, so the chips a card draws and the list a node reads cannot
 * split one string two ways. `namedColumns` builds on it.
 */
export function listEntries(text: string): string[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
}

export interface BooleanParam extends ParamBase {
  kind: 'boolean'
  default: boolean
}

export interface EnumParam extends ParamBase {
  kind: 'enum'
  default: string
  /** Static list, or derived from resolved input types (e.g. aggregations per dtype). */
  options: EnumOption[] | ((ctx: InferContext) => EnumOption[])
  /**
   * What the control says when `options` comes back **empty**, where it renders disabled.
   *
   * An empty list is already how a column picker draws a port with nothing on it, and the widget
   * already renders that as a genuinely `disabled` select — this only gives an enum the sentence
   * to put in it. A dead control that reads as live is the failure it exists for: the Meshes
   * node's `Detail` is a triangle budget, and on a source publishing one level there is nothing
   * to spend it on, so the honest drawing is greyed out and saying why rather than three choices
   * that all do the same nothing.
   *
   * The stored value is untouched while it is empty. That is the half a `visibleIf` could not
   * give — a hidden param is dropped from the provenance key and its value is nobody's — where a
   * dataset swapped back to one with levels has to find the budget exactly as it was left.
   */
  empty?: string
  /**
   * True when resolving `options` reaches no peek — no fetch is started by asking.
   *
   * **Named for the negative on purpose.** Almost every dynamic options function is "derived
   * from the input" in an ordinary reading, `dataset.*.version` included, so a name saying that
   * would be set correctly by its own wording and wrongly by its contract. What this asserts is
   * the *absence*: calling `options` must not reach `peekDatasets`, `peekMaterializations`,
   * `skeletonSourcesFor` or anything else that starts a request it cannot await.
   *
   * **An opt-in, and the default is the safe direction.** The assistant lists a param's live
   * options in its graph listing (`catalogue.ts`'s `optionLines`), because the catalogue itself
   * can only say `(options depend on the input)` — and a model that cannot see the options
   * guesses. Measured: asked to filter a table, both a local and a cloud model wrote `is`, which
   * is the *label* of `core.filterTable`'s `eq`, and the plan applied with a warning nothing
   * downstream refuses.
   *
   * What it cannot do is resolve every such param. `dataset.*.version` reads `versionsFor`,
   * which calls `peekDatasets` — one of the two peeks that **start the fetch they cannot
   * answer** — so a listing that resolved it would fire a dataset listing per dataset node, at
   * two CATMAID servers and CAVE, because somebody typed a question. That is the failure the
   * demo links already had to be redesigned around.
   *
   * So the flag asserts *this options function reaches no source listing*. Reading a cached
   * `peekDataset` is fine — it is a map lookup — and `peekDatasets`, `listDatasets` and
   * `schemasFor` are not. `assistant.test.ts` pins it against a source that counts.
   */
  optionsWithoutPeek?: true
}

/**
 * Where a column picker's options come from, when the input port's own type does not carry
 * them.
 *
 * Almost every column param reads `attributeSchema` off the type at `from`, which is why this
 * is optional. Two kinds of node cannot: a *dataset* socket carries a source id and a dataset
 * id, and turning those into a schema needs the data-source registry, which `src/core` must not
 * import; and an *upload* holds its table outside the graph entirely, so the schema is found
 * from the node's own params rather than from any port. Hence both arguments — the second is
 * what lets a node with no inputs at all have a working column picker.
 *
 * Must stay synchronous and network-free for the same reason `inferOutputs` must: this runs on
 * every graph mutation. Returning a schema rather than a list of names is deliberate — the
 * `dtypes` filter, the validation and the picker all keep working unchanged.
 */
export type ColumnSchemaSource = (
  inputs: Readonly<Record<string, CodaType | undefined>>,
  params: ParamValues,
) => TableSchema | undefined

/** Single column reference, populated from the schema arriving at input `from`. */
export interface ColumnParam extends ParamBase {
  kind: 'column'
  /** Input port whose schema supplies the options. */
  from: string
  /** Which attribute table to read when the input carries more than one (Network). */
  part?: AttributePart
  /**
   * Restrict to these dtypes. Undefined = any dtype.
   *
   * A function where the restriction depends on the node's other params — Group By's value
   * picker is numeric for every aggregation except `join`, which takes text. `schemaFrom` is
   * already function-valued for the same reason; before this was, the only way to express it
   * was two stored params made exclusive by `visibleIf`, which is a second param in the saved
   * document and a branch at every reader.
   */
  dtypes?: DType[] | ((params: ParamValues) => DType[] | undefined)
  /**
   * Drop the neuron id column from the options. For a picker that wants a *label*.
   *
   * It exists because the filter used to arrive by accident. `neuron.idsFromLabel`'s `Field`
   * is `dtypes: ['str']`, on the reasoning that a label is text — and while a source published
   * `neuronId` as `i64`, that one restriction also excluded the id. Every source publishes the
   * id as text now (invariant 8), so `neuronId` became the *first* `str` column on a neuron
   * schema and rule 3 below handed it to a picker still on its declared default: the node then
   * looked labels up in the id column and matched nothing, with a card reading `0 neurons,
   * 0/2 labels` and no error anywhere.
   *
   * Declared rather than inferred from the dtype restriction, and rather than a rule inside
   * `resolveColumn`, because it is a statement about what *this picker means* — an unrestricted
   * picker on a neuron table has always resolved to `neuronId` and several nodes want exactly
   * that. It also has to reach the dropdown, not just the resolution: offering "look these
   * labels up in `neuronId`" is a choice nobody can use.
   */
  excludeIds?: true
  /** Overrides how the schema is found; `from` still says which port must be connected. */
  schemaFrom?: ColumnSchemaSource
  /** Empty string means "first compatible column", resolved consistently at both stages. */
  default: string
  /** Allow an explicit "none" choice — used by optional encodings. */
  optional?: boolean
}

/**
 * Several values chosen from a list the node supplies — the multi-valued `enum`.
 *
 * `enum` : `multiEnum` :: `column` : `columns`, and the parallel is worth taking literally:
 * the options come from the same place, the widget is the same chips-plus-add control the
 * `columns` picker uses, and empty means whatever the node says it means rather than "invalid".
 *
 * It exists because the alternatives for "pick some regions" were all worse. A single `enum`
 * cannot say two of them. An `ids` param is read-only in the inspector by design — its whole
 * premise is that no generic widget could edit it, which is false here, since the source
 * publishes the list. And a free-text `string` would have somebody typing `ME(R), LO(R)` by
 * hand, exactly, parentheses included, with a silent empty result for a typo.
 */
export interface MultiEnumParam extends ParamBase {
  kind: 'multiEnum'
  default: string[]
  /** Static, or derived from the resolved input types the way `enum`'s is. */
  options: EnumOption[] | ((ctx: InferContext) => EnumOption[])
  /** Same assertion as `EnumParam.optionsWithoutPeek`, for the same reason. */
  optionsWithoutPeek?: true
  /**
   * What an empty selection means, in words, shown where the chips would be.
   *
   * Required in spirit: on a picker whose options are supplied rather than typed, empty is a
   * *decision the node interprets* — "every region", "the primary set" — and a control that
   * shows nothing for it is a control whose most common state says nothing.
   */
  emptyLabel?: string
  /** Word for one entry, for the add control's labels. Defaults to "option". */
  noun?: string
  /**
   * Where the input says its entries **cannot be listed**, the placeholder for a free-text adder
   * beside the chips, taking entries typed or pasted (comma-separated) rather than picked.
   * Undefined means the ordinary `+` dropdown.
   *
   * For ROI Meshes on a neuroglancer source with meshes and no names: the shells exist, nothing
   * lists them, and each is asked for by segment id. A `visibleIf` pair of params cannot say
   * this — it sees params, never the input — and a second param shown always is a control that
   * does nothing on every source but one. The adder is `StringParam.chips`' own.
   *
   * **Storage is unchanged**, the same `string[]`, and so is the drawing — chips either way, so a
   * source swapped for one that names its entries keeps them where they were. Same contract as
   * `options`: synchronous and network-free, and **decided by a stated fact rather than by an
   * empty list**, which is also what a list that has not landed looks like.
   */
  freeEntry?: (ctx: InferContext) => string | undefined
}

/** Ordered multi-column reference (group-by keys, selected columns). */
export interface ColumnsParam extends ParamBase {
  kind: 'columns'
  from: string
  part?: AttributePart
  /** As `ColumnParam.dtypes`. */
  dtypes?: DType[] | ((params: ParamValues) => DType[] | undefined)
  schemaFrom?: ColumnSchemaSource
  /**
   * As `ColumnParam.excludeIds`.
   *
   * Declared by `carryParam`, whose list is joined *on* the id column — so offering it is
   * offering a no-op, which is the case that rule exists for. It was a post-resolution filter
   * first, and that version left `neuronId` in the dropdown, let somebody pick it and dropped it
   * in silence; reaching the options is the whole point.
   */
  excludeIds?: boolean
  default: string[]
  /**
   * An empty selection is a legitimate state, so having nothing to offer is not an issue.
   *
   * Group-by keys need at least one column and say so; a decorative picker like Profile's
   * "Tags" does not — it means "decide for me" when empty, and a table whose schema is not
   * yet known (a raw Cypher result, say) would otherwise raise a warning about a control
   * nobody has touched.
   */
  optional?: boolean
  /**
   * What an empty selection means, in words, shown where the chips would be — `multiEnum`'s
   * field, for a picker whose empty is a decision the node interprets ("every numeric column").
   */
  emptyLabel?: string
}

/**
 * An opaque `string[]` that a bespoke surface owns, rather than a value a generic widget edits.
 *
 * Two shapes use it, and the second is why this says "opaque" rather than "ids": a **viewer's
 * selection** (`out.scatter`, `out.network`, Explore), and a **list somebody grows** whose
 * length is not known when the definition is written — `out.table`'s per-column filter clauses
 * and `core.rename`'s remappings, both `[a, b]` entries encoded by `paramPairs.ts`. What makes
 * something eligible is that no generic widget could meaningfully edit it, so the node brings
 * its own card or viewer; `IdsField` is the read-and-clear fallback the inspector shows.
 *
 * Neither of those two shapes is ever presentational: what a viewer selected and what a card
 * configured both feed a downstream output, so they belong in the provenance key and in the
 * saved file. There is now a **third** shape that is — the 3D viewer's per-channel list of
 * hidden legend keys — and it is worth saying why it does not break the rule rather than
 * leaving the exception to look like a mistake. That list is read by the *drawing* and by
 * nothing else; `evaluate` never sees it, so no downstream result can go stale behind it. The
 * test is what reads the param, not what kind it is.
 */
export interface IdsParam extends ParamBase {
  kind: 'ids'
  default: string[]
  /** Noun for the summary widget, e.g. "neurons". */
  noun?: string
}

export type ParamDef =
  | NumberParam
  | StringParam
  | BooleanParam
  | EnumParam
  | MultiEnumParam
  | ColumnParam
  | ColumnsParam
  | IdsParam

/**
 * The `refresh` nonce a node carries when its data can change under fixed params.
 *
 * Cache keys are provenance, so nothing downstream can see that a server's rows changed. This is
 * the sanctioned escape hatch, and it is `internal` because bumping it by hand is not the point —
 * `hiddenParams.test.tsx` asserts every `refresh` in the registry carries that flag, so a copy
 * that dropped it fails in a file about something else.
 *
 * `help` differs per node because what "changed" means differs — a dataset listing against an
 * annotation base edited daily — so it is an argument rather than a fixed string.
 */
export function refreshParam(help: string) {
  return {
    id: 'refresh',
    kind: 'int',
    label: 'Refresh',
    help,
    default: 0,
    min: 0,
    advanced: true,
    internal: true,
  } as const
}

export type ParamValue = number | string | boolean | string[]
export type ParamValues = Record<string, ParamValue>

// ---------------------------------------------------------------------------
// Contexts
// ---------------------------------------------------------------------------

/**
 * A remedy an issue offers as a button, drawn directly under its sentence on the card and in the
 * inspector — and, for a run's first failure, in the notice (`failureNotice`), which is the only
 * place a dashboard shows it.
 *
 * **Data a store action reads, never a callback**, for two reasons. A node definition is headless
 * and frozen, so it cannot hold a closure over the store. And a fix is an edit, and every edit is
 * a store action that `lock.test.ts` has put on one side of the lock: every button goes through
 * the one, `applyFix(nodeId, fix)`, which dispatches on `action`, so the list of things a button
 * can do is closed. Whether the button shows under the lock is `fixLiveUnderLock`.
 *
 * - `attachAnnotationChain` adds nodes, so it is refused under the lock and its button hidden.
 * - `tickAndRun` sets a boolean param and runs the node: `setParam`'s kind of edit, live under the
 *   lock, so a reader of a locked dashboard can still say yes. It comes from `evaluate` throwing a
 *   `FixableError` — a consent the run found it needed, like a model download.
 */
export type IssueFix = {
  /** What the button says. */
  label: string
  /** Its tooltip: what pressing it will do. */
  title?: string
} & (
  | { action: 'attachAnnotationChain' }
  | {
      action: 'tickAndRun'
      /** A boolean param of the node. */
      param: string
    }
)

/** Whether a fix's button stays under the lock: only where its action is live there too. */
export function fixLiveUnderLock(fix: IssueFix): boolean {
  return fix.action === 'tickAndRun'
}

/** One line of `validate` carrying its fix. A bare string is the same line with none. */
export interface ValidationLine {
  message: string
  fix?: IssueFix
}

/** A `validate` line's sentence, whichever shape it came in. */
export function validationMessage(line: string | ValidationLine): string {
  return typeof line === 'string' ? line : line.message
}

/** Edit-time context: types only, never values. */
export interface InferContext<P extends ParamValues = ParamValues> {
  params: P
  /** Resolved type on each input port; undefined when unconnected. */
  inputs: Readonly<Record<string, CodaType | undefined>>
  /** Shorthand for the table schema on an input port. */
  schema(portId: string): TableSchema | undefined
  /** Attribute schema for any type that carries one (Network, Skeletons, Points…). */
  attributes(portId: string, part?: AttributePart): TableSchema | undefined
  /** Resolve a `column`/`columns` param against the live schema. See `resolveColumn`. */
  column(paramId: string): string | undefined
  columns(paramId: string): string[]
  /**
   * The table schema this node's last successful run actually produced.
   *
   * Only populated for nodes that set `observesOutputSchema`, and only after a run — it is
   * runtime state, not part of the saved graph. It exists for the one case inference cannot
   * otherwise reach: a node whose output shape is decided by the backend (Raw Cypher). Any
   * node whose shape is derivable from inputs and params must derive it instead, because
   * this is empty until you press Run and empty again after a reload.
   */
  observed?: TableSchema | undefined
  /**
   * This node's own ports, with any groups already expanded at these params.
   *
   * For a variadic node, whose `inferOutputs` has to return a type per repeated output and
   * whose `evaluate` has to return a value per repeated output. Without it every such node
   * rebuilds the ids by concatenating a template and an index — a second spelling of the rule
   * in `core/ports.ts`, once per node, each free to disagree about whether the index is
   * 0-based. `ResolvedPort.group` says which repeat a port is, so the body indexes its own
   * per-repeat params off the port rather than the other way round.
   */
  inputPorts(): readonly ResolvedPort[]
  outputPorts(): readonly ResolvedPort[]
}

/**
 * The node `EvalContext.rerunInput` puts in place of whatever fed the neuron wire.
 *
 * **It has no wires of its own, and that is meant.** The source it replaces may have been wired
 * from a dataset — `Input IDs` reads full rows through one and drops ids the dataset does not
 * hold. The neuron asked about here is usually a piece of segmentation no neuron table lists, so
 * inheriting that wire would drop the very id being asked for. What the chain gets is the id and
 * nothing else; a node below that reads the neuron table's other columns finds none for it.
 */
export interface NeuronSwap {
  /** A registered node type that needs no input to produce neurons — `neuron.inputIds`. */
  type: string
  params: ParamValues
  /** Which of its outputs carries the neurons. */
  output: string
}

/**
 * Params laid over every node of a type in a re-run's copy of the chain, by node type — what the
 * caller knows of the neuron that the chain was not built for. Only the copy is changed, and a
 * param the type does not declare is refused (`variantGraph`), so a renamed one cannot quietly
 * stop applying.
 */
export type RerunSettings = Readonly<Record<string, ParamValues>>

/** What a re-run chain delivered on the port, and what its nodes warned about on the way. */
export interface RerunResult {
  value: Value | undefined
  /** Each inner node's `ctx.warn`, led by that node's label. The caller decides what to pass on. */
  warnings: string[]
}

export interface EvalContext<P extends ParamValues = ParamValues> {
  params: P
  /**
   * Run everything above one input again with a different neuron on the wire, and hand back the
   * value that then arrives on the port. Present only on a node declaring `rerunsInputs`.
   *
   * The chain above an input is, read this way, a function of one neuron: Meshes, a clean-up, a
   * model, a Sort, whatever the reader built. This calls it. It runs on a `Scheduler` of its own
   * over a copy of the graph (`core/variantRun.ts`), so the cards on the canvas keep their
   * results and their one cache entry each, and whatever is in the chain costs only the neuron
   * asked about.
   *
   * It carries this evaluation's signal, so Cancel stops it. `report` is told which inner node is
   * running and what it says, each time one reports progress — for the caller's own note.
   * `settings` lays params over the copy's nodes (`RerunSettings`). It throws, in a sentence, where the chain cannot be re-run —
   * no neuron wire above the port, two from different sources, a loop — and where an inner node
   * fails.
   *
   * **What comes back is not in this node's key**, and does not need to be: the chain's own params
   * are, through the port's upstream key, and the neuron asked for must come from something that
   * is too — a param, or a reference. So are `settings`, which must be the caller's constant.
   */
  rerunInput?(
    portId: string,
    neurons: NeuronSwap,
    options?: { report?: (note: string) => void; settings?: RerunSettings },
  ): Promise<RerunResult>
  /** Realised value on an input port, or undefined when unconnected. */
  input(portId: string): Value | undefined
  /**
   * The provenance key of what arrived on a port — undefined when nothing is wired.
   *
   * For a node that has to publish an *identity* for a value it passes on, so something further
   * down can key a cache by it. The chain of annotation sources is the case: what identifies an
   * annotation table is no longer the refs that fetched it, because a Filter may sit in between,
   * and the honest answer is the same one the scheduler already computed to decide this node
   * should run at all — `hash(type, params, upstream)`, which is provenance rather than content
   * (invariant 4) and changes exactly when the table would.
   *
   * Not the node's *own* key, which would fold in params of this node that have nothing to do
   * with the value on that port.
   */
  inputKey(portId: string): string | undefined
  /**
   * This node's own ports, with any groups already expanded at these params.
   *
   * For a variadic node, whose `inferOutputs` has to return a type per repeated output and
   * whose `evaluate` has to return a value per repeated output. Without it every such node
   * rebuilds the ids by concatenating a template and an index — a second spelling of the rule
   * in `core/ports.ts`, once per node, each free to disagree about whether the index is
   * 0-based. `ResolvedPort.group` says which repeat a port is, so the body indexes its own
   * per-repeat params off the port rather than the other way round.
   */
  inputPorts(): readonly ResolvedPort[]
  outputPorts(): readonly ResolvedPort[]
  /** Same resolution as `InferContext.column`, so infer and eval never disagree. */
  column(paramId: string): string | undefined
  columns(paramId: string): string[]
  /** Look up a registered data source by id (from a DatasetValue). */
  resolveSource(sourceId: string): DataSource
  /**
   * This run was asked to ignore any persistent data cache for this node.
   *
   * Set by **Clear Cache** on the node, and read by whatever `evaluate` does its fetching
   * through — `loadCachedTable`'s `refresh`, in practice. It is a fact about *this run* rather
   * than about the document, which is the whole difference from the `refresh` nonce it replaced:
   * a nonce had to live in the saved graph and take part in the provenance key, so re-fetching
   * was an edit, it travelled to whoever you sent the file to, and every node wanting the
   * ability grew its own param.
   *
   * Only nodes declaring `dataCache` read it, and the flag is what makes the button appear —
   * one statement, so a node cannot offer Clear Cache and quietly ignore it.
   */
  refresh: boolean
  /**
   * The longest this node's data may be held, in ms — present only where somebody chose a
   * lifetime on the card (`GraphNode.cache`, `core/cachePolicy.ts`).
   *
   * For a node with a cache of its own to read, so it can leave out what is too old **the first
   * time**. Without it the lifetime is still kept, by the scheduler's backstop: a node that
   * reports data that was older than this when it started is evaluated again with `refresh` —
   * the whole of it, including whatever the first pass had just fetched. A node that reads through `loadCachedTable` loses
   * a table read to that; one whose work is minutes long loses the run. "Don't cache" is not
   * here: it is `refresh` on every execution.
   */
  maxAgeMs?: number
  /** Aborted when the run is superseded or cancelled. Long loops should check it. */
  signal: AbortSignal
  /** Report 0..1 progress for the node's status bar. */
  progress(fraction: number, note?: string): void
  /**
   * Say that this result cost something the user should know about, without refusing to
   * produce it.
   *
   * The channel every guard rail speaks through. A guard rail used to be a `throw`: a set past
   * the ceiling produced no result at all, which is the right answer only when there is no
   * useful answer to give — and for a count, a pair total or a request budget there almost
   * always is. What was actually wanted is "this will take four minutes", said *before* it
   * does, with the work going ahead.
   *
   * So call it at the **top** of `evaluate`, before the expensive part. The warning lands on
   * the card the moment it is raised, next to the running badge, which is what makes Cancel a
   * real option; raising it afterwards tells somebody about a wait they have already had.
   *
   * Kept in the scheduler's **cache entry**, like `reportFetched` and for the same reason: a
   * result restored from cache never runs `evaluate` again, and a warning that vanished on the
   * next unrelated run would be a caveat that expires while the caveated result stays on screen.
   *
   * Repeats of the same message collapse, so a warning raised inside a per-item loop says its
   * piece once.
   *
   * What it is *not* is an error channel. A node that cannot answer still throws — and a
   * refusal that remains is one where proceeding would take the tab down with it, which is a
   * different statement and reads as one (see `CRASH_FLOOR_BYTES`).
   */
  warn(message: string): void
  /**
   * Show a partial result while this node is still running.
   *
   * The 3D viewer draws from its *inputs* rather than from its own output — `ValuePreview`'s
   * `out.viewer3d` branch reads `inputValues` — so a fetch node that publishes as bodies land
   * paints them into the scene with nothing downstream having to re-run. That is the whole
   * mechanism: no second evaluation, no re-entrant pass, just the value on the wire growing.
   *
   * **What is published never enters the provenance cache.** A half-finished result stored
   * under the node's key would claim to be the whole answer (invariant 4), so a superseded run
   * could leave 40 of 300 meshes on screen looking complete and never fetch the rest. It lives
   * in run state instead and is dropped the moment the node settles, either onto the real
   * result or onto nothing.
   *
   * Two rules for the caller, both about what the renderer does with what arrives:
   *
   * - **Publish in the same order the final result will use**, so an item keeps its React key
   *   and its built `BufferGeometry` across publishes instead of being torn down and rebuilt.
   * - **Throttle.** Every call repaints every card in the graph, and a skeleton channel rebuilds
   *   one merged vertex buffer per publish. `PUBLISH_INTERVAL_MS` in `geometryCache.ts` is the
   *   one place that decides how often.
   *
   * Ignored after the run is superseded or aborted, so a node need not check `signal` first.
   */
  publish(outputs: Record<string, Value>): void
  /**
   * Say when the data behind this result was actually read from a server.
   *
   * For a node declaring `dataCache`: a run that answers from `loadCachedTable` is
   * indistinguishable from one that reached the network, so the card cannot say "this is a
   * month-old copy of a base somebody edits daily" unless it is told.
   *
   * Reported rather than inferred, and kept in the scheduler's **cache entry** rather than in
   * `NodeRunInfo`, which is what makes it survive a result being restored instead of recomputed —
   * the distinction `unmatchedLabels` and `PathsBody` both work around by deriving from the
   * result. There is nothing to derive here: an age is not in the rows.
   *
   * The **oldest** report of a run wins, so a node making several fetches says how old the
   * stalest thing behind its answer is. Ignore it and the card simply says nothing, which is the
   * honest state for a node that did not fetch.
   */
  reportFetched(at: number): void
  /**
   * Write a `runRecord` param's new value into the document — what this run decided and the
   * next must read back (`ParamBase.runRecord`). The whole value, not a change to it.
   *
   * Throws for a param not declared `runRecord`, so nothing else can be written this way. Does
   * nothing for a run that has been cancelled, and nothing where the scheduler has no host to
   * write it (the MCP server, `rerunInput`'s private scheduler). Optional, as `rerunInput` is,
   * only so a context built by hand in a test need not carry it: the scheduler always does.
   */
  record?(paramId: string, value: ParamValue): void
  /**
   * Which pass of a `For Each` this is, when the node sits inside a loop's region.
   *
   * Absent everywhere else, and that absence is the common case — a graph with no loop in it
   * never builds one of these. Present, it is the same object for every node of one pass, so a
   * node can name the element it is working on without re-deriving it from a wire.
   *
   * The loop node itself reads `index` to decide *which* element to emit, which is the whole
   * mechanism: the index is session state the scheduler folds into the provenance key, so
   * advancing it re-keys every node downstream and invariant 4 re-runs the region for free.
   * It is deliberately not a param — four hundred iterations would otherwise be four hundred
   * undo steps, four hundred autosaves, and an `index: 399` in whatever file you shared.
   */
  iteration?: LoopIteration
  /**
   * What a `loop: 'end'` node returned on the previous pass, absent on the first.
   *
   * This is what makes a Collect a **fold** — `(accumulated, input) => accumulated'` — rather
   * than a node the scheduler has to special-case. The stacking itself stays in `src/nodes`,
   * where `stackTables` and `stackGeometry` already live; `src/core` importing those would
   * invert the layering for the sake of one call.
   *
   * Only ever set on a node whose definition says `loop: 'end'`, and only while a loop is
   * running it. Outside a loop such a node is an ordinary pass-through of one value.
   *
   * `Readonly` end to end — the scheduler's accumulator map carries the same annotation — because
   * what is handed over is the *same object* that went into the previous pass's cache entry. A
   * fold that wrote through would be editing a stored result in place.
   */
  accumulated?: Readonly<Record<string, Value>>
}

/**
 * One pass of a loop, as every node in the region sees it.
 *
 * `label` is the element's own name rather than its number — `720575940624...` or `LC4` — because
 * the two places it is read are a progress line somebody is watching and a filename somebody has
 * to find afterwards, and neither is served by "item 273". Empty when the collection has nothing
 * to name an element by, which the callers handle by falling back to the index.
 */
export interface LoopIteration {
  /** 0-based. */
  index: number
  /** Total passes this loop will make. */
  count: number
  /** Short human name for this element. May be empty. */
  label: string
  /**
   * How many elements this pass carries — 1 unless the loop is batched or grouped.
   *
   * Read by the two places that have to treat a batch differently from an element: the progress
   * line, which says `+19` rather than pretending the pass is one neuron, and the filename stem,
   * which drops the pass's own label because the exporter already names each file by its item.
   * Without it a batch of twenty SWCs came out as twenty files all prefixed with the *first*
   * neuron's id.
   */
  size: number
}

/** What a `loop: 'begin'` node's input amounts to: how many passes, and what to call each one. */
export interface LoopPlan {
  count: number
  label(index: number): string
  /** How many elements pass `index` carries. See `LoopIteration.size`. */
  size(index: number): number
}

export interface NodeDefinition<P extends ParamValues = ParamValues> {
  /**
   * Stable id, persisted in files: "core.filterTable", "neuron.findNeurons", and for a pack's
   * node "pack:name". `registerNode` refuses anything outside that grammar — see
   * `core/nodeType.ts`.
   */
  type: string
  label: string
  category: NodeCategory
  /** One line, sized for a palette row and the node browser. Kept terse on purpose. */
  description?: string
  /**
   * A fact about this node *type* that the catalogue cannot derive, for the assistant.
   *
   * `ParamBase.catalogueNote`'s sibling, and it was missing for the same reason that one exists:
   * everything the catalogue prints is generated from the registry, so a fact with nowhere to be
   * declared is a fact the model never learns. The param-level one carries closed vocabularies
   * (`operatorVocabulary()`, `filtersNote()`); this one carries what a node *needs around it*.
   *
   * **Generated, never transcribed.** The one use today is `datasetChainNote`, which renders
   * `DatasetFamily.annotationChain` — the same declaration the starter graph and the Workflow
   * Wizard build — so a chain that changes cannot leave a catalogue line describing the old one.
   * A hand-written sentence here is a second list of what the nodes are, which this file's
   * catalogue header forbids.
   *
   * Rendered at `lean` as well as `full`: it is a fact a plan can be wrong about, not what a
   * setting means.
   */
  catalogueNote?: string

  /**
   * Two or three sentences for the node guide (`nodes.html`) — what the node is for, what it
   * hands on, and the one thing that surprises people about it.
   *
   * Separate from `description` rather than a longer version of it, because the two are read
   * in different places at different moments: a palette row has one line of space and somebody
   * scanning it already knows roughly what they want, where a guide page is read by somebody
   * deciding whether this is the node at all. Collapsing them would make one of the two wrong —
   * a palette row wrapping to four lines, or a guide entry that says nothing.
   *
   * Prose, not markdown: the guide renders it as a paragraph, and a subset parser there would
   * be a second copy of `core/markdown.ts` on a page that deliberately imports nothing.
   */
  guide?: string
  cost: NodeCost
  /**
   * `evaluate` reads through a persistent data cache, so a run may answer from storage rather
   * than from the server.
   *
   * Two things at once, deliberately paired. It puts **Clear Cache** on the node's menu and in
   * the inspector, and it declares that `evaluate` honours `ctx.refresh` — a node offering the
   * button and ignoring the flag is a control that does nothing, which is exactly what the
   * `refresh` nonce's absence used to look like from the outside ("Invalidate" cleared the
   * result and the re-run came back instantly from IndexedDB).
   *
   * Not the scheduler's own result cache, which every node has and `Invalidate Results` covers.
   * This is the second layer: `loadCachedTable`'s IndexedDB store, kept for a month and keyed by
   * what was fetched rather than by the graph.
   */
  dataCache?: boolean

  /**
   * This node's own surface draws its presentational controls, so the generic ones must not.
   *
   * `ViewerSurface` — the frame around an expanded node, a pinned dock and a dashboard cell —
   * builds a rail from every `presentational` param, which is right for the viewers it was
   * written for: a bar chart's card is a picture and the rail is the only place its category and
   * value pickers exist. It is wrong for a card that is already a control surface. Neuron
   * Topology draws a pager, a layer toolbar, a colour select and three tabs of sliders; expanded,
   * every one of its seventeen presentational params appeared **twice**, a few pixels apart,
   * with the reader's eye landing on whichever was nearer.
   *
   * A property of the *node*, not of the frame: `ViewerSurface.controls` deliberately names what
   * a frame has room for rather than which caller is asking, and "my body already drew this" is
   * not something a frame can know. So it is declared here and honoured by all three surfaces,
   * which is also the honest answer — the duplication is identical in each.
   *
   * The cost, stated: a presentational param added later that the body does *not* draw has no
   * control outside the inspector, and nothing will say so. That is the trade against seventeen
   * per-param flags which could each go stale on their own. `paramFold.test.tsx` holds the
   * matching rule for the card.
   */
  ownControls?: boolean
  /**
   * Tabs for a grouped styling panel, in display order; a param's `group` names one.
   *
   * Declared rather than inferred from the params, so the order is deliberate and a tab can
   * exist while everything currently in it is hidden by `visibleIf`.
   */
  paramGroups?: ParamGroup[]
  /**
   * Card size a fresh node opens at, when the default is too small to be useful — an
   * embedded viewer, mainly. Only a starting point: `GraphNode.size` overrides it the moment
   * anyone drags a corner, and reading it as a fallback rather than stamping it at creation
   * means every path that makes a node (palette, browser, examples, starters, a loaded file)
   * gets it without knowing about it.
   */
  defaultSize?: { width: number; height: number }
  /**
   * How wide this card draws, in px, where that is wider than the 232 every card is by default.
   *
   * **Not `defaultSize`, and the difference is the whole reason this exists.** That one sizes
   * React Flow's *wrapper*, and only a viewer's card or a resizable body (`NodeBodyEntry.resizable`)
   * fills its wrapper — declared on any other node it leaves the state bar hanging below the card
   * (`nodeResize.test.tsx`). A body that
   * holds a list of neurons, a row of three filter controls or a paste target only wants to be
   * wider, which `CodaNodeView` does through `--node-width` from this field.
   *
   * On the definition rather than beside the body component in `ui/nodes/nodeBodies.ts`, because
   * the layers that *place* cards are headless and may not import `src/ui`. See `cardWidth` in
   * `layout/elkGraph.ts` for the widest a card of a type can draw, which is what placement asks.
   */
  cardWidth?: number
  /**
   * How tall this card draws before the canvas has measured it — a placeholder, in px, for
   * whoever has to put something *under* it without a measurement to hand.
   *
   * A card's height is its content, which is why no other node declares one and why every placer
   * with a canvas reads the measurement instead. What forces a declaration is the companion:
   * `addNodeWithCompanion` places the Description card below its dataset at the moment the
   * dataset is added, when nothing has drawn it yet. So a node declaring a `companion` must
   * declare this (or a `defaultSize`) — `registerNode` refuses one without — and `resolveSize`
   * reads it as the headless height too (`declaredHeight`), so the layout and the insertion agree.
   *
   * It is also a **floor** under the measurement wherever something is snapped beneath the card
   * (`layout/companions.ts`), because a measurement taken at the moment an arrange runs can belong
   * to a card that is still growing (`docs/canvas-layout.md` has the numbers). So declare the tallest the
   * card was measured at. A chain caption's host may declare one for the same reason
   * (`annotation.caveTable` does).
   */
  cardHeight?: number
  /**
   * A second node created alongside this one, already wired to it.
   *
   * For a node that is incomplete on its own in a way a user cannot be expected to know about:
   * a dataset arrives with the credit and citation card its publisher asks for. Applied only
   * when someone *adds* the node, never when a saved graph loads, and the companion is an
   * ordinary deletable node afterwards. See `core/companion.ts`.
   */
  companion?: CompanionSpec
  /**
   * Input ports, in card order. An entry may be a `PortGroupDef`, which expands to a run of
   * ports sized by one of this node's params — see `PortGroupDef`. Read them through
   * `inputPorts(def, params)` in `core/ports.ts`, never by iterating this directly.
   */
  inputs?: readonly PortSlot[]
  /** Output ports. Groups expand exactly as on `inputs`; read through `outputPorts`. */
  outputs?: readonly PortSlot[]
  params?: readonly ParamDef[]
  /**
   * This node annotates the canvas rather than computing on it.
   *
   * An annotation carries no data: no ports, nothing upstream, nothing downstream, and
   * `evaluate` is never called. The scheduler skips it outright, which is the point — a text
   * note that reported "needs run", counted towards the stale badge and offered a Run button
   * would be claiming to take part in a pipeline it is not in.
   *
   * It is still an ordinary `GraphNode`, and deliberately so: position, selection, undo,
   * autosave, the saved file, duplication and the minimap all come for free, and every one of
   * them would otherwise have to be re-implemented against a second document array for a
   * feature whose entire content is a string. What makes it "not a node" is the absence of
   * dataflow and its own card on the canvas, not a separate storage model.
   */
  annotation?: boolean
  /**
   * This node begins or ends a loop over its input, rather than computing once.
   *
   * Declared here rather than matched on the node *type* for `annotation`'s reason: the
   * scheduler, the graph walk that derives a loop's region and the canvas frame that draws it
   * all have to agree on what a loop is, and three copies of `node.type === 'flow.forEach'` is
   * how they stop agreeing — and how a second loop node could never be added.
   *
   * `'begin'` also requires `loopPlan`. The pair is what the scheduler needs and neither half
   * is useful alone: a begin with no plan cannot say how many passes to make, and a plan on a
   * node that does not declare itself a loop is never asked for.
   *
   * `'end'` marks a loop's **exit**. The region a loop re-runs is everything reachable from the
   * begin node that is not *past* an exit — the exit itself is in, because it folds once per
   * pass; everything after it is out, because it reads the finished accumulation.
   */
  loop?: 'begin' | 'end'
  /**
   * What iterating this input means, asked once before the first pass. Must not throw.
   *
   * Here rather than in the scheduler because "how many elements has this got" is a question
   * about *values* — a table's rows, a collection's items, a column's distinct values — and
   * `src/core` has no vocabulary for any of them. The closure it returns holds the input, so
   * naming element 273 costs no second lookup.
   *
   * A count of 0 is legitimate and means the region does not run at all: an upstream filter
   * that matched nothing is a real answer, not an error.
   */
  loopPlan?(ctx: EvalContext<P>): LoopPlan
  /**
   * Keep the type working but out of the add-node surfaces.
   *
   * For a node that has been superseded: a saved graph must keep *working* — an unregistered type
   * loads as a placeholder that keeps its params but cannot run (`core/missing.ts`) — while nobody
   * should be offered it for something new. Registration is what makes a file run; listing is a
   * separate question.
   */
  hidden?: boolean
  /**
   * Ids this type was saved under before it was renamed — `zapbench.traces` for what is now
   * `zapbench:traces`, moved into a pack.
   *
   * The type-level twin of `PortGroupDef.formerIds` and `ParamBase.formerId`, and read the same
   * way: by the loader, **only after the live id has missed** (`currentType`), so a stored node is
   * renamed on load and saved under the new id from then on. `getNodeDef` answers for live ids
   * alone, and a renamed type is not a second registration; the few readers of an id somebody
   * *wrote* rather than loaded (a plan's `add`, the MCP lookups) go through `liveType` too.
   * `registerNode` refuses a former id that is live, or claimed by another type.
   *
   * **List every id the type has ever had**, not the last one: a second rename A → B → C leaves no
   * B registered to claim A, so a file saved under A opens only if C lists both.
   */
  formerTypes?: readonly string[]
  /**
   * Hints true of the **reader's browser** rather than of the workflow — Link Table's "this browser
   * cannot keep a local file across a reload". Drawn on the card beside the document's own hints
   * (`NodeHint`) with the same box and the same dismissal, and never written to the document: a
   * sentence saved when a Firefox user added the node would ride a share link to a Chrome user,
   * for whom it is false. See "Hints on a card" in `docs/canvas-editing.md`.
   *
   * **Return a module-level constant**, or an empty one: the card asks on every render to decide
   * whether to mount its hint stack at all.
   */
  readerHints?(params: P): readonly NodeHint[]
  /**
   * Output types given input types and params. Omit for nodes whose outputs are fully
   * described by their static `outputs[].type`. Must not throw — return the static type
   * when inputs are missing or inconsistent.
   */
  inferOutputs?(ctx: InferContext<P>): Record<string, CodaType>
  /**
   * The fetch `inferOutputs` is waiting on to **name what this node is** — a dataset node on
   * "Latest" reads its id off a listing a fresh session has not got — or undefined when there is
   * nothing to fetch. A run infers once, at its start, so a node read *by reference* with no
   * id refused its readers on the first Run and let the second through. A full run awaits this for
   * every node an in-scope reader references, then infers (`Scheduler.settle`).
   *
   * The run's, never inference's (invariant 2), and only for the node's identity: the schemas and
   * columns inference reads next are left to `reportSourceLearned`, measured not to move a first
   * run's keys. Asked only of a node inference found unnamed, so the hook is the fetch alone and
   * never re-derives whether it resolved; a warm session pays nothing. A failure is the node's own
   * to report, in `validate` or `evaluate`.
   */
  settle?(ctx: Pick<InferContext<P>, 'params'>): Promise<unknown> | undefined
  /**
   * What a `reference` port wired from this node is handed — **from this node's params alone.**
   *
   * A reference names a node without waiting for it, so the node may be *downstream* of its
   * reader and may never have run. What it can still say is whatever its params say, and this is
   * that: Proofread Merges' list of pieces to extend, read by the Find Merge Candidates above it
   * (`docs/seam-extend-plan.md`). The reader's provenance key takes the hash of the answer, so the
   * reader re-runs when the answer moves and at no other edit of this node — a click that changes
   * some other param re-keys nothing.
   *
   * Three rules, each the reason the mechanism is sound:
   *
   * - **Params only.** No input, no cache, no clock. An answer that read an input would be an
   *   answer the reader could get before the thing it depends on had run.
   * - **Must not throw.** It is asked where the keys are derived, and a throw is read as
   *   `undefined`.
   * - **Small.** The value is hashed whole to make the key. Asked once per params record, so an
   *   edit elsewhere in the graph costs nothing.
   *
   * `output` is the port the wire leaves from, so a node with several outputs answers for the one
   * that was wired and `undefined` for the rest — the type on the wire is that output's, and a
   * value that ignored which one it was could be handed over under another output's type.
   *
   * Not asked of a muted node, which says nothing, nor for an output that carries a dataset,
   * which is read as one.
   *
   * `undefined` is an answer — "nothing to say" — and the reader is handed it as it would be an
   * unwired port. Absent on every node but the ones meant to be read this way; a dataset node is
   * read through its *type* instead (`datasetIdentity`), which this does not replace.
   */
  asReference?(params: P, output: string): Value | undefined
  /**
   * This node may run the chain above one of its inputs again, for another neuron
   * (`EvalContext.rerunInput`). `expensive` nodes only — `registerNode` refuses the pair
   * otherwise, since a re-run is a whole chain of fetches and a `cheap` node runs per keystroke.
   *
   * Declared rather than offered to every node because the context then has to hold the run's
   * graph for as long as the node is evaluating, which the scheduler otherwise takes care not to
   * (`makeEvalContext`).
   */
  rerunsInputs?: boolean
  /**
   * Feed this node's last observed output schema back into `inferOutputs` via
   * `ctx.observed`. Set it only when the shape genuinely cannot be known before running —
   * it costs a re-inference each time the node's result changes shape.
   */
  observesOutputSchema?: boolean
  /**
   * Edit-time problems shown on the node (missing column, incompatible dtype, ...). A line is a
   * sentence, or a sentence with the button that fixes it (`ValidationLine`).
   */
  validate?(ctx: InferContext<P>): (string | ValidationLine)[]
  evaluate(ctx: EvalContext<P>): Promise<Record<string, Value>> | Record<string, Value>
}

/**
 * How tall a card of this type draws before the canvas has measured it, where the definition
 * says: a resizable viewer's `defaultSize`, else `cardHeight`. Undefined where it says nothing, so
 * each caller keeps its own fallback.
 */
export function declaredHeight(def: NodeDefinition | undefined): number | undefined {
  return def?.defaultSize?.height ?? def?.cardHeight
}

// ---------------------------------------------------------------------------
// Param helpers
// ---------------------------------------------------------------------------

export function defaultParams(def: NodeDefinition): ParamValues {
  const params: ParamValues = {}
  for (const p of def.params ?? []) {
    params[p.id] = Array.isArray(p.default) ? [...p.default] : p.default
  }
  return params
}

/**
 * What a column picker reads as when it is unset: its default if it is required, empty if it is
 * optional — where empty is a *choice*. The one statement of it, for `resolveColumn`, which also
 * counts a stored `''` on a required picker as unset, and for `withDefaults`, which fills a
 * missing key.
 */
function columnAbsence(p: ColumnParam): string {
  return p.optional ? '' : (p.default ?? '')
}

/**
 * What a declared param reads as when nothing is stored, or `undefined` for nothing to give.
 *
 * A column picker reads as `columnAbsence` and a multi-picker as `[]` — what `resolveColumn` and
 * `resolveColumns` already make of a missing key — so filling them changes no resolution and no
 * key, and an emitter reading the param directly gets the canvas's answer.
 */
function absentValue(p: ParamDef): ParamValue | undefined {
  if (p.kind === 'column') return columnAbsence(p)
  if (p.kind === 'columns') return []
  return p.default
}

/**
 * The one empty list an absent list param reads as — shared, and frozen so sharing is safe. A
 * fresh `[]` per fill hands a keyless node a new identity on every edit, and these reach viewer
 * dependency arrays: the ROI viewer's projection re-solves on each.
 */
const NO_VALUES = Object.freeze([]) as unknown as string[]

const FILLED = new WeakMap<ParamValues, ParamValues>()

/**
 * A node's params as its code reads them: a declared param with no stored value reads as its
 * declared default.
 *
 * The provenance key has always read absence that way (`normalizeParams`), and so has the widget
 * (`ParamField` falls back to `param.default`), but `validate`, `inferOutputs` and `evaluate`
 * were handed the stored object as it was — so every read spelled the default a second time,
 * and the copies drifted: `ctx.params.count ?? 0` beside a declared `100` answered an empty table
 * under a key that said a hundred rows. Applied where the contexts are built — `makeInferContext`,
 * the scheduler's eval context, `normalizeParams`, both exporters' walks through the first — and
 * wherever `visibleIf` is asked (`visibleParams`), so a node reads `ctx.params.x` and there is no
 * second copy to drift.
 *
 * At read time, not at load. A load-time backfill is what `storedParams` refuses, because it
 * reaches saved files and misses every fixture and hand-built node; this reaches all of them
 * alike. `absentMeans` is untouched by it and deliberately not consulted: it describes a *stored*
 * document, and the loader has written it in before anything reads — a node built in code is not
 * a document from an older build, and reads the default like one made by `addNode`. `null`
 * counts as absent, as the `??` it replaced did.
 *
 * Returns `params` itself when nothing is missing — the ordinary case, since `addNode` writes
 * every key — and one memoised copy per params object otherwise, so the many surfaces asking
 * about one keyless node share a single filled view.
 */
export function withDefaults<P extends ParamValues>(def: NodeDefinition, params: P): P {
  const memo = FILLED.get(params)
  if (memo) return memo as P
  let filled: ParamValues | undefined
  for (const p of def.params ?? []) {
    if (params[p.id] != null) continue
    const value = absentValue(p)
    if (value === undefined) continue
    filled ??= { ...params }
    filled[p.id] = Array.isArray(value) ? (value.length ? [...value] : NO_VALUES) : value
  }
  if (!filled) return params
  FILLED.set(params, filled)
  return filled as P
}

/**
 * The params switched on for these values: each `visibleIf` asked of what the node reads.
 *
 * Through `withDefaults`, filled once, so the inspector, a card and the cache key agree about a
 * node stored without the controlling key — asked of raw params, a param that counts towards the
 * key could vanish from the inspector on an older graph, or the reverse. The one door `visibleIf`
 * is asked through: `configurableParams`, `normalizeParams`, `validateColumnParams` and every
 * surface that lists params build on it.
 */
export function visibleParams(def: NodeDefinition, params: ParamValues): ParamDef[] {
  const filled = withDefaults(def, params)
  return (def.params ?? []).filter((p) => !p.visibleIf || p.visibleIf(filled))
}

export function findParam(def: NodeDefinition, paramId: string): ParamDef | undefined {
  return (def.params ?? []).find((p) => p.id === paramId)
}

/**
 * An enum param's value when the declaration offers it, else the declared default.
 *
 * A stored value is whatever text reached the file — a hand edit, an option since renamed — and a
 * viewer handed one it does not know has to decide what it means. The honest answer is the
 * definition's own default, so it is read here, off the declaration, rather than written out as a
 * fallback beside a copy of the option list: `ValuePreview` had nine such readers, each a second
 * list that a new option would silently fall through. Options computed from an input cannot be
 * checked here and pass through as they are.
 */
export function enumValue<T extends string>(
  def: NodeDefinition,
  params: ParamValues,
  id: string,
): T {
  const param = findParam(def, id)
  const value = withDefaults(def, params)[id]
  if (param?.kind !== 'enum' || typeof param.options === 'function') return String(value) as T
  // `validateParamValue` is the one statement of what an enum may hold.
  return (validateParamValue(param, value ?? '') === undefined ? value : param.default) as T
}

/**
 * Is this a value the param could hold? `undefined` when it is, otherwise the sentence saying
 * why not, naming the param.
 *
 * Here rather than in the caller that needed it first, for two reasons. It mirrors the
 * `ParamDef` union, and a mirror belongs beside the thing it reflects — the `default` arm
 * assigns to `never`, so adding an eighth param kind fails to compile here instead of falling
 * silently through a switch somewhere else. And it has more than one consumer waiting:
 * anything that accepts params it did not write — a plan from an assistant, a `.coda.json` from
 * another build, a future non-browser executor over the same graph JSON — needs exactly this
 * check and cannot reach into `src/ui` for it.
 *
 * It answers about the *value* alone. Whether the param applies at all is `configurableParams`,
 * because that depends on the node's other values and this cannot see them.
 */
export function validateParamValue(param: ParamDef, value: ParamValue): string | undefined {
  const got = Array.isArray(value) ? 'a list' : `a ${typeof value}`
  const wrongType = (want: string) => `"${param.id}" wants ${want}, got ${got}.`

  switch (param.kind) {
    case 'number':
    case 'int': {
      const whole = param.kind === 'int'
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return wrongType(whole ? 'a whole number' : 'a number')
      }
      if (whole && !Number.isInteger(value))
        return `"${param.id}" wants a whole number, got ${value}.`
      // The definition declares these and the number input honours them, so anything writing a
      // param without going through that input has to honour them too or it is the one route
      // that can store a value the UI would have refused.
      if (param.min !== undefined && value < param.min) {
        return `"${param.id}" must be at least ${param.min}, got ${value}.`
      }
      if (param.max !== undefined && value > param.max) {
        return `"${param.id}" must be at most ${param.max}, got ${value}.`
      }
      return undefined
    }
    case 'string':
      return typeof value === 'string' ? undefined : wrongType('a string')
    case 'boolean':
      return typeof value === 'boolean' ? undefined : wrongType('true or false')
    case 'enum': {
      if (typeof value !== 'string') return wrongType('one of its options')
      /*
       * Options can be a function of the resolved input types (aggregations per dtype, say).
       * Those cannot be listed without an inference context, and building one here would let
       * this disagree with the picker about what is on offer — so a dynamic enum takes any
       * string and the node's own `validate` has the last word.
       */
      if (typeof param.options === 'function') return undefined
      if (param.options.some((o) => o.value === value)) return undefined
      return `"${param.id}" has no option "${value}". Options: ${offeredOptions(param.options)
        .map((o) => o.value)
        .join(', ')}.`
    }
    case 'column':
      return typeof value === 'string' ? undefined : wrongType('a column name')
    case 'multiEnum': {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        return wrongType('a list of strings')
      }
      // Same rule as `enum`, for the same reason: options derived from the inputs cannot be
      // checked without them, and a plan that names a region this dataset does not publish is
      // the node's own `validate` to refuse, with a sentence about the dataset.
      if (typeof param.options === 'function') return undefined
      const allowed = new Set(param.options.map((o) => o.value))
      const stray = (value as string[]).find((v) => !allowed.has(v))
      return stray === undefined
        ? undefined
        : `"${param.id}" has no option "${stray}". Options: ${offeredOptions(param.options)
            .map((o) => o.value)
            .join(', ')}.`
    }
    case 'columns':
    case 'ids':
      return Array.isArray(value) && value.every((v) => typeof v === 'string')
        ? undefined
        : wrongType('a list of strings')
    default: {
      const unreachable: never = param
      return `"${(unreachable as ParamDef).id}" has a param kind nothing can validate.`
    }
  }
}

/**
 * The params that apply to these values and are somebody's to set.
 *
 * Two subtractions, and both are about not counting something as a decision. `visibleIf` first:
 * a param the current values have switched off is not a param this node has right now, and
 * counting it makes a number move as unrelated modes are chosen. Then `internal`: a nonce or a
 * pager is a value a widget writes, so counting it would have a dataset card advertise its
 * refresh nonce and a Profile report a change every time somebody turned a page.
 *
 * The denominator for "are the hidden ones all there is", and the set `hiddenParams` filters.
 */
export function configurableParams(def: NodeDefinition, values: ParamValues): ParamDef[] {
  return visibleParams(def, values).filter((p) => p.internal !== true)
}

/**
 * Params this node has that its card does not draw: the `advanced` ones, i.e. inspector-only.
 *
 * The card is the whole of what most people read, and a node's advanced params are invisible on
 * it — a Skeletons node has exactly one param and it is advanced, so the card shows an empty
 * body and no hint that there is anything to set. Taken from `configurableParams`, so neither a
 * param the current values have switched off nor a nonce some button writes is counted.
 *
 * Deliberately **not** the rows the card is merely not drawing at this moment. A folded band
 * already has the header's `☰` in its pressed state saying so, and a node with a body of its own
 * renders controls nothing here can enumerate — Explore's search box is on the card, whatever
 * this function can tell about it.
 */
export function hiddenParams(def: NodeDefinition, values: ParamValues): ParamDef[] {
  return configurableParams(def, values).filter((p) => p.advanced === true)
}

/** The input port a column picker reads its schema from, or undefined for any other param. */
function pickerPort(param: ParamDef | undefined): string | undefined {
  return param && 'from' in param && typeof param.from === 'string' ? param.from : undefined
}

/** The port a param's `whenWired` names — its own `from` for `true` — or undefined for none. */
export function whenWiredPort(param: ParamDef): string | undefined {
  return param.whenWired === true ? pickerPort(param) : param.whenWired
}

/**
 * Whether a param is drawn, given which input ports carry a wire and what its columns are —
 * `ParamBase.whenWired`'s and `whenColumns`' rules, once, for the card, its "… N more" count and
 * the inspector.
 */
export function paramShown(
  param: ParamDef,
  def: NodeDefinition,
  wired: ReadonlySet<string>,
  ctx: Pick<InferContext, 'column' | 'columns' | 'schema'> | undefined,
): boolean {
  const port = whenWiredPort(param)
  if (port !== undefined && !wired.has(port)) return false
  return columnsAdmit(param, def, ctx)
}

/**
 * `whenColumns`' half of `paramShown`, alone: whether the columns picked admit a param. Also asked
 * by a viewer's styling sidebar and rail, which do not read `whenWired` (a viewer drawing its
 * result is wired) but must not offer `Log X` on a date axis.
 */
export function columnsAdmit(
  param: ParamDef,
  def: NodeDefinition,
  ctx: Pick<InferContext, 'column' | 'columns' | 'schema'> | undefined,
): boolean {
  const rule = param.whenColumns
  if (!rule || !ctx) return true
  const picker = findParam(def, rule.param)
  const schema = ctx.schema(pickerPort(picker) ?? '')
  // A `columns` picker's list, or a `column` picker's one.
  const single = picker?.kind === 'column' ? ctx.column(rule.param) : undefined
  const names = single !== undefined ? [single] : ctx.columns(rule.param)
  // A picked column the schema does not hold yet is drawn: its schema has usually not arrived,
  // and a control hidden until a run finishes is one nobody finds (Line Chart's `Log X`).
  return names.some((name) => {
    const dtype = findColumn(schema, name)?.dtype
    return dtype === undefined || rule.dtypes.includes(dtype)
  })
}

/**
 * Of `params`, those carrying a value somebody chose.
 *
 * The second, quieter channel on the same readout: *how many* are hidden is a fact about the
 * node type and never changes, so on its own it says nothing about this particular node. How
 * many were **set** does — a default was never a decision, which is the same call
 * `validateColumnParams` makes about an optional picker still holding the value its definition
 * declared.
 *
 * An absent value is not a change. Loading does not fill missing params with defaults, so a
 * graph saved before a param existed simply has no key for it; comparing that against the
 * declared default would report a change on every older file.
 */
export function changedParams(params: readonly ParamDef[], values: ParamValues): ParamDef[] {
  return params.filter((p) => differsFromDefault(values[p.id], p.default))
}

function differsFromDefault(value: ParamValue | undefined, fallback: ParamValue | undefined) {
  if (value === undefined) return false
  if (Array.isArray(value) || Array.isArray(fallback)) {
    const a = Array.isArray(value) ? value : []
    const b = Array.isArray(fallback) ? fallback : []
    return a.length !== b.length || a.some((item, i) => item !== b[i])
  }
  return value !== fallback
}

/**
 * Resolve a `column` param.
 *
 * Three answers, in order, and the middle one is the whole of it:
 *
 * 1. The stored name, when the schema lists it. The ordinary case.
 * 2. **The stored name anyway, when somebody chose it and the schema does not list it.**
 * 3. The first compatible column, for a param still holding the value its definition
 *    declared — an empty default meaning "decide for me", or a named one like `out.scatter`'s
 *    `pre`, which is a suggestion rather than a decision.
 *
 * Rule 2 replaced a fallback to the first column, and the reasoning is worth keeping because
 * the old behaviour reads as helpful. A schema that does not list a column is very often a
 * schema that has not *arrived*: neuPrint publishes only the canonical seven neuron properties
 * until per-dataset discovery lands, so on a fresh session every discovered property looks
 * deleted. Substituting there does not keep a graph runnable — it quietly computes something
 * else. It cost a real failure: a Pivot whose Columns field named `somaSide` had it replaced
 * by the first column, which its Rows field had already taken, and the node pivoted a
 * 15,000-value field against itself.
 *
 * A name that is genuinely gone now reaches `evaluate` and fails there, naming the column and
 * listing what the table does have. That is the trade, taken deliberately: a loud failure
 * about the column you picked beats a quiet success on one you did not.
 *
 * `optional` still answers *off*, and before rule 2 — that is what optional means, and a
 * decoration pointed at a missing column has a sensible nothing to do. But only against a schema
 * that is *known*: while it is not, an optional picker holding a column keeps it like any other
 * (below), since off needs a schema to be off against.
 *
 * **Rule 3 is skipped entirely when the schema is unknown**, which is `resolveColumns`' guard in
 * the form that fits the singular and was missing here. "The first compatible column" is an
 * answer computed from a list, and a port carrying no schema at all has an *empty* list — so a
 * picker still holding its declared default resolved to **nothing** until the schema landed, and
 * to the right column afterwards. That is the runs-twice-answers-differently signature, in the
 * provenance key.
 *
 * Reported on `Table from URL → Combine Columns → Update root IDs`: `Table from URL` remembers
 * its schema per URL in a session-scoped map, so on a fresh session it publishes none, and
 * `Update root IDs` — whose `ID column` sits on its declared default `neuronId` — failed with
 * "Pick an ID column and a supervoxel ID column" over a picker the card was drawing as empty.
 * Note the asymmetry that hides it: a value *differing* from the default survives by rule 2, so
 * this only ever bites a picker nobody has touched.
 *
 * The guard can only ever *add* an answer, never change one: it fires exactly when `available`
 * is empty, where `available[0]` was already `undefined`.
 *
 * **An unset required picker means the declared default**, which is the other half. A required
 * picker has no "none", so an empty stored value is *unset* rather than a choice — and unset is
 * what `defaultParams` fills with the default at creation. Reading it that way is what keeps the
 * unknown-schema answer and the known-schema one the same: without it, a default naming a real
 * column resolves to that column once the schema arrives and to nothing before, which is the very
 * disagreement above. Inert wherever the default is `''`, which is most pickers — `out.barChart`'s
 * `Category` still means "decide for me".
 */
export function resolveColumn(
  param: ColumnParam,
  params: ParamValues,
  inputs: Readonly<Record<string, CodaType | undefined>>,
): string | undefined {
  const available = availableColumns(param, inputs, params)
  const stored = params[param.id]
  const saved = typeof stored === 'string' ? stored : ''
  /*
   * Unset falls through to the declared default — but only for a *required* picker, which has
   * no "none" to mean. On an optional one an empty value is a choice, and `out.scatter`'s
   * `idColumn: ''` is exactly that: "identify points by row index, not by neuron id". Reading
   * it as unset would hand back `neuronId` and quietly undo it.
   */
  const chosen = saved || columnAbsence(param)
  if (chosen && available.includes(chosen)) return chosen
  /*
   * A schema this picker cannot see is not a schema without this column in it, so there is
   * nothing here to pick a first compatible column *from* — and nothing to turn an optional one
   * off over. Asked before the optional rule, which it used to follow: an optional picker holding
   * a column read as *off* until its upstream had run, so a node below a table file answered its
   * first Run without its match column and its second with it, re-keyed in between. Empty on an
   * optional picker is still a choice — `chosen` is `''` there and this answers undefined.
   */
  if (!columnsKnown(param, inputs, params)) return chosen || undefined
  if (param.optional) return undefined
  if (chosen && chosen !== param.default) return chosen
  // Undefined when there is nothing to offer, which every caller already handles.
  return available[0]
}

/**
 * The plural, and it has the singular's rule 2 in the one form that fits it.
 *
 * A schema this picker cannot even *see* is not a schema without these columns in it — it is a
 * schema that has not arrived. `core.pivot` publishes none until it has run and none again after
 * a reload, and Raw Cypher never declares one at all; dropping the stored names there answers a
 * question nobody asked with a list nobody chose, and it does so **in the provenance key**.
 *
 * What that cost, before this: `Pivot → Select` with two of eight wide columns picked emitted
 * *all eight* on the first run after a reload, because the resolved list was empty and empty
 * means "everything" to the Select node. The store then re-inferred against the schema the pivot
 * had just published, the key changed, the node went stale, and a second Run gave the right
 * answer — the "runs twice, answers differently" signature that also produced the dataset-listing
 * bug in invariant 2.
 *
 * Note the two cases stay distinct, which is the whole reason `columnSchemaFor` answers
 * `undefined` separately from an empty schema. A schema that *is* known and lacks a column still
 * drops it: that is a column genuinely gone, `validateColumnParams` reports it, and keeping it
 * would send a name into `evaluate` that the table cannot honour.
 */
export function resolveColumns(
  param: ColumnsParam,
  params: ParamValues,
  inputs: Readonly<Record<string, CodaType | undefined>>,
): string[] {
  const stored = params[param.id]
  if (!Array.isArray(stored)) return []
  // Nothing stored resolves to nothing, and asking what is *available* to filter it against
  // builds two arrays over the whole schema first — on every graph mutation, for every node
  // whose multi-picker nobody has touched, which is most of them.
  if (stored.length === 0) return []
  if (!columnsKnown(param, inputs, params)) return stored
  const available = availableColumns(param, inputs, params)
  return stored.filter((name) => available.includes(name))
}

/**
 * The schema a column picker reads from, or undefined when the port carries none.
 *
 * Reads through `attributeSchema`, so the same picker works on Table, Neurons, Network (node
 * or edge attributes), Skeletons, Meshes and Points. A param that names a socket carrying no
 * schema of its own — a Dataset — supplies its own lookup instead.
 *
 * Split out of `availableColumns` because undefined here means **not known**, never *empty*,
 * and `validateColumnParams` is the one caller that has to tell those apart. Flattening both
 * to an empty list is what had it warning about tables nobody had seen yet.
 */
export function columnSchemaFor(
  param: ColumnParam | ColumnsParam,
  inputs: Readonly<Record<string, CodaType | undefined>>,
  params: ParamValues,
): TableSchema | undefined {
  return param.schemaFrom
    ? param.schemaFrom(inputs, params)
    : attributeSchema(inputs[param.from], param.part ?? 'nodes')
}

/**
 * Whether the port this picker reads carries a schema *at all*.
 *
 * The unknown-versus-empty question, which `resolveColumn`, `resolveColumns`,
 * `validateColumnParams` and both column widgets all ask — and which is the distinction
 * `columnSchemaFor` answers `undefined` separately from an empty schema for. Named because
 * `!== undefined` at five sites is a rule nobody can grep for.
 */
export function columnsKnown(
  param: ColumnParam | ColumnsParam,
  inputs: Readonly<Record<string, CodaType | undefined>>,
  params: ParamValues,
): boolean {
  return columnSchemaFor(param, inputs, params) !== undefined
}

/** The dtype restriction for these params, whether it was declared as a list or a rule. */
export function dtypesOf(
  param: ColumnParam | ColumnsParam,
  params: ParamValues,
): DType[] | undefined {
  return typeof param.dtypes === 'function' ? param.dtypes(params) : param.dtypes
}

export function availableColumns(
  param: ColumnParam | ColumnsParam,
  inputs: Readonly<Record<string, CodaType | undefined>>,
  params: ParamValues,
): string[] {
  const schema = columnSchemaFor(param, inputs, params)
  if (!schema) return []
  const dtypes = dtypesOf(param, params)
  const cols = dtypes ? columnsOfType(schema, dtypes) : schema.columns
  // `ColumnParam.excludeIds` / `ColumnsParam.excludeIds`. Both kinds declare it: a `columns`
  // picker needed no such rule until one arrived whose list is joined *on* the id column, where
  // offering it is offering a no-op.
  const names = cols.map((c) => c.name)
  return 'excludeIds' in param && param.excludeIds
    ? names.filter((name) => name !== ID_COLUMN_NAME)
    : names
}

/**
 * Standard `validate` fragment: report column params that no longer point at the column
 * the user chose. Node definitions can spread this into their own validate().
 */
export function validateColumnParams(def: NodeDefinition, ctx: InferContext): string[] {
  const issues: string[] = []
  for (const p of visibleParams(def, ctx.params)) {
    if (p.kind !== 'column' && p.kind !== 'columns') continue
    const upstream = ctx.inputs[p.from]
    // Unconnected input is reported by the port itself; don't double up.
    if (!upstream) continue
    /*
     * Nor is a schema that has not arrived the same as one with nothing in it.
     *
     * `core.pivot` declares `observesOutputSchema` because its wide columns *are* the distinct
     * values of its Columns field — so it publishes none until it has run, and none again
     * after a reload; a raw Cypher result never declares them at all. Reporting "no columns
     * available" there is a claim about a table nobody has seen, and it lands on every column
     * param downstream at once, which is how a real issue further down the list stops being
     * read. It also suppresses the "is gone" branch below, and deliberately: a stored column
     * is most likely still correct, and inviting someone to re-pick from an empty list is
     * worse advice than silence.
     */
    if (!columnsKnown(p, ctx.inputs, ctx.params)) continue
    const available = availableColumns(p, ctx.inputs, ctx.params)
    if (available.length === 0) {
      // An optional picker is allowed to have nothing to offer — that is what optional means.
      // Reporting it puts a warning badge on a node whose control nobody has touched, which
      // is how a genuine issue further down the list stops being read.
      if (p.optional) continue
      const dtypes = dtypesOf(p, ctx.params)
      const restriction = dtypes ? ` of type ${dtypes.join('/')}` : ''
      issues.push(`No columns${restriction} available for \`${p.label}\`.`)
      continue
    }
    if (p.kind === 'column') {
      const stored = ctx.params[p.id]
      if (typeof stored === 'string' && stored && !available.includes(stored)) {
        /*
         * Each branch says what `resolveColumn` is about to do, which is the only thing that
         * keeps this message true when that changes.
         *
         * An optional picker answers *off*, so naming a fallback would be a false statement
         * rather than merely a loud one — and a stored value still equal to the definition's
         * own default was never a decision anybody made, so there is no drift to report.
         * `out.scatter` declares `neuronId` so a neuron table needs no configuring; on a table
         * without one it means row positions, which is the node working.
         *
         * A name somebody chose is now *kept* rather than substituted, so the singular says
         * what the plural has always said: this column is missing. It reaches `evaluate` and
         * fails there naming the column, which beats a quiet success on a different one.
         */
        /*
         * Present, but of a type the picker currently refuses — which a `dtypes` function makes a
         * question of the *params*: `colorParams({ valueScale })` narrows to numbers under
         * `by value`, so `type` is still in the table and back in the picker the moment the mode
         * changes. "Gone" would send somebody looking for a column that is right there, so only
         * the wording changes — with one exception: a narrowed-away default says nothing, or
         * choosing `by value` would badge the card over a column nobody picked.
         */
        const dtypes = dtypesOf(p, ctx.params)
        const narrowed =
          dtypes !== undefined &&
          columnSchemaFor(p, ctx.inputs, ctx.params)?.columns.some(
            (c) => c.name === stored && !dtypes.includes(c.dtype),
          ) === true
        const gone = narrowed && dtypes ? `is not ${dtypes.join('/')}` : 'is missing'
        if (p.optional) {
          if (stored !== p.default) issues.push(`Column "${stored}" ${gone}.`)
        } else if (stored !== p.default) {
          issues.push(
            narrowed
              ? `Column "${stored}" ${gone}, which \`${p.label}\` needs.`
              : `Column "${stored}" is missing from the input.`,
          )
        } else if (!narrowed) {
          issues.push(`Column "${stored}" is missing, so "${available[0]}" is used instead.`)
        }
      }
    } else {
      const stored = ctx.params[p.id]
      if (Array.isArray(stored)) {
        const missing = stored.filter((n) => !available.includes(n))
        if (missing.length)
          issues.push(`Columns missing from the input: ${missing.join(', ')}.`)
      }
    }
  }
  return issues
}

/** Build an InferContext. Shared by the inference pass and the UI's widget layer. */
export function makeInferContext<P extends ParamValues = ParamValues>(
  def: NodeDefinition,
  stored: P,
  inputs: Readonly<Record<string, CodaType | undefined>>,
  observed?: TableSchema | undefined,
): InferContext<P> {
  const params = withDefaults(def, stored)
  return {
    params,
    inputs,
    observed,
    schema: (portId) => schemaOf(inputs[portId]),
    attributes: (portId, part) => attributeSchema(inputs[portId], part),
    inputPorts: () => inputPorts(def, params),
    outputPorts: () => outputPorts(def, params),
    column: (paramId) => {
      const p = findParam(def, paramId)
      return p && p.kind === 'column' ? resolveColumn(p, params, inputs) : undefined
    },
    columns: (paramId) => {
      const p = findParam(def, paramId)
      return p && p.kind === 'columns' ? resolveColumns(p, params, inputs) : []
    },
  }
}
