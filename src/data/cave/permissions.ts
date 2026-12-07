/**
 * Whether a token may edit a chunkedgraph table, asked of the auth service before anything is
 * sent (`docs/seam-merge-plan.md`, phase 0 and the pre-flight). Reads only.
 *
 * Two requests, both read off the live service (2026-11-16): the table's **permission dataset**
 * (`GET {auth}/service/pychunkedgraph/table/{table}/dataset`, a JSON string — `FANC_sandbox` for
 * `mar2021_test`, `wclee_aedes_brain` for Aedes), then the user's **cache**
 * (`GET {auth}/user/cache`), whose `permissions_v2` maps each dataset to what the user may do
 * there. `permissions_v2` already leaves out a dataset whose terms the user has not accepted, and
 * `permissions_v2_ignore_tos` keeps it; the difference is the one refusal worth naming, since
 * the remedy is a form rather than a group. `missing_tos` is not read: it lists every dataset's
 * unaccepted terms, most of them nothing to do with this table.
 *
 * `{auth}` is discovered here, never assumed or taken from a caller: the login service **the
 * chunkedgraph's own host names** in its `/auth_info` (`oauth.ts`), since that is the service
 * that judges its token — and, for the operations log, who an editor's user id is
 * (`editorsById`). On `global.daf-apis.com` and `cave.fanc-fly.com` it is
 * `global.daf-apis.com/sticky_auth`; `/auth` only redirects there. **It must be the deployment's
 * own**: the token sent is the one signed in to the deployment (`options.deployment`), and a
 * chunkedgraph that logs in elsewhere would refuse it — so that is said, rather than the token
 * sent to a service that did not issue it. Both are held for the session.
 */

import type { CaveRequestOptions } from './client'
import { caveGet } from './client'
import { LruMap } from '../../core/lruMap'
import { mapWithConcurrency } from '../concurrency'
import { errorMessage } from '../../core/errors'
import { memoPromise, untilAborted } from '../memoPromise'
import { normaliseCaveServer } from './deployments'
import type { GrapheneSource } from './graphene'
import type { CaveLoginService } from './oauth'
import { discoverLoginService } from './oauth'

export interface EditPermission {
  /** The dataset the auth service keys this table's permissions by. */
  readonly dataset: string
  readonly mayEdit: boolean
  /** The user could edit, but has not accepted the dataset's terms of service. */
  readonly termsPending: boolean
}

/**
 * Why `permission` lets nothing be written, as the merge and split dialogs say it — or undefined
 * where it lets the reader edit.
 */
export function editRefusal(permission: EditPermission): string | undefined {
  if (permission.mayEdit) return undefined
  return permission.termsPending
    ? `You may edit ${permission.dataset} once you have accepted its terms of service.`
    : `Your CAVE account may not edit ${permission.dataset}.`
}

interface UserCache {
  readonly permissions_v2?: Record<string, readonly string[]>
  readonly permissions_v2_ignore_tos?: Record<string, readonly string[]>
}

/** Where each host logs in, for the session: `/auth_info` names a service, and it does not move. */
const loginServices = new Map<string, Promise<CaveLoginService>>()

/** For tests: forget where hosts log in. */
export function resetLoginServices(): void {
  loginServices.clear()
}

/** Where a host logs in, shared by every caller asking — so it carries nobody's signal. */
function loginServiceOf(server: string): Promise<CaveLoginService> {
  return memoPromise(loginServices, server, () => discoverLoginService(server), {
    keep: 'resolved',
  })
}

/**
 * The API base of the login service that judges `graphene`'s requests, once it is known to be the
 * service that issued the deployment's token — so the token is never sent to one that did not
 * (see the header).
 */
async function judgingAuthApi(
  graphene: GrapheneSource,
  options: CaveRequestOptions,
  /** What failing to find it costs the caller, as a clause: `so whether you may edit … is unknown`. */
  consequence: string,
): Promise<string> {
  const deployment = normaliseCaveServer(options.deployment)
  /*
   * Each lookup with its own sentence on failure: `discoverLoginService`'s is about signing in
   * ("paste a token instead"), which is not the remedy for a check made with a token in hand. A
   * cancel is the caller's own and passes as it is.
   */
  const lookup = (server: string, failed: string) =>
    untilAborted(loginServiceOf(server), options.signal).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      throw new Error(`${failed} (${errorMessage(error)}).`)
    })
  const [judge, issuer] = await Promise.all([
    lookup(
      graphene.server,
      `Could not find where ${graphene.server} checks permissions, ${consequence}`,
    ),
    lookup(
      deployment,
      `Could not find where your CAVE deployment ${deployment} signs in, so whether its token is ` +
        `accepted at ${graphene.server} is unknown`,
    ),
  ])
  /*
   * By origin: one login service can be reached at more than one path (`/auth` redirects to
   * `/sticky_auth` on global), and comparing paths would refuse a reader who may edit.
   */
  if (judge.origin !== issuer.origin) {
    throw new Error(
      `${graphene.server} checks permissions with ${judge.origin}, but your token is from ` +
        `${issuer.origin}, so it would be refused there. Sign in to that deployment.`,
    )
  }
  return judge.apiBase
}

