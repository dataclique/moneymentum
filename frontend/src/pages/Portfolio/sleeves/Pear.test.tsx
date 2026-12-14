import { it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@solidjs/testing-library"
import { Pear } from "./Pear"

it("requires an explicit choice between multiple accounts", () => {
  const choose = vi.fn()
  render(() => (
    <Pear
      user={{ wallet: "a", token: "t" }}
      access="fixture"
      accounts={[
        { id: "1", alias: "One", connector: "hyperliquid" },
        { id: "2", alias: "Two", connector: "hyperliquid" },
      ]}
      account=""
      append={() => undefined}
      run={() => undefined}
      busy={false}
      onAccount={choose}
    />
  ))
  expect(screen.getByText("Import from Pear")).toBeDisabled()
  fireEvent.change(screen.getByLabelText("Pear account"), {
    target: { value: "2" },
  })
  expect(choose).toHaveBeenCalledWith("2")
})
