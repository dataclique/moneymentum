import { readTriggers } from "./triggers"
import * as S from "effect/Schema"
import { weighted, type Sleeve } from "./model"

const instrument = S.Struct({
  type: S.String,
  base: S.String,
  marginMode: S.optional(S.Literal("isolated", "cross", "any")),
  leverage: S.optional(S.Number),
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
const accounts = S.Struct({
  accounts: S.Array(
    S.Struct({
      id: S.String,
      connector: S.String,
      exchangeIdentifier: S.optional(S.String),
      alias: S.String,
    }),
  ),
})
export type Catalog = ReadonlyArray<typeof instrument.Type>
class BasketConflict extends Error {}
export class ServiceUnavailable extends Error {}
export class PearExpired extends Error {}
export class SessionExpired extends Error {}
export const post = async (
  path: string,
  body: unknown,
  token?: string,
): Promise<unknown> => {
  const response = await fetch("/api/portfolio/sleeves/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  })
  if (response.status === 401 && path === "pear") {
    throw new PearExpired("Pear disconnected. Reconnect to continue.")
  }
  if (response.status === 401 && path === "sync") {
    throw new SessionExpired("Wallet session expired. Sign in again.")
  }
  if (response.status >= 500 && path !== "pear") {
    throw new ServiceUnavailable(
      "Moneymentum server unavailable (" + String(response.status) + ").",
    )
  }
  if (response.status === 409 && path === "sync") {
    throw Error("A newer draft exists. Export your changes before reloading.")
  }
  if (
    response.status === 409 &&
    path === "pear" &&
    typeof body === "object" &&
    body !== null &&
    "action" in body &&
    body.action === "save"
  ) {
    throw new BasketConflict("Pear already has a basket with this name.")
  }
  if (!response.ok) {
    throw Error(
      "Request failed (" +
        String(response.status) +
        (path === "pear"
          ? "). Check Pear authorization."
          : "). Sign in again with your wallet."),
    )
  }
  return response.json()
}
export const gateway = (token: string, access = "", account = "") => {
  const request = (action: string, fields: Record<string, unknown> = {}) =>
    post("pear", { action, ...fields }, token)
  const list = async () =>
    S.decodeUnknownSync(
      S.Struct({
        baskets: S.Array(S.Struct({ ...saved.fields, id: S.String })),
      }),
    )(await request("list", { access, account })).baskets
  const create = async (basket: ReturnType<typeof snapshot>) => {
    try {
      return S.decodeUnknownSync(
        S.Struct({ basket: S.Struct({ id: S.String }) }),
      )(await request("save", { access, account, basket })).basket.id
    } catch (error) {
      if (error instanceof BasketConflict) return undefined
      throw error
    }
  }
  return {
    catalog: async () =>
      S.decodeUnknownSync(S.Struct({ instruments: S.Array(instrument) }))(
        await request("catalog"),
      ).instruments.filter(i => i.type === "hip3" || i.type === "perp"),
    accounts: async () =>
      S.decodeUnknownSync(accounts)(
        await request("accounts", { access }),
      ).accounts.filter(a => a.connector === "hyperliquid"),
    list,
    save: async (basket: ReturnType<typeof snapshot>) => {
      const id = await create(basket)
      const entries = await list()
      const match = entries.find(
        entry =>
          entry.name === basket.name && (id === undefined || entry.id === id),
      )
      if (
        match?.legs.length !== basket.legs.length ||
        !basket.legs.every(leg =>
          match.legs.some(
            other =>
              other.symbol === leg.symbol &&
              other.side === leg.side &&
              Math.abs(other.weight - leg.weight) <= 1e-9,
          ),
        )
      ) {
        throw Error(
          id === undefined
            ? "Name already used on Pear. Rename this sleeve to save a separate basket."
            : "Could not confirm this basket in Pear’s saved list.",
        )
      }
      return match.name
    },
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
      weight: Number((l.weight * (l.side === "BUY" ? 100 : -100)).toFixed(10)),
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
const whole = (s: Sleeve, c: Catalog) => {
  if (s.legs.some(l => !Number.isInteger(l.weight))) {
    throw Error("Use whole percentages before saving.")
  }
  return weighted(s, tradable(c))
}
export const snapshot = (s: Sleeve, catalog: Catalog) => ({
  name: s.name,
  legs: whole(s, catalog),
})
export const minimums = (
  s: Sleeve,
  catalog: Catalog,
  mids: Record<string, string>,
) =>
  s.legs.map(l => {
    const item = catalog.find(
      i => i.base === l.ticker && i.tradeability.status === "tradable",
    )
    const price = Number(mids[l.ticker])
    if (!item || !Number.isFinite(price) || price <= 0) {
      throw Error("Missing tradable contract or mid for " + l.ticker)
    }
    const { min, minBuffer } = item.precision.notional
    const step = price * item.precision.quantity.step
    if (min === null || !(step > 0) || minBuffer < 0) {
      throw Error("Missing size rules for " + l.ticker)
    }
    const required = Math.max(10, min) / (l.weight < 0 ? 0.99 : 1)
    return Math.ceil((Math.ceil(required / step) * step + minBuffer) * 100)
  })
export const quotes = async (s: Pick<Sleeve, "legs">) => {
  const dexes = [
    ...new Set(
      s.legs.map(l => (l.ticker.includes(":") ? l.ticker.split(":")[0] : "")),
    ),
  ]
  const data = await Promise.all(
    dexes.map(async dex => {
      const response = await fetch("/hl/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "allMids", dex }),
      })
      if (!response.ok) throw Error("Market mids unavailable.")
      return S.decodeUnknownSync(S.Record({ key: S.String, value: S.String }))(
        await response.json(),
      )
    }),
  )
  return data.reduce<Record<string, string>>((all, x) => ({ ...all, ...x }), {})
}

import type { Settings, Ticket, Position } from "./chase"
const page = S.Struct({
  nextCursor: S.optional(S.String),
  positions: S.Array(
    S.Struct({
      origin: S.String,
      positionId: S.String,
      activeExecution: S.optional(S.Unknown),
      legs: S.Array(
        S.Struct({
          asset: S.String,
          remaining: S.Struct({ quantity: S.String }),
        }),
      ),
    }),
  ),
})
const configSchema = S.Struct({
  id: S.String,
  positionId: S.String,
  status: S.String,
  minimumDriftPct: S.String,
  weightSource: S.String,
})
const execution = S.Struct({
  execution: S.Struct({
    id: S.String,
    status: S.String,
    fulfillment: S.optional(S.String),
    position: S.optional(S.Struct({ id: S.String })),
  }),
})
export const trading = (token: string, access: string, account: string) => {
  const send = (action: string, fields: Record<string, unknown>) =>
    post("pear", { action, access, account, ...fields }, token)
  return {
    setIsolated: async (changes: LimitChange[]) => {
      const items = changes.map(({ symbol, leverage }) => ({
        symbol,
        leverage,
      }))
      const { results } = S.decodeUnknownSync(
        S.Struct({
          results: S.Array(S.Struct({ symbol: S.String, kind: S.String })),
        }),
      )(await send("setIsolated", { items }))
      if (
        results.length !== items.length ||
        !items.every(i =>
          results.some(r => r.symbol === i.symbol && r.kind === "applied"),
        )
      ) {
        throw Error(
          "Check isolated leverage on Pear. Some changes may have applied. Chase withheld.",
        )
      }
    },
    detail: async (id: string) =>
      S.decodeUnknownSync(
        S.Struct({
          autoRebalance: S.Array(configSchema),
          ledger: page.fields.positions.value,
        }),
      )(await send("detail", { id })),
    automate: async (position: string, drift: string, config?: string) =>
      S.decodeUnknownSync(S.Struct({ config: configSchema }))(
        await send("automate", { position, drift, config }),
      ).config,
    triggers: () => readTriggers(cursor => send("triggers", { cursor })),
    positions: async () => {
      const rows: Position[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      do {
        const result = S.decodeUnknownSync(page)(
          await send("positions", { cursor }),
        )
        rows.push(...result.positions)
        cursor = result.nextCursor
        if (cursor && seen.has(cursor)) {
          throw Error("Repeated Pear position page.")
        }
        if (cursor) seen.add(cursor)
      } while (cursor)
      return rows
    },
    chase: async (
      legs: Ticket[],
      config: Settings,
      close: boolean,
      position?: string,
    ) =>
      S.decodeUnknownSync(execution)(
        await send("chase", {
          close,
          position,
          order: {
            deadlineSec: config.deadlineSec,
            onDeadline: config.onDeadline,
            repriceThresholdBps: config.repriceThresholdBps,
            repriceCooldownSec: config.repriceCooldownSec,
            type: "CHASE_LIMIT",
            legs,
          },
        }),
      ).execution,
    status: async (id: string) =>
      S.decodeUnknownSync(execution)(await send("execution", { id })).execution,
  }
}

type LimitChange = {
  symbol: string
  coin: string
  previous: number
  leverage: number
}
const assetState = S.Struct({
  user: S.String,
  coin: S.String,
  leverage: S.Struct({ type: S.Literal("isolated", "cross"), value: S.Number }),
})
export const isolatedLimits = async (
  tickets: Ticket[],
  catalog: Catalog,
  user: string | undefined,
  cap: number,
) => {
  const changes: LimitChange[] = []
  const check = async ({ symbol }: Ticket) => {
    const market = catalog.find(i => i.id === symbol)
    if (!market?.marginMode) throw Error("Missing margin mode for " + symbol)
    if (
      market.marginMode === "cross" ||
      (market.leverage !== undefined && market.leverage <= cap)
    ) {
      return
    }
    if (!user || !/^0x[0-9a-f]{40}$/i.test(user)) {
      throw Error("Missing Hyperliquid account for margin check.")
    }
    const coin = market.base
    const response = await fetch("/hl/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "activeAssetData", coin, user }),
      signal: AbortSignal.timeout(10000),
    })
    const state = response.ok
      ? S.decodeUnknownSync(assetState)(await response.json())
      : undefined
    if (
      state?.coin !== coin ||
      state.user.toLowerCase() !== user.toLowerCase() ||
      !Number.isInteger(state.leverage.value) ||
      state.leverage.value < 1 ||
      (market.marginMode === "isolated" && state.leverage.type !== "isolated")
    ) {
      throw Error("Could not verify leverage for " + coin)
    }
    if (state.leverage.type === "isolated" && state.leverage.value > cap) {
      return { symbol, coin, previous: state.leverage.value, leverage: cap }
    }
  }
  for (let i = 0; i < tickets.length; i += 4) {
    const batch = await Promise.all(tickets.slice(i, i + 4).map(check))
    for (const change of batch) if (change) changes.push(change)
  }
  return changes
}
