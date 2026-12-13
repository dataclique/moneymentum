/**
 * Pure performance series transforms: outliers, resample, merge, TWR %, drawdown.
 */

import type {
  AccountPerformanceEvent,
  EquityPoint,
  VenuePerformanceSeries,
} from "@/services/account-performance"

export type PerformancePeriod = "24h" | "7d" | "30d" | "all-time"

export type ChartScaleMode = "percent" | "dollars"

export interface TimedValue {
  readonly timestamp_ms: number
  readonly value: number
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const PERIOD_LOOKBACK_MS: Record<PerformancePeriod, number> = {
  "24h": DAY_MS,
  "7d": 7 * DAY_MS,
  "30d": 30 * DAY_MS,
  "all-time": Number.POSITIVE_INFINITY,
}

/** Relative drop that marks a single-point API glitch when followed by recovery. */
export const OUTLIER_DROP_FRACTION = 0.99

export const pointValue = (point: EquityPoint): number => {
  const parsed = Number.parseFloat(point.value_usd)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

export const isPositiveEquity = (value: number): boolean =>
  Number.isFinite(value) && value > 0

export const eventTimestampMs = (event: AccountPerformanceEvent): number =>
  event.timestamp_ms

export const eventSignedFlowUsd = (event: AccountPerformanceEvent): number => {
  // Equity can still be charted. Never invent a USD amount for a transfer.
  if (event.kind === "unpriced") return 0
  const amount = Number.parseFloat(event.amount_usd)
  if (!Number.isFinite(amount)) return 0
  return event.kind === "deposit" ? Math.abs(amount) : -Math.abs(amount)
}

export const filterPointsByPeriod = (
  points: readonly EquityPoint[],
  period: PerformancePeriod,
): EquityPoint[] => {
  if (period === "all-time" || points.length === 0) return [...points]
  const maxTime = Math.max(...points.map(point => point.timestamp_ms))
  const cutoff = maxTime - PERIOD_LOOKBACK_MS[period]
  return points.filter(point => point.timestamp_ms >= cutoff)
}

export const filterEventsByPeriod = (
  events: readonly AccountPerformanceEvent[],
  period: PerformancePeriod,
  equityPoints: readonly EquityPoint[],
): AccountPerformanceEvent[] => {
  if (period === "all-time" || equityPoints.length === 0) return [...events]
  const maxTime = Math.max(...equityPoints.map(point => point.timestamp_ms))
  const cutoff = maxTime - PERIOD_LOOKBACK_MS[period]
  return events.filter(event => event.timestamp_ms >= cutoff)
}

export const chartableEquityPoints = (
  points: readonly EquityPoint[],
): EquityPoint[] => points.filter(point => pointValue(point) >= 0)

/**
 * Drop a single sample that collapses by OUTLIER_DROP_FRACTION vs neighbors
 * then recovers; forward-fill the previous good value across the hole.
 */
export const filterEquityOutliers = (
  points: readonly EquityPoint[],
  events: readonly AccountPerformanceEvent[] = [],
): EquityPoint[] => {
  const chartable = chartableEquityPoints(points)
  if (chartable.length < 3) {
    return chartable
  }

  const values = chartable.map(pointValue)
  const kept: EquityPoint[] = []
  let previousGood: EquityPoint | undefined

  for (const [index, point] of chartable.entries()) {
    const value = values[index] ?? Number.NaN

    const previous = index > 0 ? values[index - 1] : undefined
    const next = index + 1 < values.length ? values[index + 1] : undefined
    const isSpike =
      previous !== undefined &&
      next !== undefined &&
      isPositiveEquity(previous) &&
      isPositiveEquity(next) &&
      value > 0 &&
      value <= previous * (1 - OUTLIER_DROP_FRACTION) &&
      next >= previous * (1 - OUTLIER_DROP_FRACTION * 0.5)

    // A withdrawal or subsequent funding can explain a real trough.
    // The previous mark already includes flows at its own timestamp.
    if (
      isSpike &&
      !events.some(
        event =>
          event.timestamp_ms > chartable[index - 1].timestamp_ms &&
          event.timestamp_ms <= chartable[index + 1].timestamp_ms,
      )
    ) {
      if (previousGood !== undefined) {
        kept.push({
          timestamp_ms: point.timestamp_ms,
          value_usd: previousGood.value_usd,
        })
      }
      continue
    }

    kept.push(point)
    previousGood = point
  }

  return kept
}

export const resampleBucketMs = (period: PerformancePeriod): number => {
  if (period === "24h" || period === "7d") return HOUR_MS
  return DAY_MS
}

/** Last sample in each time bucket (hour or day). */
export const resampleEquityPoints = (
  points: readonly EquityPoint[],
  bucketMs: number,
): EquityPoint[] => {
  if (points.length === 0) return []
  const byBucket = new Map<number, { sourceMs: number; point: EquityPoint }>()
  for (const point of points) {
    const bucket = Math.floor(point.timestamp_ms / bucketMs) * bucketMs
    const existing = byBucket.get(bucket)
    if (existing === undefined || point.timestamp_ms >= existing.sourceMs) {
      byBucket.set(bucket, {
        sourceMs: point.timestamp_ms,
        point: {
          timestamp_ms: bucket + bucketMs - 1,
          value_usd: point.value_usd,
        },
      })
    }
  }
  return [...byBucket.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, entry]) => entry.point)
}

/**
 * Merge venue equity onto a shared timeline by carrying each venue's last
 * known equity forward, then summing.
 */
