import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library"
import { vi, it, expect, afterEach } from "vitest"
import { createSignal, Show } from "solid-js"
import { LiveTrading, LiveBody, type LiveSleeve } from "./Pear"
const p = {
  positionId: "position1",
  origin: "PEAR",
  legs: [
    { asset: "BTC", remaining: { quantity: "+2" } },
    { asset: "ETH", remaining: { quantity: "-4" } },
  ],
}
const user = "0x" + "1".repeat(40)
const instruments = ["BTC", "ETH"].map(base => ({
  id: base,
  base,
  type: "perp",
  marginMode: base === "BTC" ? "isolated" : "any",
  tradeability: { status: "tradable" },
  precision: { quantity: { step: 0.001 }, notional: { min: 10, minBuffer: 0 } },
}))
afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})
it.each(["COMPLETE", "PARTIAL", "CLOSE", "DECLINED", "LIMIT_FAILED"])(
  "reviews a single live basket and checks %s",
  async scenario => {
    const changes: unknown[] = []
    const failed = vi.fn()
    const writes: unknown[] = []
    let config: unknown
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as {
          type: string
          coin: string
          items: unknown
          action: string
          order: unknown
          position: string
          drift: string
        }
        if (body.type === "activeAssetData") {
          return Response.json({
            coin: body.coin,
            user,
            leverage: {
              type: body.coin === "BTC" ? "isolated" : "cross",
              value: 5,
            },
          })
        }
        if (body.action === "setIsolated") {
          changes.push(body.items)
          return Response.json({
            results: [
              {
                symbol: "BTC",
                kind: scenario === "LIMIT_FAILED" ? "failed" : "applied",
              },
            ],
          })
        }
        if (path === "/hl/info") return Response.json({ BTC: "100", ETH: "50" })
        switch (body.action) {
          case "triggers":
            return Response.json({
              triggers: [
                {
                  id: "add",
                  status: "ACTIVE",
                  intent: "ADJUST",
                  context: {
                    position: { id: p.positionId },
                    legs: [
                      { symbol: "BTC", mode: "USD", amount: "50", side: "BUY" },
                    ],
                  },
                  condition: {
                    type: "weighted_ratio",
                    data: {
                      priceSource: "mid",
                      track: "TROUGH",
                      threshold: 1.25,
                    },
                  },
                },
              ],
            })
          case "positions":
            return Response.json({ positions: [p] })
          case "catalog":
            return Response.json({ instruments })
          case "chase":
            writes.push(body)
            return Response.json({
              execution: { id: "exec", status: "ACTIVE" },
            })
          case "execution":
            return Response.json({
              execution: {
                id: "exec",
                status: "COMPLETED",
                fulfillment: scenario === "PARTIAL" ? "PARTIAL" : "COMPLETE",
              },
            })
          case "detail":
            return Response.json({
              ledger: p,
              autoRebalance: config ? [config] : [],
            })
          case "automate":
            config = {
              id: "config",
              positionId: p.positionId,
              status: "ACTIVE",
              minimumDriftPct: body.drift,
              weightSource: "INITIAL_WEIGHT",
            }
            return Response.json({ config })
          default:
            throw Error("Unexpected request")
        }
      }),
    )
    const ask = vi.fn(async () => scenario !== "DECLINED")
    const [rows, publish] = createSignal<LiveSleeve[]>([])
    render(() => (
      <>
        <LiveTrading
          publish={publish}
          account="account"
          exchangeIdentifier={user}
          access="access"
          token="token"
          register={() => undefined}
          run={job => void job().catch(failed)}
          ask={ask}
          current={() => undefined}
          budget={() => 0}
        />
        <Show when={rows()[0]}>{row => <LiveBody row={row()} />}</Show>
      </>
    ))
    await screen.findByLabelText("Change %")
    await screen.findByText("Mid < 1.25")
    fireEvent.input(screen.getByLabelText("Change %"), {
      target: { value: "25" },
    })
    fireEvent.click(screen.getByText(scenario === "CLOSE" ? "Close" : "Scale"))
    await waitFor(() => {
      expect(ask).toHaveBeenCalledOnce()
    })
    if (scenario === "LIMIT_FAILED") {
      await waitFor(() => {
        expect(failed).toHaveBeenCalledOnce()
      })
      expect(changes).toHaveLength(1)
      expect(writes).toHaveLength(0)
      return
    }
    if (scenario === "DECLINED") {
      expect(changes).toEqual([])
      expect(writes).toHaveLength(0)
      return
    }
    await screen.findByText(
      scenario === "COMPLETE" ? /Auto-rebalance active/ : /COMPLETED/,
    )
    expect(changes).toEqual(
      scenario === "CLOSE" ? [] : [[{ symbol: "BTC", leverage: 3 }]],
    )
    expect(writes[0]).not.toHaveProperty("order.maxIsolatedLeverage")
    expect(writes).toEqual([
      expect.objectContaining({
        account: "account",
        close: scenario === "CLOSE",
        position: "position1",
        order: expect.objectContaining({
          type: "CHASE_LIMIT",
          deadlineSec: 120,
          onDeadline: "CROSS",
          repriceThresholdBps: 10,
          legs:
            scenario === "CLOSE"
              ? []
              : [
                  {
                    symbol: "BTC",
                    amount: "0.5",
                    mode: "QUANTITY",
                    side: "BUY",
                  },
                  {
                    symbol: "ETH",
                    amount: "1",
                    mode: "QUANTITY",
                    side: "SELL",
                  },
                ],
        }),
      }),
    ])
    expect(!!config).toBe(scenario === "COMPLETE")
  },
)
