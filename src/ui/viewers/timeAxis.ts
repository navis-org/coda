/**
 * Ticks for an axis of `time` (epoch ms, UTC): calendar steps rather than round numbers of
 * milliseconds — milliseconds, whole seconds, minutes, hours, days, Monday-started weeks, months and
 * years — each labelled only as finely as its step needs (`2024`, `2024-06`, `2024-06-03`,
 * `06-03 14:00`, `14:00:30`), in the ISO order the table's cells are written in (`isoTime`). A clock
 * alone does not say which day, so the first tick of a sub-day axis carries the date. Pure, so it is
 * tested without a browser.
 */

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A step: fixed milliseconds, or a whole number of months (a month or a year has no fixed length). */
type Step = { readonly ms: number } | { readonly months: number }

const STEPS: readonly Step[] = [
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500].map((ms) => ({ ms })),
  ...[1, 2, 5, 10, 15, 30].map((s) => ({ ms: s * SECOND })),
  ...[1, 2, 5, 10, 15, 30].map((m) => ({ ms: m * MINUTE })),
  ...[1, 2, 3, 6, 12].map((h) => ({ ms: h * HOUR })),
  { ms: DAY },
  { ms: 2 * DAY },
  { ms: 7 * DAY },
  { ms: 14 * DAY },
  ...[1, 2, 3, 6, 12, 24, 60, 120, 240, 600, 1200].map((months) => ({ months })),
]

/** Roughly how long a step is, for choosing one: a month is a twelfth of a 365.25-day year. */
function length(step: Step): number {
  return 'ms' in step ? step.ms : (step.months * 365.25 * DAY) / 12
}

interface TimeAxis {
  readonly ticks: number[]
  readonly labels: string[]
}

/**
 * The ticks inside `[min, max]` — the finest calendar step that gives at most `count` of them —
 * and their labels, as fine as that step needs. A window no wider than a millisecond is one point
 * (the viewer pads a lone X by half a millisecond each way), labelled as the whole time.
 */
export function timeTicks(domain: { min: number; max: number }, count = 5): TimeAxis {
  const { min, max } = domain
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { ticks: [], labels: [] }
  if (!(max - min > 1)) {
    // A whole millisecond inside the window where there is one, so the tick is on the plot.
    const mid = Math.round((min + max) / 2)
    const at = mid >= min && mid <= max ? mid : Math.ceil(min) <= max ? Math.ceil(min) : min
    // The whole time, as `isoTime` writes it but any year: a bare date at midnight.
    const whole = (ms: number) =>
      ms % DAY === 0
        ? dateOf(ms)
        : `${dateOf(ms)} ${clockAt(ms % SECOND === 0 ? SECOND : 0)(ms)}`
    return { ticks: [at], labels: [whole(at)] }
  }
  // The finest step whose ticks *in this window* number two to `count` — counted, not the span
  // divided, since `count` steps across hold `count` or `count + 1` by where the window starts.
  // Calendar steps grow by up to 2.5×, so a window can fall between two that give too many and
  // too few; then the finest giving two to `count + 1`, and failing that the most ticks a step
  // gives within `count + 1` — one tick is no scale, but none is worse.
  const placed = STEPS.map((s) =>
    (max - min) / length(s) <= count + 2 ? ticksOf(s, min, max).length : Infinity,
  )
  const within = (most: number) =>
    STEPS.findIndex((_, i) => placed[i]! >= 2 && placed[i]! <= most)
  let index = within(count)
  if (index < 0) index = within(count + 1)
  if (index < 0) {
    for (let i = 0; i < STEPS.length; i++) {
      if (placed[i]! <= count + 1 && (index < 0 || placed[i]! > placed[index]!)) index = i
    }
  }
  const step = index >= 0 && placed[index]! > 0 ? STEPS[index]! : centuries(max - min, count)
  const ticks = ticksOf(step, min, max)
  const gap = length(step)
  const spell = spelling(gap)
  // A sub-minute tick says which day it is on where the axis starts and wherever it crosses
  // midnight; a clock alone does not. (Minute ticks already carry the day of the month.)
  const dated = (ms: number) => `${dateOf(ms)} ${clockAt(gap)(ms)}`
  const labels = ticks.map((t, i) =>
    gap < DAY && (i === 0 || (gap < MINUTE && dayOf(t) !== dayOf(ticks[i - 1]!)))
      ? dated(t)
      : spell(t),
  )
  return { ticks, labels }
}

