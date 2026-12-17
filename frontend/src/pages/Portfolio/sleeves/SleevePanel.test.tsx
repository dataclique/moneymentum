import { render, screen, fireEvent } from "@solidjs/testing-library"
import { expect, it, vi } from "vitest"
import { createScratchpad } from "./scratchpad"
import { PortfolioKeyboardProvider } from "../keyboard"
import { SleevePanel } from "./SleevePanel"
it("keeps copies unallocated across reloads", () => {
  localStorage.clear()
  const view = render(() => <SleevePanel />)
  fireEvent.click(screen.getByText("+ Sleeve"))
  fireEvent.change(screen.getByLabelText("Sleeve name"), {
    target: { value: "Macro" },
  })
  fireEvent.keyDown(screen.getByLabelText("Sleeve actions"), { key: "Enter" })
  fireEvent.keyDown(screen.getByText("Duplicate"), { key: "Enter" })
  expect(screen.getByLabelText("Allocation %")).toHaveValue(0)
  view.unmount()
  render(() => <SleevePanel />)
  expect(screen.getByLabelText("Sleeve name")).toHaveValue("Macro")
  expect(screen.getByText(/Macro copy/)).toBeTruthy()
})
it("keeps file actions behind the portfolio menu", () => {
  localStorage.clear()
  render(() => <SleevePanel />)
  expect(screen.queryByText("Export")).toBeNull()
  fireEvent.click(screen.getByLabelText("Portfolio actions"))
  expect(screen.getByText("Export")).toBeVisible()
})

it("reveals risk and entry controls only after adding a leg", () => {
  localStorage.clear()
  render(() => <SleevePanel />)
  fireEvent.click(screen.getByText("+ Sleeve"))
  expect(screen.queryByRole("table")).toBeNull()
  expect(screen.queryByText("Optimize")).toBeNull()
  expect(screen.queryByText(/Entry plan/)).toBeNull()
  fireEvent.click(screen.getByText("+ Leg"))
  expect(screen.getByRole("table")).toBeVisible()
  expect(screen.getByText("Optimize")).toBeVisible()
  expect(screen.getByText(/Entry plan/).closest("details")).not.toHaveAttribute(
    "open",
  )
  fireEvent.click(screen.getByLabelText("Remove leg"))
  expect(screen.queryByRole("table")).toBeNull()
})

