import { useEffect, useMemo, useSyncExternalStore } from 'react'

import type { CurrencyTarget } from '../../packs/seam/rootCurrency'
import { RECHECK_ROW_MS, rootCurrency } from '../../packs/seam/rootCurrency'

/**
 * Which of `roots` somebody has edited since (`rootCurrency`, reads only): asked once there is a
 * target and a sign-in — the read needs the reader's token — and answered as a test. Keyed by the
 * edited roots' ids, a string, so an answer about anybody else's roots, or a root still current,
 * leaves the test the same object and nothing that reads it is rebuilt.
 */
export function useEditedSince(
  target: CurrencyTarget | undefined,
  signedIn: boolean,
  roots: readonly string[],
): (id: string) => boolean {
  useEffect(() => {
    if (target && signedIn) rootCurrency.ask(target, roots)
  }, [target, signedIn, roots])
  // A new version when an answer lands: what the key reads is versioned by it.
  const version = useSyncExternalStore(rootCurrency.subscribe, rootCurrency.version)
  const key = useMemo(
    () =>
      target ? roots.filter((id) => rootCurrency.current(target, id) === false).join(' ') : '',
    [target, roots, version],
  )
  return useMemo(() => {
    const edited = new Set(key ? key.split(' ') : [])
    return (id: string) => edited.has(id)
  }, [key])
}

/**
 * Ask again about the roots the reader is looking at, where their answer is more than
 * `RECHECK_ROW_MS` old — otherwise a root answered current when the card opened is not asked again
 * until the list changes, and an edit made since shows only at Submit. `inView` is the ids joined
 * by a space ('' for none), so the effect keys on content.
 */
export function useRecheckInView(
  target: CurrencyTarget | undefined,
  signedIn: boolean,
  inView: string,
): void {
  useEffect(() => {
    if (target && signedIn && inView)
      rootCurrency.ask(target, inView.split(' '), RECHECK_ROW_MS)
  }, [target, signedIn, inView])
}
