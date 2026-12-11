/**
 * The changelog: what changed in Coda, for the people who use it.
 *
 * This table is the page. `render.ts` turns it into `changelog.html` at build time, the editor's
 * What's New card reads the entries marked `highlight`, and `scripts/changelog-shots.mjs` captures
 * every image an entry declares. It is written by hand, on purpose: the commits feed a draft,
 * but which changes a reader needs to hear about, and in what words, is an editorial call.
 *
 * ## Writing an entry
 *
 * Newest first, one entry per date. An entry is an *update* — a batch somebody would describe
 * in one sentence — not a week and not a commit, so its date is the day it was written up and
 * each item underneath carries the day it actually landed; the page's timeline draws both.
 *
 * - `summary` is **plain text**: it is what the What's New card shows, and that card renders no
 *   markup. Every other prose field takes the inline markdown `datasetguide/render.ts`' `inline`
 *   allows — `**bold**`, `*italic*`, `` `code` ``, and links to `https://` or `./` only.
 * - `highlight` decides whether the update interrupts anybody. Only a returning reader sees the
 *   card, and only for highlighted updates newer than the last one they saw; everything else
 *   waits on the page, with a dot on the `?` menu.
 * - A `demo` is the tail of a `demo://` link: a bare node type, or
 *   `type/dataset/analysis/view[/rank]` as the node guide prints one. A bare type opens the node's
 *   own demo — hand-written for the nodes in `wizard/curated.ts`, searched for the rest. Demos run
 *   on the synthetic dataset, so they open without an account and reach no server.
 *   `changelog.test.ts` checks each one names a registered node.
 * - A demo whose node has nothing to show on the synthetic dataset is curated on a published one
 *   (`wizard/curated.ts`); its capture names the `signIn` it needs, which `pnpm changelog:shots`
 *   reads from the machine it runs on.
 * - An `image` is a file under `public/changelog/`. Give it a `capture` and
 *   `pnpm changelog:shots` produces it from the running app; the test refuses a declared image
 *   that is not on disk.
 * - Kind `changed` is for a change in behaviour somebody's saved workflow could notice. Say what
 *   the old behaviour was and what to do now.
 *
 * No imports: the editor loads this module with a dynamic `import()`, so it must stay
 * plain data and never pull the registry into the chunk it lands in.
 */

/** What an item is about. Drawn as a shape and a word, never as a colour alone. */
export type ChangeKind = 'node' | 'chart' | 'data' | 'editor' | 'changed'

/**
 * How `pnpm changelog:shots` produces an image: open the editor on the feature's own `demo` (or
 * the first visit's canvas), run it, optionally set params and expand a node or open a dialog, then crop
 * to the dialog that is up — or the whole window if none is. It also writes a small
 * thumbnail beside the image (`images.ts`), which is what the What's New card draws.
 */
export interface Capture {
  /**
   * Params to set before the run, on the first node of each type named. A `demo://` link cannot
   * carry params, so **Open example** opens the node on its defaults: a feature whose picture
   * needs a param should say in its body how to set it.
   */
  params?: readonly { type: string; param: string; value: string | number | boolean }[]
  /** Expand the first node of this type into the full-size viewer. */
  expand?: string
  /** A store action taking no arguments, e.g. `openPlugins` or `openWhatsNew`. */
  open?: string
  /**
   * The credential the demo needs, handed to the page before it opens — for a demo curated on a
   * published dataset. `pnpm changelog:shots` reads it from the machine it runs on (see that
   * script), never prints it, and skips the shot where there is none.
   */
  signIn?: 'cave'
}

export interface ChangelogImage {
  /** File name under `public/changelog/`. */
  file: string
  alt: string
  capture?: Capture
}

/** A change given a card of its own, with room for an image and a way to try it. */
export interface ChangelogFeature {
  kind: ChangeKind
  /** The day it landed, `YYYY-MM-DD`; on or before its entry's date. */
  date: string
  title: string
  /** Blank-line-separated paragraphs of inline markdown. */
  body: string
  image?: ChangelogImage
  /** Opened by **Open example**, and the workflow the image's `capture` is taken on. */
  demo?: string
  /** Any other link, on-site (`./…`) or off. */
  link?: { href: string; label: string }
}

/** A change given one line, and at most a sentence or two under it. */
export interface ChangelogItem {
  kind: ChangeKind
  date: string
  /** Inline markdown. */
  title: string
  /** Inline markdown. */
  body?: string
  demo?: string
}

