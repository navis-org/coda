/**
 * The Eye Check card (`seam:eyeCheck`, `packs/seam/eyeCheckNode.ts`): the question, the answers,
 * the list of items, and the keys. What the file says and what a verdict writes are
 * `packs/seam/eyeCheck.ts`'; this draws them and writes through the node's params.
 *
 * **Keys move, buttons stay** (the review cards' rule): an answer key gives the verdict and moves
 * on to the next item without one; a click on an answer gives it and leaves the reader where they
 * are. A press is one `setParams`, so one undo step for the verdict; the move rides along, the
 * cursor being `unrecorded`.
 *
 * **Time on screen is the card's own**: held for the item shown, added to over visits, and
 * written with each verdict (`seconds`). What is not yet attached to a verdict lives only here.
 *
 * **An item file is loaded only into an empty card** — from a link on a press, a dropped file or
 * pasted text. Once a check is loaded there is nothing to replace it with: swapping the file under
 * the verdicts already given is how a check in progress would be lost.
 */

import type { DragEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { errorMessage } from '../../core/errors'
import type { FetchableRef } from '../../data/share/fragment'
import { SHARE_PREFIX, parseShareFragment } from '../../data/share/fragment'
import { resolveShareRef, shareTarget } from '../../data/share/resolve'
import type { EyeCheck, ItemVerdict } from '../../packs/seam/eyeCheck'
import {
  CHOICE_COLOURS,
  decodeEyeVerdicts,
  encodeEyeVerdicts,
  eyeVerdictsTable,
  judgedCount,
  nextUnjudged,
  readEyeCheck,
  restoreEyeVerdict,
  withEyeNote,
  withEyeVerdict,
} from '../../packs/seam/eyeCheck'
import { checkOf, cursorItem } from '../../packs/seam/eyeCheckNode'
import { useGraphStore } from '../../store/graphStore'
import { IssueText } from '../IssueText'
import { copyText, downloadCsv, exportBaseName, tableToCsv, tableToCsvParts } from '../export'
import type { NodeBodyProps } from '../nodes/nodeBodies'
import { codeKeys, shortcutKeys } from '../shortcuts'
import { useThemeMode } from '../useThemeMode'
import { seriesColor } from '../../style/colors'
import type { EyeCheckKey } from '../../data/neuroglancer/frameMessage'

import { useEyeCheckKeys } from './eyeCheckKeys'

/** One verdict given here, for `U`: the item and what it held before. */
interface Given {
  readonly id: string
  readonly previous: ItemVerdict | undefined
}

/**
 * The verdicts given while the card is on screen, by node: `U` takes them back newest first. Per
 * node rather than per mounted surface, since a key goes to the card's newest surface and its Undo
 * button may be pressed on another — and an overlay closing must not take the list with it. Kept
 * while any surface of the card is mounted (`surfaces`), dropped with the last.
 */
const givenByNode = new Map<string, Given[]>()
const surfaces = new Map<string, number>()
function givenOn(nodeId: string): Given[] {
  let given = givenByNode.get(nodeId)
  if (!given) givenByNode.set(nodeId, (given = []))
  return given
}
function useGivenKept(nodeId: string): void {
  useEffect(() => {
    surfaces.set(nodeId, (surfaces.get(nodeId) ?? 0) + 1)
    return () => {
      const left = (surfaces.get(nodeId) ?? 1) - 1
      if (left > 0) return void surfaces.set(nodeId, left)
      surfaces.delete(nodeId)
      givenByNode.delete(nodeId)
    }
  }, [nodeId])
}

export function EyeCheckBody({ node, compact, setParam, onError }: NodeBodyProps) {
  const read = checkOf(node.params['items'])
  if ('refusal' in read) {
    return <EmptyCard node={node} onError={onError} refusal={read.refusal} />
  }
  return (
    <CheckCard
      check={read.check}
      node={node}
      compact={compact}
      setParam={setParam}
      onError={onError}
    />
  )
}

function CheckCard({
  check,
  node,
  compact,
  setParam,
  onError,
}: Pick<NodeBodyProps, 'node' | 'compact' | 'setParam' | 'onError'> & { check: EyeCheck }) {
  const setParams = useGraphStore((s) => s.setParams)
  const graphName = useGraphStore((s) => s.graph.meta?.name)
  const verdictsText = String(node.params['verdicts'] ?? '')
  const verdicts = useMemo(() => decodeEyeVerdicts(verdictsText), [verdictsText])
  const item = cursorItem(check, node.params['item'])
  const index = check.items.indexOf(item)
  const own = verdicts.get(item.id)
  const showHidden = node.params['showHidden'] === true
  const hasHidden = check.items.some((one) => one.hidden.size > 0)

  /*
   * Time on screen: when the item shown now was shown, and what earlier visits left unattached.
   * Read and written only in handlers, never drawn, so refs rather than state.
   */
  const shownAt = useRef(Date.now())
  const unattached = useRef(new Map<string, number>())
  const shownId = useRef(item.id)
  useEffect(() => {
    if (shownId.current === item.id) return
    const left = shownId.current
    unattached.current.set(
      left,
      (unattached.current.get(left) ?? 0) + (Date.now() - shownAt.current) / 1000,
    )
    shownId.current = item.id
    shownAt.current = Date.now()
  }, [item.id])
  /** The time spent on the item shown, taken: written with a verdict and started again. */
  const takeSeconds = () => {
    const seconds =
      (unattached.current.get(item.id) ?? 0) + (Date.now() - shownAt.current) / 1000
    unattached.current.delete(item.id)
    shownAt.current = Date.now()
    return seconds
  }

  useGivenKept(node.id)
  // The note being written, and for which item: a move leaves it unwritten.
  const [noting, setNoting] = useState<{ readonly id: string; readonly text: string }>()

  const judge = (value: string, moveOn: boolean) => {
    const next = withEyeVerdict(verdicts, item.id, {
      verdict: value,
      at: new Date().toISOString(),
      seconds: takeSeconds(),
    })
    givenOn(node.id).push({ id: item.id, previous: own })
    const after = moveOn ? nextUnjudged(check, next, index) : undefined
    setParams(node.id, {
      verdicts: encodeEyeVerdicts(next),
      ...(after !== undefined ? { item: check.items[after]!.id } : {}),
    })
  }
  const go = (to: number) => {
    const target = check.items[(to + check.items.length) % check.items.length]
    // `setParam`, the one write that honours `unrecorded`: a move is no undo step.
    if (target) setParam('item', target.id)
  }
  const undo = () => {
    const last = givenOn(node.id).pop()
    if (!last) return
    setParams(node.id, {
      verdicts: encodeEyeVerdicts(restoreEyeVerdict(verdicts, last.id, last.previous)),
      item: last.id,
    })
  }
  const saveNote = (text: string) => {
    setParams(node.id, { verdicts: encodeEyeVerdicts(withEyeNote(verdicts, item.id, text)) })
    setNoting(undefined)
  }

  const choiceCodes = check.choices.flatMap((choice) => (choice.code ? [choice.code] : []))
  useEyeCheckKeys(node.id, choiceCodes, (key: EyeCheckKey) => {
    if ('choice' in key) {
      // The choice that took that key, whichever position it has in the file.
      const answer = check.choices.find((one) => one.code === key.choice)
      if (answer) judge(answer.value, true)
      return
    }
    switch (key.action) {
      case 'next':
        return go(index + 1)
      case 'previous':
        return go(index - 1)
      case 'undo':
        return undo()
      case 'note':
        return openNote()
    }
  })

  /*
   * The current row in view, where it is not already — by moving the list alone. `scrollIntoView`
   * scrolls every scrollable ancestor too, and on a canvas card that scrolled the question and the
   * answers out of the card.
   */
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const box = list.current
    const row = box?.querySelector<HTMLElement>('[data-current="yes"]')
    if (!box || !row) return
    const top = row.offsetTop
    const bottom = top + row.offsetHeight
    if (top < box.scrollTop) box.scrollTop = top
    else if (bottom > box.scrollTop + box.clientHeight)
      box.scrollTop = bottom - box.clientHeight
  }, [item.id])

  const mode = useThemeMode()
  const judged = judgedCount(check, verdicts)
  const firstOpen = nextUnjudged(check, verdicts, -1)
  const labelOf = (value: string | undefined) =>
    check.choices.find((one) => one.value === value)?.label ?? value

  // Each answer's colour: the chart palette's slot the file chose for it (`chooseColours`).
  const colourOf = new Map(
    check.choices.map((choice) => [
      choice.value,
      seriesColor(CHOICE_COLOURS.indexOf(choice.colour), mode),
    ]),
  )
  const table = () => eyeVerdictsTable(check, verdicts)
  const answerKeys = choiceCodes.map((code) => codeKeys(code))
  const openNote = () => setNoting({ id: item.id, text: own?.note ?? '' })

  return (
    <div className="eye-check nodrag" data-compact={compact ? 'yes' : 'no'}>
      <div className="eye-check__head">
        <span className="eye-check__name" title={check.name}>
          {check.name}
        </span>
        <span className="eye-check__progress" title="Items with a verdict">
          {judged} / {check.items.length}
        </span>
        <button
          type="button"
          className="btn btn--ghost"
          disabled={firstOpen === undefined}
          onClick={() => firstOpen !== undefined && go(firstOpen)}
          title="The first item without a verdict"
        >
          First open
        </button>
      </div>
      <ProgressStrip
        check={check}
        verdicts={verdicts}
        current={index}
        colourOf={colourOf}
        labelOf={labelOf}
        onGo={go}
      />
      <p className="eye-check__question">{check.question}</p>
      <div className="eye-check__item">
        <span className="eye-check__id">{item.id}</span>
        {item.caption && <span className="eye-check__caption">{item.caption}</span>}
      </div>
      <div className="eye-check__choices" role="group" aria-label="Answers">
        {check.choices.map((choice) => {
          const key = choice.code ? codeKeys(choice.code) : undefined
          return (
            <button
              key={choice.value}
              type="button"
              className="btn eye-check__choice"
              aria-pressed={own?.verdict === choice.value}
              onClick={() => judge(choice.value, false)}
              title={
                key
                  ? `${choice.label}. Key: ${key}, which also moves on to the next item without a verdict.`
                  : choice.label
              }
            >
              <span
                className="legend__swatch eye-check__swatch"
                style={{ background: colourOf.get(choice.value) }}
                aria-hidden="true"
              />
              {key ? `${choice.label} (${key})` : choice.label}
            </button>
          )
        })}
      </div>
      <div className="eye-check__tools">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={undo}
          title="Take back the last verdict given here, and go back to its item"
        >
          Undo ({shortcutKeys('eye-check-undo')})
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={openNote}
          title="Write a note on this item"
        >
          Note ({shortcutKeys('eye-check-note')})
        </button>
        {hasHidden && (
          <button
            type="button"
            className="btn btn--ghost"
            aria-pressed={showHidden}
            onClick={() => setParam('showHidden', !showHidden)}
            title="Draw the items’ hidden layers too"
          >
            Hidden layers
          </button>
        )}
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => setParam('recentre', Number(node.params['recentre'] ?? 0) + 1)}
          title="The camera back to where this item opens"
        >
          Back to start
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() =>
            void copyText(tableToCsv(table())).catch((e: unknown) => onError(errorMessage(e)))
          }
          title="The verdicts as CSV, to paste into a chat"
        >
          Copy CSV
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() =>
            downloadCsv(
              tableToCsvParts(table()),
              `${exportBaseName(graphName, check.name || 'eye check')}-verdicts.csv`,
            )
          }
          title="The verdicts as a CSV file"
        >
          Download CSV
        </button>
      </div>
      {noting?.id === item.id && (
        <NoteField
          key={item.id}
          initial={noting.text}
          onSave={saveNote}
          onLeave={() => setNoting(undefined)}
        />
      )}
      <ol className="eye-check__list nowheel" ref={list}>
        {check.items.map((one, at) => {
          const record = verdicts.get(one.id)
          return (
            <li key={one.id} data-current={at === index ? 'yes' : 'no'}>
              <button type="button" className="eye-check__row" onClick={() => go(at)}>
                <span className="eye-check__id">{one.id}</span>
                <span className="eye-check__caption">{one.caption ?? ''}</span>
                <span className="eye-check__verdict">{labelOf(record?.verdict) ?? ''}</span>
                {record?.note && (
                  <span className="eye-check__noted" title={record.note}>
                    ✎
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>
      <p className="eye-check__legend">
        {answerKeys.length > 0 && `${answerKeys.join(' ')} answer · `}
        {shortcutKeys('eye-check-next')}/{shortcutKeys('eye-check-previous')} next/previous ·{' '}
        {shortcutKeys('eye-check-undo')} undo · {shortcutKeys('eye-check-note')} note
      </p>
    </div>
  )
}

/** How many cells a row of the progress strip holds before it wraps. */
const STRIP_ROW = 100

/**
 * One cell per item, in file order: grey until it has a verdict, then that answer's colour. The
 * current item is outlined; a click goes to an item, as a row of the list does.
 */
function ProgressStrip({
  check,
  verdicts,
  current,
  colourOf,
  labelOf,
  onGo,
}: {
  check: EyeCheck
  verdicts: ReadonlyMap<string, ItemVerdict>
  current: number
  colourOf: ReadonlyMap<string, string>
  labelOf: (value: string | undefined) => string | undefined
  onGo: (index: number) => void
}) {
  // One row up to a hundred items, then more rows of a hundred, so a cell stays wide enough to see.
  const columns = Math.min(check.items.length, STRIP_ROW)
  return (
    <div
      className="eye-check__strip"
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gap: columns <= 80 ? 2 : 1,
      }}
      role="group"
      aria-label="Progress"
    >
      {check.items.map((one, at) => {
        const verdict = verdicts.get(one.id)?.verdict
        const colour = verdict === undefined ? undefined : colourOf.get(verdict)
        const said = `${one.id}: ${verdict ? labelOf(verdict) : 'no verdict'}`
        return (
          <button
            key={one.id}
            type="button"
            className="eye-check__cell"
            // The list is the keyboard's way through the items; a hundred tab stops are not.
            tabIndex={-1}
            data-current={at === current ? 'yes' : 'no'}
            // An answer this file does not offer (one given under an earlier version of it):
            // answered all the same, so not the grey of no answer.
            data-judged={verdict === undefined ? undefined : colour ? 'yes' : 'other'}
            style={colour ? { background: colour } : undefined}
            title={said}
            aria-label={said}
            onClick={() => onGo(at)}
          />
        )
      })}
    </div>
  )
}

/** The note on the item shown: Enter saves, Esc leaves. */
function NoteField({
  initial,
  onSave,
  onLeave,
}: {
  initial: string
  onSave: (text: string) => void
  onLeave: () => void
}) {
  const [text, setText] = useState(initial)
  return (
    <input
      className="field eye-check__note"
      autoFocus
      value={text}
      placeholder="A note on this item. Enter saves, Esc leaves."
      aria-label="Note"
      // Esc is the field's: an open overlay leaves the press to it (`useOverlayEscape`).
      data-owns-escape
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          onSave(text)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onLeave()
        }
      }}
    />
  )
}

