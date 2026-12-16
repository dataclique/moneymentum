import { it, expect, vi, afterEach } from "vitest"
import { gateway, minimums, fromSaved, tradable } from "./gateway"
afterEach(() => {
  vi.unstubAllGlobals()
})
it("scopes a single request to the chosen account, without retry", async () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
  vi.stubGlobal("fetch", send)
  await expect(gateway("test", "access", "account").save({})).rejects.toThrow(
    "503",
  )
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(
    "/api/portfolio/sleeves/pear",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        action: "save",
        access: "access",
        account: "account",
        basket: {},
      }),
    }),
  )
})
it("preserves qualified symbols and signed fractional weights", () => {
  const c = [
    {
      type: "hip3",
      base: "xyz:GOLD",
      id: "11",
      tradeability: { status: "reduce_only" },
      precision: { quantity: { step: 1 }, notional: { min: 10, minBuffer: 0 } },
    },
  ]
  expect(tradable(c).size).toBe(0)
  const sleeve = fromSaved(
    { name: "a", legs: [{ symbol: "11", side: "SELL", weight: 0.5 }] },
    c,
  )
  expect(
    minimums(sleeve, [{ ...c[0], tradeability: { status: "tradable" } }], {
      "xyz:GOLD": "5",
    }),
  ).toEqual([1500])
  expect(
    fromSaved(
      { name: "a", legs: [{ symbol: "11", side: "SELL", weight: 0.1234 }] },
      c,
    ).legs[0],
  ).toMatchObject({ ticker: "xyz:GOLD", weight: -12.34 })
})

it("round trips a 29 percent template", () => {
  const data = ["BTC", "ETH"].map(base => ({
    base,
    id: base,
    type: "perp",
    tradeability: { status: "tradable" },
    precision: { quantity: { step: 1 }, notional: { min: 10, minBuffer: 1 } },
  }))
  const saved = fromSaved(
    {
      name: "Example",
      legs: [
        { symbol: "BTC", weight: 0.29, side: "BUY" },
        { symbol: "ETH", weight: 0.71, side: "SELL" },
      ],
    },
    data,
  )
  expect(saved.legs.map(l => l.weight)).toEqual([29, -71])
})
it("distinguishes a failed wallet challenge from Pear consent", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 500 })),
  )
  const { post } = await import("./gateway")
  await expect(post("challenge", {})).rejects.toThrow(/Moneymentum server/)
})

it("computes instrument minimum cents without binary float rounding error", () => {
  const catalog = [
    {
      type: "perp",
      base: "AAA",
      id: "AAA",
      tradeability: { status: "tradable" },
      precision: {
        quantity: { step: 1 },
        notional: { min: 10, minBuffer: 0 },
      },
    },
    {
      type: "perp",
      base: "BBB",
      id: "BBB",
      tradeability: { status: "tradable" },
      precision: {
        quantity: { step: 0.1 },
        notional: { min: 10, minBuffer: 1.1 },
      },
    },
  ]
  const sleeve = {
    name: "Exact",
    allocation: 100,
    benchmark: "BTC",
    adds: [],
    anchor: 0,
    legs: [
      { ticker: "AAA", weight: 50, market: null, rates: null },
      { ticker: "BBB", weight: 50, market: null, rates: null },
    ],
  }
  expect(minimums(sleeve, catalog, { AAA: "1.13", BBB: "10.05" })).toEqual([
    1017, 1115,
  ])
})
