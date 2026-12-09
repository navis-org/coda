/**
 * Review Orphans following an edit announced while it is open (`docs/seam-deorphan-plan.md`,
 * "Following an edit"): a split from the `K` gallery, or the Neuroglancer card's multicut
 * (`data/cave/rootEdits.ts`). **Reads only** — the roots of supervoxels at the server's now.
 *
 * ## Why supervoxels
 *
 * A split cuts the links between supervoxels and never changes one. Every link of a chain
 * (`X → Y`) has contacts, each with a supervoxel on either side: `tipSv` on `X`, `candSv` on `Y`.
 * So a piece has **anchors** — the `candSv` of the link into it (the orphan has none) and the
 * `tipSv` of the link out of it (the parent has none) — and after an edit the part a chain still
 * runs through is the part holding them. A parent is met at its own contact by each chain, so
 * each chain takes the part of a split parent it meets (user, 2026-12-06).
 *
 * ## What is kept
 *
 * `Followed`: the roots announced as retired that some chain was found with, and each anchor's
 * root at its last reading. The last reading wins, so an Undo in the split gallery (which
 * announces the two new roots as retired) reads the anchors back onto the old root, with no loop
 * through earlier follows.
 *
 * ## What it changes
 *
 * `chainNow` is the one derivation of a chain as it stands, read for `Current`, the row and
 * Submit. Everything else stays on the ids the search found: verdicts, rejects, the published
 * tables, Help improve. Those describe the search at the orphan's moment, so a verdict carries
 * over to the followed chain with no rewriting.
 *
 * Headless and pure. The one read, `readRoots`, is in `followEdit.ts` beside Proofread Merges'.
 */

import type { ParamDef } from '../../core/node'
import type { Chain, Link } from './chains'
import { onObject } from './followEdit'
import type { LinkContact } from './parentTables'
import { pathKey } from './pieces'

/** What the card has read of edits: the param `followed`, decoded. */
export interface Followed {
  /** Roots announced as retired that a chain was found with. */
  readonly retired: ReadonlySet<string>
  /** Each anchor supervoxel's root at its last reading; `0` where it is on no object. */
  readonly roots: ReadonlyMap<string, string>
}

/**
 * The card's record of edits followed (`Followed`, as text). **Data**: `Current` names the roots
 * now. Unrecorded, as `merges` is: an undo must not rewind what the server says.
 */
export const FOLLOWED_PARAM: ParamDef = {
  id: 'followed',
  kind: 'string',
  label: 'Edits followed',
  default: '',
  advanced: true,
  internal: true,
  unrecorded: true,
  help: 'Where the pieces of chains edited since the search are now. The card reads this when an edit is made in this tab: a split from the K gallery, or one in a Neuroglancer card.',
}

export const NOTHING_FOLLOWED: Followed = { retired: new Set(), roots: new Map() }

/** The param's text: JSON, `''` for nothing followed. */
export function encodeFollowed(followed: Followed): string {
  if (followed.retired.size === 0) return ''
  return JSON.stringify({
    retired: [...followed.retired].sort(),
    roots: Object.fromEntries([...followed.roots].sort(([a], [b]) => (a < b ? -1 : 1))),
  })
}

/** The param read back; anything it cannot read is nothing followed. */
export function decodeFollowed(raw: unknown): Followed {
  if (typeof raw !== 'string' || raw === '') return NOTHING_FOLLOWED
  try {
    const parsed = JSON.parse(raw) as { retired?: unknown; roots?: unknown }
    const retired = Array.isArray(parsed.retired)
      ? parsed.retired.filter((one): one is string => typeof one === 'string')
      : []
    const roots =
      parsed.roots && typeof parsed.roots === 'object'
        ? Object.entries(parsed.roots).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          )
        : []
    return retired.length > 0
      ? { retired: new Set(retired), roots: new Map(roots) }
      : NOTHING_FOLLOWED
  } catch {
    return NOTHING_FOLLOWED
  }
}

