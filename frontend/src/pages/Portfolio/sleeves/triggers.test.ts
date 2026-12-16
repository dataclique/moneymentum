import { it, expect } from "vitest"
import { readTriggers, forPosition } from "./triggers"
const position = {
  positionId: "p",
  origin: "PEAR",
  legs: [{ asset: "1", remaining: { quantity: "-1" } }],
}
const trigger = {
  id: "one",
  intent: "ADJUST",
  status: "ACTIVE",
  condition: {
    type: "weighted_ratio",
    data: { threshold: 0.352632, track: "TROUGH", priceSource: "mid" },
  },
  context: {
    position: { id: "p" },
    legs: [{ symbol: "1", mode: "USD", side: "SELL", amount: "274.97" }],
  },
}
it("reads all active pages and distinguishes linked adds from separate opens", async () => {
  const rows = await readTriggers(async cursor =>
    cursor
      ? {
          triggers: [
            {
              ...trigger,
              id: "two",
              intent: "OPEN",
              context: { legs: trigger.context.legs },
            },
          ],
        }
      : {
          nextCursor: "more",
          triggers: [
            trigger,
            { ...trigger, id: "x", status: "CANCELLED" },
            { ...trigger, id: "y", intent: "CLOSE" },
          ],
        },
  )
  const result = forPosition(rows, position, [position])
  expect(result.map(r => r.intent)).toEqual(["ADJUST", "OPEN"])
  expect(result[0]).toMatchObject({
    amount: 274.97,
    condition: "Mid < 0.352632",
  })
  expect(
    forPosition(rows, { ...position, positionId: "q" }, [
      position,
      { ...position, positionId: "q" },
    ]),
  ).toEqual([])
})
it("does not convert an incomplete response into zero active orders", async () => {
  await expect(
    readTriggers(async () => ({ triggers: [], nextCursor: "again" })),
  ).rejects.toThrow()
  await expect(readTriggers(async () => ({}))).rejects.toThrow()
})
