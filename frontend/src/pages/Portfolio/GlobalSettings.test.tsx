import { fireEvent, render, screen } from "@solidjs/testing-library"
import { afterEach, expect, it } from "vitest"
import { GlobalSettings } from "./GlobalSettings"
import { settings, defaults } from "./sleeves/chase"
afterEach(() => {
  localStorage.clear()
})
it("saves global defaults and resets a custom setup", async () => {
  render(() => <GlobalSettings />)
  const open = screen.getByRole("button", { name: "Global settings" })
  fireEvent.click(open)
  const cap = await screen.findByLabelText("Max isolated leverage")
  expect(cap).toHaveValue(3)
  expect(screen.getByLabelText("At deadline")).toHaveValue("CROSS")
  expect(screen.getByLabelText("Chase threshold (%)")).toHaveValue(0.1)
  fireEvent.input(cap, { target: { value: "2" } })
  fireEvent.input(screen.getByLabelText("Chase threshold (%)"), {
    target: { value: "0.23" },
  })
  fireEvent.change(screen.getByLabelText("At deadline"), {
    target: { value: "CANCEL" },
  })
  expect(screen.getByText("Save settings")).toBeEnabled()
  expect(screen.getByText("Save settings")).toHaveAttribute("type", "submit")
  fireEvent.click(screen.getByText("Save settings"))
  expect(settings()).toEqual({
    ...defaults,
    maxIsolatedLeverage: 2,
    repriceThresholdBps: 23,
    onDeadline: "CANCEL",
  })
  fireEvent.click(open)
  fireEvent.click(await screen.findByText("Reset defaults"))
  expect(screen.getByLabelText("At deadline")).toHaveValue("CROSS")
  expect(screen.getByText("Save settings")).toBeEnabled()
  expect(screen.getByText("Save settings")).toHaveAttribute("type", "submit")
  fireEvent.click(screen.getByText("Save settings"))
  expect(settings()).toEqual(defaults)
})
