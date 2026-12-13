import { describe, expect, it } from "vitest"

import type { VenuePerformanceSeries } from "@/services/account-performance"

import {
  buildPeriodGrid,
  computePeriodWindow,
  netProfitUsd,
  prepareVenueEquity,
  filterEquityOutliers,
  forwardFillMergeEquity,
  forwardFillOntoGrid,
  resampleEquityPoints,
  twrPercentSeries,
  underwaterDrawdownSeries,
  withImpliedOpeningDeposit,
} from "./performanceSeries"

const venue = (
  name: "hyperliquid" | "derive",
  points: { timestamp_ms: number; value_usd: string }[],
  events: VenuePerformanceSeries["events"] = [],
): VenuePerformanceSeries => ({
  venue: name,
  equity_points: points,
  events,
  fetched_at: "2026-01-01T00:00:00Z",
  coverage_start_ms: points[0]?.timestamp_ms ?? null,
  coverage_end_ms: points[points.length - 1]?.timestamp_ms ?? null,
})

describe("filterEquityOutliers", () => {
  it("replaces a 99 percent glitch with the previous value", () => {
    const filtered = filterEquityOutliers([
      { timestamp_ms: 1_000, value_usd: "100" },
      { timestamp_ms: 2_000, value_usd: "0.5" },
      { timestamp_ms: 3_000, value_usd: "101" },
    ])
    expect(filtered).toEqual([
      { timestamp_ms: 1_000, value_usd: "100" },
      { timestamp_ms: 2_000, value_usd: "100" },
      { timestamp_ms: 3_000, value_usd: "101" },
    ])
  })
})

describe("resampleEquityPoints", () => {
  it("keeps the last sample in each hour bucket", () => {
    const hour = 3_600_000
    const resampled = resampleEquityPoints(
      [
        { timestamp_ms: hour + 10, value_usd: "1" },
        { timestamp_ms: hour + 20, value_usd: "2" },
        { timestamp_ms: 2 * hour + 5, value_usd: "3" },
      ],
      hour,
    )
    expect(resampled).toHaveLength(2)
    expect(resampled[0]?.value_usd).toBe("2")
    expect(resampled[1]?.value_usd).toBe("3")
  })
})

describe("forwardFillOntoGrid", () => {
  it("fills every bucket after the first observation", () => {
    const hour = 3_600_000
    const grid = buildPeriodGrid(hour, 3 * hour, hour)
    const filled = forwardFillOntoGrid(
      [{ timestamp_ms: hour + 100, value_usd: "50" }],
      grid,
    )
    expect(filled).toHaveLength(3)
    expect(filled.map(point => point.value_usd)).toEqual(["50", "50", "50"])
  })
})

describe("computePeriodWindow", () => {
  it("anchors a 7d window to now even when samples are sparse", () => {
    const nowMs = 10 * 24 * 3_600_000
    const window = computePeriodWindow(
      "7d",
      [
        venue("hyperliquid", [
          { timestamp_ms: nowMs - 2 * 24 * 3_600_000, value_usd: "100" },
          { timestamp_ms: nowMs - 1_000, value_usd: "110" },
        ]),
      ],
      nowMs,
    )
    expect(window.gridTimes.length).toBeGreaterThanOrEqual(7 * 24)
    expect(window.endMs).toBe(nowMs)
    expect(window.startMs).toBe(nowMs - 7 * 24 * 3_600_000)
  })
})

describe("forwardFillMergeEquity", () => {
  it("carries sparse venue equity forward before summing", () => {
    const merged = forwardFillMergeEquity([
      venue("hyperliquid", [
        { timestamp_ms: 1_000, value_usd: "100" },
        { timestamp_ms: 3_000, value_usd: "110" },
      ]),
      venue("derive", [
        { timestamp_ms: 2_000, value_usd: "50" },
        { timestamp_ms: 3_000, value_usd: "55" },
      ]),
    ])
    expect(merged).toEqual([
      { timestamp_ms: 1_000, value_usd: "100" },
      { timestamp_ms: 2_000, value_usd: "150" },
      { timestamp_ms: 3_000, value_usd: "165" },
    ])
  })
})

