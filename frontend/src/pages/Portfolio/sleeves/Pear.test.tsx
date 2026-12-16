import { it, expect } from "vitest"
import { render, screen } from "@solidjs/testing-library"
import { Pear } from "./Pear"
it("explains the grant before linking and exposes no order action", () => {
  render(() => (
    <Pear
      user={{ wallet: "a", token: "t" }}
      access=""
      append={() => undefined}
      run={() => undefined}
      busy={false}
      onAccount={() => undefined}
    />
  ))
  expect(screen.getByText(/permission includes trading/)).toBeTruthy()
  expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual([
    "Connect Pear",
  ])
})
