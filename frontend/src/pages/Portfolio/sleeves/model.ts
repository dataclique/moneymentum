import * as S from "effect/Schema"
const number = S.Finite
const leg = S.Struct({
  ticker: S.String,
  weight: number,
  zeroSide: S.optional(S.Literal("buy", "sell")),
  market: S.NullOr(number),
  rates: S.NullOr(number),
})
export const sleeve = S.Struct({
  name: S.String,
  allocation: number,
  benchmark: S.String,
  lookback: S.optional(number),
  cap: S.optional(number),
  split: S.optional(S.Literal("fixed", "adjust")),
  sample: S.optional(number),
  legs: S.Array(leg),
  adds: S.Array(
    S.Struct({
      share: number,
      dip: number,
      days: S.optional(number),
      probability: S.optional(number),
    }),
  ),
  anchor: number,
})
export const book = S.Struct({ gross: number, sleeves: S.Array(sleeve) })
export type Book = typeof book.Type
export type Sleeve = typeof sleeve.Type
export type Leg = typeof leg.Type
export type Sizing = "whole" | "fractional"

export const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0)
export const grossWeight = (s: Sleeve) =>
  sum(s.legs.map(l => Math.abs(l.weight)))
export const exposure = (s: Sleeve, factor: "market" | "rates") =>
  s.legs.some(l => l[factor] === null)
    ? null
    : sum(s.legs.map(l => l.weight * (l[factor] ?? 0))) / 100
