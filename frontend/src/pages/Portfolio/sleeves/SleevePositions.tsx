import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { CircleQuestionMark } from "lucide-solid"
import type { FactorScore } from "../hooks/useFactorScores"
import type { PortfolioMetricColumnId } from "../components/PositionsPanel/portfolioMetricVisibility"
import { signedFundingRateForPosition } from "../components/PositionsPanel/positionRowModel"
export interface SleeveResearch {
  columns: PortfolioMetricColumnId[]
  scores: Map<string, FactorScore>
  funding: Record<string, number>
}
import { Show, onMount, createMemo, For, onCleanup, type JSX } from "solid-js"
import {
  PositionsDataTable,
  type PositionsTableMeta,
  type PositionDraft,
} from "../components/PositionsPanel/positions-data-table"
import { buildPositionsColumns } from "../components/PositionsPanel/positionsColumns"
import type { PositionRowData } from "../components/PositionsPanel/positionRowModel"
import { tryUsePortfolioKeyboardContext } from "../keyboard"
import { exposure, grossWeight, type Sleeve, type Leg } from "./model"

const side = (l: Leg) =>
  l.weight < 0 || (l.weight === 0 && l.zeroSide === "sell") ? "sell" : "buy"
const dailyVolatility = (
  prices: Map<number, number> | undefined,
  days: number,
) => {
  if (!prices) return null
  const end = Math.floor(Date.now() / 86400000) - 1
  const returns = Array.from({ length: days }, (_, i) => {
    const close = prices.get(end - i),
      previous = prices.get(end - i - 1)
    return close && previous ? Math.log(close / previous) : NaN
  }).filter(Number.isFinite)
  if (returns.length < 2) return null
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length
  return Math.sqrt(
    (365 * returns.reduce((v, r) => v + (r - mean) ** 2, 0)) /
      (returns.length - 1),
  )
}
const rowKey = (index: number) => String(index)
export const SleevePositions = (
  props: {
    research?: SleeveResearch
    prices?: Map<string, Map<number, number>>
    sleeve: Sleeve
    budget: number
  } & (
    | { readOnly: true; preview?: never; register?: never }
    | {
        readOnly?: false
        preview?: Sleeve
        continueTickers: () => void
        asset: (index: number) => JSX.Element
        edit: (index: number, patch: Partial<Leg>) => void
        remove: (index: number) => void
        register?: (meta?: PositionsTableMeta) => void
        warn: (message: string) => void
      }
  ),
) => {
  const keyboard = tryUsePortfolioKeyboardContext()
  const columns = () => (props.preview ? [] : (props.research?.columns ?? []))
  const rows = createMemo(() =>
    props.sleeve.legs.map((leg, i): PositionRowData => {
      const symbol = rowKey(i)
      const weightPercent = Math.abs(leg.weight)
      const notional = (props.budget * weightPercent) / 100
      const score = props.research?.scores.get(
        leg.ticker.replace(":", "-").toUpperCase(),
      )
      const position: PositionRowData["position"] = {
        symbol: leg.ticker,
        kind: "perp",
        venue: "hyperliquid",
        leverage: 1,
        readOnly: props.readOnly,
        notional,
        side: side(leg),
      }
      return {
        symbol,
        status: "unchanged",
        position,
        side: side(leg),
        notional,
        weightPercent,
        symbolDelta: 0,
        signedFundingRate: signedFundingRateForPosition(
          position,
          props.research?.funding,
        ),
        beta: leg.market,
        volatility:
          score?.annualized_volatility ??
          dailyVolatility(
            props.prices?.get(leg.ticker.replace(":", "-").toUpperCase()),
            Math.min(5000, props.sleeve.lookback ?? 60),
          ),
        sharpe: score?.sharpe ?? null,
        sortino: score?.sortino ?? null,
        momentum: score?.cum_return ?? null,
        carry: score?.carry ?? null,
      }
    }),
  )
  const targets = createMemo(() =>
    Object.fromEntries(rows().map(row => [row.symbol, row.position])),
  )
  const size = (key: string, value: number) => {
    if (props.readOnly) return
    if (value < 0 || value > 100 || !Number.isFinite(value)) {
      props.warn("Use a weight between 0% and 100%.")
      return
    }
    const index = Number(key)
    const direction = side(props.sleeve.legs[index])
    props.edit(index, {
      weight: direction === "sell" ? -value : value,
      zeroSide: direction,
    })
  }
  const factors = ["market", "rates"] as const
  const draft: PositionDraft = {
    get readOnly() {
      return props.readOnly
    },
    asset: key =>
      props.readOnly ? (
        <span class="font-semibold">
          {props.sleeve.legs[Number(key)]?.ticker}
        </span>
      ) : (
        props.asset(Number(key))
      ),
    get layout() {
      return (
        <colgroup>
          <col class="asset-column" />
          <col class="side-column" />
          <col class="weight-column" />
          <Show when={props.preview}>
            <col class="proposal-column" />
          </Show>
          <col class="usd-column" />
          <col class="market-column" />
          <col class="rates-column" />
          <For each={columns()}>{() => <col class="metric-column" />}</For>
          <col class="action-column" />
        </colgroup>
      )
    },
    get proposedHeading() {
      return (
        <Show when={props.preview}>
          <th class="proposed">Proposed</th>
        </Show>
      )
    },
    proposed: key => (
      <Show when={props.preview}>
        {next => {
          const weight = () =>
            Math.abs(next().legs[Number(key)].weight).toFixed(2)
          const changed = () =>
            weight() !==
            Math.abs(props.sleeve.legs[Number(key)].weight).toFixed(2)
          return (
            <td class="proposed" classList={{ changed: changed() }}>
              {weight()}%
            </td>
          )
        }}
      </Show>
    ),
    get headings() {
      return (
        <>
          <th class="factor" title={props.sleeve.benchmark + " beta"}>
            <span class="factor-label">
              {props.sleeve.benchmark.split(":").pop()} β
              <Popover>
                <PopoverTrigger
                  class="beta-info"
                  aria-label="How betas are calculated"
                >
                  <CircleQuestionMark size={12} />
                </PopoverTrigger>
                <PopoverContent class="text-xs leading-relaxed">
                  <strong>Market and 2Y betas</strong>
                  <p>
                    Each beta measures sensitivity to {props.sleeve.benchmark}{" "}
                    or para:2Y while holding the other factor constant.
                  </p>
                  <Show when={props.sleeve.sample}>
                    {n => (
                      <p>
                        Used {n()} of {props.sleeve.lookback ?? 60} days with
                        complete prices and funding for all legs and both
                        benchmarks.
                      </p>
                    )}
                  </Show>
                </PopoverContent>
              </Popover>
            </span>
          </th>
          <th class="factor" title="para:2Y beta">
            2Y β
          </th>
        </>
      )
    },
    factors: key => (
      <>
        <For each={factors}>
          {factor => (
            <td class="factor">
              {props.sleeve.legs[Number(key)]?.[factor]?.toFixed(4) ?? "—"}
            </td>
          )}
        </For>
      </>
    ),
    get totals() {
      return (
        <tfoot>
          <tr>
            <th>Gross</th>
            <td />
            <td class="weight-total">
              {Number.isFinite(props.budget)
                ? grossWeight(props.sleeve).toFixed(2) + "%"
                : "—"}
            </td>
            <Show when={props.preview}>
              {p => <td class="proposed">{grossWeight(p()).toFixed(2)}%</td>}
            </Show>
            <td class="usd-total">
              {Number.isFinite(props.budget)
                ? "$" +
                  ((props.budget * grossWeight(props.sleeve)) / 100).toFixed(2)
                : "—"}
            </td>
            <For each={factors}>
              {k => (
                <td>
                  {Number.isFinite(props.budget)
                    ? (exposure(props.sleeve, k)?.toFixed(4) ?? "—")
                    : "—"}
                </td>
              )}
            </For>
            <td colspan={columns().length + 1} />
          </tr>
        </tfoot>
      )
    },
  }
  const meta: PositionsTableMeta = {
    draft,
    currentPortfolio: {},
    get targetPortfolio() {
      return targets()
    },
    deletedArchive: {},
    errorsBySymbol: {},
    leverageLimitsMap: {},
    leverageLimitsIsLoading: false,
    isPrecise: true,
    fundingIsLoading: false,
    get targetTotalNotional() {
      return props.budget
    },
    symbolsBelowMinimum: [],
    symbolsDeltaBelowMinimum: [],
    onRemove: key => {
      if (!props.readOnly) props.remove(Number(key))
    },
    onSideChange: (key, direction) => {
      if (props.readOnly) return
      const i = Number(key)
      const amount = Math.abs(props.sleeve.legs[i].weight)
      props.edit(i, {
        weight: direction === "sell" ? -amount : amount,
        zeroSide: direction,
      })
    },
    onNotionalChange: (key, value) => {
      if (props.readOnly) return
      if (props.budget <= 0) {
        props.warn("Set gross and sleeve allocation before entering USD.")
        return
      }
      size(key, (100 * value) / props.budget)
    },
    onWeightChange: size,
    onLeverageChange: () => undefined,
    onUndoRemove: () => undefined,
  }
  onMount(() => {
    props.register?.(meta)
  })
  onCleanup(() => {
    props.register?.()
    if (!props.readOnly) keyboard?.setPortfolioSymbolOrder([])
  })
  const navigate = (e: KeyboardEvent) => {
    const input = e.target
    if (!(input instanceof HTMLInputElement)) return
    const row = input.closest("tr")
    if (!row) return
    if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      input.blur()
      return
    }
    if (e.key !== "Tab" && e.key !== "Enter") return
    const selector = 'input[role="combobox"], input[data-portfolio-cell]'
    const cells = Array.from(row.querySelectorAll<HTMLInputElement>(selector))
    const column = cells.indexOf(input)
    if (column < 0) return
    const step = e.shiftKey ? -1 : 1
    const next = e.key === "Tab" ? cells[column + step] : undefined
    const adjacent =
      step < 0 ? row.previousElementSibling : row.nextElementSibling
    const targetColumn =
      e.key === "Enter" ? column : step < 0 ? cells.length - 1 : 0
    const target =
      next ??
      adjacent?.querySelectorAll<HTMLInputElement>(selector)[targetColumn]
    if (!target && e.key === "Tab") return
    e.preventDefault()
    e.stopPropagation()
    if (!target) {
      const append = column === 0 && step > 0 && input.value && !props.preview
      input.blur()
      if (append && !props.readOnly) props.continueTickers()
      return
    }
    target.focus()
    target.select()
  }
  return (
    <div
      class="leg-grid"
      onKeyDown={navigate}
      onFocusIn={e => {
        const row = e.target.closest("tr")?.dataset.portfolioRow
        if (row) {
          keyboard?.setSelectedPortfolioSymbol(row)
          keyboard?.setFocusedPanel("portfolio")
        }
      }}
    >
      <PositionsDataTable
        columns={buildPositionsColumns(columns())}
        data={rows}
        visibleMetricColumns={columns()}
        factorsIsLoading={false}
        meta={meta}
      />
    </div>
  )
}
