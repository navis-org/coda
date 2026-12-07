/**
 * A rule about a chart's axes that both the canvases and the notebook exporters need, headless
 * so the export plans read the same function the viewers do — as `lineChart.ts`' column rule is.
 */

/**
 * Whether an X setting asked for still applies: a time X is a calendar axis, which has no log
 * scale and no unit to equalise against Y, so `Log X` and an equal aspect are dropped for one.
 * Asked by the Line Chart and the Scatter and by both export plans, so the canvas and the
 * notebooks cannot disagree; a stored setting survives `whenColumns` hiding it, so the rule has
 * to be applied, not assumed.
 */
export function xSettingApplies(xIsTime: boolean, asked: boolean): boolean {
  return asked && !xIsTime
}
