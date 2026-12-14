import * as Effect from "effect/Effect"
import type { NetworkMode } from "@/contexts/wallet-context"
import { postJson } from "@/lib/http"
import { ExchangeRequestError } from "@/services/hyperliquid"
import { hyperliquidInfoUrl } from "@/services/hyperliquid-client"

interface VenuePosition {
  readonly coin: string
  readonly szi: string
  readonly positionValue: string
  readonly leverage?: { readonly value: number }
}

interface VenueState {
  readonly assetPositions: readonly { readonly position: VenuePosition }[]
}

type EquityPoint = [timestamp: number, accountValue: string]
type History = [string, { accountValueHistory: EquityPoint[] }][]
type PerpDex = { readonly name: string } | null

const invalidSnapshot = (cause: string) =>
  Effect.fail(new ExchangeRequestError({ cause }))

const isNumericString = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim() !== "" &&
  Number.isFinite(Number(value))

const perpEquity = (history: History, window = "perpDay") => {
  const equity = history
    .find(([period]) => period === window)?.[1]
    .accountValueHistory.slice(-1)[0]

  if (!equity) return Effect.succeed(undefined)

  const [timestamp, accountValue] = equity
  if (
    !Number.isSafeInteger(timestamp) ||
    !Number.isFinite(new Date(timestamp).getTime()) ||
    !isNumericString(accountValue)
  ) {
    return invalidSnapshot("Invalid perp equity snapshot")
  }

  return Effect.succeed(equity)
}

const signedPosition = (position: VenuePosition, dex: string) => {
  if (
    !isNumericString(position.szi) ||
    !isNumericString(position.positionValue)
  ) {
    return invalidSnapshot("Invalid position")
  }

  const size = Number(position.szi)
  const notional = Number(position.positionValue)
  if (notional < 0 || (size === 0) !== (notional === 0)) {
    return invalidSnapshot("Invalid position")
  }

  return Effect.succeed({
    coin: position.coin,
    leverage: position.leverage?.value ?? 0,
    dex,
    usd: Math.sign(size) * notional,
    size,
  })
}

const venuePositions = (state: VenueState, dex: string) =>
  Effect.forEach(state.assetPositions, ({ position }) =>
    signedPosition(position, dex),
  ).pipe(
    Effect.map(positions =>
      positions
        .filter(position => position.size !== 0)
        .map(({ coin, leverage, dex, usd }) => ({ coin, leverage, dex, usd })),
    ),
  )

export const loadPerpEquity = (
  user: string,
  network: NetworkMode,
  signal: AbortSignal,
) =>
  Effect.gen(function* () {
    const info = <T>(type: string) =>
      postJson<T>(
        hyperliquidInfoUrl(network),
        { type, user },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) },
      )
    const [mode, history] = yield* Effect.all(
      [info<string>("userAbstraction"), info<History>("portfolio")],
      { concurrency: "unbounded" },
    )
    const unified = mode === "unifiedAccount" || mode === "portfolioMargin"
    const point = yield* perpEquity(history, unified ? "day" : "perpDay")
    return point ?? null
  })

export const loadExposure = (
  user: string,
  network: NetworkMode,
  signal: AbortSignal,
) =>
  Effect.gen(function* () {
    const info = <ResponseBody>(body: object) =>
      postJson<ResponseBody>(hyperliquidInfoUrl(network), body, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      })

    const [dexes, history] = yield* Effect.all(
      [
        info<PerpDex[]>({ type: "perpDexs" }),
        info<History>({ type: "portfolio", user }),
      ],
      { concurrency: "unbounded" },
    )

    const equity = yield* perpEquity(history)
    const venues = [
      "",
      ...dexes.flatMap(venue => (venue?.name ? [venue.name] : [])),
    ]
    const groups = yield* Effect.forEach(
      venues,
      dex =>
        info<VenueState>({ type: "clearinghouseState", dex, user }).pipe(
          Effect.flatMap(state => venuePositions(state, dex)),
        ),
      { concurrency: "unbounded" },
    )

    const rows = groups.flat()
    const builders = rows.filter(row => row.dex)
    const long = rows.reduce((sum, row) => sum + Math.max(0, row.usd), 0)
    const short = rows.reduce((sum, row) => sum + Math.max(0, -row.usd), 0)

    return { rows, builders, long, short, equity }
  })

export type Exposure = Effect.Effect.Success<ReturnType<typeof loadExposure>>

export const builderPositions = (rows: Exposure["builders"]) =>
  Object.fromEntries(
    rows.map(row => [
      row.coin,
      {
        kind: "perp" as const,
        venue: "hyperliquid" as const,
        symbol: row.coin,
        side: row.usd > 0 ? ("buy" as const) : ("sell" as const),
        notional: Math.abs(row.usd),
        leverage: row.leverage,
        readOnly: true as const,
      },
    ]),
  )

export const portfolioTitle = (current: object, target: object) =>
  `PORTFOLIO (${new Set([...Object.keys(current), ...Object.keys(target)]).size})`
