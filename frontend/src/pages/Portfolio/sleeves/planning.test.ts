import { it, expect, vi } from "vitest"
import { history, checkSplit, plan, touches, seriesFor } from "./planning"
import { allocations, type Sleeve } from "./model"
const s: Sleeve = {
  name: "Small",
  allocation: 100,
  benchmark: "BTC",
  anchor: 0,
  adds: [
    { share: 25, dip: 1 },
    { share: 15, dip: 2 },
  ],
  legs: Array.from({ length: 17 }, (_, i) => ({
    ticker: String(i),
    weight: i % 2 ? 5 : -6,
    market: 1,
    rates: 0,
  })),
}
const floors = s.legs.map(() => 1000)
it("resizes the small addition without dropping names", () => {
  expect(() => plan(s, 916, floors, "fixed")).toThrow(/1,?333/)
  const fitted = plan(s, 916, floors, "adjust")
  expect(allocations(fitted, 916)).toEqual([51600, 20000, 20000])
  expect(fitted.legs).toHaveLength(17)
  for (const leg of fitted.legs) {
    expect(Math.abs(leg.weight)).toBeGreaterThanOrEqual(5)
  }
})
it("uses rolling forward lows relative to each starting ratio", () => {
  expect(touches([100, 90, 105, 84], 1, 50)).toMatchObject({
    count: 3,
    hits: 2,
  })
  expect(touches([100, 90, 105, 84], 2, 50).dip).toBeCloseTo(10)
})

it("respects a leg cap and fails when it rules out the whole basket", () => {
  const limited = plan({ ...s, cap: 6 }, 916, floors, "adjust")
  expect(limited.legs.every(l => Math.abs(l.weight) <= 6)).toBe(true)
  expect(() => plan({ ...s, cap: 5 }, 916, floors, "adjust")).toThrow(/maximum/)
})
it("fits both factors on common daily observations and respects the short sign", () => {
  const end = Math.floor(Date.now() / 86400000) - 1
  const curve = (values: number[]) =>
    new Map(values.map((v, i) => [end - 4 + i, v]))
  const data = new Map([
    ["BTC", curve([100, 101, 99, 100, 98])],
    ["PARA-2Y", curve([4, 4, 4.1, 4, 4.2])],
  ])
  const legs = [
    { ...s.legs[0], ticker: "BTC", weight: 50 },
    { ...s.legs[1], ticker: "para:2Y", weight: -50 },
  ]
  const series = seriesFor({ ...s, legs }, data, 4)
  expect(series.ratios[0]).toBeCloseTo(5)
  expect(series.fit().legs[0].market).toBeCloseTo(1)
  expect(series.fit().legs[1].rates).toBeCloseTo(1)
  expect(series.fit().legs[1].market).toBeCloseTo(0)
})
it("excludes incomplete windows rather than bridging missing days", () => {
  expect(touches([100, 90, NaN, 80, 60], 1, 50).count).toBe(2)
})

it("can adjust shares without changing signed weights", () => {
  const draft = {
    ...s,
    legs: [
      { ...s.legs[0], weight: 90 },
      { ...s.legs[1], weight: -10 },
    ],
  }
  const result = checkSplit(draft, 400, [1000, 1000], "adjust")
  expect(result.legs).toEqual(draft.legs)
  expect(allocations(result, 400)).toEqual([20000, 10000, 10000])
})

it("reuses completed funding for the same window and bypasses it after ingestion", async () => {
  sessionStorage.clear()
  const funding = vi.fn(() => Response.json([["BTC", 1, 0.01]]))
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("/funding") ? funding() : new Response("{}"),
  )
  try {
    await history(60)
    expect((await history(60)).funding.get("BTC")?.get(1)).toBe(0.01)
    expect(funding).toHaveBeenCalledTimes(1)
    await history(60, "fresh")
    await history(30)
    expect(funding).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  }
})
