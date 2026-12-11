/**
 * The 3D View node's params, read into the props `Viewer3D` draws with.
 *
 * One reading for two callers: the node's own card (`ValuePreview`) and Explore's one-neuron
 * dialog (`Neuron3DDialog`), which draws with a fresh 3D View's defaults so that a neuron looks
 * the same there as it does the moment it is put through the node. Written in the dialog as a
 * second list of literals, the two would agree on the day it was written and drift on the first
 * change of a default.
 */

import type { ParamValues } from '../../core/node'
import { defaultParams, enumValue, makeInferContext } from '../../core/node'
import { requireNodeDef } from '../../core/registry'
import { readColorSpec, readHiddenKeys } from '../../nodes/lib/encodingParams'
import { VIEWER3D_TYPE, widthModeOf } from '../../nodes/output/viewer3d'
import type { Viewer3DProps } from './Viewer3D'
import type { BackgroundChoice } from './viewer3dScene'

/** `params` filled by `withDefaults`; `column` the context's own resolution (invariant 5). */
export function viewer3dParamProps(
  params: ParamValues,
  column: (paramId: string) => string | undefined,
) {
  return {
    skeletonColor: readColorSpec('skeleton', params, column),
    meshColor: readColorSpec('mesh', params, column),
    pointColor: readColorSpec('point', params, column),
    volumeColor: readColorSpec('volume', params, column),
    skeletonWidth: Number(params.skeletonWidth),
    skeletonWidthMode: widthModeOf(params),
    skeletonRadiusWidth: Number(params.skeletonRadiusWidth),
    skeletonWorldWidth: Number(params.skeletonWorldWidth),
    lightIntensity: Number(params.lightIntensity),
    // Defaults to false, so a graph saved before this param existed opens with the scene
    // unpickable — which is the new default rather than a migration.
    selectByClick: params.selectByClick === true,
    // `Number` rather than a cast, and it covers the alpha graphs that stored this as a boolean
    // before it became a strength: `true` is 1 and `false` is 0, which is exactly what those meant.
    ambientOcclusion: Number(params.ambientOcclusion),
    meshOpacity: Number(params.meshOpacity),
    pointSize: Number(params.pointSize),
    volumeOpacity: Number(params.volumeOpacity),
    background: enumValue<BackgroundChoice>(
      requireNodeDef(VIEWER3D_TYPE),
      params,
      'background',
    ),
    refit: params.refit === true,
    // Through the reader beside `readColorSpec`, because `colorParams({ legend })` is what names
    // these params — spelling `skeletonHidden` here is a fifth place that has to agree with the
    // factory that generates it and the viewer that writes it back.
    hidden: {
      skeleton: readHiddenKeys('skeleton', params),
      mesh: readHiddenKeys('mesh', params),
      point: readHiddenKeys('point', params),
      volume: readHiddenKeys('volume', params),
    },
    shown: {
      skeletons: params.showSkeletons !== false,
      meshes: params.showMeshes !== false,
      points: params.showPoints !== false,
      volumes: params.showVolumes !== false,
    },
  } satisfies Partial<Viewer3DProps>
}

/**
 * What a fresh 3D View node draws with. Through `makeInferContext`, so a colour picker's column
 * resolves as it would on the node, defaults and `optional` rules included.
 */
export function viewer3dDefaultProps() {
  const def = requireNodeDef(VIEWER3D_TYPE)
  const ctx = makeInferContext(def, defaultParams(def), {})
  return viewer3dParamProps(ctx.params, ctx.column)
}
