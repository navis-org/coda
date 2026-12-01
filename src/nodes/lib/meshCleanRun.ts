/**
 * One Clean Meshes pass, run: the node's own work, for the node and for any other that cleans a
 * mesh as one step of its own (`seam:findParents`). Apart from `cleanOps.ts`, which stays free of
 * Python for the graphs a worker imports — `arborHeal.ts`' arrangement.
 */

import type { EvalContext } from '../../core/node'
import type { MeshesValue } from '../../core/values'
import { runCleanMeshes } from '../../pyodide/meshes'
import type { MeshCleanParams } from './cleanOps'
import {
  changesFaces,
  checkDropInternalsSize,
  emptiedItems,
  meshRequestFrom,
  meshesFromResult,
} from './cleanOps'

/**
 * One clean-up pass, as Clean Meshes runs it: the internals-size guard rail (`warn`), the work in
 * Pyodide, and the set rebuilt. `emptied` is how many meshes came back with no faces, for the
 * caller to say.
 */
export async function cleanMeshesPass(
  value: MeshesValue,
  params: MeshCleanParams,
  ctx: Pick<EvalContext, 'signal'> & {
    /** Where the internals-size guard rail warns; without it the guard rail is not asked. */
    warn?: EvalContext['warn']
    onProgress?: (fraction: number, note?: string) => void
  },
): Promise<{ meshes: MeshesValue; emptied: number }> {
  if (ctx.warn) checkDropInternalsSize({ warn: ctx.warn }, value, params)
  const result = await runCleanMeshes(meshRequestFrom(value, params), {
    ...(ctx.onProgress ? { onProgress: ctx.onProgress } : {}),
    signal: ctx.signal,
  })
  return {
    meshes: meshesFromResult(value, result, !changesFaces(params)),
    emptied: emptiedItems(result.faceOffsets),
  }
}