export const forwardFillMergeEquity = (
  seriesList: readonly VenuePerformanceSeries[],
): EquityPoint[] => {
  const cleaned = seriesList.map(series => ({
    venue: series.venue,
    points: filterEquityOutliers(series.equity_points, series.events),
  }))

  const timestamps = new Set<number>()
  for (const series of cleaned) {
    for (const point of series.points) {
      timestamps.add(point.timestamp_ms)
    }
  }
  const sortedTimes = [...timestamps].sort((left, right) => left - right)
  if (sortedTimes.length === 0) return []

  const cursors = cleaned.map(series => ({
    points: series.points,
    index: 0,
    last: undefined as number | undefined,
  }))

  const merged: EquityPoint[] = []
  for (const time of sortedTimes) {
    let total = 0
    let hasAny = false
    for (const cursor of cursors) {
      for (const sample of cursor.points.slice(cursor.index)) {
        if (sample.timestamp_ms > time) break
        cursor.last = pointValue(sample)
        cursor.index += 1
      }
      if (cursor.last !== undefined) {
        total += cursor.last
        hasAny = true
      }
    }
    if (hasAny) {
      merged.push({ timestamp_ms: time, value_usd: total.toString() })
    }
  }
  return merged
}

/**
 * Link Modified Dietz returns across consecutive post-flow marks. A flow
 * at the close earns no return in that interval. Between marks the time
 * weighting estimates exposure because the pre-flow valuation is unknown.
 */
const wealthSeries = (
  equityPoints: readonly EquityPoint[],
  events: readonly AccountPerformanceEvent[],
): TimedValue[] => {
  if (events.some(event => event.kind === "unpriced")) return []
  const points = chartableEquityPoints(equityPoints)
  const flows = [...events].sort((a, b) => a.timestamp_ms - b.timestamp_ms)
  const output: TimedValue[] = []
  let previous: EquityPoint | undefined
  let wealth = 1
  let index = 0
  for (const point of points) {
    const end = point.timestamp_ms
    const closing = pointValue(point)
    if (previous === undefined) {
      if (closing === 0) continue
    } else {
      const start = previous.timestamp_ms
      if (end <= start) continue
      const opening = pointValue(previous)
      let net = 0
      let capital = opening
      for (const flow of flows.slice(index)) {
        if (flow.timestamp_ms > end) break
        index += 1
        if (flow.timestamp_ms <= start) continue
        const amount = eventSignedFlowUsd(flow)
        net += amount
        capital += amount * ((end - flow.timestamp_ms) / (end - start))
      }
      const profit = closing - opening - net
      if (closing === 0 && net >= 0 && opening + net > 0) {
        wealth = 0
      } else if (profit !== 0) {
        if (capital <= 0) return []
        const factor = 1 + profit / capital
        if (!Number.isFinite(factor) || factor < 0) return []
        wealth *= factor
      }
    }
    output.push({ timestamp_ms: end, value: wealth })
    previous = point
  }
  return output
}

export const twrPercentSeries = (
  equityPoints: readonly EquityPoint[],
  events: readonly AccountPerformanceEvent[],
): TimedValue[] =>
  wealthSeries(equityPoints, events).map(point => ({
    timestamp_ms: point.timestamp_ms,
    value: (point.value - 1) * 100,
  }))

/** Simple percent from first point (no cash-flow adjustment). */
export const simplePercentSeries = (
  equityPoints: readonly EquityPoint[],
): TimedValue[] => {
  const points = chartableEquityPoints(equityPoints)
  if (points.length === 0) return []
  const [firstPoint] = points
  const first = pointValue(firstPoint)
  if (!isPositiveEquity(first)) return []
  return points.map(point => ({
    timestamp_ms: point.timestamp_ms,
    value: (pointValue(point) / first - 1) * 100,
  }))
}

export const dollarSeries = (
  equityPoints: readonly EquityPoint[],
): TimedValue[] =>
  chartableEquityPoints(equityPoints).map(point => ({
    timestamp_ms: point.timestamp_ms,
    value: pointValue(point),
  }))

export const underwaterDrawdownSeries = (
  equityPoints: readonly EquityPoint[],
  events: readonly AccountPerformanceEvent[],
): TimedValue[] => {
  let peak = 1
  return wealthSeries(equityPoints, events).map(point => {
    peak = Math.max(peak, point.value)
    return {
      timestamp_ms: point.timestamp_ms,
      value: (point.value / peak - 1) * 100,
    }
  })
}

export const equityPriceScaleRange = (
  values: readonly number[],
): { minValue: number; maxValue: number } | null => {
  const usable = values.filter(Number.isFinite)
  if (usable.length === 0) return null

  const minValue = Math.min(...usable)
  const maxValue = Math.max(...usable)
  const mid = (minValue + maxValue) / 2
  const observed = maxValue - minValue
  const minSpan =
    Math.abs(mid) > 1
      ? Math.max(Math.abs(mid) * 0.05, 1)
      : Math.max(observed, 1)
  const span = Math.max(observed, minSpan)
  const pad = span * 0.1
  return {
    minValue: mid - span / 2 - pad,
    maxValue: mid + span / 2 + pad,
  }
}

export const prepareVenueEquity = (
  series: VenuePerformanceSeries,
  period: PerformancePeriod,
): { equity: EquityPoint[]; events: AccountPerformanceEvent[] } => {
  const filtered = filterPointsByPeriod(series.equity_points, period)
  const withoutOutliers = filterEquityOutliers(filtered, series.events)
  const resampled = resampleEquityPoints(
    withoutOutliers,
    resampleBucketMs(period),
  )
  const events = filterEventsByPeriod(series.events, period, resampled)
  return { equity: resampled, events }
}
