import * as S from "effect/Schema"
import { orders, weighted, type Sleeve } from "./model"

const instrument = S.Struct({
  type: S.String,
  base: S.String,
  id: S.String,
  tradeability: S.Struct({ status: S.String }),
  precision: S.Struct({
    quantity: S.Struct({ step: S.Number }),
    notional: S.Struct({ min: S.NullOr(S.Number), minBuffer: S.Number }),
  }),
})
const saved = S.Struct({
  name: S.String,
  legs: S.Array(
    S.Struct({
      symbol: S.String,
      weight: S.Number,
      side: S.Literal("BUY", "SELL"),
    }),
  ),
})
const execution = S.Struct({
  execution: S.Struct({
    id: S.String,
    status: S.String,
    fulfillment: S.optional(S.String),
    position: S.optional(S.Struct({ id: S.String })),
  }),
})
const accounts = S.Struct({
  accounts: S.Array(
    S.Struct({ id: S.String, connector: S.String, alias: S.String }),
  ),
})
export type Catalog = ReadonlyArray<typeof instrument.Type>
export const gateway = (key: string, account?: string) => {
  const request = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch("https://pro-gateway.pearprotocol.io" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      headers: {
        "x-api-key": key,
        ...(account ? { "x-trade-account-id": account } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw Error("Pear HTTP " + String(response.status))
    return response.json()
  }
  return {
    accounts: async () =>
      S.decodeUnknownSync(accounts)(
        await request("/trade-accounts"),
      ).accounts.filter(a => a.connector === "hyperliquid"),
    catalog: async () =>
      S.decodeUnknownSync(S.Struct({ instruments: S.Array(instrument) }))(
        await request("/instruments?connector=hyperliquid"),
      ).instruments.filter(i => i.type === "hip3" || i.type === "perp"),
    list: async () =>
      S.decodeUnknownSync(S.Struct({ baskets: S.Array(saved) }))(
        await request("/baskets/saved"),
      ).baskets,
    save: async (body: unknown) =>
      S.decodeUnknownSync(S.Struct({ basket: saved }))(
        await request("/baskets/saved", body),
      ).basket.name,
    chase: async (body: unknown) =>
      S.decodeUnknownSync(execution)(await request("/trade/open", body))
        .execution,
    status: async (id: string) =>
      S.decodeUnknownSync(execution)(
        await request("/executions/" + encodeURIComponent(id)),
      ).execution,
    trigger: async (body: unknown) =>
      S.decodeUnknownSync(
        S.Struct({ trigger: S.Struct({ id: S.String, status: S.String }) }),
      )(await request("/triggers/open", body)).trigger,
  }
}
export const fromSaved = (
  entry: typeof saved.Type,
  catalog: Catalog,
): Sleeve => ({
  name: entry.name,
  allocation: 0,
  benchmark: "BTC",
  adds: [],
  anchor: 0,
  legs: entry.legs.map(l => {
    const ticker = catalog.find(c => c.id === l.symbol)?.base
    if (!ticker) throw Error("Unknown Pear instrument " + l.symbol)
    return {
      ticker,
      weight: l.weight * (l.side === "BUY" ? 100 : -100),
      market: null,
      rates: null,
    }
  }),
})
export const tradable = (catalog: Catalog) =>
  new Map(
    catalog
      .filter(x => x.tradeability.status === "tradable")
      .map(x => [x.base, x.id]),
  )
export const snapshot = (s: Sleeve, catalog: Catalog) => ({
  name: s.name,
  legs: weighted(s, tradable(catalog)),
})
export const readyPosition = (x: typeof execution.Type.execution) => {
  if (x.status !== "COMPLETED" || x.fulfillment !== "COMPLETE" || !x.position) {
    throw Error(
      "Chase " +
        x.status +
        " / " +
        (x.fulfillment ?? "pending") +
        ". Check fills on Pear.",
    )
  }
  return x.position.id
}
export const minimums = (s: Sleeve, catalog: Catalog) =>
  s.legs.map(l => {
    const item = catalog.find(
      i => i.base === l.ticker && i.tradeability.status === "tradable",
    )
    if (typeof item?.precision.notional.min !== "number") {
      throw Error("Check instrument: " + l.ticker)
    }
    const { min, minBuffer } = item.precision.notional
    return Math.ceil(100 * (min / (l.weight < 0 ? 0.99 : 1) + minBuffer))
  })
export const planFor = (s: Sleeve, gross: number, catalog: Catalog) => {
  const plan = orders(s, gross, tradable(catalog))
  const floors = minimums(s, catalog)
  for (const order of [plan.chase, ...plan.adds.map(a => a.payload)]) {
    order.legs.forEach((l, i) => {
      if (Math.round(Number(l.amount) * 100) < floors[i]) {
        throw Error(
          s.legs[i].ticker +
            " needs $" +
            (floors[i] / 100).toFixed(2) +
            " per order. Refit or consolidate additions.",
        )
      }
    })
  }
  return plan
}
