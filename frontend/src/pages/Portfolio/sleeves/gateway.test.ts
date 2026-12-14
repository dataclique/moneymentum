import { it, expect, vi, afterEach } from "vitest"
import { gateway, readyPosition, fromSaved, tradable } from "./gateway"
afterEach(() => {
  vi.unstubAllGlobals()
})
it("rejects partial completion and never assumes acceptance is a fill", () => {
  for (const status of ["ACTIVE", "CANCELLED", "COMPLETED", "FAILED"]) {
    expect(() =>
      readyPosition({
        id: "a",
        status,
        fulfillment: "PARTIAL",
        position: { id: "p" },
      }),
    ).toThrow()
  }
  expect(
    readyPosition({
      id: "a",
      status: "COMPLETED",
      fulfillment: "COMPLETE",
      position: { id: "p" },
    }),
  ).toBe("p")
})
it("scopes a single request to the chosen account, without retry", async () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
  vi.stubGlobal("fetch", send)
  await expect(gateway("test", "account").chase({})).rejects.toThrow("503")
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(
    "https://pro-gateway.pearprotocol.io/trade/open",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "x-trade-account-id": "account" }),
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
  expect(
    fromSaved(
      { name: "a", legs: [{ symbol: "11", side: "SELL", weight: 0.1234 }] },
      c,
    ).legs[0],
  ).toMatchObject({ ticker: "xyz:GOLD", weight: -12.34 })
})
