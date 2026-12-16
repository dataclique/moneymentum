import type { Sleeve } from "./model"
import type { Catalog } from "./gateway"
export type Settings = {
  maxIsolatedLeverage: number
  deadlineSec: number
  onDeadline: "CROSS" | "CANCEL"
  repriceCooldownSec: number
  repriceThresholdBps: number
}
export const defaults: Settings = {
  maxIsolatedLeverage: 3,
  deadlineSec: 120,
  onDeadline: "CROSS",
  repriceCooldownSec: 2,
  repriceThresholdBps: 10,
}
export type Position = {
  positionId: string
  activeExecution?: unknown
  origin: string
  legs: readonly { asset: string; remaining: { quantity: string } }[]
}
export type Ticket = {
  symbol: string
  side: string
  mode: "USD" | "QUANTITY"
  amount: string
}
import { allocations, weighted } from "./model"
import { tradable, minimums } from "./gateway"
export const preferences = "moneymentum.pear.chase.v1"
export const valid = (v: Settings) =>
  ["CANCEL", "CROSS"].includes(v.onDeadline) &&
  [
    [v.maxIsolatedLeverage, 1, 255],
    [v.deadlineSec, 10, 3600],
    [v.repriceThresholdBps, 1, 100],
    [v.repriceCooldownSec, 2, 60],
  ].every(([n, min, max]) => Number.isInteger(n) && n >= min && n <= max)
export const settings = () => {
  const stored = localStorage.getItem(preferences)
  if (!stored) return defaults
  const parsed = {
    maxIsolatedLeverage: defaults.maxIsolatedLeverage,
    ...(JSON.parse(stored) as Settings | undefined),
  } as Settings
  if (!valid(parsed)) throw Error("Review global settings before trading.")
  return parsed
}
export const holdings = (p: Position, catalog: Catalog) => {
  return p.legs.map(l => {
    const ticker = catalog.find(c => c.id === l.asset)?.base
    if (!ticker) throw Error("Unknown Pear instrument " + l.asset)
    return { ticker, weight: 0, market: null, rates: null }
  })
}
export const order = (
  s: Sleeve,
  gross: number,
  catalog: Catalog,
  mids: Record<string, string>,
): Ticket[] => {
  const legs = weighted(s, tradable(catalog))
  const cents = allocations(s, gross)[0]
  const minima = minimums(s, catalog, mids)
  let cumulative = 0
  return legs.map((l, i) => {
    const start = Math.round(cumulative)
    cumulative += cents * l.weight
    const amount = Math.round(cumulative) - start
    if (!Number.isSafeInteger(amount) || amount < minima[i]) {
      throw Error(s.legs[i].ticker + " is below the order minimum")
    }
    return {
      symbol: l.symbol,
      side: l.side,
      mode: "USD",
      amount: (amount / 100).toFixed(2),
    }
  })
}
export const scale = (
  p: Position,
  pct: number,
  catalog: Catalog,
  mids: Record<string, string>,
): Ticket[] => {
  if (
    p.activeExecution ||
    p.origin !== "PEAR" ||
    !Number.isFinite(pct) ||
    pct <= -100 ||
    !pct
  ) {
    throw Error("Choose a nonzero scale above −100% on an idle Pear basket.")
  }
  const legs = holdings(p, catalog)
  const tickets = p.legs.map(leg => {
    const qty = Number(leg.remaining.quantity)
    const step = catalog.find(c => c.id === leg.asset)?.precision.quantity.step
    if (!step || step <= 0 || !qty) {
      throw Error("Missing exposure or quantity step.")
    }
    const units = Math.floor(Math.abs((qty * pct) / 100) / step + 1e-9)
    const amount = Number((units * step).toPrecision(14))
    if (
      !Number.isFinite(amount) ||
      !Number.isSafeInteger(units) ||
      (pct < 0 && amount >= Math.abs(qty))
    ) {
      throw Error("Use Close for a full exit.")
    }
    const decimals = Math.max(1, Math.ceil(-Math.log10(step)) + 6)
    return {
      symbol: leg.asset,
      side: qty * pct > 0 ? "BUY" : "SELL",
      mode: "QUANTITY" as const,
      amount: amount.toFixed(decimals).replace(/\.?0+$/, ""),
    }
  })
  const minima = minimums(
    {
      name: "Scale",
      anchor: 0,
      benchmark: "BTC",
      adds: [],
      allocation: 100,
      legs: legs.map((l, i) => ({
        ...l,
        weight: tickets[i].side === "SELL" ? -1 : 1,
      })),
    },
    catalog,
    mids,
  )
  tickets.forEach((t, i) => {
    if (Number(t.amount) * Number(mids[legs[i].ticker]) * 100 < minima[i]) {
      throw Error(legs[i].ticker + " is below the order minimum")
    }
  })
  return tickets
}
export const drift = (
  p: Position,
  catalog: Catalog,
  mids: Record<string, string>,
) => {
  const legs = holdings(p, catalog)
  const gross = legs.reduce(
    (acc, l, i) =>
      acc +
      Math.abs(Number(p.legs[i].remaining.quantity) * Number(mids[l.ticker])),
    0,
  )
  const floor = Math.max(
    ...minimums(
      {
        name: "Rebalance",
        anchor: 0,
        benchmark: "BTC",
        adds: [],
        allocation: 100,
        legs: legs.map(l => ({ ...l, weight: -1 })),
      },
      catalog,
      mids,
    ),
  )
  const threshold = Math.ceil((floor * 100) / gross) / 10000
  if (!(threshold > 0 && threshold <= 1)) {
    throw Error("Cannot size automatic rebalancing.")
  }
  return threshold.toFixed(4)
}
