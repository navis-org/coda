/**
 * Which published set a loader card is pointed at: the `Suggestions` address and the `Set` picked
 * out of its index, what is wrong with the pair, and the manifest they name. Shared by the two
 * loaders, `seam:loadMergeCandidates` and `seam:loadParents` (`docs/seam-orphan-sets-plan.md`),
 * which read one directory layout and differ only in the kind of manifest they take (`SetKind`).
 *
 * Two surfaces ask the same question: `validate` through the edit-time peek, `evaluate` by
 * reading the address afresh.
 */

import type { IndexEntry, SetKind, SuggestionIndex } from './suggestionIndex'
import {
  NEITHER,
  entryById,
  fetchJson,
  entryLabel,
  manifestKind,
  parseSuggestionIndex,
  peekSuggestions,
  suggestionsAddress,
} from './suggestionIndex'

/** What each kind is called, and the loader that reads it. */
const KINDS: Record<SetKind, { readonly noun: string; readonly loader: string }> = {
  merge: { noun: 'a set of merge candidates', loader: 'Load Merge Candidates' },
  parents: { noun: 'a set of parent chains', loader: 'Load Parent Neurons' },
}

/** "That is a set of parent chains; read it with Load Parent Neurons." */
function wrongKind(found: SetKind): string {
  return `That is ${KINDS[found].noun}; read it with ${KINDS[found].loader}.`
}

/**
 * An index entry of the other kind. An entry naming no `kind` is a merge set, so a set of parent
 * chains listed without one says how to fix the index, or the two loaders would each send the
 * reader to the other.
 */
function wrongEntry(entry: IndexEntry): string {
  return (
    `The directory's index lists “${entry.id}” as ${KINDS[entry.kind].noun}; read it with ` +
    `${KINDS[entry.kind].loader}.` +
    (entry.kind === 'merge'
      ? ` If it is a set of parent chains, its entry in the index needs \`"kind": "parent-chains"\`.`
      : '')
  )
}

/** The index's sets this loader reads. */
function setsOfKind(index: SuggestionIndex, kind: SetKind): IndexEntry[] {
  return index.sets.filter((entry) => entry.kind === kind)
}

/** `Set`'s options: the peeked directory's sets of this kind, none until the peek lands. */
export function setOptions(url: unknown, kind: SetKind): { value: string; label: string }[] {
  const peek = peekSuggestions(String(url))
  if (peek.state !== 'index') return []
  return setsOfKind(peek.index, kind).map((entry) => ({
    value: entry.id,
    label: entryLabel(entry),
  }))
}

/**
 * What is wrong with the pair, as sentences for the card.
 *
 * A `pending` peek says nothing: a card that has not finished looking is not a card with a
 * problem. Every other state has one sentence, and both surfaces say it.
 */