export const portions = (s: Sleeve) => {
  const adds = s.adds.map(a => a.share)
  return [100 - sum(adds), ...adds]
}
const validate = (s: Sleeve) => {
  const keys = s.legs.map(l => l.ticker.trim().toUpperCase())
  if (
    keys.length < 2 ||
    keys.length > 20 ||
    new Set(keys).size !== keys.length ||
    keys.includes("") ||
    s.legs.some(l => !Number.isFinite(l.weight) || !l.weight)
  ) {
    throw Error("Use 2–20 unique instruments with nonzero weights.")
  }
  if (!s.name.trim()) throw Error("Name the sleeve.")
}
export const allocations = (s: Sleeve, gross: number) => {
  const budget = Math.round(gross * 100)
  const adds = s.adds.map(a => Math.round((budget * a.share) / 100))
  const sizes = [budget - sum(adds), ...adds]
  if (
    !Number.isSafeInteger(budget) ||
    sizes.some(x => !Number.isSafeInteger(x) || x <= 0) ||
    portions(s).some(x => x <= 0)
  ) {
    throw Error("Allocate a positive amount to each entry.")
  }
  return sizes
}
// Preserve the total exactly, including after conversion to cents.
const apportion = (shares: number[], total: number) => {
  const exact = shares.map(x => (x * total) / sum(shares))
  const floors = exact.map(Math.floor)
  const priority = exact
    .map((x, i) => ({ i, rest: x - floors[i] }))
    .sort((a, b) => b.rest - a.rest)
  const extra = new Set(priority.slice(0, total - sum(floors)).map(x => x.i))
  return floors.map((x, i) => x + Number(extra.has(i)))
}
export const optimize = (
  s: Sleeve,
  gross: number,
  mode: Sizing,
  minimumCents: readonly number[] = s.legs.map(() => 1000),
): Sleeve => {
  validate(s)
  if (s.legs.some(l => l.market === null || l.rates === null)) {
    throw Error("Enter both betas for every leg.")
  }
  const units = mode === "whole" ? 100 : 10000
  const smallest = gross === 0 ? null : Math.min(...allocations(s, gross))
  const floors = minimumCents.map(min =>
    smallest === null ? 1 : Math.ceil((Math.max(1000, min) * units) / smallest),
  )
  const cap = ((s.cap ?? 100) * units) / 100
  if (
    !Number.isInteger(cap) ||
    cap > units ||
    cap * s.legs.length < units ||
    floors.some(f => f > cap)
  ) {
    throw Error("Raise the leg cap or increase the smallest order.")
  }
  // With both factors in the basket, keep the pick ratios and solve for
  // the two hedges. Use constrained exchanges only when that is infeasible.
  const marketIndex = s.legs.findIndex(l => l.ticker === s.benchmark)
  const rateIndex = s.legs.findIndex(l => l.ticker === "para:2Y")
  if (
    marketIndex >= 0 &&
    rateIndex >= 0 &&
    marketIndex !== rateIndex &&
    s.legs.length > 2
  ) {
    const picks = s.legs.filter((_, i) => i !== marketIndex && i !== rateIndex)
    const hedge = (factor: "market" | "rates") =>
      -sum(picks.map(l => l.weight * (l[factor] ?? 0)))
    const targets = s.legs.map((l, i) =>
      i === marketIndex
        ? hedge("market")
        : i === rateIndex
          ? hedge("rates")
          : l.weight,
    )
    const sizes = apportion(targets.map(Math.abs), units)
    if (
      sizes.every(
        (size, i) =>
          size >= floors[i] &&
          size <= cap &&
          Math.sign(targets[i]) === Math.sign(s.legs[i].weight),
      )
    ) {
      return {
        ...s,
        legs: s.legs.map((l, i) => ({
          ...l,
          weight: (Math.sign(l.weight) * sizes[i] * 100) / units,
        })),
      }
    }
  }
  const free = units - sum(floors)
  if (free < 0) throw Error("Smallest order cannot cover all leg minimums.")
  const base = s.legs.map(l => Math.abs(l.weight) / grossWeight(s))
  const initial = apportion(base, free).map((x, i) =>
    Math.min(cap, x + floors[i]),
  )
  for (let remaining = units - sum(initial); remaining > 0; remaining--) {
    const next = initial.findIndex(w => w < cap)
    initial[next]++
  }
  const signed = (w: number[]) => ({
    ...s,
    legs: s.legs.map((l, i) => ({
      ...l,
      weight: (Math.sign(l.weight) * w[i] * 100) / units,
    })),
  })
  const score = (w: number[]) => {
    const draft = signed(w)
    const drift = sum(w.map((x, i) => (x / units - base[i]) ** 2))
    return (
      (exposure(draft, "market") ?? 0) ** 2 +
      (exposure(draft, "rates") ?? 0) ** 2 +
      0.01 * drift
    )
  }
  // Discrete pair exchanges preserve gross and sign. Refine to one grid unit.
  const improve = (start: number[], step: number) => {
    let current = start
    for (let pass = 0; pass < 100; pass++) {
      let best = current,
        loss = score(current)
      for (const [i, size] of current.entries()) {
        if (size - step < floors[i]) continue
        for (const j of current.keys()) {
          if (i === j || current[j] + step > cap) continue
          const next = current.map(
            (v, k) => v + step * (Number(k === j) - Number(k === i)),
          )
          const candidate = score(next)
          if (candidate < loss - 1e-14) {
            best = next
            loss = candidate
          }
        }
      }
      if (best === current) break
      current = best
    }
    return current
  }
  return signed(
    (mode === "whole" ? [1] : [100, 10, 1]).reduce(improve, initial),
  )
}
export const weighted = (s: Sleeve, ids: ReadonlyMap<string, string>) => {
  validate(s)
  if (Math.abs(grossWeight(s) - 100) > 1e-8) {
    throw Error("Absolute weights must total 100%.")
  }
  const legs = s.legs.map(({ ticker, weight }) => {
    const symbol = ids.get(ticker)
    if (!symbol) throw Error("Unavailable on Pear: " + ticker)
    return {
      symbol,
      side: weight > 0 ? "BUY" : "SELL",
      weight: Math.abs(weight) / 100,
    }
  })
  if (new Set(legs.map(l => l.symbol)).size !== legs.length) {
    throw Error("Duplicate instrument.")
  }
  return legs
}
// Round once across sleeves so the order tickets respect the gross budget.
export const budgets = (draft: Book) => {
  const shares = draft.sleeves.map(s => Math.max(0, s.allocation))
  const allocated = sum(shares)
  if (!allocated) return shares
  return apportion(shares, Math.round(draft.gross * allocated)).map(
    cents => cents / 100,
  )
}
