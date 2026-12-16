import * as S from "effect/Schema"
import { gateway, tradable } from "./gateway"

export type Market = { ticker: string; interest: number }
const venues = S.Array(S.NullOr(S.Struct({ name: S.String })))
const metadata = S.Tuple(
  S.Struct({
    universe: S.Array(
      S.Struct({ name: S.String, isDelisted: S.optional(S.Boolean) }),
    ),
  }),
  S.Array(
    S.Struct({
      openInterest: S.String,
      markPx: S.String,
      funding: S.optional(S.String),
    }),
  ),
)
const info = async (body: object): Promise<unknown> => {
  const response = await fetch("/hl/info", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw Error("Market data unavailable")
  return response.json()
}
const contracts = async (dex: string) => {
  const [meta, ctx] = S.decodeUnknownSync(metadata)(
    await info({ type: "metaAndAssetCtxs", dex }),
  )
  return meta.universe.flatMap((asset, i) => {
    const quote = ctx[i]
    if (asset.isDelisted || i >= ctx.length) return []
    return [
      {
        ticker: asset.name,
        funding: Number(quote.funding),
        interest: Number(quote.openInterest) * Number(quote.markPx),
      },
    ]
  })
}
export const venueRates = async (dexes: string[]) => {
  const results = await Promise.allSettled(dexes.map(contracts))
  return Object.fromEntries(
    results.flatMap(result =>
      result.status === "fulfilled"
        ? result.value
            .filter(q => Number.isFinite(q.funding))
            .map(q => [q.ticker, q.funding] as const)
        : [],
    ),
  )
}

export const markets = async (token: string) => {
  const [dexes, pear] = await Promise.all([
    info({ type: "perpDexs" }),
    token ? gateway(token).catalog().then(tradable) : undefined,
  ])
  const names = S.decodeUnknownSync(venues)(dexes).flatMap(x =>
    x?.name ? [x.name] : [],
  )
  const results = await Promise.allSettled(["", ...names].map(contracts))
  const items = results
    .flatMap(r => (r.status === "fulfilled" ? r.value : []))
    .filter(m => !pear || pear.has(m.ticker))
  if (!items.length) throw Error("No markets available")
  return { items, partial: results.some(r => r.status === "rejected") }
}

export const matches = (items: Market[], query: string) => {
  const term = query.trim().toLowerCase()
  const rank = (ticker: string) => {
    const name = ticker.toLowerCase()
    const base = name.slice(name.indexOf(":") + 1)
    if (base === term || name === term) return 0
    if (base.startsWith(term) || name.startsWith(term)) return 1
    return 2
  }
  return items
    .filter(m => m.ticker.toLowerCase().includes(term))
    .sort(
      (a, b) =>
        rank(a.ticker) - rank(b.ticker) ||
        b.interest - a.interest ||
        a.ticker.localeCompare(b.ticker),
    )
    .slice(0, 30)
}