export function setAddressIssues(params: Record<string, unknown>, kind: SetKind): string[] {
  const url = String(params.url).trim()
  if (!url) {
    return ['Paste the address of a directory of sets, or of one set’s manifest.']
  }
  if (!/^https?:\/\//i.test(url)) return ['`Suggestions` must be an http or https address.']
  const chosen = String(params.set).trim()
  const peek = peekSuggestions(url)
  if (peek.state === 'failed') return [`That address could not be read: ${peek.why}`]
  if (peek.state === 'single') {
    if (peek.kind !== kind) return [wrongKind(peek.kind)]
    return chosen
      ? ['That address is one set’s manifest, so `Set` has nothing to choose from. Clear it.']
      : []
  }
  if (peek.state !== 'index') return []
  if (!chosen) return [pickOneSet(peek.index, kind)]
  const entry = entryById(peek.index, chosen)
  if (!entry)
    return [`That directory has no set called “${chosen}”. ${pickOneSet(peek.index, kind)}`]
  return entry.kind === kind ? [] : [wrongEntry(entry)]
}

/** The one sentence both surfaces say when a directory needs a set chosen out of it. */
function pickOneSet(index: SuggestionIndex, kind: SetKind): string {
  const sets = setsOfKind(index, kind)
  if (sets.length === 0)
    return `That directory lists no sets of this kind (${KINDS[kind].noun}).`
  return `Choose one of its sets in \`Set\`: ${sets.map((s) => s.id).join(', ')}.`
}

/**
 * The manifest the two controls name — the address itself, or the set chosen out of its index —
 * read: its address and its JSON, of this loader's kind. Each loader parses its own fields from
 * it, so the manifest is fetched once a run.
 *
 * `evaluate` may fetch, so this does not go through the edit-time peek — it reads the address
 * afresh. Both ask the same question of the same document (`sets`, or a manifest's kind), and a
 * run that disagreed with the card would be reading a directory that changed under it.
 *
 * **It refuses an empty address itself**, because `validate` is advice: nothing stops a run with
 * the field cleared, and `fetchText('')` refetches the app's own page.
 */
export async function chosenManifest(
  raw: string,
  set: string,
  kind: SetKind,
  signal: AbortSignal | undefined,
): Promise<{ url: string; json: unknown }> {
  const chosen = set.trim()
  if (!suggestionsAddress(raw)) {
    throw new Error('No address. Paste the address of a directory of sets, or of one set.')
  }
  const read = await fetchJson(raw, signal)
  const { url } = read
  const root = (read.json ?? {}) as Record<string, unknown>
  // A single set's manifest: read where it is, and say so if a set was named as well, since a
  // card quietly ignoring one of its own controls is worse than one that refuses.
  if (!Array.isArray(root.sets)) {
    const found = manifestKind(root)
    if (!found) throw new Error(NEITHER(url))
    if (found !== kind) throw new Error(`${url}: ${wrongKind(found)}`)
    if (chosen) {
      throw new Error(
        `${url} is one set's manifest, so there is nothing for \`Set\` to choose. Clear it, or ` +
          `point \`Suggestions\` at a directory's index.`,
      )
    }
    return read
  }
  const index = parseSuggestionIndex(read.json, url)
  if (!chosen) throw new Error(pickOneSet(index, kind))
  const entry = entryById(index, chosen)
  if (!entry) {
    throw new Error(`That directory has no set called “${chosen}”. ${pickOneSet(index, kind)}`)
  }
  if (entry.kind !== kind) throw new Error(wrongEntry(entry))
  const manifest = await fetchJson(new URL(entry.path, url).toString(), signal)
  // The index says what kind of set an entry is; the manifest is asked too, so an index that is
  // wrong about one is refused in a sentence rather than failing on a missing field.
  const found = manifestKind((manifest.json ?? {}) as Record<string, unknown>)
  if (found && found !== kind) {
    throw new Error(
      `${manifest.url} is ${KINDS[found].noun}, but the directory's index lists “${entry.id}” as ` +
        `${KINDS[kind].noun}. Its entry in the index needs ` +
        (found === 'parents' ? '`"kind": "parent-chains"`' : 'no `kind`') +
        `; until then, read it by pasting its manifest's address into ${KINDS[found].loader}.`,
    )
  }
  return manifest
}

/**
 * "This set does not match its own manifest: chains says 99 and 3 were read" — the failure a
 * reader could not otherwise see (a half-replaced upload, two runs' files in one directory), for
 * both loaders. Undefined where every count agrees.
 */
export function manifestCountsWarning(
  seen: readonly (readonly [what: string, said: number, got: number])[],
  commit: string,
): string | undefined {
  const off = seen.filter(([, said, got]) => said !== got)
  if (off.length === 0) return undefined
  return (
    `This set does not match its own manifest: ` +
    off.map(([what, said, got]) => `${what} says ${said} and ${got} were read`).join(', ') +
    `. The manifest is from SEAM commit ${commit}; the files beside it may be from another run.`
  )
}