/** A step's ticks inside `[min, max]`. */
function ticksOf(step: Step, min: number, max: number): number[] {
  const ticks: number[] = []
  if ('months' in step) {
    // From the month the window starts in, every `months` months counted from year 0, so a
    // 3-month step lands on January, April, July and October.
    const first = new Date(min)
    let index = first.getUTCFullYear() * 12 + first.getUTCMonth()
    index = Math.ceil(index / step.months) * step.months
    for (let at = monthStart(index); at <= max; at = monthStart((index += step.months))) {
      if (at >= min) ticks.push(at)
    }
  } else {
    // A week or a fortnight is counted in whole steps from a Monday (1970-01-05), so a fortnight's
    // ticks stay on the same Mondays while the window pans; anything else on a multiple of itself.
    const phase = step.ms >= 7 * DAY ? EPOCH_MONDAY : 0
    const start = Math.ceil((min - phase) / step.ms) * step.ms + phase
    for (let at = start; at <= max; at += step.ms) ticks.push(at)
  }
  return ticks
}

/** 1970-01-05, the first Monday after the epoch: the phase of week and fortnight ticks. */
const EPOCH_MONDAY = 4 * DAY

function dayOf(ms: number): number {
  return Math.floor(ms / DAY)
}

/** Past the longest step: whole multiples of a century, so a span of millennia stays `count` ticks. */
function centuries(span: number, count: number): Step {
  return { months: 1200 * Math.ceil(span / count / length({ months: 1200 })) }
}

function monthStart(index: number): number {
  const date = new Date(0)
  date.setUTCFullYear(Math.floor(index / 12), ((index % 12) + 12) % 12, 1)
  return date.getTime()
}

/**
 * How a step's ticks are spelled: years, months, days, minutes, seconds or milliseconds. Built from
 * the date's parts, not by cutting `toISOString`, which writes a year past 9999 as `+010000`.
 */
function spelling(gap: number): (ms: number) => string {
  if (gap >= 360 * DAY) return (ms) => yearOf(new Date(ms))
  if (gap >= 28 * DAY) return (ms) => dateOf(ms).slice(0, -3)
  if (gap >= DAY) return dateOf
  // Minutes carry the day of the month, which a whole day of them crosses; finer steps do not.
  if (gap >= MINUTE) return (ms) => `${dateOf(ms).slice(-5)} ${clockAt(gap)(ms)}`
  return clockAt(gap)
}

/** The time of day, to a sub-day step's precision: `14:00`, `14:00:30` or `14:00:30.250`. */
function clockAt(gap: number): (ms: number) => string {
  if (gap >= MINUTE) return (ms) => clockOf(ms, 2)
  if (gap >= SECOND) return (ms) => clockOf(ms, 3)
  return (ms) => `${clockOf(ms, 3)}.${pad(new Date(ms).getUTCMilliseconds(), 3)}`
}

function yearOf(date: Date): string {
  const year = date.getUTCFullYear()
  return year < 0 ? `-${pad(-year, 4)}` : pad(year, 4)
}

/** `2024-06-03`, any year. */
function dateOf(ms: number): string {
  const date = new Date(ms)
  return `${yearOf(date)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

/** `14:00` or `14:00:30`. */
function clockOf(ms: number, parts: 2 | 3): string {
  const date = new Date(ms)
  return [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
    .slice(0, parts)
    .map((n) => pad(n))
    .join(':')
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0')
}
