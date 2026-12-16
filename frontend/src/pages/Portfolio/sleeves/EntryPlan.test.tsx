import { render, screen, fireEvent } from "@solidjs/testing-library"
import { expect, it, vi } from "vitest"
import { EntryPlan } from "./EntryPlan"
it("keeps local edits distinct from live orders and preserves manual dips", () => {
  const update = vi.fn()
  render(() => (
    <EntryPlan
      sleeve={{
        legs: [],
        name: "Quant",
        allocation: 100,
        benchmark: "BTC",
        anchor: 0,
        adds: [
          { share: 30, dip: 1.2 },
          { share: 30, dip: 3 },
        ],
      }}
      budget={916.57}
      active={[]}
      update={update}
      check={vi.fn()}
      adjust={vi.fn()}
    />
  ))
  fireEvent.click(screen.getByText(/Entry plan/))
  expect(screen.getByText("No matching entries")).toBeVisible()
  expect(screen.getAllByText("$274.97")).toHaveLength(2)
  expect(screen.getByText(/Chase/)).toHaveTextContent("$366.63")
  fireEvent.change(screen.getByLabelText("Days · trigger 1"), {
    target: { value: "4" },
  })
  expect(update).toHaveBeenCalledWith([
    { share: 30, dip: 1.2, days: 4 },
    { share: 30, dip: 3 },
  ])
  fireEvent.click(screen.getByLabelText("Remove trigger 2"))
  expect(update).toHaveBeenCalledWith([{ share: 30, dip: 1.2 }])
})
