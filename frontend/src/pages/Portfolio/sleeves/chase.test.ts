import { expect, it } from "vitest"
import { order } from "./chase"
const catalog = ["BTC", "ETH"].map(base => ({
  id: base + "-PERP",
  base,
  type: "perp",
  tradeability: { status: "tradable" },
  precision: { quantity: { step: 0.001 }, notional: { min: 10, minBuffer: 0 } },
}))
const mids = { BTC: "100", ETH: "50" }
const s = {
  name: "Hedge",
  benchmark: "BTC",
  allocation: 100,
  anchor: 0,
  adds: [],
  legs: catalog.map(({ base }, i) => ({
    ticker: base,
    weight: i ? -50 : 50,
    market: null,
    rates: null,
  })),
}
import { scale, drift } from "./chase"
const position = {
  positionId: "p",
  origin: "PEAR",
  legs: [
    { asset: "BTC-PERP", remaining: { quantity: "+2" } },
    { asset: "ETH-PERP", remaining: { quantity: "-6" } },
  ],
}
it("scales every remaining quantity by the same factor and preserves direction", () => {
  expect(scale(position, 25, catalog, mids)).toEqual([
    { symbol: "BTC-PERP", side: "BUY", mode: "QUANTITY", amount: "0.5" },
    { symbol: "ETH-PERP", side: "SELL", mode: "QUANTITY", amount: "1.5" },
  ])
  expect(scale(position, -25, catalog, mids).map(x => x.side)).toEqual([
    "SELL",
    "BUY",
  ])
})
it("keeps planned additions out of the initial chase", () => {
  expect(
    order({ ...s, adds: [{ share: 40, dip: 1 }] }, 500, catalog, mids).map(
      l => l.amount,
    ),
  ).toEqual(["150.00", "150.00"])
})
it("rejects undersized legs, working orders and reversals", () => {
  expect(() => order(s, 15, catalog, mids)).toThrow(/minimum/)
  expect(() => scale(position, 1, catalog, mids)).toThrow(/minimum/)
  expect(() => scale(position, -101, catalog, mids)).toThrow()
  expect(() =>
    scale({ ...position, activeExecution: {} }, 25, catalog, mids),
  ).toThrow()
})

it("returns Pear minimumDriftPct as a fraction in (0, 1]", () => {
  // Gross = 2 * 100 + 6 * 50 = $500; with step 0.01 ($1 per BTC lot),
  // short-adjusted $10 minimum is 11 lots = $11 (1100 cents);
  // ceil(1100 * 100 / 500) / 10000 = 220 / 10000 = 0.0220 (2.20% as a fraction).
  const unitCatalog = catalog.map(item => ({
    ...item,
    precision: { ...item.precision, quantity: { step: 0.01 } },
  }))
  expect(drift(position, unitCatalog, mids)).toBe("0.0220")
})
