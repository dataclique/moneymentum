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
const instruments = ["BTC", "ETH"].map(base => ({
  id: base,
  base,
  type: "perp",
  tradeability: { status: "tradable" },
  precision: { quantity: { step: 0.001 }, notional: { min: 10, minBuffer: 0 } },
}))
afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})
it.each(["COMPLETE", "PARTIAL", "CLOSE", "DECLINED"])(
  "reviews a single live basket and checks %s",
  async scenario => {
    const writes: unknown[] = []
    let config: unknown
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as {
          action: string
          order: unknown
          position: string
          drift: string
        }
        if (path === "/hl/info") return Response.json({ BTC: "100", ETH: "50" })
        switch (body.action) {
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
              status: "OPEN",
              position: {
                id: p.positionId,
                origin: p.origin,
                activeExecution: null,
                exposure: { BTC: "+2", ETH: "-4" },
              },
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
          access="access"
          token="token"
          register={() => undefined}
          run={job => void job()}
          ask={ask}
          current={() => undefined}
          budget={() => 0}
        />
        <Show when={rows()[0]}>{row => <LiveBody row={row()} />}</Show>
      </>
    ))
    await screen.findByLabelText("Change %")
    fireEvent.input(screen.getByLabelText("Change %"), {
      target: { value: "25" },
    })
    fireEvent.click(screen.getByText(scenario === "CLOSE" ? "Close" : "Scale"))
    await waitFor(() => {
      expect(ask).toHaveBeenCalledOnce()
    })
    if (scenario === "DECLINED") {
      expect(writes).toHaveLength(0)
      return
    }
    await screen.findByText(
      scenario === "COMPLETE" ? /Auto-rebalance active/ : /COMPLETED/,
    )
    expect(writes).toEqual([
      expect.objectContaining({
        account: "account",
        close: scenario === "CLOSE",
        position: "position1",
        order: expect.objectContaining({
          type: "CHASE_LIMIT",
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
    if (scenario === "CLOSE") {
      expect(ask).toHaveBeenCalledWith(
        expect.stringContaining("SELL  BTC   × 2\nBUY  ETH   × 4"),
        "Close basket",
      )
    }
    if (scenario === "PARTIAL") {
      expect(localStorage.getItem("moneymentum.pear.pending.account")).toBe(
        "unknown",
      )
      expect(screen.getByText("Scale")).toBeDisabled()
      expect(screen.getByText("Close")).toBeDisabled()
    }
    if (scenario === "COMPLETE") {
      await waitFor(() => {
        expect(
          localStorage.getItem("moneymentum.pear.pending.account"),
        ).toBeNull()
      })
    }
  },
)
