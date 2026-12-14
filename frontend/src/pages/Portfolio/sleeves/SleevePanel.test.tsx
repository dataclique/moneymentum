import { render, screen, fireEvent } from "@solidjs/testing-library"
import { expect, it, vi } from "vitest"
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
    expect(screen.queryByRole("listbox")).toBeNull()
    fireEvent.click(screen.getByText("+ Leg"))
    const second = screen.getAllByLabelText("Contract")[1]
    input.focus()
    fireEvent.input(input, { target: { value: "flx:g" } })
    fireEvent.keyDown(input, { key: "Tab" })
    expect(second).toHaveFocus()
    expect(input).toHaveValue("flx:GOLD")
    fireEvent.keyDown(second, { key: "Tab", shiftKey: true })
    expect(input).toHaveFocus()
    expect(second).toHaveValue("")
    input.blur()
    fireEvent.click(screen.getByText("Optimize"))
    const benchmark = screen.getByLabelText("Benchmark")
    fireEvent.focus(benchmark)
    fireEvent.input(benchmark, { target: { value: "flx:g" } })
    fireEvent.click(screen.getByRole("option"))
    expect(benchmark).toHaveValue("flx:GOLD")
    expect(fetchMarkets).toHaveBeenCalledTimes(4)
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
