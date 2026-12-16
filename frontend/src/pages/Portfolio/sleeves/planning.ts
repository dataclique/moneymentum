import { allocations, optimize, sum, type Sleeve } from "./model"
export type Split = "fixed" | "adjust"
export const minOrder = (min: readonly number[]) => {
  if (!min.length || min.some(x => !Number.isSafeInteger(x) || x < 1000)) {
    throw Error("Missing instrument minimum.")
  }
  let lo = 0,
    hi = Math.max(...min) * 100
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (sum(min.map(m => Math.ceil((100 * m) / mid))) <= 100) hi = mid
    else lo = mid
  }
  return hi
}
// Project onto a fixed budget with identical lower bounds in cents.
const nearest = (sizes: number[], floor: number) => {
  let left = sum(sizes)
  const result = [...sizes]
  const sorted = sizes.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x)
  for (const [k, { x, i }] of sorted.entries()) {
    const rest = sorted.slice(k)
    const cut = Math.ceil((sum(rest.map(v => v.x)) - left) / rest.length)
    result[i] = Math.max(floor, x - cut)
    left -= result[i]
  }
  return result
}
export const plan = (s: Sleeve, gross: number, min: number[], split: Split) => {
  if (min.length !== s.legs.length) throw Error("Missing instrument minimum.")
  const cap = s.cap ?? 100
  if (
    !Number.isInteger(cap) ||
    cap < 1 ||
    cap > 100 ||
    cap * min.length < 100
  ) {
    throw Error("Increase maximum leg weight.")
  }
  const floor = Math.max(
    minOrder(min),
    ...min.map(x => Math.ceil((x * 100) / cap)),
  )
  return optimize(resize(s, gross, floor, split), gross, "whole", min)
}
export const checkSplit = (
  s: Sleeve,
  gross: number,
  min: number[],
  split: Split,
) => {
  const floor = Math.max(
    ...min.map((m, i) => Math.ceil((m * 100) / Math.abs(s.legs[i].weight))),
  )
  if (!Number.isFinite(floor)) throw Error("Enter nonzero whole weights.")
  return resize(s, gross, floor, split)
}
const resize = (s: Sleeve, gross: number, floor: number, split: Split) => {
  const sizes = allocations(s, gross)
  const budget = sum(sizes)
  if (
    budget < floor * sizes.length ||
    (split === "fixed" && Math.min(...sizes) < floor)
  ) {
    const need =
      split === "fixed"
        ? Math.ceil((floor * budget) / Math.min(...sizes))
        : floor * sizes.length
    throw Error(
      "Each basket order needs $" +
        (floor / 100).toFixed(2) +
        ". Allow about $" +
        (need / 100).toFixed(2) +
        " for this split, adjust shares or remove a trigger.",
    )
  }
  const projected = split === "adjust" ? nearest(sizes, floor) : sizes
  const adds = s.adds.map((a, i) => ({
    ...a,
    share: (projected[i + 1] * 100) / budget,
  }))
  return { ...s, adds, anchor: 0 }
}
export const touches = (
  prices: number[],
  days: number,
  probability: number,
) => {
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days >= prices.length ||
    !(probability > 0 && probability <= 100)
  ) {
    throw Error("Check horizon and target probability.")
  }
  const dips = prices
    .slice(0, -days)
    .flatMap((start, i) => {
      const path = prices.slice(i, i + days + 1)
      return path.every(x => Number.isFinite(x) && x > 0)
        ? [100 * (1 - Math.min(...path) / start)]
        : []
    })
    .sort((a, b) => b - a)
  const count = dips.length
  const dip = dips[Math.ceil((count * probability) / 100) - 1]
  if (!dip) {
    throw Error(
      "No positive dip at this target across " +
        String(count) +
        " complete windows.",
    )
  }
  return { dip, count, hits: dips.filter(x => x >= dip).length }
}
type History = Map<string, Map<number, number>>
export class FundingUnavailable extends Error {}
const fundingKey = "moneymentum.daily-funding.v1"
const recentFunding = (days: number) => {
  try {
    const raw = sessionStorage.getItem(fundingKey)
    if (!raw) return
    const { time, window, entries } = JSON.parse(raw) as {
      time: number
      window: number
      entries: unknown
    }
    const now = Date.now()
    if (
      window === days &&
      time <= now &&
      now - time < 300000 &&
      Math.floor(time / 86400000) === Math.floor(now / 86400000) &&
      Array.isArray(entries)
    ) {
      return entries as unknown[]
    }
  } catch {
    // Storage can be unavailable in private browsing.
  }
}
const dailyResponse = (path: string, days: number) =>
  fetch("/api/candles/1d" + path + "?days=" + String(days), {
    signal: AbortSignal.timeout(25000),
    cache: "no-store",
  })
