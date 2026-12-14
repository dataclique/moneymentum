import { afterEach, describe, expect, it, vi } from "vitest"

import { twrPercentSeries, underwaterDrawdownSeries } from "./performanceSeries"

const sameInstantFlows = [
  {
    label: "two deposits",
    openingEquity: "100",
    closingEquity: "200",
    events: [
      { kind: "deposit", amount_usd: "50" },
      { kind: "deposit", amount_usd: "50" },
    ],
  },
  {
    label: "two withdrawals",
    openingEquity: "200",
    closingEquity: "100",
    events: [
      { kind: "withdraw", amount_usd: "50" },
      { kind: "withdraw", amount_usd: "50" },
    ],
  },
  {
    label: "offsetting deposit and withdrawal",
    openingEquity: "100",
    closingEquity: "100",
    events: [
      { kind: "deposit", amount_usd: "50" },
      { kind: "withdraw", amount_usd: "50" },
    ],
  },
  {
    label: "mixed net deposit",
    openingEquity: "100",
    closingEquity: "150",
    events: [
      { kind: "deposit", amount_usd: "70" },
      { kind: "withdraw", amount_usd: "20" },
    ],
  },
] as const

afterEach(() => {
  vi.restoreAllMocks()
})

describe.each([
  { metric: "TWR", buildSeries: twrPercentSeries },
  { metric: "drawdown", buildSeries: underwaterDrawdownSeries },
])("$metric cash-flow isolation", ({ buildSeries }) => {
  it.each(sameInstantFlows)(
    "does not manufacture performance from $label at one valuation",
    ({ openingEquity, closingEquity, events }) => {
      const consoleSpies = (
        ["debug", "info", "warn", "error", "log", "trace"] as const
      ).map(level => vi.spyOn(console, level).mockImplementation(() => {}))
      const series = buildSeries(
        [
          { timestamp_ms: 1_000, value_usd: openingEquity },
          { timestamp_ms: 2_000, value_usd: closingEquity },
        ],
        events.map((event, index) => ({
          ...event,
          timestamp_ms: 2_000,
          source_id: `flow-${index}`,
        })),
      )

      expect(series.map(point => point.timestamp_ms)).toEqual([1_000, 2_000])
      expect(series[0]?.value).toBeCloseTo(0, 10)
      expect(series[1]?.value).toBeCloseTo(0, 10)
      consoleSpies.forEach(consoleSpy => {
        expect(consoleSpy).not.toHaveBeenCalled()
      })
    },
  )

  it("orders cash flows even when an opening deposit is already recorded", () => {
    const consoleSpies = (
      ["debug", "info", "warn", "error", "log", "trace"] as const
    ).map(level => vi.spyOn(console, level).mockImplementation(() => {}))
    const series = buildSeries(
      [
        { timestamp_ms: 1_000, value_usd: "100" },
        { timestamp_ms: 2_000, value_usd: "150" },
        { timestamp_ms: 3_000, value_usd: "180" },
      ],
      [
        {
          kind: "deposit",
          timestamp_ms: 1_000,
          amount_usd: "100",
          source_id: "opening",
        },
        {
          kind: "deposit",
          timestamp_ms: 3_000,
          amount_usd: "30",
          source_id: "later",
        },
        {
          kind: "deposit",
          timestamp_ms: 2_000,
          amount_usd: "50",
          source_id: "earlier",
        },
      ],
    )

    expect(series.map(point => point.timestamp_ms)).toEqual([
      1_000, 2_000, 3_000,
    ])
    series.forEach(point => {
      expect(point.value).toBeCloseTo(0, 10)
    })
    consoleSpies.forEach(consoleSpy => {
      expect(consoleSpy).not.toHaveBeenCalled()
    })
  })
})

describe("interval returns", () => {
  const points = (...values: number[]) =>
    values.map((value, index) => ({
      timestamp_ms: index * 1000,
      value_usd: String(value),
    }))
  const flow = (timestamp_ms: number, amount: number) => ({
    timestamp_ms,
    amount_usd: String(Math.abs(amount)),
    kind: amount > 0 ? ("deposit" as const) : ("withdraw" as const),
    source_id: String(timestamp_ms),
  })

  it("isolates distinct flows between two marks", () => {
    const events = [flow(200, 100), flow(500, 100)]
    expect(twrPercentSeries(points(100, 300), events)[1]?.value).toBeCloseTo(0)
    const withdrawals = [flow(200, -100), flow(500, -100)]
    expect(
      underwaterDrawdownSeries(points(300, 100), withdrawals)[1]?.value,
    ).toBeCloseTo(0)
  })

  it("weights intraperiod capital and links successive intervals", () => {
    const equity = points(100, 215, 193.5)
    const events = [flow(500, 100)]
    const returns = twrPercentSeries(equity, events)
    expect(returns[1]?.value).toBeCloseTo(10)
    expect(returns[2]?.value).toBeCloseTo(-1)
    expect(underwaterDrawdownSeries(equity, events)[2]?.value).toBeCloseTo(-10)
  })

  it("distinguishes a total loss from a full withdrawal followed by funding", () => {
    const equity = points(100, 0, 50)
    const funding = flow(2000, 50)
    expect(twrPercentSeries(equity, [funding]).map(p => p.value)).toEqual([
      0, -100, -100,
    ])
    expect(underwaterDrawdownSeries(equity, [funding])[1]?.value).toBe(-100)
    expect(
      twrPercentSeries(equity, [flow(1000, -100), funding])[2]?.value,
    ).toBe(0)
  })
})
