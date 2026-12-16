import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@solidjs/testing-library"
import { createSignal, Show } from "solid-js"
import { expect, it, vi } from "vitest"
import { SleevePanel } from "./SleevePanel"
import { createWalletLink } from "./walletLink"
import { authorize, signIn, callback } from "./auth"

const wallet = "0x123"
const modal = vi.hoisted(() => ({
  getAddress: vi.fn(),
  open: vi.fn(),
  subscribeAccount: vi.fn().mockReturnValue(() => undefined),
  subscribeProviders: vi.fn().mockReturnValue(() => undefined),
  subscribeState: vi.fn().mockReturnValue(() => undefined),
}))
vi.mock("@/reown/evmAppKit", () => ({
  ensureEvmAppKit: async () => modal,
  readEvmAddressFromAccountState: (s: { address: string }) => s.address,
  readConnectedEip1193Provider: () => (modal.getAddress() ? {} : null),
}))
vi.mock("./auth", async importOriginal => ({
  ...(await importOriginal<typeof import("./auth")>()),
  signIn: vi.fn(async () => ({ wallet, token: "session" })),
  sync: vi.fn(async () => ({ wallet, book: null, revision: 0 })),
  callback: vi.fn(),
  authorize: vi.fn(),
}))
it("continues a single click through a guest panel remount and delayed wallet provider", async () => {
  const [address, setAddress] = createSignal("guest")
  const view = render(() => {
    const link = createWalletLink()
    return (
      <Show when={address()} keyed>
        {id => <SleevePanel walletLink={link} wallet={id} />}
      </Show>
    )
  })
  fireEvent.click(screen.getByText("Connect wallet"))
  await waitFor(() => {
    expect(modal.open).toHaveBeenCalledOnce()
  })
  setAddress(wallet)
  const connected = modal.subscribeAccount.mock.calls[0][0] as (s: {
    address: string
  }) => void
  connected({ address: wallet })
  expect(signIn).not.toHaveBeenCalled()
  modal.getAddress.mockReturnValue(wallet)
  const ready = modal.subscribeProviders.mock.calls[0][0] as () => void
  ready()
  await waitFor(() => {
    expect(authorize).toHaveBeenCalledOnce()
  })
  expect(signIn).toHaveBeenCalledExactlyOnceWith(wallet)
  view.unmount()
  sessionStorage.clear()
})
it("loads a single Pear account after consent without a second connection click", async () => {
  history.replaceState(null, "", "/portfolio?state=test")
  vi.mocked(callback).mockResolvedValueOnce({
    user: { wallet, token: "session" },
    access: "test",
  })
  const request = vi.fn().mockResolvedValueOnce(
    Response.json({
      accounts: [
        { id: "12345678", alias: "Primary", connector: "hyperliquid" },
      ],
    }),
  )
  request.mockResolvedValueOnce(Response.json({ positions: [] }))
  vi.stubGlobal("fetch", request)
  try {
    render(() => <SleevePanel wallet={wallet} />)
    expect(await screen.findByText("Pear · …345678")).toBeVisible()
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][1]).toMatchObject({
      body: expect.stringContaining("positions"),
    })
    expect(screen.queryByText("Save")).toBeNull()
  } finally {
    history.replaceState(null, "", "/")
    sessionStorage.clear()
    vi.unstubAllGlobals()
  }
})

