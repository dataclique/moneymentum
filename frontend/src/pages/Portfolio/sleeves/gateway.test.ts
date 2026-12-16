import { it, expect, vi, afterEach } from "vitest"
import { gateway, trading, minimums, fromSaved, tradable } from "./gateway"
afterEach(() => {
  vi.unstubAllGlobals()
})
it("scopes a single request to the chosen account, without retry", async () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
  vi.stubGlobal("fetch", send)
  await expect(
    gateway("test", "access", "account").save(quant),
  ).rejects.toThrow("503")
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(
    "/api/portfolio/sleeves/pear",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        action: "save",
        access: "access",
        account: "account",
        basket: quant,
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

const quant = {
  name: "Quant",
  legs: [
    { symbol: "W", side: "BUY", weight: 0.4 },
    { symbol: "TNSR", side: "SELL", weight: 0.6 },
  ],
}
const remote = { ...quant, id: "saved-id", legs: [...quant.legs].reverse() }
it.each([201, 409])(
  "confirms the exact basket on the selected account after %i",
  async status => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ basket: remote }, { status }))
      .mockResolvedValueOnce(Response.json({ baskets: [remote] }))
    vi.stubGlobal("fetch", send)
    await expect(gateway("test", "access", "chosen").save(quant)).resolves.toBe(
      "Quant",
    )
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(
      "/api/portfolio/sleeves/pear",
      expect.objectContaining({
        body: JSON.stringify({
          action: "list",
          access: "access",
          account: "chosen",
        }),
      }),
    )
  },
)
it.each([
  [[]],
  [[{ ...remote, id: "other" }]],
  [[{ ...remote, legs: [{ ...quant.legs[0], side: "SELL" }, quant.legs[1]] }]],
])(
  "rejects an unverified save without repeating the write %#",
  async baskets => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ basket: remote }))
      .mockResolvedValueOnce(Response.json({ baskets }))
    vi.stubGlobal("fetch", send)
    await expect(
      gateway("test", "access", "chosen").save(quant),
    ).rejects.toThrow(/confirm/)
    expect(send).toHaveBeenCalledTimes(2)
  },
)

it("decodes Pear GET /positions/{id} detail payload consistently with backend preflight", async () => {
  const pearDetail = {
    status: "OPEN",
    position: {
      id: "position1",
      origin: "PEAR",
      activeExecution: null,
      exposure: { BTC: "+1", ETH: "-4" },
    },
    autoRebalance: [],
  }
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(pearDetail)),
  )
  await expect(
    trading("test", "access", "chosen").detail("position1"),
  ).resolves.toEqual({
    status: "OPEN",
    position: {
      positionId: "position1",
      origin: "PEAR",
      activeExecution: undefined,
      legs: [
        { asset: "BTC", remaining: { quantity: "+1" } },
        { asset: "ETH", remaining: { quantity: "-4" } },
      ],
    },
    autoRebalance: [],
  })
})
