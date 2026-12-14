import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render, screen, fireEvent } from "@solidjs/testing-library"
import { QuantPanel } from "./QuantPanel"

const query = vi.hoisted(() => vi.fn())

vi.mock("@tanstack/solid-query", () => ({
  useQuery: () => query() ?? { isFetching: false },
}))

afterEach(() => {
  query.mockReset()
  localStorage.clear()
})

it("restores selections and keeps valid windows separately per timeframe", () => {
  const first = render(() => <QuantPanel />)
  const select = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } })
  const edit = (name: string, value: string) =>
    fireEvent.input(screen.getByLabelText(name), { target: { value } })
  edit("Benchmark", "DOGE")
  select("Bars", "1d")
  edit("Beta", "60")
  edit("Momentum", "30")
  edit("Reversion", "14")
  select("Per side", "20")
  select("Bars", "15m")
  expect(screen.getByLabelText("Beta")).toHaveValue(480)
  select("Bars", "1d")
  expect(screen.getByLabelText("Beta")).toHaveValue(60)
  edit("Beta", "")
  first.unmount()
  render(() => <QuantPanel />)
  expect(screen.getByLabelText("Benchmark")).toHaveValue("DOGE")
  expect(screen.getByLabelText("Bars")).toHaveValue("1d")
  expect(screen.getByLabelText("Per side")).toHaveValue("20")
  expect(screen.getByLabelText("Beta")).toHaveValue(60)
  expect(screen.getByLabelText("Momentum")).toHaveValue(30)
  expect(screen.getByLabelText("Reversion")).toHaveValue(14)
})

it("applies a lookback with Enter before the dashboard blur shortcut", async () => {
  const user = userEvent.setup()
  const blurShortcut = (event: KeyboardEvent) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      event.target.blur()
    }
  }
  window.addEventListener("keydown", blurShortcut)
  try {
    render(() => <QuantPanel />)
    const input = screen.getByLabelText("Beta")
    await user.clear(input)
    await user.type(input, "600")
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled()
    await user.keyboard("{Enter}")
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled()
    expect(input).toHaveFocus()
  } finally {
    window.removeEventListener("keydown", blurShortcut)
  }
})

it("shows only signed picks and explains incomplete coverage", () => {
  const scores = { beta: 1, trend: 0.1, z: 0, momentum: 0, reversion: 0 }
  query.mockReturnValue({
    isFetching: false,
    data: {
      cutoff: Date.UTC(2026, 11, 12),
      lag_bars: 2,
      excluded: 1,
      missing_close: ["LATE"],
      rows: [
        { ...scores, asset: "BULL", score: 0.5 },
        { ...scores, asset: "FLAT", score: 0 },
        { ...scores, asset: "BEAR", score: -0.5 },
      ],
    },
  })

  render(() => <QuantPanel />)

  expect(screen.getByText("BULL")).toBeInTheDocument()
  expect(screen.getByText("BEAR")).toBeInTheDocument()
  expect(screen.queryByText("FLAT")).toBeNull()
  expect(screen.getByText(/2 completed bars behind/)).toBeInTheDocument()
  expect(screen.getByText(/missing cutoff candle for LATE/)).toBeInTheDocument()
})