/** Why a followed chain no longer joins its orphan to a parent. */
type BrokenReason =
  /** The piece's contacts went to different parts. */
  | 'parted'
  /** Its contacts are on no object now. */
  | 'gone'
  /** The tables say nothing of its supervoxels (written before they were published). */
  | 'unanchored'
  /**
   * Not current at the server's now, and not an edit this tab followed or this card made
   * (`rootCurrency`): somebody edited it since the chains were found — usually a published set
   * made days ago (`docs/seam-orphan-sets-plan.md`).
   */
  | 'edited'

export interface Broken {
  /** The piece as the search found it. */
  readonly piece: string
  readonly reason: BrokenReason
}

/** A chain as it stands after the edits read, beside the one the search found. */
export type ChainNow = Chain<LinkContact> & {
  /** The path the search found it on (`pathKey`): the key of its verdict. */
  readonly found?: string | undefined
  readonly broken?: Broken | undefined
}

/** The key a chain's verdict is under: the path it was found on, followed or not. */
export const foundKey = (chain: ChainNow): string => chain.found ?? pathKey(chain)

/** A broken chain, in a sentence. */
export function brokenMessage(broken: Broken): string {
  switch (broken.reason) {
    case 'parted':
      return `An edit split ${broken.piece} between its two contacts in this chain, so the chain no longer joins up.`
    case 'gone':
      return `Where ${broken.piece} meets this chain is on no object now.`
    case 'unanchored':
      return `${broken.piece} was edited, and these tables do not say which supervoxels it meets the chain on. Search the orphan again with Find Parent Neurons (its ⟳), or, for a published set, ask for a newer one.`
    case 'edited':
      return `${broken.piece} was edited since these chains were found, so the chain may no longer be right. Search the orphan again with Find Parent Neurons, or, for a published set, ask for a newer one.`
  }
}

/** A broken chain's tag on its row. */
export function brokenLabel(broken: Broken): string {
  return broken.reason === 'edited' ? 'edited since' : 'broken by an edit'
}

/** A piece's anchors: the supervoxels on its side of the link into it and of the link out of it. */
function chainAnchorsOf(chain: Chain<LinkContact>, at: number) {
  const into = at > 0 ? chain.links[at - 1]!.refs.map((ref) => ref.candSv) : []
  const out = at < chain.path.length - 1 ? chain.links[at]!.refs.map((ref) => ref.tipSv) : []
  return { into, out }
}

/** A piece's anchors as one list, the contacts the tables say nothing of left out. */
function anchorSvs(chain: Chain<LinkContact>, at: number): string[] {
  const { into, out } = chainAnchorsOf(chain, at)
  return [...into, ...out].filter((sv): sv is string => sv !== null)
}

/** The anchors of every piece of `chains` whose found id is in `retired`. */
function anchorsOfRetired(
  chains: readonly Chain<LinkContact>[],
  retired: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>()
  for (const chain of chains) {
    chain.path.forEach((id, at) => {
      if (retired.has(id)) for (const sv of anchorSvs(chain, at)) out.add(sv)
    })
  }
  return out
}

/**
 * The chain as it stands after the edits read — **the same object where nothing of it was
 * edited**, so a memo keyed on it holds. A piece whose found id was never retired stays. A retired
 * one takes the root its anchors share now:
 *
 * - the first contact into it whose `candSv` is on a root that also holds the previous piece's
 *   side of that contact and, unless it is the parent, the `tipSv` of a contact out of it;
 * - the orphan, with nothing before it, the root of its first readable contact out.
 *
 * A link keeps only the contacts whose two supervoxels are on its two ends' roots now; one left
 * with none breaks the chain. A piece whose anchors are not all read yet stays as found
 * (Submit's check refuses an outdated root), and so does the chain.
 */