export async function editPermission(
  graphene: GrapheneSource,
  options: CaveRequestOptions,
): Promise<EditPermission> {
  const apiBase = await judgingAuthApi(
    graphene,
    options,
    'so whether you may edit there is unknown',
  )
  const { table } = graphene
  // Two requests that wait on nothing but the discovery above, so they go together.
  const [dataset, user] = await Promise.all([
    caveGet<unknown>(
      `${apiBase}/service/pychunkedgraph/table/${encodeURIComponent(table)}/dataset`,
      options,
    ),
    caveGet<UserCache>(`${apiBase}/user/cache`, options),
  ])
  if (typeof dataset !== 'string' || dataset === '') {
    throw new Error(`The auth service names no permission dataset for table ${table}.`)
  }
  const mayEdit = (user.permissions_v2?.[dataset] ?? []).includes('edit')
  const ignoringTerms = (user.permissions_v2_ignore_tos?.[dataset] ?? []).includes('edit')
  return { dataset, mayEdit, termsPending: !mayEdit && ignoringTerms }
}

/** An editor as the login service answers: the name and the lab, never the email beside them. */
export interface Editor {
  readonly name: string | null
  readonly affiliation: string | null
}

/** Editors by `{auth}|{user id}`, for the session; `null` for an id the service does not know. */
const editors = new LruMap<string, Editor | null>(20_000)

/**
 * How many characters of `/user?id=` URL one lookup may take. Not measured on the login service:
 * the chunkedgraph's limit (`operationLog.ts`), borrowed as a cautious one.
 */
const USER_URL_CHARS = 1_000

/** Lookups in flight at once. */
const USER_STREAMS = 4

/**
 * Who `userIds` are — name and lab, from `GET {auth}/user?id=…` on the login service that judges
 * `graphene` — for the operations log's whole-log route, whose records carry ids only. The service
 * answers an email beside each; it is not kept. An id the service does not know answers `null`.
 */
export async function editorsById(
  graphene: GrapheneSource,
  userIds: Iterable<string>,
  options: CaveRequestOptions,
): Promise<{ editors: Map<string, Editor | null>; unasked: number; firstError?: string }> {
  const quiet = { ...options, quiet: true }
  const apiBase = await judgingAuthApi(graphene, quiet, 'so the editors cannot be named')
  const key = (id: string) => `${apiBase}|${id}`
  const wanted = [...userIds]
  const unknown = wanted.filter((id) => editors.get(key(id)) === undefined)
  const base = `${apiBase}/user?id=`
  const widest = unknown.reduce((most, id) => Math.max(most, id.length), 1)
  const perRequest = Math.max(1, Math.floor((USER_URL_CHARS - base.length) / (widest + 1)))
  const chunks: string[][] = []
  for (let i = 0; i < unknown.length; i += perRequest)
    chunks.push(unknown.slice(i, i + perRequest))
  const found = new Map<string, Editor | null>()
  // A chunk that fails is counted, not cached: its ids are asked again on the next run.
  let unasked = 0
  let firstError: string | undefined
  await mapWithConcurrency(chunks, USER_STREAMS, async (asked) => {
    const users = await caveGet<unknown>(`${base}${asked.join(',')}`, quiet).catch(
      (error: unknown) => {
        unasked += asked.length
        firstError ??= errorMessage(error)
        throw error
      },
    )
    if (!Array.isArray(users)) {
      unasked += asked.length
      firstError ??= `${base}… did not answer a list of users`
      return
    }
    for (const id of asked) found.set(id, null)
    for (const user of users as Array<{ id?: unknown; name?: unknown; pi?: unknown }>) {
      found.set(String(user.id), { name: textOf(user.name), affiliation: textOf(user.pi) })
    }
  })
  const answer = new Map<string, Editor | null>()
  for (const id of wanted) {
    const editor = found.has(id) ? found.get(id)! : (editors.get(key(id)) ?? null)
    if (found.has(id)) editors.set(key(id), editor)
    answer.set(id, editor)
  }
  return { editors: answer, unasked, ...(firstError ? { firstError } : {}) }
}

const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

/** For tests: forget every editor looked up. */
export function resetEditors(): void {
  editors.clear()
}
