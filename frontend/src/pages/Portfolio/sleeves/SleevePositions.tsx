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
const rowKey = (index: number) => String(index)
export const SleevePositions = (props: {
  research?: SleeveResearch
  sleeve: Sleeve
  preview?: Sleeve
  budget: number
  asset: (index: number) => JSX.Element
  edit: (index: number, patch: Partial<Leg>) => void
  remove: (index: number) => void
  register?: (meta?: PositionsTableMeta) => void
  warn: (message: string) => void
}) => {
  const keyboard = tryUsePortfolioKeyboardContext()
  const columns = () => props.research?.columns ?? []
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
        volatility: score?.annualized_volatility ?? null,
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
    asset: key => props.asset(Number(key)),
    get headings() {
      return (
        <>
          <Show when={props.preview}>
            <th class="proposed">Proposed</th>
          </Show>
          <th>{props.sleeve.benchmark} β</th>
          <th>2Y β</th>
        </>
      )
    },
    factors: key => (
      <>
        <Show when={props.preview?.legs[Number(key)]}>
          {leg => <td class="proposed">{Math.abs(leg().weight)}%</td>}
        </Show>
        <For each={factors}>
          {factor => (
            <td>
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
            <td>{Number(grossWeight(props.sleeve).toFixed(2))}%</td>
            <td>
              ${((props.budget * grossWeight(props.sleeve)) / 100).toFixed(2)}
            </td>
            <Show when={props.preview}>
              {p => <td class="proposed">{grossWeight(p()).toFixed(2)}%</td>}
            </Show>
            <For each={factors}>
              {k => <td>{exposure(props.sleeve, k)?.toFixed(4) ?? "—"}</td>}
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
      props.remove(Number(key))
    },
    onSideChange: (key, direction) => {
      const i = Number(key)
      const amount = Math.abs(props.sleeve.legs[i].weight)
      props.edit(i, {
        weight: direction === "sell" ? -amount : amount,
        zeroSide: direction,
      })
    },
    onNotionalChange: (key, value) => {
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
    keyboard?.setPortfolioSymbolOrder([])
  })
  const navigate = (e: KeyboardEvent) => {
    const input = e.target
    if (!(input instanceof HTMLInputElement)) return
    const row = input.closest("tr")
    if (!row) return
    const ticker =
      input.role === "combobox" || input.getAttribute("role") === "combobox"
    const weight = input.dataset.portfolioCell === "weight"
    if (e.isComposing) return
    if (e.key === "Enter" && input.dataset.portfolioCell === "notional") {
      const adjacent = e.shiftKey
        ? row.previousElementSibling
        : row.nextElementSibling
      const amount = adjacent?.querySelector<HTMLInputElement>(
        'input[data-portfolio-cell="notional"]',
      )
      if (amount) {
        e.preventDefault()
        e.stopPropagation()
        amount.focus()
        amount.select()
        return
      }
    }
    if ((e.key === "Tab" || e.key === "Enter") && (ticker || weight)) {
      const sibling = e.shiftKey
        ? row.previousElementSibling
        : row.nextElementSibling
      const dest = (
        ticker === e.shiftKey ? sibling : row
      )?.querySelector<HTMLInputElement>(
        ticker
          ? 'input[data-portfolio-cell="weight"]'
          : 'input[role="combobox"]',
      )
      if (dest) {
        e.preventDefault()
        e.stopPropagation()
        dest.focus()
        dest.select()
      }
    }
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      input.blur()
    }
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
