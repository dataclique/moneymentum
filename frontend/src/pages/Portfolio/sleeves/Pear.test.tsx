import { it, expect, vi, afterEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library"
import { Pear } from "./Pear"
import type { Sleeve } from "./model"
afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})
it("confirms once per basket, binds the addition to a filled chase and blocks repeats", async () => {
  const sleeve: Sleeve = {
    name: "Test",
    allocation: 100,
    benchmark: "BTC",
    anchor: 2,
    adds: [{ share: 40, dip: 2 }],
    legs: ["BTC", "ETH"].map((ticker, i) => ({
      ticker,
      weight: i ? -50 : 50,
      market: null,
      rates: null,
    })),
  }
  const instruments = sleeve.legs.map(({ ticker }, i) => ({
    base: ticker,
    id: String(i),
    type: "perp",
    tradeability: { status: "tradable" },
    precision: {
      quantity: { step: 0.01 },
      notional: { min: 10, minBuffer: 1 },
    },
  }))
  const calls: unknown[] = []
  vi.stubGlobal("navigator", {
    locks: { request: (_id: string, task: () => Promise<void>) => task() },
  })
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
  vi.stubGlobal("confirm", confirm)
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST" && typeof init.body === "string") {
      calls.push(JSON.parse(init.body))
    }
    const path = new URL(url).pathname
    const responses: Record<string, unknown> = {
      "/trade-accounts": {
        accounts: [{ id: "a", connector: "hyperliquid", alias: "test" }],
      },
      "/instruments": { instruments },
      "/trade/open": { execution: { id: "x", status: "ACTIVE" } },
      "/executions/x": {
        execution: {
          id: "x",
          status: "COMPLETED",
          fulfillment: "COMPLETE",
          position: { id: "p" },
        },
      },
      "/triggers/open": { trigger: { id: "t", status: "ACTIVE" } },
    }
    return new Response(JSON.stringify(responses[path]))
  })
  render(() => (
    <Pear
      sleeve={sleeve}
      gross={500}
      blocked={false}
      append={() => {}}
      replace={() => {}}
    />
  ))
  fireEvent.input(screen.getByLabelText("Pear API key"), {
    target: { value: "demo" },
  })
  fireEvent.click(screen.getByText("Connect"))
  fireEvent.change(await screen.findByLabelText("Account"), {
    target: { value: "a" },
  })
  const click = async (label: string) => {
    fireEvent.click(screen.getByText(label))
    await waitFor(() => {
      expect(screen.queryByText("Contacting Pear…")).toBeNull()
    })
  }
  await click("Review chase")
  expect(calls).toHaveLength(0)
  await click("Review chase")
  expect(calls[0]).toMatchObject({ type: "CHASE_LIMIT", onDeadline: "CANCEL" })
  await click("Review trigger 1")
  expect(calls[1]).toMatchObject({
    intent: "ADJUST",
    positionId: "p",
    condition: {
      type: "weighted_ratio",
      data: { track: "TROUGH", threshold: 1.96 },
    },
  })
  await click("Review trigger 1")
  await click("Review chase")
  expect(calls).toHaveLength(2)
})