vi.mock("./planning", async importOriginal => ({
  ...(await importOriginal<typeof import("./planning")>()),
  history: () => new Promise(() => undefined),
}))
it.each([401, 200])(
  "keeps the Quant save outcome by the sleeve after a %i readback",
  async status => {
    history.replaceState(null, "", "/portfolio?state=test")
    vi.mocked(callback).mockResolvedValueOnce({
      user: { wallet, token: "session" },
      access: "test",
    })
    const symbols = ["W", "TNSR"]
    const key = "moneymentum.sleeves.v2." + wallet
    localStorage.setItem(
      key,
      JSON.stringify({
        gross: 900,
        sleeves: [
          {
            name: "Quant",
            allocation: 100,
            benchmark: "BTC",
            anchor: 0,
            adds: [],
            legs: symbols.map((ticker, i) => ({
              ticker,
              weight: i ? -50 : 50,
              market: null,
              rates: null,
            })),
          },
        ],
      }),
    )
    const basket = {
      id: "confirmed",
      name: "Quant",
      legs: symbols.map((symbol, i) => ({
        symbol,
        weight: 0.5,
        side: i ? "SELL" : "BUY",
      })),
    }
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          accounts: [
            { id: "12345678", alias: "Primary", connector: "hyperliquid" },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ positions: [] }))
      .mockResolvedValueOnce(
        Response.json({
          instruments: symbols.map(base => ({
            type: "perp",
            base,
            id: base,
            tradeability: { status: "tradable" },
            precision: {
              quantity: { step: 1 },
              notional: { min: 10, minBuffer: 0 },
            },
          })),
        }),
      )
      .mockResolvedValueOnce(Response.json({ W: "1", TNSR: "1" }))
      .mockResolvedValueOnce(Response.json({ basket }))
      .mockResolvedValueOnce(Response.json({ baskets: [basket] }, { status }))
    vi.stubGlobal("fetch", request)
    try {
      render(() => <SleevePanel wallet={wallet} />)
      await screen.findByText("Pear · …345678")
      fireEvent.click(screen.getByText("Save to Pear"))
      const dialog = await screen.findByRole("dialog")
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save to Pear" }),
      )
      expect(
        await screen.findByText(
          status === 401
            ? /Save unconfirmed.*Pear disconnected/
            : /Quant verified in Pear account …345678/,
        ),
      ).toBeVisible()
      expect(
        screen.getByText(
          status === 401 ? "Connect to save to Pear" : "Save to Pear",
        ),
      ).toBeVisible()
      expect(request).toHaveBeenCalledTimes(6)
    } finally {
      localStorage.removeItem(key)
      history.replaceState(null, "", "/")
      sessionStorage.clear()
      vi.unstubAllGlobals()
    }
  },
)
it("folds a live Pear basket into its named sleeve without duplicating the draft", async () => {
  history.replaceState(null, "", "/portfolio?state=test")
  vi.mocked(callback).mockResolvedValueOnce({
    user: { wallet, token: "session" },
    access: "test",
  })
  const key = "moneymentum.sleeves.v2." + wallet
  const draft = JSON.stringify({
    gross: 900,
    sleeves: [
      {
        name: "Quant",
        allocation: 100,
        benchmark: "BTC",
        anchor: 0,
        adds: [],
        legs: ["W", "TNSR"].map((ticker, i) => ({
          ticker,
          weight: i ? -50 : 50,
          market: null,
          rates: null,
        })),
      },
    ],
  })
  localStorage.setItem(key, draft)
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { action: string }
      if (path === "/hl/info") return Response.json({ W: "10", TNSR: "20" })
      if (body.action === "accounts") {
        return Response.json({
          accounts: [
            { id: "primary", alias: "Primary", connector: "hyperliquid" },
          ],
        })
      }
      if (body.action === "positions") {
        return Response.json({
          positions: [
            {
              positionId: "abc",
              origin: "PEAR",
              legs: [
                { asset: "161", remaining: { quantity: "-3" } },
                { asset: "224", remaining: { quantity: "+4" } },
              ],
            },
          ],
        })
      }
      if (body.action === "catalog") {
        return Response.json({
          instruments: ["W", "TNSR"].map((base, i) => ({
            id: i ? "161" : "224",
            type: "perp",
            base,
            tradeability: { status: "tradable" },
            precision: {
              quantity: { step: 1 },
              notional: { min: 10, minBuffer: 0 },
            },
          })),
        })
      }
      throw Error("Unexpected write")
    }),
  )
  try {
    const view = render(() => <SleevePanel wallet={wallet} />)
    expect(await screen.findByText("Live $100.00")).toBeVisible()
    expect(view.container.querySelectorAll(".groupbar")).toHaveLength(1)
    expect(screen.getByLabelText("Collapse Quant")).toBeVisible()
    expect(screen.getByText("Scale")).toBeVisible()
    expect(screen.queryByText("Review chase")).toBeNull()
    expect(screen.queryByText(/224/)).toBeNull()
    const grid = () => screen.getByRole("table")
    expect(grid()).toBeInTheDocument()
    const headings = () =>
      Array.from(grid().querySelectorAll("thead th")).map(el => el.textContent)
    const liveHeaders = headings()
    expect(grid().querySelector("tbody tr td")?.textContent).toContain("W")
    expect(grid().querySelector("tbody")?.textContent).toContain("40.00%")
    expect(grid().querySelector("tfoot")?.textContent).toContain("$100.00")
    expect(grid().querySelector("tbody :is(input, button)")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Target" }))
    expect(headings()).toEqual(liveHeaders)
    expect(grid().querySelector("tbody input")).toBeInTheDocument()
    expect(screen.queryByText("Scale")).toBeNull()
    expect(screen.queryByText("Review chase")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Live" }))
    expect(screen.getByText("Scale")).toBeVisible()
    fireEvent.click(screen.getByLabelText("Collapse Quant"))
    expect(screen.queryByText("Scale")).toBeNull()
    expect(screen.getByText("Live $100.00")).toBeVisible()
    expect(localStorage.getItem(key)).toBe(draft)
  } finally {
    localStorage.removeItem(key)
    sessionStorage.clear()
    history.replaceState(null, "", "/")
    vi.unstubAllGlobals()
  }
})
