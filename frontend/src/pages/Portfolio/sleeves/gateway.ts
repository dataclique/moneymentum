import * as S from "effect/Schema"
import { weighted, type Sleeve } from "./model"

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
const accounts = S.Struct({
  accounts: S.Array(
    S.Struct({ id: S.String, connector: S.String, alias: S.String }),
  ),
})
export type Catalog = ReadonlyArray<typeof instrument.Type>
export class ServiceUnavailable extends Error {}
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
  return {
    catalog: async () =>
      S.decodeUnknownSync(S.Struct({ instruments: S.Array(instrument) }))(
        await request("catalog"),
      ).instruments.filter(i => i.type === "hip3" || i.type === "perp"),
    accounts: async () =>
      S.decodeUnknownSync(accounts)(
        await request("accounts", { access }),
      ).accounts.filter(a => a.connector === "hyperliquid"),
    list: async () =>
      S.decodeUnknownSync(S.Struct({ baskets: S.Array(saved) }))(
        await request("list", { access, account }),
      ).baskets,
    save: async (basket: unknown) =>
      S.decodeUnknownSync(S.Struct({ basket: saved }))(
        await request("save", { access, account, basket }),
      ).basket.name,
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
const parseDecimal = (raw: string): readonly [bigint, bigint] => {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(
    raw.trim(),
  )
  if (!match) throw Error("Invalid decimal value: " + raw)
  const [, sign, whole, frac = "", expStr = "0"] = match
  const digits = BigInt((sign === "-" ? "-" : "") + whole + frac)
  const exp = Number(expStr) - frac.length
  return exp >= 0
    ? [digits * 10n ** BigInt(exp), 1n]
    : [digits, 10n ** BigInt(-exp)]
}
const ceilDiv = (num: bigint, den: bigint): bigint => (num + den - 1n) / den
export const minimums = (
  s: Sleeve,
  catalog: Catalog,
  mids: Record<string, string>,
) =>
  s.legs.map(l => {
    const item = catalog.find(
      i => i.base === l.ticker && i.tradeability.status === "tradable",
    )
    const rawPrice = mids[l.ticker]
    const price = Number(rawPrice)
    if (!item || !Number.isFinite(price) || price <= 0) {
      throw Error("Missing tradable contract or mid for " + l.ticker)
    }
    const { min, minBuffer } = item.precision.notional
    const step = price * item.precision.quantity.step
    if (min === null || !(step > 0) || minBuffer < 0) {
      throw Error("Missing size rules for " + l.ticker)
    }
    const [pNum, pDen] = parseDecimal(rawPrice)
    const [qNum, qDen] = parseDecimal(String(item.precision.quantity.step))
    const sNum = pNum * qNum
    const sDen = pDen * qDen
    const [mNum, mDen] = parseDecimal(String(Math.max(10, min)))
    const reqNum = l.weight < 0 ? mNum * 100n : mNum
    const reqDen = l.weight < 0 ? mDen * 99n : mDen
    const lots = ceilDiv(reqNum * sDen, reqDen * sNum)
    const [bNum, bDen] = parseDecimal(String(minBuffer))
    return Number(
      ceilDiv((lots * sNum * bDen + bNum * sDen) * 100n, sDen * bDen),
    )
  })
export const quotes = async (s: Sleeve) => {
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
