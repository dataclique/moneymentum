import { afterEach, expect, it, vi } from "vitest"
import { loadExposure } from "./exposure"

vi.mock("@/services/hyperliquid-client", () => ({
  hyperliquidInfoUrl: () => "/hl/info",
}))
afterEach(() => {
  vi.unstubAllGlobals()
})
const mockVenue = (fail = false, timestamp = 2) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, opts: RequestInit) => {
      const { type, dex } = JSON.parse(opts.body as string) as {
        type: string
        dex: string
      }
      if (type === "portfolio") {
        return Response.json([
          ["day", { accountValueHistory: [[1, "900"]] }],
          [
            "perpDay",
            {
              accountValueHistory: [
                [1, "500"],
                [timestamp, "600"],
              ],
            },
          ],
        ])
      }
      if (type === "perpDexs") {
        return Response.json([null, { name: "xyz" }, { name: "io" }])
      }
      if (fail && dex === "io") return new Response(null, { status: 503 })
      return Response.json({
        marginSummary: { accountValue: "400" },
        assetPositions: Array.from(
          { length: dex === "xyz" ? 11 : dex ? 1 : 48 },
          (_, i) => ({
            position: {
              coin: `${dex}${i}`,
              szi: dex ? "-1" : "1",
              positionValue: "2",
            },
          }),
        ),
      })
    }),
  )
}
it("includes every venue once and reads the latest perp equity snapshot", async () => {
  mockVenue()
  const result = await loadExposure(
    "test",
    "mainnet",
    new AbortController().signal,
  )
  expect(result.rows).toHaveLength(60)
  expect(result.builders).toHaveLength(12)
  expect(result.long).toBe(96)
  expect(result.short).toBe(24)
  expect(result.equity).toEqual([2, "600"])
})
it("rejects incomplete coverage", async () => {
  mockVenue(true)
  await expect(
    loadExposure("test", "mainnet", new AbortController().signal),
  ).rejects.toThrow("Hyperliquid data unavailable")
})
it("rejects out-of-range timestamps before rendering the header", async () => {
  mockVenue(false, Number.MAX_SAFE_INTEGER)
  await expect(
    loadExposure("test", "mainnet", new AbortController().signal),
  ).rejects.toThrow("Invalid perp equity snapshot")
})
