import { render, screen, fireEvent } from "@solidjs/testing-library"
import { expect, it } from "vitest"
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