it("searches qualified tickers and commits the highest open interest match on Enter", async () => {
  localStorage.clear()
  const fetchMarkets = vi.fn(async (_url: string, init: { body: string }) => {
    const { type, dex } = JSON.parse(init.body) as {
      type: string
      dex: string
    }
    if (type === "perpDexs") {
      return Response.json([null, { name: "flx" }, { name: "xyz" }])
    }
    return Response.json([
      {
        universe: [
          { name: dex ? dex + ":GOLD" : "BTC" },
          { name: "OLDGOLD", isDelisted: true },
        ],
      },
      [{ openInterest: dex === "xyz" ? "5" : "2", markPx: "100" }],
    ])
  })
  vi.stubGlobal("fetch", fetchMarkets)
  try {
    render(() => <SleevePanel />)
    fireEvent.click(screen.getByText("+ Sleeve"))
    fireEvent.click(screen.getByText("+ Leg"))
    const input = screen.getByLabelText("Contract")
    fireEvent.focus(input)
    fireEvent.input(input, { target: { value: "gold" } })
    const options = await screen.findAllByRole("option")
    expect(options).toHaveLength(2)
    expect(options[0]).toHaveTextContent("xyz:GOLD")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(input).toHaveValue("xyz:GOLD")
    await Promise.resolve()
    const continuation = screen.getAllByLabelText("Contract")[1]
    expect(continuation).toHaveFocus()
    fireEvent.input(continuation, { target: { value: "BTC" } })
    fireEvent.keyDown(continuation, { key: "Enter" })
    await Promise.resolve()
    expect(continuation).toHaveValue("BTC")
    const blank = screen.getAllByLabelText("Contract")[2]
    expect(blank).toHaveFocus()
    blank.blur()
    expect(screen.getAllByLabelText("Contract")).toHaveLength(2)
    fireEvent.click(screen.getAllByLabelText("Remove leg")[1])
    fireEvent.click(screen.getByText("+ Leg"))
    const second = screen.getAllByLabelText("Contract")[1]
    input.focus()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(second).toHaveFocus()
    input.focus()
    fireEvent.input(input, { target: { value: "flx:g" } })
    fireEvent.keyDown(input, { key: "Tab" })
    const weight = screen.getAllByLabelText("Weight %")[0]
    expect(weight).toHaveFocus()
    const usd = screen.getAllByLabelText("Notional USD")[0]
    fireEvent.keyDown(weight, { key: "Tab" })
    expect(usd).toHaveFocus()
    fireEvent.keyDown(usd, { key: "Tab" })
    expect(second).toHaveFocus()
    expect(input).toHaveValue("flx:GOLD")
    fireEvent.keyDown(second, { key: "Tab", shiftKey: true })
    expect(usd).toHaveFocus()
    fireEvent.keyDown(usd, { key: "Tab", shiftKey: true })
    expect(weight).toHaveFocus()
    weight.blur()
    expect(second).toHaveValue("")
    input.blur()
    fireEvent.click(screen.getByText("Optimize"))
    const benchmark = screen.getByLabelText("Benchmark")
    fireEvent.focus(benchmark)
    fireEvent.input(benchmark, { target: { value: "flx:g" } })
    fireEvent.click(screen.getByRole("option"))
    expect(benchmark).toHaveValue("flx:GOLD")
    expect(
      fetchMarkets.mock.calls.filter(
        ([url]) => !url.startsWith("/api/candles/1d"),
      ),
    ).toHaveLength(4)
  } finally {
    vi.unstubAllGlobals()
  }
})
it("undoes a local deletion without interrupting the editor", () => {
  localStorage.clear()
  render(() => <SleevePanel />)
  fireEvent.click(screen.getByText("+ Sleeve"))
  fireEvent.click(screen.getByText("+ Leg"))
  fireEvent.keyDown(screen.getByLabelText("Sleeve actions"), { key: "Enter" })
  fireEvent.keyDown(screen.getByText("Delete"), { key: "Enter" })
  expect(screen.queryByLabelText("Sleeve name")).toBeNull()
  fireEvent.click(screen.getByText("Undo"))
  expect(screen.getByLabelText("Contract")).toBeVisible()
  expect(screen.queryByText("Undo")).toBeNull()
})

it("keeps the draft when replacement is cancelled in the dashboard", async () => {
  localStorage.clear()
  localStorage.setItem(
    "moneymentum.sleeves.v1",
    JSON.stringify({ gross: 40, sleeves: [] }),
  )
  render(() => <SleevePanel />)
  fireEvent.click(screen.getByText("+ Sleeve"))
  fireEvent.click(screen.getByLabelText("Portfolio actions"))
  fireEvent.click(screen.getByText("Import legacy"))
  expect(await screen.findByRole("dialog")).toHaveTextContent("Replace draft")
  fireEvent.click(screen.getByText("Cancel"))
  expect(screen.getByLabelText("Sleeve name")).toBeVisible()
})

it("sizes either side from USD and keeps navigation local to sleeve rows", async () => {
  localStorage.clear()
  render(() => {
    const pad = createScratchpad()
    return (
      <PortfolioKeyboardProvider actions={pad.keys}>
        <SleevePanel register={pad.register} report={pad.report} />
      </PortfolioKeyboardProvider>
    )
  })
  fireEvent.change(screen.getByLabelText("Gross $"), {
    target: { value: "1000" },
  })
  fireEvent.click(screen.getByText("+ Sleeve"))
  fireEvent.change(screen.getByLabelText("Allocation %"), {
    target: { value: "50" },
  })
  fireEvent.keyDown(window, { key: "l" })
  await Promise.resolve()
  const ticker = screen.getByLabelText("Contract")
  expect(ticker).toHaveFocus()
  fireEvent.keyDown(ticker, { key: "l" })
  expect(screen.getAllByLabelText("Contract")).toHaveLength(1)
  fireEvent.click(screen.getByText("+ Leg"))
  await Promise.resolve()
  expect(screen.getAllByLabelText("Contract")[1]).toHaveFocus()
  const [first, second] = screen.getAllByRole("row").slice(1)
  fireEvent.click(screen.getAllByText("LONG")[0])
  const usd = screen.getAllByLabelText("Notional USD")[0]
  fireEvent.input(usd, { target: { value: "75" } })
  const weight = screen.getAllByLabelText("Weight %")[0]
  expect(weight).toHaveValue(15)
  expect(screen.getByText("SHORT")).toBeVisible()
  fireEvent.click(first)
  fireEvent.keyDown(first, { key: "w" })
  expect(weight).toHaveFocus()
  fireEvent.input(weight, { target: { value: "20" } })
  fireEvent.keyDown(weight, { key: "Enter" })
  expect(usd).toHaveValue(100)
  const below = screen.getAllByLabelText("Weight %")[1]
  expect(below).toHaveFocus()
  fireEvent.keyDown(below, { key: "Enter", shiftKey: true })
  expect(weight).toHaveFocus()
  fireEvent.keyDown(weight, { key: "Escape" })
  fireEvent.click(first)
  fireEvent.keyDown(first, { key: "a" })
  expect(ticker).toHaveFocus()
  fireEvent.keyDown(ticker, { key: "Escape" })
  fireEvent.keyDown(first, { key: "s" })
  expect(screen.queryByText("SHORT")).toBeNull()
  fireEvent.keyDown(first, { key: "j" })
  expect(second).toHaveAttribute("aria-selected", "true")
  fireEvent.keyDown(second, { key: "k" })
  fireEvent.keyDown(first, { key: "n" })
  expect(usd).toHaveFocus()
  fireEvent.keyDown(usd, { key: "Escape" })
  fireEvent.keyDown(first, { key: "d" })
  expect(screen.getAllByLabelText("Contract")).toHaveLength(1)
})