export interface ChangelogEntry {
  /** `YYYY-MM-DD`, unique. Also the entry's anchor on the page. */
  date: string
  title: string
  /** Plain text. One or two sentences; the What's New card shows it verbatim. */
  summary: string
  highlight: boolean
  features?: readonly ChangelogFeature[]
  items?: readonly ChangelogItem[]
  /** Inline markdown, one fix per string. */
  fixes?: readonly string[]
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  {
    date: '2026-12-11',
    title: 'Explore: a neuron in 3D',
    summary:
      'Click a thumbnail in Explore Dataset to open that neuron in a 3D view you can turn and zoom: its mesh where the dataset has one, otherwise its skeleton.',
    highlight: false,
    items: [
      {
        kind: 'editor',
        date: '2026-12-11',
        title: 'Click an Explore thumbnail to see the neuron in 3D.',
        body: 'The enlarged picture you get by resting on a thumbnail only rocks from side to side, and it closes as soon as the pointer leaves the thumbnail, so it could not be turned. Clicking the thumbnail now opens the neuron in a 3D view: its mesh where the dataset has one, otherwise its skeleton. The neuron is drawn as the **3D View** node would draw it. Thumbnails without a picture can be clicked too.',
        demo: 'neuron.explore',
      },
    ],
  },
  {
    date: '2026-11-25',
    title: 'Bounding Box',
    summary:
      'The new Bounding Box node turns two corners you type or paste from neuroglancer into a box, for Points in Volumes, the 3D View and the Neuroglancer card.',
    highlight: false,
    items: [
      {
        kind: 'node',
        date: '2026-11-25',
        title: 'New: `Bounding Box`.',
        body: 'A box from two opposite corners, in nanometres or in voxels. Find the synapses inside it with **Points in Volumes**, draw it in the **3D View**, or wire it into a **Neuroglancer** card’s *Extra layers*.',
        demo: 'core.boundingBox',
      },
    ],
  },
  {
    date: '2026-10-20',
    title: 'Biophysics, the Line Chart, and picking neurons in Neuroglancer',
    summary:
      'The new Biophysics plugin turns a neuron’s skeleton into a compartment model, simulates its synaptic input, and fits it to a recording of your own; a guide walks through it step by step. The new Line Chart plots traces, time courses and profiles. Neurons you pick in the Neuroglancer card now carry on into the rest of your workflow.',
    highlight: true,
    features: [
      {
        kind: 'node',
        date: '2026-10-13',
        title: 'Biophysics: simulate a neuron’s synaptic input',
        body:
          'Two new nodes in the **Biophysics** plugin. **Compartment Model** builds one neuron’s skeleton into a cable model and places the synapses from **Synapses Between** where they sit on the arbour, with separate inputs for excitatory and inhibitory synapses and published presets for each. Expand it to add voltage-gated channels by region, or to paint regions of your own onto the neuron, an axon initial segment say. **Simulate Model** fires its partners on spike trains and records the voltage at the soma and any points you choose; it can inject a step, ramp, sine or pulse train of current at any of those sites, run each partner alone to show how much it moves the soma, and says when the cell has not come back to rest by the end of a run.\n\n' +
          'Expand Simulate Model and open **Playback** to watch the run spread over the neuron’s dendrogram and 3D view, and click a branch to add its trace. The solver runs in your browser and matches NEURON to within a few millionths of a millivolt. The Workflow Wizard offers it as **Simulate synaptic input**; **Open example** needs a neuPrint sign-in.',
        image: {
          file: 'simulate-playback.webp',
          alt: 'Simulate Model’s Playback on a hemibrain DA1 projection neuron: its dendrogram and 3D view coloured by membrane voltage 13 ms into the run, with the soma’s trace and a clicked axon branch’s trace below.',
        },
        demo: 'biophys:simulate',
        link: { href: './biophys/', label: 'Open Coda with Biophysics switched on' },
      },
      {
        kind: 'node',
        date: '2026-10-17',
        title: 'Biophysics: compare a simulation with a recording',
        body: '**Load Recording** reads a patch-clamp recording of your own — ABF files from Clampex, old and new, and NWB files as DANDI and the Allen Institute publish them, one protocol at a time — as a table of its sweeps: time, sweep, a column per channel and the command. **Combine Traces** puts it and a simulation on one time axis, so a Line Chart draws them together, and **Simulate Model** can replay a recorded command as its injected current, a whole protocol in one card.',
        link: { href: './biophys/', label: 'Open Coda with Biophysics switched on' },
      },
      {
        kind: 'node',
        date: '2026-10-20',
        title: 'Biophysics: fit a model to a recording, fly channels, and a guide',
        body:
          '**Fit Model Passive** adjusts a model’s membrane — Rm, Cm, Ra, E leak, an area factor and the recording electrode’s seal — until it reproduces a current-clamp recording, and outputs the fitted model with each value’s standard error. The Compartment Model now offers ion channels fitted to recordings from *Drosophila* neurons (Günay et al. 2015) beside the generic sets, and a passive preset for T4.\n\n' +
          'New to compartment models? The **[Biophysics guide](./biophysics.html)** explains what one is and builds, drives and runs one step by step, with a screenshot for each step; it is also linked from the Plugins dialog, every Biophysics node’s help, and **? ▸ Documentation**.',
        demo: 'biophys:fit',
        link: { href: './biophysics.html', label: 'Read the Biophysics guide' },
      },
      {
        kind: 'node',
        date: '2026-10-16',
        title: 'Neuroglancer: pick neurons in the viewer and use them downstream',
        body:
          'The **Neuroglancer** card now runs Coda’s own copy of neuroglancer (Spelunker, CAVE’s build), so it can read back what you do in it. Double-click a neuron to add it to the scene or take it out, and the new **Selected** output follows: the neurons wired in, minus the ones you took out, plus the ones you added, looked up in the dataset for their columns. Wire it into anything that takes neurons. Your picks are kept on top of the input, so a change upstream still comes through. **Hidden neurons** decides whether a neuron you hide leaves Selected or stays in it, marked in a `visible` column.\n\n' +
          'Changing which neurons are shown, or their colours, no longer reloads the scene: the camera stays where you left it and loaded meshes stay loaded, even with the pointer over the card. The card also remembers where it was looking, so a saved workflow or a share link reopens at the same spot. If you are signed in to a CAVE datastack in Coda, the card uses that sign-in. The **Link** output still opens the dataset’s own viewer; **Viewer type** sets what the card itself shows.',
      },
      {
        kind: 'chart',
        date: '2026-10-13',
        title: 'Line Chart: traces, time courses and profiles',
        body: 'One line per **Y** column for a wide table, or per value of a **Series** column for a long one, or both. Leave **Y** empty to draw every numeric column, and put columns in other units, a current beside voltages say, on a dashed second axis with **Y2**. Hover shows every line’s value at the pointer, scroll zooms along X and the Y axis rescales to what is in view. Long traces keep their spikes: each pixel column draws its highest and lowest sample, on screen and in the exported SVG.',
        image: {
          file: 'line-chart.webp',
          alt: 'Line chart of several numeric columns against one X, with a legend and a crosshair reading every line at one point.',
          capture: { expand: 'out.lineChart' },
        },
        demo: 'out.lineChart',
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-10-13',
        title: '**Skeletonize Meshes** turns neuron meshes into skeletons.',
        body: 'Skeletonizes each mesh with skeletor’s wavefront method, in the browser, and gives the same skeleton skeletor does in Python. **Waves** and **Step size** trade detail against noise, and **Min fragment size** drops small disconnected pieces of the mesh first. **Shave** removes the short twigs the method leaves along the backbone, as navis or fafbseg do, and **Fix zero radii** fills in radii at the tips. Where the dataset knows where the soma is (neuPrint, MICrONS and now FlyWire’s nucleus table), the soma is labelled and each skeleton is rooted there; **Clean up soma** merges the soma into one node and clears the tangle the method tends to leave inside it. The notebook export calls skeletor directly.',
        demo: 'neuron.skeletonize',
      },
      {
        kind: 'node',
        date: '2026-10-20',
        title: 'Notebooks and R Markdown now include the **Neuroglancer** card.',
        body: 'The exported notebook or document fetches the dataset’s scene, adds your neurons and prints the link; neurons you picked in the card appear as lists you can edit, and Selected is rebuilt from them. Python uses [nglscenes](https://github.com/schlegelp/nglscenes) and covers CAVE datasets too; R uses [nglscenes-r](https://github.com/schlegelp/nglscenes-r) and covers neuPrint.',
      },
      {
        kind: 'node',
        date: '2026-10-20',
        title: '**Update root IDs** works without supervoxel IDs.',
        body: 'Set **Method** to *majority of the root’s chunks* and an outdated root ID is updated to the neuron that most of its old chunks now belong to. A new `idConfidence` column gives that neuron’s share, and the card warns when it holds less than two thirds of the old neuron. Supervoxel IDs remain the default, and the more exact choice where you have them.',
      },
    ],
  },
  {
    date: '2026-10-12',
    title: 'Motif search',
    summary:
      'The new DotMotif node searches a network for a pattern of connections, such as feed-forward triangles, right in your browser.',
    highlight: true,
    items: [
      {
        kind: 'node',
        date: '2026-10-12',
        title: '**DotMotif** finds motifs in a network.',
        body: 'Write a pattern in [DotMotif](https://github.com/aplbrain/dotmotif)’s query language, for example `A -> B`, `B -> C` and `A -> C`, optionally with constraints such as `[weight >= 5]` or `A.type = "LC4"`. The node lists which node fills each role in every match, and the network those nodes form. The search runs in your browser and nothing is uploaded. Contributed by [Jordan Matelsky](https://github.com/j6k4m8).',
        demo: 'net.dotmotif',
      },
    ],
  },
  {
    date: '2026-10-11',
    title: 'Connections by compartment',
    summary:
      'The new Connection Compartments node counts each connection’s synapses by where they sit at either end: axo-dendritic, axo-axonic, dendro-dendritic and so on. Split Axon/Dendrite gains three more ways to split.',
    highlight: true,
    features: [
      {
        kind: 'node',
        date: '2026-10-11',
        title: 'Connection Compartments',
        body:
          '**Connection Compartments** takes an edge list, for example from Connectivity, and skeletons split by **Split Axon/Dendrite**. It fetches every synapse behind each edge and looks up the compartment at both ends: the presynaptic site on the presynaptic neuron’s split, the postsynaptic site on the postsynaptic one’s. Each edge then gets its synapses counted as axo-dendritic, axo-axonic, dendro-dendritic, dendro-axonic, linker or unsplit, either as a column per class or as a row per class.\n\n' +
          'The **Synapses** output carries every synapse with its two compartments, so a 3D View coloured by `connection` shows where on the arbour each kind sits. Fetch the skeletons for Connectivity’s **Neuron Set**, so that the neurons at both ends of every edge are split.',
        demo: 'connectome:connectionCompartments',
      },
      {
        kind: 'node',
        date: '2026-10-11',
        title: 'Split Axon/Dendrite: label propagation, by ROI and by tag',
        body:
          '**Split Axon/Dendrite** has a **Method** control. Besides synapse flow there is **label propagation**, navis’s `split_axon_dendrite_prop`, which spreads labels out from where a neuron’s outputs and inputs sit and can write each node’s probability of being axon. **By ROI** labels the nodes inside the regions you wire into the new **Volumes** input as axon, or as dendrite, and the rest as the other; a **Margin** also counts nodes just outside a region. **By tag** reads the node tags CATMAID tracers place where the axon or the dendrite starts.\n\n' +
          'By ROI and by tag do not need synapses. Hand corrections apply to every method.',
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-10-11',
        title: '**Simplify Skeletons** prunes short twigs and downsamples.',
        body: 'Remove twigs shorter than a cable length, as navis’s `prune_twigs` does, optionally repeating until none are left. Then keep every Nth node, or drop only the nodes that do not bend the neurite (Ramer–Douglas–Peucker or Visvalingam–Whyatt). The soma, roots, branch points and leaves always survive, and an axon/dendrite split computed upstream comes through intact.',
        demo: 'neuron.simplifySkeletons',
      },
      {
        kind: 'changed',
        date: '2026-10-11',
        title: '**Clean Skeletons** no longer offers *keep every Nth node*.',
        body: 'It is on **Simplify Skeletons** now. A saved workflow that uses it still runs it and gives the same result, with a note on the card saying how to switch.',
      },
      {
        kind: 'data',
        date: '2026-10-11',
        title: 'CATMAID skeletons keep their node tags.',
        body: 'Tags such as `soma`, `axon` or `ends` now come with each skeleton, and **Clean Skeletons** moves each one to the nearest node it keeps. A node tagged `soma` is the skeleton’s soma, so dendrograms, Topology and Split Axon/Dendrite measure from there.',
      },
      {
        kind: 'editor',
        date: '2026-10-11',
        title: 'Choose how long a node keeps the data it downloaded.',
        body: 'Right-click `cached 3d ago` on a card, or use **Cache Lifetime** in the node’s menu, to pick 1 hour, 1 day, 1 week, 30 days or **Don’t cache**. Once the data is older than that, the card says `expired`, and the next Run reads the server again and re-runs everything downstream.',
      },
    ],
  },
  {
    date: '2026-10-10',
    title: 'Skeletons rooted at the soma',
    summary:
      'neuPrint skeletons now mark their soma, and healing and Split Axon/Dendrite root a skeleton there.',
    highlight: false,
    items: [
      {
        kind: 'changed',
        date: '2026-10-10',
        title: 'Fragmented skeletons are rooted at the soma.',
        body: 'neuPrint skeletons now label the node within 2 µm of the neuron’s `somaLocation` as its soma. **Clean Skeletons** (with **Heal**) and **Split Axon/Dendrite** reroot each skeleton at its soma after joining fragments, as navis does, instead of keeping the root of the largest fragment. Splits of neurons that were not rooted at their soma may change.',
      },
      {
        kind: 'changed',
        date: '2026-10-10',
        title: '**Topology**’s longest path is measured from the soma.',
        body: 'The Morphology tab’s longest path and Skeleton to Points’ `rootDistance` now measure from the labelled soma rather than from wherever the skeleton file starts. Fragments without the soma still measure from their own root.',
      },
    ],
  },
  {
    date: '2026-10-08',
    title: 'Adjacency, one neuron per row',
    summary:
      'Adjacency now starts with one row and column per neuron, its Links table uses the same columns as Connectivity, and Reduce Matrix tables join onto skeletons with no setup.',
    highlight: false,
    items: [
      {
        kind: 'changed',
        date: '2026-10-08',
        title: '**Adjacency** no longer groups by type unless you ask it to.',
        body: 'A new Adjacency node starts with **Group by type** off, so its matrix has one row and column per neuron. Tick it for one per cell type, as before. Saved workflows keep the setting they were saved with. **Links** now has Connectivity’s columns, `preId`, `preType`, `postId`, `postType` and `weight`, instead of `source` and `target`, with real neuron IDs in the ID columns. A card reading `source` or `target` from Links needs those pickers set again.',
      },
      {
        kind: 'node',
        date: '2026-10-08',
        title: '**Reduce Matrix** writes a `neuronId` column.',
        body: 'Where the matrix’s rows are neurons (Adjacency per neuron, NBLAST, syNBLAST, Distance, Neurons to ZapBench Traces, or a Similarity Matrix over `neuronId`), Reduce Matrix now writes each one’s ID as `neuronId`, so **Attach Attributes** joins the table onto skeletons without setting **Match table on**. Before, matching on `label` found nothing on neuPrint, where a neuron’s label reads like `T4a 12345`. Other rows, such as cell types or timesteps, have an empty `neuronId`; match those on `label` as before. Attach Attributes now warns when it attaches nothing.',
      },
    ],
  },
  {
    date: '2026-10-07',
    title: 'A neuron, drawn flat',
    summary:
      'The new Neuron Dendrogram node lays one neuron out flat with its synapses on it. Click a branch to list the inputs and outputs beyond it, at geodesic or electrotonic distance.',
    highlight: true,
    features: [
      {
        kind: 'chart',
        date: '2026-10-07',
        title: 'Neuron Dendrogram',
        body:
          '**Neuron Dendrogram** draws one neuron’s arbour flat, with every synapse marked as a tick on its branch: inputs on one side, outputs on the other. Wire in a dataset and a table of neurons, and page through them on the card. It fetches each neuron’s skeleton and synapses itself, so nothing needs to run to see the drawing.\n\n' +
          'Four layouts, after navis’s `plot_flat`: a dendrogram with distance from the root along one axis, a radial version of it, navis’s subway layout, and an unrooted layout that keeps every branch at its true length. **Distance** switches between cable length and electrotonic distance, computed from the skeleton’s radii; where a dataset has no radii, the card says so and stays on cable length. **Colour branches by** shades the arbour by Strahler order, synapse flow centrality or distance to the root.\n\n' +
          'Click anywhere on the arbour and the **Distal** tab lists the inputs and outputs beyond that point by partner type, with the nearest, median and farthest distance for each. The **Partners** tab lights the synapses of the partners you pick, and **Run** puts the synapses beyond the clicked point on the node’s **Points** output, ready for a 3D View.',
        demo: 'out.neuronDendrogram',
        // A real neuron, hemibrain's DA1_lPN, on the Unrooted layout and taken by hand with a
        // neuPrint token: no `capture`, because `pnpm changelog:shots` runs demos on the synthetic
        // dataset, whose neurons are a couple of dozen branches with one synapse per connection.
        image: {
          file: 'neuron-dendrogram.webp',
          alt: 'Hemibrain neuron DA1_lPN drawn flat on the Unrooted layout: its antennal-lobe dendrite dense with inputs, a long axon, and its outputs in the lateral horn and calyx, beside the card’s list of input partners led by ORN_DA1.',
        },
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-10-07',
        title: '**Update root IDs** can bring IDs up to the live segmentation.',
        body: 'Set **Update to** to `live` to get the newest root IDs rather than those at a materialization, or to `the last half hour` or `the last full hour` to match a table refreshed on that schedule, such as FlyTable’s. The card shows how old the IDs are; click that to update again. Live IDs will not all match a Dataset pinned to a materialization, so use them for Neuroglancer, meshes, skeletons or exports.',
      },
    ],
  },
  {
    date: '2026-10-04',
    title: 'A cell typing pack, and a scatter plot to explore embeddings',
    summary:
      'A new Cell typing/annotation tools pack: open a BigClust project, explore it in a Scatter Plot that now names, searches and re-embeds its points, and write the cell types you settle on back to FlyTable or Clio.',
    highlight: true,
    features: [
      {
        kind: 'node',
        date: '2026-10-04',
        title: 'A pack for cell typing and annotation',
        body:
          'The new **Cell typing/annotation tools** pack brings two nodes for typing neurons: one to explore a co-clustering, one to record what you decide. It is off by default: switch it on under **Plugins**.\n\n' +
          '**BigClust Project** reads a [BigClust](https://github.com/schlegelp/BigClust2) project, from a URL or a folder on your disk: its neurons, the coordinates of one embedding, that embedding’s k-nearest-neighbour graph and its feature vectors, each as a table. Pick the embedding in the card; for several side by side, use a node each and **Join** them on `neuronId`. Its **Scene** output is the project’s own neuroglancer scene: wire it into a **Neuroglancer** node with a selection, and the selected neurons are drawn in their own volumes and colours. To try it, paste `https://flyem.mrc-lmb.cam.ac.uk/flyconnectome/bigclust_data/examples/MaleCNS_FlyWire_hemibrain_central_brain_bigclust`, BigClust’s own example: male CNS, FlyWire and hemibrain central-brain neurons, co-clustered.\n\n' +
          '**Annotate** takes a selection — a lasso on a Scatter Plot, a table of ids — and reads those neurons’ rows from a FlyTable or SeaTable table, their annotations from a Clio dataset, or their rows from a CSV file on your computer (edited in place; Chrome and Edge only). **Fields** picks which columns to show. Editing a cell writes it straight back; **Undo** writes the previous values back, and **Log** downloads every edit the card made. Before writing, the card reads each cell again, so a cell somebody else changed since you saw it is held and marked rather than overwritten, and a value the column cannot hold is refused before anything is sent.\n\n' +
          'Tick rows and use **Set … to …** to give many neurons one value at once. Add a tab per table with **+**: a selection mixing datasets, as a BigClust project does, is split between the tabs by qualified id or a dataset column, and the card counts any neuron no tab takes. Cells you change are marked until you undo them. On Clio, a tab can show bodies nobody has annotated yet as empty rows, and keep `instance` in step with `type`; both are off until you switch them on. Writing needs an account on the table: add your FlyTable or Clio token under **Connections**.',
        link: { href: 'https://github.com/schlegelp/BigClust2', label: 'BigClust on GitHub' },
        // Taken from BigClust's example project over the network, with a selection made by hand: no
        // `capture`, so `pnpm changelog:shots` leaves it alone.
        image: {
          file: 'bigclust.webp',
          alt: 'BigClust’s example project feeding a Scatter Plot of its 87,263 neurons, ten of them selected, and a Neuroglancer card drawing those ten in the male CNS brain.',
        },
      },
      {
        kind: 'chart',
        date: '2026-10-02',
        title: 'Names, a search and your own tooltip on the Scatter Plot',
        body:
          'Tick **Labels on points** and each point is named beside it once few enough are in view (400 by default), placed so labels cover neither each other nor other points. **Hover shows** adds the columns you pick to the tooltip.\n\n' +
          'On the expanded card, **⌕** opens a search: matches are outlined, **‹ ›** step through them, and **◎** selects them all (Shift adds them to the selection). The **⋯** menu searches one column instead, or matches whole values, case or a regular expression.',
        demo: 'out.scatter',
      },
    ],
    items: [
      {
        kind: 'editor',
        date: '2026-10-04',
        title: 'See what Coda keeps in your browser.',
        body: 'Click **Memory** in the status bar and open the new **Storage** tab. It lists downloaded data, saved workflows, recipes, uploads and sign-ins, each with its size, and **Clear** empties the downloaded data.',
      },
      {
        kind: 'node',
        date: '2026-10-02',
        title: '**Embedding** lays out part of a population.',
        body: 'Wire a selection into its new **Only these** input to re-embed just those neurons, from a matrix, a feature table or a k-NN graph. For example, lasso a group of points on one embedding and embed just that group.',
        demo: 'core.embed',
      },
      {
        kind: 'editor',
        date: '2026-10-01',
        title: 'Large selections stay in the autosave.',
        body: 'A lasso of a hundred thousand neurons is now saved about six times smaller, so it fits in the browser’s autosave and in share links. Workflows saved before open as they did.',
      },
      {
        kind: 'editor',
        date: '2026-10-02',
        title: 'Tighter dashboards.',
        body: 'Less space between the cells of a dashboard, so the charts get more of the screen.',
      },
      {
        kind: 'chart',
        date: '2026-10-02',
        title: 'No bounding boxes in **Neuroglancer** scenes.',
        body: 'Scenes opened by Coda no longer draw a box around the whole volume. On a small card, the box was most of what you saw.',
      },
      {
        kind: 'chart',
        date: '2026-10-02',
        title: 'The **Network Viewer**’s Find takes the same search as the Scatter Plot.',
        body: 'Start a term with `/` to search by regular expression.',
      },
    ],
    fixes: [
      'A large table file read from a URL no longer fails over one dropped connection: the read is retried. If the server keeps dropping the connection, the error now says so instead of blaming cross-origin access.',
    ],
  },
  {
    date: '2026-10-01',
    title: 'Dashboards with tabs',
    summary:
      'Build several dashboards from one workflow: an overview, a page of tables, a page of 3D views, each with its own grid.',
    highlight: false,
    features: [
      {
        kind: 'editor',
        date: '2026-10-01',
        title: 'Tabs on the dashboard',
        body:
          'Press **+** beside the dashboard’s title to add a page. Each tab has its own cells and its own number of columns, and a node can sit on as many tabs as you like. Double-click a tab to rename it; right-click it to duplicate, move or delete it.\n\n' +
          'On the canvas, right-click a card and pick which tabs it goes on. A workflow saved from the dashboard opens on the tab it was saved from.',
        // Taken by hand from the running app: a capture can only crop to a dialog or the whole
        // window, and the subject here is one bar.
        image: {
          file: 'dashboard-tabs.webp',
          alt: 'The dashboard’s bar with three tabs — Overview, Partners and Tables — a + to add another, and the column slider, Add node and Canvas buttons on the right.',
        },
      },
    ],
    items: [
      {
        kind: 'chart',
        date: '2026-10-01',
        title: '**Scatter Plot** draws every point, however many',
        body: 'An embedding of a whole dataset — a hundred thousand neurons and more — now draws in full and pans smoothly, so `Max points` is gone. Exported, more than 10,000 points in view become one embedded image inside the SVG; tick **Vector marks** to keep every point a shape.',
        demo: 'out.scatter',
      },
    ],
  },
  {
    date: '2026-09-30',
    title: 'Your own connectome, from your own files',
    summary:
      'Assemble a dataset from your own tables and files, and query it with the same nodes you use on a published one. Parquet and Feather files of any size are read where they are, never loaded whole.',
    highlight: true,
    features: [
      {
        kind: 'node',
        date: '2026-09-30',
        title: 'Custom Dataset: a connectome from parts',
        body:
          'Wire in whichever parts you have: a neuron table, an edge list, a synapse table, and meshes or skeletons borrowed from any other dataset (a Neuroglancer Source, neuPrint, CAVE). **Find Neurons**, **Explore Dataset**, **Connectivity**, **Paths**, **Synapses** and the rest then work on it as on a published dataset.\n\n' +
          'With a synapse table and no edge list, connectivity is counted from the synapses. **Open example** builds one out of the synthetic connectome; swap any part for your own.',
        // Taken from a FlyWire workflow on local files, which no capture can reproduce: no
        // `capture`, so `pnpm changelog:shots` leaves it alone.
        image: {
          file: 'custom-dataset.webp',
          alt: 'A Custom Dataset assembled from FlyWire parts: a cell-type table as Neurons, two Link Table files as the edge list and the 192-million-row synapse table, and a Neuroglancer Source lending meshes and skeletons. Explore Dataset lists its neurons, and a Synapses node returns 124,747 synapses for the 25 selected.',
        },
        demo: 'connectome:customDataset',
      },
      {
        kind: 'node',
        date: '2026-09-30',
        title: 'Link Table and Read Rows: files too large to load',
        body:
          '**Link Table** points at a Parquet or Feather file, on your disk or at a URL, and reads only its footer, so its columns are in every picker below it at once. **Read Rows** pulls out the columns and the rows you ask for, for example by neuron id, and a Custom Dataset reads its Edges and Synapses from a Link Table the same way.\n\n' +
          'A lookup of a few neurons in a 190-million-row synapse table takes about a second when the file is sorted by the id column. In Chrome and Edge a local file comes back after a reload; in other browsers you choose it again. It also takes the URL of a Delta Lake table’s folder, such as CAVE’s exports.',
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-09-30',
        title: '**Filter Table** works on a Link Table file.',
        body: 'Between a Link Table and whatever reads it, it drops rows as they are read, a confidence threshold on a synapse file for example, without scanning the whole file.',
      },
      {
        kind: 'data',
        date: '2026-09-30',
        title: 'Notebook export for the new nodes.',
        body: 'A Python notebook exported from a workflow with a Custom Dataset reads the same files with pyarrow. The R export does not cover them yet.',
      },
    ],
  },
  {
    date: '2026-09-26',
    title: 'Laminar profiles, and Cortex in the Workflow Wizard',
    summary:
      'See where a neuron’s synapses land against the cortical layers, split by partner type. The Cortex Gallery and the new profile are now in the Workflow Wizard.',
    highlight: true,
    features: [
      {
        kind: 'node',
        date: '2026-09-26',
        title: 'Laminar Profile: synapses against the layers',
        body:
          'Two new nodes in the **Cortex** plugin. **Cortical Depth** takes coordinates (typically synapses) and assigns each its depth below the pia and its layer. **Laminar Profile** draws that depth with the layers marked behind it.\n\n' +
          'Facet the profile to compare e.g. partner types, and click a bar or a layer’s share to pass those synapses on. ' +
          'Works on MICrONS minnie65. **Open example** loads three cells whose inputs sit in different layers; it needs a CAVE sign-in.',
        image: {
          file: 'laminar-profile.webp',
          alt: 'Laminar Profile of three MICrONS cells, one panel per cell type: each panel shows where the cell’s input synapses sit against the cortical layers, split by partner type.',
          capture: { expand: 'cortex:laminarProfile', signIn: 'cave' },
        },
        // The node's own curated demo (`wizard/curated.ts`): three minnie65 cells whose inputs
        // sit in different layers, one panel per type — what the node guide and `?` open too.
        demo: 'cortex:laminarProfile',
      },
      {
        kind: 'editor',
        date: '2026-09-26',
        title: 'Cortex in the Workflow Wizard',
        body: 'With the Cortex plugin switched on, **Cortex Gallery** and **Laminar synapse profile** show up as options in the Workflow Wizard.',
        link: { href: './cortex/', label: 'Open Coda with Cortex switched on' },
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-09-26',
        title: 'Skeleton to Points.',
        body: 'Turns skeletons into a point cloud, with one point per piece of cable at a spacing you choose. Each point carries its neuron, compartment (where the source labels one), cable, radius, Strahler order and distance to root. Feed it to **Cortical Depth** and **Laminar Profile** to see where an arbour sits in the layers, or to **Points in Volumes** for cable per region.',
        demo: 'neuron.skeletonPoints',
      },
      {
        kind: 'data',
        date: '2026-09-26',
        title: 'CAVE table reads views.',
        body: 'The `CAVE table` node now lists views as well as tables, along with their columns. A bare MICrONS Minnie65 node now has a button that adds the recommended cell-type annotations.',
      },
    ],
    fixes: [
      'Pinch-to-zoom works over widgets that scroll, and zooming a Cortex Gallery card is smoother.',
      'A chart that first had nothing to draw (a Sankey before its columns are picked, say) now draws once it has, instead of staying blank until reopened.',
      'The tallest bar of a Histogram or Bar Chart no longer runs past the top of its axis.',
      'Charts with a selection no longer redraw on every edit elsewhere in the graph, or while their card is dragged.',
    ],
  },
  {
    date: '2026-09-25',
    title: 'Plugins, Recipes and a changelog',
    summary:
      'Dynamically extend functionality, save sets of nodes you use often, and get informed when new features land.',
    highlight: true,
    features: [
      {
        kind: 'editor',
        date: '2026-09-25',
        title: 'Coda grew a Changelog',
        body:
          'A chronological list of all changes to Coda. Where a change can be tried, **Open example** loads a working workflow in the editor.\n\n' +
          'When a new feature drops, Coda shows a short note the next time you open it. You can find the note again under **? ▸ What’s New**.',
        image: {
          file: 'whats-new.webp',
          alt: 'The What’s New card in the corner of the editor, listing a recent update with a link to the changelog.',
          capture: { open: 'openWhatsNew' },
        },
      },
      {
        kind: 'editor',
        date: '2026-09-24',
        title: 'Plugins: making Coda modular',
        body:
          'Nodes are now organised into plugins. The initial set includes Connectome, ZapBench and Cortex. Switch off the ones you don’t use under **⋯ ▸ Plugins**. Workflows that already use them still open and run.\n\n' +
          'In the future, selecting sets of plugins will allow you to fully customise Coda to your specific needs.\n\n' +
          'The first new plugin is **Cortex**, with the **Cortex Gallery** for browsing MICrONS cells by type and cortical depth. Go to `coda.science/cortex` to open Coda with it switched on.',
        image: {
          file: 'plugins.webp',
          alt: 'The Plugins dialog, listing Connectome, neuPrint, CAVE, CATMAID and ZapBench, each with its nodes and an on/off switch.',
          capture: { open: 'openPlugins' },
        },
        link: { href: './cortex/', label: 'Open the Cortex Gallery' },
      },
    ],
    items: [
      {
        kind: 'editor',
        date: '2026-09-23',
        title: 'Recipes.',
        body: 'Select a set of nodes, right-click ▸ **Save as Recipe…**. The recipe can then be added to any workflow via the **+** button, the command palette or the context menu.',
      },
      {
        kind: 'data',
        date: '2026-09-25',
        title: 'FlyWire nodes warn about outdated cell types.',
        body: 'A `FlyWire FAFB` node on its own uses cell-type labels that have since been updated. The node now says so and offers a one-click fix that adds the current annotation tables.',
      },
      {
        kind: 'data',
        date: '2026-09-22',
        title: 'CAVE tables are easier to set up.',
        body: 'The `CAVE table` node’s settings are simpler, and CAVE neuron thumbnails load more reliably.',
      },
      {
        kind: 'data',
        date: '2026-09-25',
        title: 'MICrONS connectivity now uses an aggregated view.',
        body: 'This speeds up all connectivity queries.',
      },
      {
        kind: 'node',
        date: '2026-09-25',
        title: 'Improved CAVE node configuration.',
        body: '`Custom CAVE` now lets you change the default synapse table and other settings.',
      },
      {
        kind: 'node',
        date: '2026-09-24',
        title: 'ROI Meshes works with numbered regions.',
        body: 'Sources that publish region IDs but no names can now be drawn.',
      },
    ],
    fixes: [
      'The workflow list under **Open** now scrolls when it is long.',
      'Hovering a **CAVE table** output now shows its contents.',
      'The Recipes dialog handles a long list of recipes.',
    ],
  },
  {
    date: '2026-09-21',
    title: 'Three new charts, and new nodes for synapses',
    summary:
      'Sankey, Flow Chart and Rank Plot show how signals move through a circuit, and new nodes find, place and count synapses.',
    highlight: true,
    features: [
      {
        kind: 'chart',
        date: '2026-09-19',
        title: 'Sankey: where a signal goes, layer by layer',
        body: 'Connect an **Influence** node’s Transfers output and see how drive spreads from your seed neurons through each layer. The caption tells you how far the diagram is from conserving flow, because synapse counts usually don’t.',
        image: {
          file: 'sankey.webp',
          alt: 'Sankey diagram of influence flowing from lamina neurons through medulla types to lobula outputs.',
          capture: { expand: 'out.sankey' },
        },
        demo: 'out.sankey/mock.opticlobe/influence/sankey',
      },
      {
        kind: 'chart',
        date: '2026-09-19',
        title: 'Flow Chart: a circuit you can read',
        body: 'Boxes sized to their labels, arrows routed around them, and a synapse count on every arrow. Built for the tens of neurons a **Paths** search returns, where the Network Viewer is built for thousands. Feedback connections are drawn dashed so they are not mistaken for feed-forward ones.',
        image: {
          file: 'flow-chart.webp',
          alt: 'Flow chart of cell types in three columns, with weighted arrows from L1, L2 and Tm9 through Mi1, Tm1 and Tm3 to T4 and T5.',
          capture: {
            expand: 'out.flowChart',
          },
        },
        demo: 'out.flowChart/mock.opticlobe/paths/flowChart',
      },
      {
        kind: 'chart',
        date: '2026-09-19',
        title: 'Rank Plot: for measures with a long tail',
        body: 'Scores on a log axis by rank, with the running share of the total underneath, so you can see how many neurons account for most of an influence score. Seed neurons are ringed and left out of the share.',
        image: {
          file: 'rank-plot.webp',
          alt: 'Rank plot of influence scores on log–log axes, with the top-ranked cell types labelled.',
          capture: { expand: 'out.rank' },
        },
        demo: 'out.rank/mock.opticlobe/influence/rank',
      },
      {
        kind: 'chart',
        date: '2026-09-19',
        title: 'Heatmap circles',
        body: 'Set **Cell shape** to circles and each cell’s size shows its value as well as its colour. On a sparse matrix the pattern stands out, because empty cells stay blank.',
        image: {
          file: 'heatmap-circles.webp',
          alt: 'A connectivity heatmap drawn with circles whose size follows the value, leaving empty cells blank.',
          capture: {
            params: [{ type: 'out.heatmap', param: 'cellShape', value: 'circle' }],
            expand: 'out.heatmap',
          },
        },
        demo: 'out.heatmap/mock.opticlobe/matrix/heatmap',
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-09-19',
        title: 'New: `NeuronBridge`.',
        body: 'Find the light-microscopy lines that match an EM neuron, using Janelia’s NeuronBridge index. You can also choose it as an analysis in the Workflow Wizard.',
      },
      {
        kind: 'node',
        date: '2026-09-19',
        title: 'New: `Select Neurons`.',
        body: 'Pick neurons out of a set by rules on their attributes.',
        demo: 'neuron.selectNeurons',
      },
      {
        kind: 'node',
        date: '2026-09-17',
        title: 'New nodes: `Synapses Between` and `Synapses to Edges`.',
        body: 'Get the synapses between two sets of neurons, then count them into an edge list, optionally split by region.',
        demo: 'neuron.synapsesBetween',
      },
      {
        kind: 'node',
        date: '2026-09-17',
        title: 'New: `Points in Volumes`.',
        body: 'Label each synapse with the brain region, or any mesh, it sits inside.',
        demo: 'neuron.pointsInVolumes',
      },
      {
        kind: 'node',
        date: '2026-09-18',
        title: 'New: `Distance between` (preview).',
        body: 'The closest approach, mean or median distance between skeletons and meshes.',
        demo: 'neuron.distance',
      },
      {
        kind: 'node',
        date: '2026-09-17',
        title: 'New: `Upload Mesh`.',
        body: 'Bring your own OBJ, PLY or STL into the 3D View.',
      },
      {
        kind: 'data',
        date: '2026-09-21',
        title: 'Sign in to neuPrint from Coda.',
        body: 'A sign-in window replaces copying a token from the neuPrint website.',
      },
      {
        kind: 'data',
        date: '2026-09-17',
        title: 'Large meshes draw in Firefox.',
        body: '**Meshes** also has an explicit **Downsample** setting. Full resolution is the default.',
      },
      {
        kind: 'node',
        date: '2026-09-19',
        title: 'Normalised weights.',
        body: 'Connection weights can be divided by each neuron’s total input or output, and **Paths** reports how many neurons each step covers.',
      },
      {
        kind: 'editor',
        date: '2026-09-17',
        title: 'Use Coda from your AI assistant.',
        body: 'The [Coda MCP server](./mcp.html) lets Claude and other assistants build workflows for you and hand back a link that opens them.',
      },
      {
        kind: 'editor',
        date: '2026-09-16',
        title: 'Node descriptions on hover.',
        body: 'The node browser describes each node as you hover it, and warning messages across nodes are clearer.',
      },
    ],
    fixes: [
      'Heatmap rows are ordered correctly when labels are supplied.',
      'Graphene meshes load completely.',
      'The NeuronBridge Download button is no longer clipped.',
      'Explore Dataset lays out correctly when narrow.',
      '**ROI Meshes** works with a Neuroglancer source as input.',
    ],
  },
  {
    date: '2026-09-14',
    title: 'From zebrafish activity to connectivity',
    summary:
      'ZapBench calcium recordings can now be joined to connectome neurons, and the editor shows more about what is on each wire.',
    highlight: false,
    items: [
      {
        kind: 'data',
        date: '2026-09-13',
        title:
          'New nodes: `Cell IDs`, `ZapBench Traces`, `ZapBench to Neurons` and `Neurons to ZapBench Traces`.',
        body: 'Read whole-brain calcium activity from the larval zebrafish, and go from its cells to connectome neurons and back.',
      },
      {
        kind: 'node',
        date: '2026-09-08',
        title: 'New: `Embedding`.',
        body: 'UMAP of a feature or similarity matrix, reproducible with a fixed seed.',
        demo: 'core.embed',
      },
      {
        kind: 'node',
        date: '2026-09-13',
        title: 'New nodes: `Reduce Matrix` and `Attach Attributes`.',
        body: 'Collapse a matrix to one value per row or column (mean, sum, spread), and add columns from a table to skeletons or meshes.',
        demo: 'core.reduceMatrix',
      },
      {
        kind: 'editor',
        date: '2026-09-09',
        title: 'Hover an output to preview it.',
        body: 'After a run, hovering a node’s output socket shows what it holds: columns, a row, the size.',
      },
      {
        kind: 'editor',
        date: '2026-09-13',
        title: 'Hints on nodes.',
        body: 'Attach a short note to any node for whoever opens the workflow next.',
      },
      {
        kind: 'editor',
        date: '2026-09-09',
        title: 'Screen Map.',
        body: 'A new guide under **? ▸ Guides** labels every control on screen at once.',
      },
      {
        kind: 'chart',
        date: '2026-09-11',
        title: 'Selecting in the 3D View.',
        body: 'Click a mesh to select it; unselected neurons fade. Skeletons are drawn at their real thickness.',
      },
      {
        kind: 'chart',
        date: '2026-09-10',
        title: 'Heatmap selection and labels.',
        body: 'Select rows and columns by dragging, and rename axis labels, for example from IDs to cell types.',
      },
      {
        kind: 'node',
        date: '2026-09-09',
        title: 'A richer Explore Dataset.',
        body: 'Animated thumbnails on hover, small distribution plots, and a guide for the expanded view.',
      },
      {
        kind: 'data',
        date: '2026-09-11',
        title: 'Other CAVE deployments.',
        body: '**Custom CAVE** can point at any CAVE server, not only the public ones.',
      },
      {
        kind: 'chart',
        date: '2026-09-11',
        title: 'Network Viewer to Cytoscape.',
        body: 'Open the graph in Cytoscape Web with one click.',
      },
      {
        kind: 'editor',
        date: '2026-09-11',
        title: 'Memory readout.',
        body: 'The status bar shows how much memory Coda is using, and the top-left menu can **Clone** and **Rename** workflows.',
      },
      {
        kind: 'editor',
        date: '2026-09-08',
        title: 'Phones and small screens.',
        body: 'The toolbar folds into a menu instead of zooming the whole page out.',
      },
    ],
    fixes: [
      'Very thin neurons now get a thumbnail in Explore Dataset.',
      'Clearer error when a CAVE service is likely down.',
      'Collapsed groups line up correctly.',
      'Synapse points in the 3D View are drawn at a visible size by default (800 nm).',
    ],
  },
  {
    date: '2026-09-07',
    title: 'Compare connectomes from the Wizard',
    summary:
      'The Workflow Wizard can build one workflow over several datasets at once, and every node guide entry opens a working example.',
    highlight: false,
    features: [
      {
        kind: 'editor',
        date: '2026-09-07',
        title: 'Multi-dataset comparisons in the Workflow Wizard',
        body: 'Choose two or more connectomes in the Wizard’s first question and it builds one workflow that stacks them, offering only the analyses every chosen dataset supports. Generated workflows are laid out automatically and carry a note explaining each step.',
        image: {
          file: 'wizard.webp',
          alt: 'The Workflow Wizard’s first question, listing the connectomes to build a workflow on.',
          capture: { open: 'openWizard' },
        },
      },
    ],
    items: [
      {
        kind: 'node',
        date: '2026-09-07',
        title: 'New: `Split Neurons`.',
        body: 'Divide skeletons or meshes into two groups by a rule, with **Carry fields** to bring any column along.',
        demo: 'neuron.splitNeurons',
      },
      {
        kind: 'node',
        date: '2026-09-07',
        title: '**Stack Tables** and **Stack Neurons** take any number of inputs.',
      },
      {
        kind: 'chart',
        date: '2026-09-05',
        title: 'Dendrogram zoom and labels.',
        body: 'Zoom and pan, and rename leaves from an annotation table.',
        demo: 'out.dendrogram/mock.opticlobe/cluster/dendrogram',
      },
      {
        kind: 'node',
        date: '2026-09-05',
        title: '**Neuron Profile** groups by any column.',
        body: 'Including cell type, so a profile can describe a whole type rather than one neuron.',
      },
      {
        kind: 'editor',
        date: '2026-09-06',
        title: 'Examples in the Node Guide.',
        body: 'Every entry has **Open in a workflow** and a **See also** list.',
      },
      {
        kind: 'editor',
        date: '2026-09-06',
        title: 'Dashboard progress.',
        body: 'The Dashboard shows a progress bar while it runs, and **⌘A** selects every node.',
      },
      {
        kind: 'editor',
        date: '2026-09-07',
        title: 'AI assistant modes.',
        body: 'A lean mode and a reasoning mode, and a **Send run values** switch for keeping results out of the conversation.',
      },
      {
        kind: 'changed',
        date: '2026-09-06',
        title: 'Find Neurons with no filter now returns no neurons.',
        body: 'It used to return the whole dataset, which could start a very large query as soon as the node was dropped on the canvas. Add a filter or a region to get neurons back. Saved workflows that relied on the old behaviour will show an empty table.',
      },
      {
        kind: 'changed',
        date: '2026-09-07',
        title: 'Neuron IDs are always text.',
        body: 'Every data source now publishes `neuronId` as text rather than a number. Long CAVE IDs no longer lose digits, and neuPrint and CAVE tables can be stacked together. If you export a table and join it elsewhere, the ID column type has changed.',
      },
    ],
    fixes: [
      'Reloading while in the Dashboard no longer marks results as stale.',
      'Right-clicking the selection rectangle opens the right menu.',
      '**Table from URL** accepts GitHub file links.',
      'Unlit synapses in **Neuron Topology** are drawn with the right transparency.',
      'Collapsed groups show when a member is running or has failed.',
      'Corrected descriptions for BANC and maleCNS.',
    ],
  },
  {
    date: '2026-09-01',
    title: 'Coda is public',
    summary:
      'Coda opens to everyone as a public beta: a node-graph editor for connectome analysis that runs in your browser.',
    highlight: false,
    features: [
      {
        kind: 'editor',
        date: '2026-09-01',
        title: 'Connectome analysis, as a graph you can see',
        body:
          'Wire nodes together to query a connectome, reshape the answer and draw it: partners, paths, influence, morphology and more, over neuPrint, CAVE and CATMAID datasets. Nothing to install; it runs in your browser.\n\n' +
          'New to it? The **Workflow Wizard** builds a first workflow from four questions, the [field guide](./tutorial.html) explains the ideas, and the [node guide](./nodes.html) describes every node.',
        link: { href: './overview.html', label: 'Read the overview' },
      },
    ],
  },
]