export function chainNow(chain: Chain<LinkContact>, followed: Followed): ChainNow {
  const { retired, roots } = followed
  if (!chain.path.some((id) => retired.has(id))) return chain
  const last = chain.path.length - 1
  const now: string[] = []
  let broken: Broken | undefined
  // A supervoxel's root now: read where its piece was retired, else the piece as found.
  const rootOf = (sv: string | null, at: number): string | undefined =>
    retired.has(chain.path[at]!) ? (sv ? roots.get(sv) : undefined) : chain.path[at]
  for (let at = 0; at <= last; at++) {
    const id = chain.path[at]!
    if (!retired.has(id) || broken) {
      now.push(id)
      continue
    }
    const svs = anchorSvs(chain, at)
    if (svs.length === 0) {
      broken = { piece: id, reason: 'unanchored' }
      now.push(id)
      continue
    }
    // Not read yet (a chain published since the edit): as found until it is.
    if (svs.some((sv) => !roots.has(sv))) return chain
    const outRoots = new Set(
      chainAnchorsOf(chain, at)
        .out.map((sv) => rootOf(sv, at))
        .filter(onObject),
    )
    // The orphan by its first contact out; any other piece by a contact in that also leads on.
    const chosen =
      at === 0
        ? outRoots.values().next().value
        : chain.links[at - 1]!.refs.map((ref) => {
            const root = rootOf(ref.candSv, at)
            const joined = rootOf(ref.tipSv, at - 1) === now[at - 1]
            return onObject(root) && joined && (at === last || outRoots.has(root))
              ? root
              : undefined
          }).find((root) => root !== undefined)
    if (chosen === undefined) {
      const any = svs.some((sv) => onObject(roots.get(sv)))
      broken = { piece: id, reason: any ? 'parted' : 'gone' }
    }
    now.push(chosen ?? id)
  }
  if (!broken && now.every((id, at) => id === chain.path[at])) return chain
  const kept = chain.links.map((link, at) =>
    link.refs.filter(
      (ref) => rootOf(ref.tipSv, at) === now[at] && rootOf(ref.candSv, at + 1) === now[at + 1],
    ),
  )
  const empty = broken ? -1 : kept.findIndex((refs) => refs.length === 0)
  if (empty >= 0) {
    const [from, to] = [chain.path[empty]!, chain.path[empty + 1]!]
    broken = { piece: retired.has(to) ? to : from, reason: 'parted' }
  }
  /*
   * Pieces an edit merged into one root are one piece now, and whatever lay between them is no
   * longer on the way: a root met again cuts the chain back to where it was first met. Two
   * neighbours merged lose the link between them; an orphan merged into its parent, everything.
   */
  const path = [now[0]!]
  const links: Link<LinkContact>[] = []
  chain.links.forEach((link, at) => {
    const to = now[at + 1]!
    const met = broken ? -1 : path.indexOf(to)
    if (met >= 0) {
      path.length = met + 1
      links.length = met
      return
    }
    links.push({ ...link, from: now[at]!, to, refs: broken ? link.refs : kept[at]! })
    path.push(to)
  })
  return {
    ...chain,
    path,
    links,
    parent: path.at(-1)!,
    found: pathKey(chain),
    ...(broken ? { broken } : {}),
  }
}

/**
 * `chainNow`, and then broken as `edited` where a root it now runs through is one `edited` says
 * somebody else changed since the chains were found. A chain already broken stays as it is.
 */
export function chainNowAt(
  chain: Chain<LinkContact>,
  followed: Followed,
  edited: (id: string) => boolean,
): ChainNow {
  const now = chainNow(chain, followed)
  if (now.broken) return now
  const piece = now.path.find(edited)
  return piece === undefined
    ? now
    : { ...now, found: foundKey(now), broken: { piece, reason: 'edited' } }
}

/**
 * What an announcement of `gone` asks for: the found ids of the pieces whose ids, as they stand
 * now, are among them (`retire`), and the anchors of every retired piece of those chains (`read`).
 * Nothing where no chain holds one. **A root in `own` is never followed** (`recordRoots`): the
 * card's own merges retire roots too, and the merge record follows those already.
 */
