import * as S from "effect/Schema"
import type { Position } from "./chase"

const page = S.Struct({
  nextCursor: S.optional(S.String),
  triggers: S.Array(
    S.Struct({
      id: S.String,
      status: S.String,
      intent: S.String,
      context: S.Unknown,
      condition: S.Unknown,
    }),
  ),
})
const context = S.Struct({
  position: S.optional(S.Struct({ id: S.String })),
  targetNotional: S.optional(S.String),
  legs: S.Array(
    S.Struct({
      symbol: S.String,
      side: S.String,
      mode: S.optional(S.String),
      amount: S.optional(S.String),
    }),
  ),
})
const ratio = S.Struct({
  type: S.Literal("weighted_ratio"),
  data: S.Struct({
    priceSource: S.Literal("mid", "mark"),
    track: S.Literal("TROUGH", "PEAK"),
    threshold: S.Number,
  }),
})
type Trigger = {
  id: string
  intent: string
  condition: string
  amount?: number
  order: typeof context.Type
}
export type TriggerState = Trigger[] | "loading" | "unavailable"
export const readTriggers = async (
  load: (cursor?: string) => Promise<unknown>,
) => {
  const rows: Trigger[] = []
  const seen = new Set<string>()
  const ids = new Set<string>()
  let cursor: string | undefined
  do {
    const data = S.decodeUnknownSync(page)(await load(cursor))
    for (const t of data.triggers) {
      if (
        t.status !== "ACTIVE" ||
        !["OPEN", "ADJUST"].includes(t.intent) ||
        ids.has(t.id)
      ) {
        continue
      }
      ids.add(t.id)
      const order = S.decodeUnknownSync(context)(t.context)
      if (!order.legs.length || (t.intent === "ADJUST" && !order.position)) {
        throw Error("Incomplete trigger")
      }
      const usd =
        order.targetNotional !== undefined
          ? Number(order.targetNotional)
          : order.legs.reduce(
              (sum, l) => (l.mode === "USD" ? sum + Number(l.amount) : NaN),
              0,
            )
      let condition = "Other condition"
      if (S.is(ratio)(t.condition)) {
        const { priceSource, track, threshold } = t.condition.data
        condition =
          (priceSource === "mid" ? "Mid" : "Mark") +
          (track === "TROUGH" ? " < " : " ≥ ") +
          String(threshold)
      }
      rows.push({
        id: t.id,
        order,
        intent: t.intent,
        condition,
        amount: Number.isFinite(usd) && usd > 0 ? usd : undefined,
      })
    }
    cursor = data.nextCursor
    if (cursor && seen.has(cursor)) throw Error("Repeated trigger page")
    if (cursor) seen.add(cursor)
  } while (cursor)
  return rows
}
export const forPosition = (
  rows: Trigger[],
  p: Position,
  positions: Position[],
) =>
  rows.filter(t => {
    if (t.intent === "ADJUST") return t.order.position?.id === p.positionId
    const legs = t.order.legs
    const matches = (candidate: Position) =>
      candidate.legs.length === legs.length &&
      candidate.legs.every(l =>
        legs.some(
          a =>
            a.symbol === l.asset &&
            a.side === (Number(l.remaining.quantity) > 0 ? "BUY" : "SELL"),
        ),
      )
    return matches(p) && positions.filter(matches).length === 1
  })