it("scales all sleeves with perp equity and preserves the other budget on USD edits", () => {
  localStorage.clear()
  render(() => <SleevePanel equity={[Date.now(), "500"]} />)
  fireEvent.click(screen.getByText("+ Sleeve"))
  const amount = () => screen.getAllByLabelText(/Sleeve notional USD/)
  fireEvent.change(amount()[0], { target: { value: "500" } })
  expect(screen.getByLabelText("Gross $")).toHaveValue(500)
  fireEvent.click(screen.getByText("+ Sleeve"))
  fireEvent.change(amount()[1], { target: { value: "250" } })
  expect(amount()[0]).toHaveValue(500)
  expect(screen.getByLabelText("Gross $")).toHaveValue(750)
  fireEvent.input(
    screen.getByRole("spinbutton", { name: "Portfolio leverage" }),
    { target: { value: "3" } },
  )
  expect(amount()[0]).toHaveValue(1000)
  expect(amount()[1]).toHaveValue(500)
})
it("shows joint betas and optimizes 99.98% to 100% without a wallet", async () => {
  localStorage.clear()
  const legs = ["xyz:XYZ100", "para:2Y"].map((ticker, i) => ({
    ticker,
    weight: i ? -49.99 : 49.99,
    market: null,
    rates: null,
  }))
  localStorage.setItem(
    "moneymentum.sleeves.v2.guest",
    JSON.stringify({
      gross: 0,
      sleeves: [
        {
          name: "Test",
          allocation: 100,
          benchmark: legs[0].ticker,
          legs,
          adds: [],
          anchor: 0,
        },
      ],
    }),
  )
  const end = Math.floor(Date.now() / 86400000) - 1
  const lines = [
    [100, 101, 99, 100, 98],
    [4, 4, 4.1, 4, 4.2],
  ].flatMap((prices, j) =>
    prices.map((close, i) =>
      JSON.stringify({
        ticker: legs[j].ticker.replace(":", "-"),
        close,
        timestamp: new Date((end - 4 + i) * 86400000).toISOString(),
      }),
    ),
  )
  const candles = vi.fn(async (url: string) =>
    url.includes("/funding")
      ? Response.json(
          legs.flatMap(leg => [0, 1, 2, 3].map(i => [leg.ticker, end - i, 0])),
        )
      : new Response(lines.join("\n")),
  )
  vi.stubGlobal("fetch", candles)
  try {
    render(() => <SleevePanel />)
    await screen.findByText("-0.4999")
    expect(screen.queryByText(/matched days/)).toBeNull()
    fireEvent.click(screen.getByLabelText("How betas are calculated"))
    expect(await screen.findByText(/Used 4 of 60 days/)).toBeVisible()
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.getAllByText("1.0000")).toHaveLength(2)
    expect(screen.getByText("-0.4999")).toBeVisible()
    fireEvent.click(screen.getByText("Optimize"))
    fireEvent.click(await screen.findByText("Apply"))
    expect(screen.getByText("100.00%")).toBeVisible()
    expect(screen.getByText("-0.5000")).toBeVisible()
    expect(candles).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

it("queues missing funding automatically and reports pending work", async () => {
  localStorage.clear()
  sessionStorage.clear()
  const leg = { ticker: "BTC", weight: 100, market: null, rates: null }
  localStorage.setItem(
    "moneymentum.sleeves.v2.guest",
    JSON.stringify({
      gross: 0,
      sleeves: [
        {
          name: "Test",
          allocation: 100,
          benchmark: "BTC",
          legs: [leg],
          adds: [],
          anchor: 0,
        },
      ],
    }),
  )
  const timestamp = new Date(
    (Math.floor(Date.now() / 86400000) - 1) * 86400000,
  ).toISOString()
  const rows = ["BTC", "para-2Y"]
    .map(ticker => JSON.stringify({ ticker, timestamp, close: 1 }))
    .join("\n")
  const request = vi.fn(async (url: string) =>
    url.includes("/refresh")
      ? new Response(null, { status: 202 })
      : url.includes("/funding")
        ? Response.json([])
        : new Response(rows),
  )
  vi.stubGlobal("fetch", request)
  try {
    render(() => <SleevePanel />)
    expect(
      await screen.findByText(
        "Funding ingestion pending…",
        {},
        { timeout: 3000 },
      ),
    ).toBeVisible()
    expect(request).toHaveBeenCalledWith(
      "/api/candles/1d/refresh?source=funding",
      expect.objectContaining({ method: "POST" }),
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

it("restores the session automatically after a backend restart", async () => {
  localStorage.clear()
  const wallet = "test-wallet"
  const key = "moneymentum.session." + wallet
  sessionStorage.setItem(key, JSON.stringify({ wallet, token: "fixture" }))
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ wallet, revision: 2, book: null }))
  vi.stubGlobal("fetch", request)
  try {
    render(() => <SleevePanel wallet={wallet} />)
    expect(screen.getByText("Connecting…")).toBeVisible()
    expect(screen.getByText("+ Sleeve")).toBeEnabled()
    expect(await screen.findByText("Save", {}, { timeout: 3500 })).toBeVisible()
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    sessionStorage.removeItem(key)
    vi.unstubAllGlobals()
  }
})

it("reconciles remote changes on session restore and uses the server revision", async () => {
  localStorage.clear()
  sessionStorage.clear()
  const wallet = "restore-wallet"
  const draftKey = "moneymentum.sleeves.v2." + wallet
  const sessionKey = "moneymentum.session." + wallet
  const localBook = {
    gross: 100,
    sleeves: [
      {
        name: "Local",
        allocation: 100,
        benchmark: "BTC",
        legs: [],
        adds: [],
        anchor: 0,
      },
    ],
  }
  const remoteBook = {
    gross: 200,
    sleeves: [
      {
        name: "Remote",
        allocation: 100,
        benchmark: "BTC",
        legs: [],
        adds: [],
        anchor: 0,
      },
    ],
  }
  localStorage.setItem(draftKey, JSON.stringify(localBook))
  sessionStorage.setItem(
    sessionKey,
    JSON.stringify({ wallet, token: "fixture", revision: 1 }),
  )
  const request = vi.fn(async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? "null") as {
      revision?: number
      book?: unknown
    } | null
    if (body?.revision !== undefined) {
      return Response.json({
        wallet,
        revision: body.revision + 1,
        book: body.book ?? null,
      })
    }
    return Response.json({ wallet, revision: 5, book: remoteBook })
  })
  vi.stubGlobal("fetch", request)
  try {
    render(() => <SleevePanel wallet={wallet} />)
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Load your saved portfolio and replace this browser draft?",
    )
    fireEvent.click(screen.getByRole("button", { name: "Replace draft" }))
    expect(await screen.findByLabelText("Sleeve name")).toHaveValue("Remote")
    fireEvent.click(screen.getByText("Save"))
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2)
    })
    const saveBody = JSON.parse(
      (request.mock.calls[1][1] as { body: string }).body,
    ) as { revision: number }
    expect(saveBody.revision).toBe(5)
  } finally {
    sessionStorage.removeItem(sessionKey)
    vi.unstubAllGlobals()
  }
})