export function affectedBy(
  chains: readonly Chain<LinkContact>[],
  followed: Followed,
  gone: readonly string[],
  own: ReadonlySet<string>,
): { readonly retire: string[]; readonly read: string[] } {
  const announced = new Set(gone.filter((root) => !own.has(root)))
  const retire = new Set<string>()
  const hit: Chain<LinkContact>[] = []
  // A piece is hit where an announced root holds it now: its last reading's root, or — never
  // retired — its own id. Read by anchor, not by `chainNow`'s path, so a broken chain (whose path
  // keeps the found ids) is found again by the Undo that announces its two parts.
  const holds = (chain: Chain<LinkContact>, at: number): boolean => {
    const id = chain.path[at]!
    if (!followed.retired.has(id)) return announced.has(id)
    return anchorSvs(chain, at).some((sv) => announced.has(followed.roots.get(sv) ?? id))
  }
  for (const chain of chains) {
    const ids = chain.path.filter((_, at) => holds(chain, at))
    if (ids.length === 0) continue
    for (const id of ids) retire.add(id)
    hit.push(chain)
  }
  const read = anchorsOfRetired(hit, new Set([...followed.retired, ...retire]))
  return { retire: [...retire], read: [...read] }
}

/** The anchors of retired pieces no reading has covered: chains published since the edit. */
export function unreadAnchors(
  chains: readonly Chain<LinkContact>[],
  followed: Followed,
): string[] {
  return [...anchorsOfRetired(chains, followed.retired)].filter((sv) => !followed.roots.has(sv))
}

/**
 * `before` with a reading added, and what it changed — or no `next` where nothing should be
 * written: an announcement (`retire` given) that moved no chain. A reading with nothing retired
 * (`unreadAnchors`') always lands, and is not counted.
 *
 * **A suggested edit retires only what its readings show gone**: an id stays where none of its
 * pieces' anchors was read on another root. A Neuroglancer layer swapped by hand reads back onto
 * the same roots, so it retires nothing — and so breaks no chain whose tables carry no
 * supervoxels (`unanchored`), which only a certain edit (the split gallery's) can.
 */
export function followReading(
  chains: readonly Chain<LinkContact>[],
  before: Followed,
  announced: readonly string[],
  readings: ReadonlyMap<string, string>,
  certain: boolean,
): { readonly next: Followed | undefined; readonly changed: number; readonly broken: number } {
  const retire = certain ? announced : announced.filter((id) => goneBy(chains, id, readings))
  const after = withReadings(before, retire, readings)
  if (announced.length === 0) return { next: after, changed: 0, broken: 0 }
  const changes = followChanges(chains, before, after)
  return { next: changes.changed > 0 ? after : undefined, ...changes }
}

/** Whether some piece found as `id` has an anchor read on another root (or none): `id` is gone. */
function goneBy(
  chains: readonly Chain<LinkContact>[],
  id: string,
  readings: ReadonlyMap<string, string>,
): boolean {
  return chains.some((chain) =>
    chain.path.some(
      (one, at) =>
        one === id &&
        anchorSvs(chain, at).some((sv) => {
          const root = readings.get(sv)
          return root !== undefined && root !== id
        }),
    ),
  )
}

/**
 * What a new reading changed: the chains that stand otherwise than before (their ids, or whether
 * they are broken), and how many of them it broke.
 */
export function followChanges(
  chains: readonly Chain<LinkContact>[],
  before: Followed,
  after: Followed,
): { readonly changed: number; readonly broken: number } {
  let changed = 0
  let broken = 0
  for (const chain of chains) {
    const one = chainNow(chain, before)
    const two = chainNow(chain, after)
    if (one === two) continue
    if (pathKey(one) === pathKey(two) && one.broken?.reason === two.broken?.reason) continue
    changed += 1
    if (two.broken) broken += 1
  }
  return { changed, broken }
}

/** `followed` with more retired roots and readings; the readings given win. */
export function withReadings(
  followed: Followed,
  retire: readonly string[],
  readings: ReadonlyMap<string, string>,
): Followed {
  return {
    retired: new Set([...followed.retired, ...retire]),
    roots: new Map([...followed.roots, ...readings]),
  }
}
