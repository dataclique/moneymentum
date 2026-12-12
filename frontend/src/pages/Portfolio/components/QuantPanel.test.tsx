import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render, screen, fireEvent } from "@solidjs/testing-library"
import { QuantPanel } from "./QuantPanel"
vi.mock("@tanstack/solid-query", () => ({
  useQuery: () => ({ isFetching: false }),
}))
afterEach(() => {
  localStorage.clear()
})
it("restores selections and keeps valid windows separately per timeframe", () => {
  const first = render(() => <QuantPanel />)
  const select = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } })
  const edit = (name: string, value: string) =>
    fireEvent.input(screen.getByLabelText(name), { target: { value } })
  select("Benchmark", "ETH")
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
  expect(screen.getByLabelText("Benchmark")).toHaveValue("ETH")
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
