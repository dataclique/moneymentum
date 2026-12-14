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
  fireEvent.click(screen.getByText("Duplicate"))
  expect(screen.getByLabelText("Allocation %")).toHaveValue(0)
  view.unmount()
  render(() => <SleevePanel />)
  expect(screen.getByLabelText("Sleeve name")).toHaveValue("Macro")
  expect(screen.getByText(/Macro copy/)).toBeTruthy()
})