describe("withImpliedOpeningDeposit", () => {
  it("synthesizes an opening deposit when none is recorded", () => {
    const events = withImpliedOpeningDeposit(
      [{ timestamp_ms: 5_000, value_usd: "99800" }],
      [],
    )
    expect(events).toEqual([
      {
        kind: "deposit",
        timestamp_ms: 5_000,
        amount_usd: "99800",
        source_id: "implied-open:5000",
      },
    ])
  })
})

describe("twrPercentSeries", () => {
  it("does not treat a deposit jump as return", () => {
    const series = twrPercentSeries(
      [
        { timestamp_ms: 1_000, value_usd: "100" },
        { timestamp_ms: 2_000, value_usd: "150" },
        { timestamp_ms: 3_000, value_usd: "165" },
      ],
      [
        {
          kind: "deposit",
          timestamp_ms: 2_000,
          amount_usd: "50",
          source_id: "dep-1",
        },
      ],
    )
    expect(series[0]?.value).toBeCloseTo(0, 5)
    expect(series[1]?.value).toBeCloseTo(0, 5)
    expect(series[2]?.value).toBeCloseTo(10, 5)
  })

  it("does not treat a late venue appearance as return on total", () => {
    const series = twrPercentSeries(
      [
        { timestamp_ms: 1_000, value_usd: "100" },
        { timestamp_ms: 2_000, value_usd: "99100" },
        { timestamp_ms: 3_000, value_usd: "99200" },
      ],
      [
        {
          kind: "deposit",
          timestamp_ms: 1_000,
          amount_usd: "100",
          source_id: "hl-open",
        },
        {
          kind: "deposit",
          timestamp_ms: 2_000,
          amount_usd: "99000",
          source_id: "derive-open",
        },
      ],
    )
    expect(series[0]?.value).toBeCloseTo(0, 5)
    expect(series[1]?.value).toBeCloseTo(0, 5)
    expect(series[2]?.value).toBeCloseTo((100 / 99100) * 100, 3)
  })
})

describe("underwaterDrawdownSeries", () => {
  it("reports drawdown from peak as non-positive percent", () => {
    const series = underwaterDrawdownSeries(
      [
        { timestamp_ms: 1_000, value_usd: "100" },
        { timestamp_ms: 2_000, value_usd: "120" },
        { timestamp_ms: 3_000, value_usd: "90" },
      ],
      [],
    )
    expect(series[0]?.value).toBeCloseTo(0, 5)
    expect(series[1]?.value).toBeCloseTo(0, 5)
    expect(series[2]?.value).toBeCloseTo(-25, 5)
  })
})

it("reports profit excluding opening equity and subsequent deposits", () => {
  expect(
    netProfitUsd(
      [
        { timestamp_ms: 1, value_usd: "100" },
        { timestamp_ms: 2, value_usd: "215" },
      ],
      [1, 2].map(timestamp_ms => ({
        timestamp_ms,
        kind: "deposit",
        amount_usd: "100",
        source_id: String(timestamp_ms),
      })),
    ),
  ).toBe(15)
})

it("keeps zero equity through filtering, grid alignment and aggregation", () => {
  const marks = [100, 0, 50].map((value, timestamp_ms) => ({
    timestamp_ms,
    value_usd: String(value),
  }))
  const aligned = forwardFillOntoGrid(filterEquityOutliers(marks), [0, 1, 2])
  expect(forwardFillMergeEquity([venue("derive", aligned)])).toEqual(marks)
})

