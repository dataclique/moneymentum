import { it, expect } from "vitest"
import { optimize, weighted, type Sleeve } from "./model"
const basket: Sleeve = {
  name: "Pairs",
  allocation: 100,
  benchmark: "BTC",
  anchor: 2,
  adds: [{ share: 40, dip: 2 }],
  legs: [
    { ticker: "BTC", weight: 70, market: 1, rates: 0 },
    { ticker: "ETH", weight: -30, market: 1, rates: 0 },
  ],
}
const ids = new Map([
  ["BTC", "0"],
  ["ETH", "1"],
])
it("reduces factor exposure with a whole percent budget", () => {
  expect(optimize(basket, 500, "whole").legs.map(x => x.weight)).toEqual([
    50, -50,
  ])
})
it("refuses an undersized add and missing instrument", () => {
  expect(() => optimize(basket, 40, "whole")).toThrow()
  expect(() => weighted(basket, new Map())).toThrow()
  expect(weighted(basket, ids)[1].side).toBe("SELL")
})