const fundingRows = async (days: number) => {
  const time = Date.now()
  const response = await dailyResponse("/funding", days)
  if (!response.ok) throw new FundingUnavailable()
  const entries: unknown = await response.json()
  if (!Array.isArray(entries)) throw new FundingUnavailable()
  if (entries.length && days <= 90) {
    try {
      sessionStorage.setItem(
        fundingKey,
        JSON.stringify({ time, window: days, entries }),
      )
    } catch {
      // The in-memory result is still usable if the tab is out of space.
    }
  }
  return entries as unknown[]
}
const dailyFunding = async (days: number, source: "cached" | "fresh") => {
  const cached = source === "cached" ? recentFunding(days) : undefined
  const entries =
    cached ??
    (await fundingRows(days).catch(() => {
      throw new FundingUnavailable()
    }))
  const funding: History = new Map()
  for (const entry of entries) {
    if (!Array.isArray(entry)) continue
    const [ticker, day, rate] = entry as unknown[]
    if (
      typeof ticker !== "string" ||
      typeof day !== "number" ||
      typeof rate !== "number"
    ) {
      continue
    }
    const key = ticker.replace(":", "-").toUpperCase()
    const values = funding.get(key) ?? new Map<number, number>()
    values.set(day, rate)
    funding.set(key, values)
  }
  return funding
}
const dailyPrices = async (days: number) => {
  const response = await dailyResponse("", days)
  if (!response.ok) throw Error("Daily candles unavailable.")
  const series: History = new Map()
  const today = Math.floor(Date.now() / 86400000)
  if (!response.body) throw Error("Empty candle history.")
  for (const line of (await response.text()).trim().split("\n")) {
    if (!line.trim()) continue
    const row: unknown = JSON.parse(line)
    if (
      !row ||
      typeof row !== "object" ||
      !("ticker" in row) ||
      !("timestamp" in row) ||
      !("close" in row)
    ) {
      continue
    }
    const day = Date.parse(String(row.timestamp)) / 86400000
    if (Number.isInteger(day) && day < today && Number(row.close) > 0) {
      const key = String(row.ticker).replace(":", "-").toUpperCase()
      const prices = series.get(key) ?? new Map<number, number>()
      prices.set(day, Number(row.close))
      series.set(key, prices)
    }
  }
  return series
}
export const history = async (
  days: number,
  source: "cached" | "fresh" = "cached",
) => {
  const [prices, funding] = await Promise.all([
    dailyPrices(days),
    dailyFunding(days, source),
  ])
  return { prices, funding }
}
export const seriesFor = (
  s: Sleeve,
  data: History,
  days: number,
  funding?: History,
) => {
  if (!Number.isInteger(days) || days < 2 || days > 5000) {
    throw Error("Use 2–5000 completed days.")
  }
  const read = (name: string) => {
    const values = data.get(name.replace(":", "-").toUpperCase())
    if (!values?.size) throw Error("No daily candles for " + name)
    return Array.from(
      { length: days + 1 },
      (_, i) =>
        values.get(Math.floor(Date.now() / 86400000) - 1 - days + i) ?? NaN,
    )
  }
  const prices = s.legs.map(l => read(l.ticker))
  const ratios = Array.from({ length: days + 1 }, (_, i) =>
    Math.exp(
      sum(prices.map((p, j) => (Math.log(p[i]) * s.legs[j].weight) / 100)),
    ),
  )
  return {
    ratios,
    fit: () => {
      const returns = (name: string, p: number[]) => {
        const fees = funding?.get(name.replace(":", "-").toUpperCase())
        const first = Math.floor(Date.now() / 86400000) - days
        return p
          .slice(1)
          .map(
            (x, i) =>
              x / p[i] - 1 - (funding ? (fees?.get(first + i) ?? NaN) : 0),
          )
      }
      const market = returns(s.benchmark, read(s.benchmark))
      const rates = returns("para:2Y", read("para:2Y"))
      const assets = prices.map((p, i) => returns(s.legs[i].ticker, p))
      const rows = market
        .map((x, i) => [x, rates[i], ...assets.map(values => values[i])])
        .filter(r => r.every(Number.isFinite))
      if (rows.length < 4) throw Error("Insufficient matched daily returns.")
      const center = (i: number) => {
        const mean = sum(rows.map(r => r[i])) / rows.length
        return rows.map(r => r[i] - mean)
      }
      const dot = (a: number[], b: number[]) => sum(a.map((x, i) => x * b[i]))
      const x = center(0),
        y = center(1),
        xx = dot(x, x),
        yy = dot(y, y),
        xy = dot(x, y),
        det = xx * yy - xy * xy
      if (!(det > 1e-10 * xx * yy)) {
        throw Error("Choose two independent benchmarks.")
      }
      return {
        count: rows.length,
        legs: s.legs.map((l, i) => {
          const z = center(i + 2),
            xz = dot(x, z),
            yz = dot(y, z)
          return {
            ...l,
            market: (xz * yy - yz * xy) / det,
            rates: (yz * xx - xz * xy) / det,
          }
        }),
      }
    },
  }
}
