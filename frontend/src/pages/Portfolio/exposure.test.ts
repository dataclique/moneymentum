import * as Effect from "effect/Effect"
import { getErrorMessage } from "@/lib/error-message"
import { afterEach, expect, it, vi } from "vitest"
import { loadExposure } from "./exposure"

vi.mock("@/services/hyperliquid-client", () => ({
  hyperliquidInfoUrl: () => "/hl/info",
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

const mockVenue = ({
  failedVenue = "",
  timestamp = 2,
  equity = "600",
  size,
  positionValue = "2",
}: {
  failedVenue?: string
  timestamp?: number
  equity?: string | null
  size?: string
  positionValue?: string
} = {}) => {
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
                [timestamp, equity],
              ],
            },
          ],
        ])
      }
      if (type === "perpDexs") {
        return Response.json([null, { name: "xyz" }, { name: "io" }])
      }
      if (failedVenue && dex === failedVenue) {
        return new Response(null, { status: 503 })
      }
      return Response.json({
        marginSummary: { accountValue: "400" },
        assetPositions: Array.from(
          { length: dex === "xyz" ? 11 : dex ? 1 : 48 },
          (_, index) => ({
            position: {
              coin: `${dex}${index}`,
              szi: size ?? (dex ? "-1" : "1"),
              positionValue,
            },
          }),
        ),
      })
    }),
  )
}

it("includes every venue once and reads the latest perp equity snapshot", async () => {
  mockVenue()
  const snapshot = await Effect.runPromise(
    loadExposure("test", "mainnet", new AbortController().signal),
  )
  expect(snapshot.rows).toHaveLength(60)
  expect(snapshot.builders).toHaveLength(12)
  expect(snapshot.long).toBe(96)
  expect(snapshot.short).toBe(24)
  expect(snapshot.equity).toEqual([2, "600"])
})

it("rejects incomplete coverage", async () => {
  mockVenue({ failedVenue: "io" })
  const failure = await Effect.runPromise(
    Effect.flip(loadExposure("test", "mainnet", new AbortController().signal)),
  )

  expect(getErrorMessage(failure)).toContain("503")
})

it("rejects out-of-range timestamps before rendering the header", async () => {
  mockVenue({ timestamp: Number.MAX_SAFE_INTEGER })
  const failure = await Effect.runPromise(
    Effect.flip(loadExposure("test", "mainnet", new AbortController().signal)),
  )

  expect(getErrorMessage(failure)).toContain("Invalid perp equity snapshot")
})

it.each(["", " ", "0"])(
  "rejects missing or zero notional %j for open positions",
  async positionValue => {
    mockVenue({ positionValue })
    const failure = await Effect.runPromise(
      Effect.flip(
        loadExposure("test", "mainnet", new AbortController().signal),
      ),
    )
    expect(getErrorMessage(failure)).toContain("Invalid position")
  },
)

it.each([null, "", "  "])("rejects missing equity %j", async equity => {
  mockVenue({ equity })
  const failure = await Effect.runPromise(
    Effect.flip(loadExposure("test", "mainnet", new AbortController().signal)),
  )
  expect(getErrorMessage(failure)).toContain("Invalid perp equity snapshot")
})

it("rejects zero size with outstanding notional", async () => {
  mockVenue({ size: "0" })
  const failure = await Effect.runPromise(
    Effect.flip(loadExposure("test", "mainnet", new AbortController().signal)),
  )
  expect(getErrorMessage(failure)).toContain("Invalid position")
})

it("retains true zero equity and omits flat positions", async () => {
  mockVenue({ size: "0", positionValue: "0", equity: "0" })
  const snapshot = await Effect.runPromise(
    loadExposure("test", "mainnet", new AbortController().signal),
  )
  expect(snapshot.equity).toEqual([2, "0"])
  expect(snapshot.rows).toEqual([])
})
