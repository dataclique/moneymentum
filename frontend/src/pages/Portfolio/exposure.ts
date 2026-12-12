import { hyperliquidInfoUrl } from "@/services/hyperliquid-client"
import type { NetworkMode } from "@/contexts/wallet-context"

interface State {
  assetPositions: {
    position: {
      coin: string
      szi: string
      positionValue: string
      leverage?: { value: number }
    }
  }[]
}
type History = [string, { accountValueHistory: [number, string][] }][]
export const loadExposure = async (
  user: string,
  network: NetworkMode,
  signal: AbortSignal,
) => {
  const info = async <T>(body: object): Promise<T> => {
    const response = await fetch(hyperliquidInfoUrl(network), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error("Hyperliquid data unavailable")
    return response.json() as Promise<T>
  }
  const [dexes, history] = await Promise.all([
    info<({ name: string } | null)[]>({ type: "perpDexs" }),
    info<History>({ type: "portfolio", user }),
  ])
  const equity = history
    .find(([key]) => key === "perpDay")?.[1]
    .accountValueHistory.slice(-1)[0]
  if (
    equity &&
    (!Number.isSafeInteger(equity[0]) ||
      !Number.isFinite(new Date(equity[0]).getTime()) ||
      !Number.isFinite(Number(equity[1])))
  ) {
    throw new Error("Invalid perp equity snapshot")
  }
  const groups = await Promise.all(
    ["", ...dexes.flatMap(d => (d?.name ? [d.name] : []))].map(async dex => {
      const state = await info<State>({ type: "clearinghouseState", dex, user })
      return state.assetPositions.flatMap(({ position: p }) => {
        const size = Number(p.szi),
          value = Number(p.positionValue)
        if (!Number.isFinite(size) || !Number.isFinite(value) || value < 0) {
          throw new Error("Invalid position")
        }
        return size === 0
          ? []
          : [
              {
                coin: p.coin,
                leverage: p.leverage?.value ?? 0,
                dex,
                usd: Math.sign(size) * value,
              },
            ]
      })
    }),
  )
  const rows = groups.flat()
  const builders = rows.filter(r => r.dex)
  const long = rows.reduce((sum, r) => sum + Math.max(0, r.usd), 0)
  const short = rows.reduce((sum, r) => sum + Math.max(0, -r.usd), 0)
  return { rows, builders, long, short, equity }
}
export type Exposure = Awaited<ReturnType<typeof loadExposure>>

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