/** No readable check: where it would come from, and why the one there is refused. */
function EmptyCard({
  node,
  onError,
  refusal,
}: Pick<NodeBodyProps, 'node' | 'onError'> & { refusal: string }) {
  const setParams = useGraphStore((s) => s.setParams)
  const [url, setUrl] = useState(String(node.params['itemsUrl'] ?? ''))
  const [pasted, setPasted] = useState('')
  const [loading, setLoading] = useState(false)
  const target = useMemo(() => linkTarget(url), [url])

  /** Take a file's text where it reads as a check; say why where it does not. */
  const take = (text: string, from?: string) => {
    const parsed = readEyeCheck(text)
    if ('refusal' in parsed) return onError(parsed.refusal)
    setParams(node.id, { items: text, ...(from !== undefined ? { itemsUrl: from } : {}) })
  }
  const load = async () => {
    if (!target.ref) return onError(target.why)
    setLoading(true)
    try {
      take(await resolveShareRef(target.ref), url.trim())
    } catch (error) {
      // A gist is read as a share link is: its one file, or the one ending `.coda.json`. Said in
      // those words, since the reader's refusal speaks of workflows.
      onError(
        target.ref.kind === 'gist'
          ? `Could not read an item file from that gist: a gist link reads the gist's only file, or the one whose name ends in .coda.json. (${errorMessage(error)})`
          : errorMessage(error),
      )
    } finally {
      setLoading(false)
    }
  }
  const drop = (event: DragEvent) => {
    const file = event.dataTransfer.files[0]
    if (!file) return
    event.preventDefault()
    void file.text().then(
      (text) => take(text),
      (error: unknown) => onError(errorMessage(error)),
    )
  }

  return (
    <div
      className="eye-check eye-check--empty nodrag"
      onDragOver={(event) => event.preventDefault()}
      onDrop={drop}
    >
      <div className="list-body__foot list-body__foot--empty">
        <IssueText message={refusal} />
      </div>
      <div className="eye-check__load">
        <input
          className="field eye-check__url"
          value={url}
          placeholder="https://…, gh://…, gs://…"
          aria-label="Item file link"
          onChange={(event) => setUrl(event.target.value)}
        />
        <button
          type="button"
          className="btn"
          disabled={!target.ref || loading}
          onClick={() => void load()}
          title={target.ref ? `Read the item file from ${target.host}` : target.why}
        >
          {loading ? 'Loading…' : target.ref ? `Load from ${target.host}` : 'Load'}
        </button>
      </div>
      <textarea
        className="field field--area field--mono eye-check__paste"
        value={pasted}
        placeholder="…or paste an item file here, or drop one on the card."
        aria-label="Item file text"
        onChange={(event) => setPasted(event.target.value)}
      />
      <button
        type="button"
        className="btn"
        disabled={!pasted.trim()}
        onClick={() => take(pasted)}
      >
        Use pasted text
      </button>
    </div>
  )
}

type LinkTarget =
  | { ref: FetchableRef; host: string; why?: undefined }
  | { ref?: undefined; host?: undefined; why: string }

/** Where a typed link points, as share links read and name one: a gist, a bucket or a site. */
function linkTarget(url: string): LinkTarget {
  const text = url.trim()
  if (!text) return { why: 'Type the link to an item file.' }
  try {
    const ref = parseShareFragment(`${SHARE_PREFIX}${text}`)
    // A link that is its own content (`json`, `packed`) names no file to read.
    if (ref.kind !== 'gist' && ref.kind !== 'gcs' && ref.kind !== 'https')
      return { why: 'An item file link starts https://, gh:// or gs://.' }
    return { ref, host: shareTarget(ref).label }
  } catch (error) {
    return { why: errorMessage(error) }
  }
}