describe("performance across missing observations", () => {
  const hour = 3600000
  const deposit = {
    timestamp_ms: 1.5 * hour,
    kind: "deposit" as const,
    amount_usd: "100",
    source_id: "deposit",
  }
  const series = venue(
    "derive",
    [
      { timestamp_ms: 0, value_usd: "100" },
      { timestamp_ms: 2 * hour, value_usd: "200" },
    ],
    [deposit],
  )
  const window = computePeriodWindow("all-time", [series], 2.5 * hour)
  it("never applies a deposit to a carried mark", () => {
    const { equity, events } = prepareVenueEquity(series, window)
    expect(
      twrPercentSeries(equity, events).every(point => point.value === 0),
    ).toBe(true)
    expect(
      underwaterDrawdownSeries(equity, events).map(point => point.value),
    ).toEqual([0, 0])
    expect(netProfitUsd(equity, events)).toBe(0)
  })
  it("accounts for a pending deposit while another venue updates", () => {
    const other = venue("hyperliquid", [
      { timestamp_ms: 0, value_usd: "50" },
      { timestamp_ms: 1.75 * hour, value_usd: "50" },
    ])
    const merged = forwardFillMergeEquity([series, other])
    expect(merged.map(point => point.value_usd)).toEqual(["150", "250", "250"])
    expect(
      twrPercentSeries(merged, [deposit]).map(point => point.value),
    ).toEqual([0, 0, 0])
  })
  it("preserves flow timing when two marks share a bucket", () => {
    const { equity, events } = prepareVenueEquity(
      venue(
        "derive",
        [
          { timestamp_ms: 0, value_usd: "100" },
          { timestamp_ms: 100, value_usd: "215" },
        ],
        [{ ...deposit, timestamp_ms: 50 }],
      ),
      window,
    )
    expect(twrPercentSeries(equity, events)[1]?.value).toBeCloseTo(10)
  })
})

it("preserves a withdrawal and redeposit across both outlier checks", () => {
  const equity = ["1000", "5", "1000"].map((value_usd, timestamp_ms) => ({
    value_usd,
    timestamp_ms,
  }))
  const series = venue("derive", equity, [
    { kind: "withdraw", timestamp_ms: 1, amount_usd: "995", source_id: "out" },
    { kind: "deposit", timestamp_ms: 2, amount_usd: "995", source_id: "in" },
  ])
  const merged = forwardFillMergeEquity([series])
  expect(merged).toEqual(equity)
  expect(twrPercentSeries(merged, series.events).map(p => p.value)).toEqual([
    0, 0, 0,
  ])
  expect(
    underwaterDrawdownSeries(merged, series.events).map(p => p.value),
  ).toEqual([0, 0, 0])
  const prepared = prepareVenueEquity(
    series,
    computePeriodWindow("all-time", [series], 2),
  )
  expect(prepared.equity).toEqual(equity)
  expect(
    twrPercentSeries(prepared.equity, prepared.events).map(p => p.value),
  ).toEqual([0, 0, 0])
})

it("withholds performance only for periods affected by an unpriced transfer", () => {
  const marks = ["100", "200", "220"].map((value_usd, timestamp_ms) => ({
    timestamp_ms,
    value_usd,
  }))
  const unresolved = venue("derive", marks, [
    {
      kind: "unpriced",
      direction: "deposit",
      asset: "ETH",
      amount: "1",
      timestamp_ms: 1,
      source_id: "eth",
    },
  ])
  const full = computePeriodWindow("all-time", [unresolved], 2)
  const { equity, events } = prepareVenueEquity(unresolved, full)
  expect(equity).toEqual(marks)
  expect(twrPercentSeries(equity, events)).toEqual([])
  expect(underwaterDrawdownSeries(equity, events)).toEqual([])
  expect(netProfitUsd(equity, events)).toBeNull()
  const total = forwardFillMergeEquity([
    unresolved,
    venue("hyperliquid", [{ timestamp_ms: 0, value_usd: "50" }]),
  ])
  expect(twrPercentSeries(total, events)).toEqual([])
  const later = prepareVenueEquity(unresolved, { ...full, startMs: 1 })
  expect(twrPercentSeries(later.equity, later.events)[1]?.value).toBeCloseTo(10)
  expect(netProfitUsd(later.equity, later.events)).toBe(20)
})
