import { it, expect } from "vitest"
import { optimize, orders, type Sleeve } from "./model"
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
it("sends one weighted trough per add and apportions chase dollars", () => {
  const plan = orders(basket, 500, ids)
  expect(plan.chase.legs.map(x => x.amount)).toEqual(["210.00", "90.00"])
  expect(plan.adds).toHaveLength(1)
  expect(plan.adds[0].condition.data.threshold).toBeCloseTo(1.96)
})
it("rejects an undersized add and missing instrument", () => {
  expect(() => orders(basket, 60, ids)).toThrow()
  expect(() => orders(basket, 500, new Map())).toThrow()
})