it("prompts before replacing an explicitly saved empty sleeve list", async () => {
  localStorage.clear()
  sessionStorage.clear()
  const wallet = "empty-draft-wallet"
  const draftKey = "moneymentum.sleeves.v2." + wallet
  const sessionKey = "moneymentum.session." + wallet
  localStorage.setItem(draftKey, JSON.stringify({ gross: 0, sleeves: [] }))
  sessionStorage.setItem(
    sessionKey,
    JSON.stringify({ wallet, token: "fixture" }),
  )
  const remoteBook = {
    gross: 100,
    sleeves: [
      {
        name: "Deleted Sleeve",
        allocation: 100,
        benchmark: "BTC",
        legs: [],
        adds: [],
        anchor: 0,
      },
    ],
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ wallet, revision: 3, book: remoteBook })),
  )
  try {
    render(() => <SleevePanel wallet={wallet} />)
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Load your saved portfolio and replace this browser draft?",
    )
    fireEvent.click(screen.getByText("Cancel"))
    expect(screen.queryByLabelText("Sleeve name")).toBeNull()
  } finally {
    sessionStorage.removeItem(sessionKey)
    vi.unstubAllGlobals()
  }
})

it("keeps revision unset when saving a remote book to localStorage fails", async () => {
  localStorage.clear()
  sessionStorage.clear()
  const wallet = "quota-wallet"
  const sessionKey = "moneymentum.session." + wallet
  sessionStorage.setItem(
    sessionKey,
    JSON.stringify({ wallet, token: "fixture" }),
  )
  const remoteBook = {
    gross: 100,
    sleeves: [
      {
        name: "Remote",
        allocation: 100,
        benchmark: "BTC",
        legs: [],
        adds: [],
        anchor: 0,
      },
    ],
  }
  const request = vi.fn(async () =>
    Response.json({ wallet, revision: 4, book: remoteBook }),
  )
  vi.stubGlobal("fetch", request)
  const setItem = vi
    .spyOn(localStorage, "setItem")
    .mockImplementation(() => {
      throw Error("QuotaExceededError")
    })
  try {
    render(() => <SleevePanel wallet={wallet} />)
    expect(
      await screen.findByText(
        "Draft not saved. Check numbers and browser storage.",
      ),
    ).toBeVisible()
    fireEvent.click(screen.getByText("Save"))
    expect(
      await screen.findByText("Sign in to load your latest revision."),
    ).toBeVisible()
    expect(request).toHaveBeenCalledTimes(1)
  } finally {
    setItem.mockRestore()
    sessionStorage.removeItem(sessionKey)
    vi.unstubAllGlobals()
  }
})

