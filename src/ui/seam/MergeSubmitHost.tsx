/**
 * Draws Submit's overlay (`MergeConfirm`, or `OrphanConfirm` for Review Orphans' chains) for the
 * session in `mergeSession.ts`, mounted once in the app shell — so the overlay, and the progress
 * of merges being sent, survive the card that opened it being unmounted (the dashboard, a closed
 * expanded view). Draws nothing without a session.
 */

import { useMemo } from 'react'

import { getSource } from '../../data/source'
import { tipsOf } from '../../packs/seam/reviewQueue'
import { usePublishedScene } from '../viewers/NeuroglancerProfileFrame'
import { MergeConfirm } from './MergeConfirm'
import { OrphanConfirm } from './OrphanConfirm'
import {
  closeSubmit,
  confirmSubmit,
  recheckSubmit,
  stopSubmit,
  useStopping,
  useSubmitSession,
} from './mergeSession'

export function MergeSubmitHost() {
  const session = useSubmitSession()
  const stopping = useStopping()
  const request = session?.request
  const published = usePublishedScene(request?.sourceId, request?.datasetId)
  // The neuron's tips: where it reaches, so the overlay opens on all of it.
  const extentNm = useMemo(
    () =>
      request?.overlay === 'pieces'
        ? tipsOf(request.queue, request.reviewedRoots[0]!).map((tip) => tip.tipNm)
        : [],
    [request],
  )
  if (session?.phase !== 'ready' || !request) return null
  const shared = {
    plannedAt: session.plannedAt,
    published: published.status === 'ready' ? published.scene : undefined,
    datasetId: request.datasetId,
    viewerSite: getSource(request.sourceId)?.peekDataset(request.datasetId)?.viewerSite,
    progress: session.progress,
    running: session.running,
    stopping,
    onConfirm: confirmSubmit,
    onStop: stopSubmit,
    onRecheck: recheckSubmit,
    onClose: closeSubmit,
  }
  // Review Orphans' chains, a row each; else Proofread Merges' one neuron, a row per piece.
  if (request.overlay === 'chains') {
    return (
      <OrphanConfirm
        {...shared}
        plans={session.plans}
        failed={session.failed}
        chains={session.chains ?? []}
        neuronRoots={session.neuronRoots}
      />
    )
  }
  const plan = session.plans[0]
  if (!plan) return null
  return (
    <MergeConfirm
      {...shared}
      plan={plan}
      extentNm={extentNm}
      neuronRoot={session.neuronRoots.get(plan.reviewedRoot)}
    />
  )
}