it("optimizes two-factor sleeves with more than two legs into whole percentages", async () => {
  localStorage.clear()
  sessionStorage.clear()
  const legs = [
    { ticker: "ETH", weight: 50, market: null, rates: null },
    { ticker: "BTC", weight: -30, market: null, rates: null },
    { ticker: "para:2Y", weight: -20, market: null, rates: null },
  ]
  localStorage.setItem(
    "moneymentum.sleeves.v2.guest",
    JSON.stringify({
      gross: 1000,
      sleeves: [
        {
          name: "ThreeLeg",
          allocation: 100,
          benchmark: "BTC",
          legs,
          adds: [],
          anchor: 0,
        },
      ],
    }),
  )
  const end = Math.floor(Date.now() / 86400000) - 1
  const series = [
    [100, 102, 101, 104, 103, 106],
    [200, 202, 200, 204, 203, 207],
    [4.0, 4.05, 4.02, 4.1, 4.08, 4.15],
  ]
  const lines = series.flatMap((prices, j) =>
    prices.map((close, i) =>
      JSON.stringify({
        ticker: legs[j].ticker.replace(":", "-"),
        close,
        timestamp: new Date((end - 5 + i) * 86400000).toISOString(),
      }),
    ),
  )
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("/funding")
        ? Response.json(
            legs.flatMap(l => [0, 1, 2, 3, 4].map(i => [l.ticker, end - i, 0])),
          )
        : new Response(lines.join("\n")),
    ),
  )
  try {
    render(() => <SleevePanel />)
    await screen.findAllByText("1.0000")
    fireEvent.click(screen.getByText("Optimize"))
    fireEvent.click(await screen.findByText("Apply"))
    const weights = screen
      .getAllByLabelText("Weight %")
      .map(el => Number((el as HTMLInputElement).value))
    expect(weights.every(w => Number.isInteger(w))).toBe(true)
    expect(weights.reduce((a, b) => a + b, 0)).toBe(100)
  } finally {
    vi.unstubAllGlobals()
  }
})
