import type { PositionDraft } from "./positions-data-table"
import {
  createSignal,
  createEffect,
  Show,
  For,
  createMemo,
  onCleanup,
} from "solid-js"
import type { JSX } from "solid-js"
import Decimal from "decimal.js"
import { Trash2, Undo2, CircleAlert, X } from "lucide-solid"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/cn"
import type { OrderSide } from "@/hooks/useTrading"
import deriveIconUrl from "@/assets/venues/derive.png"
import hyperliquidIconUrl from "@/assets/venues/hyperliquid.png"
import {
  MIN_USD,
  isPerpPosition,
  type PortfolioInterface,
  type PortfolioVenue,
} from "../../hooks/usePortfolioState"
import {
  betaClassName,
  formatDecimal,
  formatPercent,
  fundingRateClassName,
  riskAdjustedReturnClassName,
  signedMetricClassName,
  volatilityClassName,
} from "./allSymbolRowModel"
import {
  LeverageEditorTrigger,
  LeverageSliderEditor,
} from "./LeverageInlineEditor"
import {
  positionBodyCellClass,
  positionBodyCellInnerClass,
  positionStickyBodyClass,
  positionStickyErrorBackground,
  positionStickyErrorBackgroundStyle,
  positionStickyLeverageCloseClass,
  positionStickyRowBackgroundStyle,
  positionTableColumnIds,
  SIDE_BADGE_CLASS,
} from "./positionColumnLayout"
import {
  leverageEditorColumnSpan,
  type PortfolioMetricColumnId,
} from "./portfolioMetricVisibility"
import { positionCellInputProps } from "./positionCellInput"
import {
  PORTFOLIO_CELL_ATTR,
  PORTFOLIO_SYMBOL_ATTR,
} from "../../keyboard/portfolioCellFocus"

export interface PositionRowMetrics {
  signedFundingRate: number | null
  beta: number | null
  volatility: number | null
  sharpe: number | null
  sortino: number | null
  momentum: number | null
  carry: number | null
}
const LEVERAGE_KEYBOARD_ENTRY_TIMEOUT_MS = 1_000

const positionInputClass = cn(
  "text-right font-mono text-[11px] rounded border border-border bg-transparent px-1 py-0.5",
  "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none",
  "[&::-webkit-outer-spin-button]:appearance-none",
)

const getSideBadgeClass = (side: OrderSide) =>
  side === "buy"
    ? "bg-green-500/20 text-green-500"
    : "bg-red-500/20 text-red-500"

const venueIconUrl = (venue: PortfolioVenue): string =>
  venue === "hyperliquid" ? hyperliquidIconUrl : deriveIconUrl

const venueLabel = (venue: PortfolioVenue): string =>
  venue === "hyperliquid" ? "Hyperliquid" : "Derive"

export const PositionsPanelRow = (props: {
  draft?: PositionDraft
  draftWeight?: number
  symbol: string
  position: () => PortfolioInterface
  status: "new" | "unchanged" | "changed" | "closing"
  visibleMetricColumns: PortfolioMetricColumnId[]
  rowMetrics: PositionRowMetrics
  maxLeverage?: number
  leverageLimitsIsLoading: boolean
  isPrecise: boolean
  fundingIsLoading: boolean
  factorsIsLoading: boolean
  onRemove: (symbol: string) => void
  onUndoRemove: (symbol: string) => void
  onSideChange: (symbol: string, side: OrderSide) => void
  onLeverageChange: (symbol: string, leverage: number) => void
  onNotionalChange: (symbol: string, notional: number) => void
  onWeightChange: (symbol: string, percentage: number) => void
  onCellEditFocus?: () => void
  onCellEditBlur?: (event: FocusEvent) => void
  totalNotional: number
  symbolsBelowMinimum: string[]
  symbolsDeltaBelowMinimum: string[]
  symbolDelta: number
  rebalanceError?: string
  isSelected?: boolean
  leverageEditorRequested?: boolean
  onSelect?: () => void
  onLeverageEditorClosed?: () => void
}): JSX.Element => {
  const notional = () => props.position().notional
  const weight = createMemo(() => {
    if (props.draft) return (props.draftWeight ?? 0).toFixed(2)
    if (props.totalNotional === 0) return "0.00"
    return new Decimal(notional()).div(props.totalNotional).mul(100).toFixed(2)
  })

  let weightAtFocus = ""
  const [weightInput, setWeightInput] = createSignal("")
  const [isWeightFocused, setIsWeightFocused] = createSignal(false)

  // createEffect: sync external weight into local input when not focused
  createEffect(() => {
    if (!isWeightFocused()) {
      setWeightInput(weight())
    }
  })

  const [notionalInput, setNotionalInput] = createSignal(notional().toFixed(2))
  const [isNotionalFocused, setIsNotionalFocused] = createSignal(false)

  // createEffect: sync external notional into local input when not focused
  createEffect(() => {
    if (!isNotionalFocused()) {
      setNotionalInput(notional().toFixed(2))
    }
  })

  const locked = () => {
    const position = props.position()
    return position.kind === "perp" && position.readOnly === true
  }
  const isClosing = () => props.status === "closing"

  const isNew = () => props.status === "new"

  const canEditLeverage = () => {
    const position = props.position()
    return (
      !props.draft &&
      isPerpPosition(position) &&
      position.venue === "hyperliquid"
    )
  }

  const positionLeverage = () => {
    const position = props.position()
    return isPerpPosition(position) ? position.leverage : 1
  }

  const baseSymbol = () =>
    props.position().symbol.split("/")[0] ?? props.position().symbol

  const positionVenue = () => props.position().venue

  const optionSideHint = createMemo((): string | null => {
    const position = props.position()
    if (position.kind !== "option") return null
    if (position.symbol.endsWith("-C")) {
      return position.side === "buy"
        ? "Profits if underlying rises"
        : "Profits if underlying falls or stays flat"
    }
    if (position.symbol.endsWith("-P")) {
      return position.side === "buy"
        ? "Profits if underlying falls"
        : "Profits if underlying rises or stays flat"
    }
    return "Option payoff unavailable"
  })

  const leverageEditorSpan = () => leverageEditorColumnSpan()

  const tableColumnCount = () =>
    positionTableColumnIds(props.visibleMetricColumns).length

  const rebalanceError = () => props.rebalanceError

  const stickyErrorBackgroundClass = () =>
    rebalanceError() && !isClosing() && positionStickyErrorBackground

  const stickyCellStyle = () => {
    if (props.isSelected) {
      return {
        "background-color":
          "color-mix(in oklch, var(--primary) 14%, var(--background))",
      }
    }

    return rebalanceError() && !isClosing()
      ? positionStickyErrorBackgroundStyle
      : positionStickyRowBackgroundStyle(props.status)
  }

  const metricSkeleton = () => (
    <Skeleton class="ml-auto h-3 w-[3rem] inline-block align-middle" />
  )

  const renderMetricCell = (columnId: PortfolioMetricColumnId) => {
    switch (columnId) {
      case "rate":
        return (
          <td
            class={cn(
              positionBodyCellClass("rate"),
              fundingRateClassName(props.rowMetrics.signedFundingRate),
            )}
          >
            <Show when={!props.fundingIsLoading} fallback={metricSkeleton()}>
              {formatPercent(props.rowMetrics.signedFundingRate)}
            </Show>
          </td>
        )
      case "beta":
        return (
          <td
            class={cn(
              positionBodyCellClass("beta"),
              betaClassName(props.rowMetrics.beta),
            )}
          >
            <Show when={!props.factorsIsLoading} fallback={metricSkeleton()}>
              {formatDecimal(props.rowMetrics.beta)}
            </Show>
          </td>
        )
      case "vol":
        return (
          <td
            class={cn(
              positionBodyCellClass("vol"),
              volatilityClassName(props.rowMetrics.volatility),
            )}
          >
            <Show when={!props.factorsIsLoading} fallback={metricSkeleton()}>
              {formatPercent(props.rowMetrics.volatility)}
            </Show>
          </td>
        )
      case "sharpe":
        return (
          <td
            class={cn(
              positionBodyCellClass("sharpe"),
              riskAdjustedReturnClassName(props.rowMetrics.sharpe),
            )}
          >
            <Show when={!props.factorsIsLoading} fallback={metricSkeleton()}>
              {formatDecimal(props.rowMetrics.sharpe)}
            </Show>
          </td>
        )
      case "sortino":
        return (
          <td
            class={cn(
              positionBodyCellClass("sortino"),
              riskAdjustedReturnClassName(props.rowMetrics.sortino),
            )}
          >
            <Show when={!props.factorsIsLoading} fallback={metricSkeleton()}>
              {formatDecimal(props.rowMetrics.sortino)}
            </Show>
          </td>
        )
      case "momentum":
        return (
          <td
            class={cn(
              positionBodyCellClass("momentum"),
              signedMetricClassName(props.rowMetrics.momentum),
            )}
          >
            <Show when={!props.factorsIsLoading} fallback={metricSkeleton()}>
              {formatPercent(props.rowMetrics.momentum)}
            </Show>
          </td>
        )
      case "carry":
        return (
          <td
            class={cn(
              positionBodyCellClass("carry"),
              signedMetricClassName(props.rowMetrics.carry),
            )}
          >
            <Show when={!props.factorsIsLoading} fallback={metricSkeleton()}>
              {formatPercent(props.rowMetrics.carry)}
            </Show>
          </td>
        )
    }
  }

  const isBelowMinimum = () => props.symbolsBelowMinimum.includes(props.symbol)
  const isDeltaBelowMinimum = () =>
    props.symbolsDeltaBelowMinimum.includes(props.symbol)
  const showWarning = () =>
    isBelowMinimum() || (!props.isPrecise && isDeltaBelowMinimum())

  const [isLeverageEditorMounted, setIsLeverageEditorMounted] =
    createSignal(false)
  const [isLeverageEditorExpanded, setIsLeverageEditorExpanded] =
    createSignal(false)
  let leverageEditorAnimationFrame: number | undefined
  let leverageSliderEditorElement: HTMLTableCellElement | undefined
  let leverageKeyboardEntry = ""
  let leverageKeyboardEntryTimeout: ReturnType<typeof setTimeout> | undefined

  const clearLeverageEditorTimers = () => {
    if (leverageEditorAnimationFrame !== undefined) {
      cancelAnimationFrame(leverageEditorAnimationFrame)
      leverageEditorAnimationFrame = undefined
    }

    if (leverageKeyboardEntryTimeout !== undefined) {
      clearTimeout(leverageKeyboardEntryTimeout)
      leverageKeyboardEntryTimeout = undefined
    }
  }

  const resetLeverageKeyboardEntry = () => {
    leverageKeyboardEntry = ""
  }

  let rowElement: HTMLTableRowElement | undefined
  let openedByKeyboardRequest = false

  const openLeverageEditor = () => {
    if (!canEditLeverage()) {
      return
    }
    clearLeverageEditorTimers()
    resetLeverageKeyboardEntry()
    setIsLeverageEditorMounted(true)
    leverageEditorAnimationFrame = requestAnimationFrame(() => {
      setIsLeverageEditorExpanded(true)
      leverageEditorAnimationFrame = undefined
    })
  }

  const closeLeverageEditor = () => {
    clearLeverageEditorTimers()
    resetLeverageKeyboardEntry()
    setIsLeverageEditorExpanded(false)
    setIsLeverageEditorMounted(false)
    openedByKeyboardRequest = false
    props.onLeverageEditorClosed?.()
  }

  // createEffect: open/close leverage editor from keyboard controller request
  createEffect(() => {
    if (props.leverageEditorRequested) {
      openedByKeyboardRequest = true
      if (!isLeverageEditorMounted()) {
        openLeverageEditor()
      }
      return
    }

    if (openedByKeyboardRequest && isLeverageEditorMounted()) {
      openedByKeyboardRequest = false
      clearLeverageEditorTimers()
      resetLeverageKeyboardEntry()
      setIsLeverageEditorExpanded(false)
      setIsLeverageEditorMounted(false)
    }
  })

  // createEffect: scroll selected row into view
  createEffect(() => {
    if (!props.isSelected) {
      return
    }
    rowElement?.scrollIntoView({ block: "nearest" })
  })

  const showRowHints = () => props.isSelected === true

  const rowHintClass = () =>
    cn(
      "inline-flex w-3 shrink-0 justify-center font-mono text-[8px] text-muted-foreground",
      showRowHints() ? "opacity-60" : "opacity-0",
    )

  const applyLeverageKeyboardEntry = (digit: string) => {
    const maxLeverage = Math.floor(props.maxLeverage ?? 1)
    const candidateEntry = `${leverageKeyboardEntry}${digit}`
    const candidateLeverage = Number.parseInt(candidateEntry, 10)
    const fallbackLeverage = Number.parseInt(digit, 10)
    const candidateIsValid =
      Number.isFinite(candidateLeverage) &&
      candidateLeverage >= 1 &&
      candidateLeverage <= maxLeverage
    const fallbackIsValid =
      Number.isFinite(fallbackLeverage) &&
      fallbackLeverage >= 1 &&
      fallbackLeverage <= maxLeverage
    const nextLeverage = candidateIsValid
      ? candidateLeverage
      : leverageKeyboardEntry === "" && fallbackIsValid
        ? fallbackLeverage
        : null

    if (nextLeverage === null) return

    leverageKeyboardEntry = String(nextLeverage)
    props.onLeverageChange(props.position().symbol, nextLeverage)

    if (leverageKeyboardEntryTimeout !== undefined) {
      clearTimeout(leverageKeyboardEntryTimeout)
    }

    leverageKeyboardEntryTimeout = setTimeout(() => {
      resetLeverageKeyboardEntry()
      leverageKeyboardEntryTimeout = undefined
    }, LEVERAGE_KEYBOARD_ENTRY_TIMEOUT_MS)
  }

  onCleanup(() => {
    clearLeverageEditorTimers()
  })

  // createEffect: attach global pointerdown listener while leverage editor is open to close on outside click
  createEffect(() => {
    if (!isLeverageEditorMounted()) return

    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (leverageSliderEditorElement?.contains(target)) return

      closeLeverageEditor()
    }

    document.addEventListener("pointerdown", closeOnOutsidePointerDown)
    onCleanup(() => {
      document.removeEventListener("pointerdown", closeOnOutsidePointerDown)
    })
  })

  // createEffect: attach global keydown listener while leverage editor is open for keyboard leverage entry
  createEffect(() => {
    if (!isLeverageEditorMounted()) return

    const applyKeyboardLeverageOnDigit = (event: KeyboardEvent) => {
      const target = event.target
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return
      }

      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return
      }

      if (!/^\d$/.test(event.key)) return

      event.preventDefault()
      applyLeverageKeyboardEntry(event.key)
    }

    document.addEventListener("keydown", applyKeyboardLeverageOnDigit)
    onCleanup(() => {
      document.removeEventListener("keydown", applyKeyboardLeverageOnDigit)
    })
  })

  return (
    <>
      <tr
        ref={element => {
          rowElement = element
        }}
        onClick={() => {
          if (!locked()) {
            props.onSelect?.()
          }
        }}
        class={cn(
          "border-b border-border/30 position-row h-7 transition-[height,opacity,background-color] duration-200 ease-out",
          isLeverageEditorExpanded() && "h-14",
          isClosing() && !props.isSelected && "bg-red-500/5",
          isNew() && !props.isSelected && "bg-green-500/5",
          rebalanceError() &&
            !isClosing() &&
            !props.isSelected &&
            "bg-destructive/5",
          props.isSelected && "bg-primary/15",
        )}
        data-portfolio-row={props.symbol}
        aria-selected={props.isSelected === true}
      >
        <td
          class={cn(
            positionStickyBodyClass("asset", props.status),
            stickyErrorBackgroundClass(),
            "transition-[padding] duration-200 ease-out",
            isLeverageEditorExpanded() && "py-2",
            isClosing() && "text-muted-foreground",
          )}
          style={stickyCellStyle()}
        >
          <div
            class={cn(
              "flex gap-[8px]",
              isLeverageEditorExpanded()
                ? "flex-col items-start"
                : "flex-row items-center",
            )}
          >
            <Show when={isLeverageEditorExpanded()}>
              <div class="text-[11px] leading-none text-muted-foreground">
                Edit leverage
              </div>
            </Show>
            <div class="flex min-w-0 flex-row items-center gap-[4px]">
              <Show
                when={props.draft}
                fallback={
                  <>
                    {" "}
                    <img
                      src={venueIconUrl(positionVenue())}
                      alt={venueLabel(positionVenue())}
                      title={venueLabel(positionVenue())}
                      class="h-3.5 w-3.5 shrink-0 rounded-sm"
                    />
                    <span
                      class={cn(
                        "min-w-0 truncate font-medium",
                        rebalanceError() && "text-destructive",
                      )}
                    >
                      {baseSymbol()}
                    </span>
                  </>
                }
              >
                {draft => draft().asset(props.symbol)}
              </Show>{" "}
              <Show when={locked() && !props.draft}>
                <span
                  class="text-muted-foreground text-[10px]"
                  title="HIP-3 · read-only"
                >
                  {positionLeverage() > 0 ? `${positionLeverage()}x ` : ""}🔒
                </span>
              </Show>
              <Show when={!locked() && canEditLeverage()}>
                <kbd class={rowHintClass()}>l</kbd>
                <LeverageEditorTrigger
                  isOpen={isLeverageEditorMounted()}
                  onOpen={openLeverageEditor}
                  onClose={closeLeverageEditor}
                  symbol={props.position().symbol}
                  leverage={positionLeverage()}
                  maxLeverage={props.maxLeverage}
                  leverageLimitsIsLoading={props.leverageLimitsIsLoading}
                  disabled={isClosing()}
                />
              </Show>
            </div>
          </div>
        </td>
        <Show
          when={isLeverageEditorMounted()}
          fallback={
            <>
              <Show
                when={!locked()}
                fallback={
                  <>
                    <td class={positionBodyCellClass("side")}>
                      <span
                        class={cn(
                          SIDE_BADGE_CLASS,
                          getSideBadgeClass(props.position().side),
                        )}
                      >
                        {props.position().side === "buy" ? "LONG" : "SHORT"}
                      </span>
                    </td>
                    <td class={positionBodyCellClass("weight")}>
                      <span class="font-mono">
                        {Number.isFinite(Number(weight()))
                          ? weight() + "%"
                          : "—"}
                      </span>
                    </td>
                    <td class={positionBodyCellClass("notional")}>
                      <span class="font-mono">
                        {Number.isFinite(notional())
                          ? (props.draft ? "" : "$") + notional().toFixed(2)
                          : "—"}
                      </span>
                    </td>
                    {props.draft?.factors(props.symbol)}
                    <For each={props.visibleMetricColumns}>
                      {columnId => renderMetricCell(columnId)}
                    </For>
                    <td
                      class={positionStickyBodyClass("actions", props.status)}
                      title={
                        props.draft
                          ? undefined
                          : "HIP-3 positions are read-only"
                      }
                    >
                      {" "}
                    </td>
                  </>
                }
              >
                <td class={positionBodyCellClass("side")}>
                  <div class={positionBodyCellInnerClass}>
                    <Show when={!props.draft}>
                      <kbd class={rowHintClass()}>t</kbd>
                    </Show>
                    <button
                      type="button"
                      disabled={isClosing()}
                      aria-label={`Switch ${baseSymbol()} side`}
                      class={cn(
                        SIDE_BADGE_CLASS,
                        !isClosing() && "cursor-pointer",
                        getSideBadgeClass(props.position().side),
                        isClosing() && "grayscale opacity-50",
                      )}
                      onClick={() => {
                        const nextSide =
                          props.position().side === "buy" ? "sell" : "buy"
                        props.onSideChange(props.symbol, nextSide)
                      }}
                    >
                      {props.position().side === "buy" ? "LONG" : "SHORT"}
                    </button>
                    <Show when={optionSideHint()}>
                      <span class="whitespace-nowrap text-[10px] text-muted-foreground">
                        {optionSideHint()}
                      </span>
                    </Show>
                  </div>
                </td>
                <td class={positionBodyCellClass("weight")}>
                  <div class={positionBodyCellInnerClass}>
                    <Show
                      when={!isClosing()}
                      fallback={
                        <span class="text-rose-500 text-[10px]">→ 0%</span>
                      }
                    >
                      <Show when={!props.draft}>
                        <kbd class={rowHintClass()}>w</kbd>
                      </Show>
                      <input
                        type="number"
                        {...positionCellInputProps}
                        {...{
                          [PORTFOLIO_CELL_ATTR]: "weight",
                          [PORTFOLIO_SYMBOL_ATTR]: props.symbol,
                        }}
                        aria-label={props.draft ? "Weight %" : undefined}
                        value={weightInput()}
                        onFocus={() => {
                          weightAtFocus = weightInput()
                          setIsWeightFocused(true)
                          props.onCellEditFocus?.()
                        }}
                        onBlur={event => {
                          const raw = event.currentTarget.value
                          if (raw !== "" && raw !== weightAtFocus) {
                            props.onWeightChange(props.symbol, Number(raw))
                          }
                          setIsWeightFocused(false)
                          setWeightInput(weight())
                          props.onCellEditBlur?.(event)
                        }}
                        onInput={event =>
                          setWeightInput(event.currentTarget.value)
                        }
                        step={0.5}
                        min={0}
                        max={100}
                        class={cn("w-12", positionInputClass)}
                      />
                      <span class="text-muted-foreground text-[10px]">%</span>
                    </Show>
                  </div>
                </td>
                {props.draft?.proposed(props.symbol)}
                <td class={positionBodyCellClass("notional")}>
                  <div class={positionBodyCellInnerClass}>
                    <Show when={!props.draft}>
                      <kbd class={rowHintClass()}>n</kbd>
                    </Show>
                    <Show when={!props.draft}>
                      <span class="text-muted-foreground text-[10px]">$</span>
                    </Show>
                    <input
                      type="number"
                      {...positionCellInputProps}
                      {...{
                        [PORTFOLIO_CELL_ATTR]: "notional",
                        [PORTFOLIO_SYMBOL_ATTR]: props.symbol,
                      }}
                      aria-label={props.draft ? "Notional USD" : undefined}
                      value={notionalInput()}
                      onFocus={() => {
                        setIsNotionalFocused(true)
                        props.onCellEditFocus?.()
                      }}
                      onBlur={event => {
                        setIsNotionalFocused(false)
                        setNotionalInput(notional().toFixed(2))
                        props.onCellEditBlur?.(event)
                      }}
                      onInput={inputEvent => {
                        const raw = inputEvent.currentTarget.value
                        setNotionalInput(raw)
                        const parsed = raw === "" ? 0 : Number.parseFloat(raw)
                        const isValid = Number.isFinite(parsed) && parsed >= 0

                        if (!isValid) return

                        props.onNotionalChange(props.symbol, parsed)
                      }}
                      disabled={isClosing()}
                      step={1}
                      min={0}
                      class={cn("w-16", positionInputClass)}
                    />
                    <Show when={!props.draft || showWarning()}>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger
                            class={cn(
                              "inline-flex h-3 w-3 shrink-0 items-center justify-center align-middle",
                              !showWarning() && "pointer-events-none opacity-0",
                            )}
                          >
                            <CircleAlert class="h-3 w-3 text-amber-500" />
                          </TooltipTrigger>
                          <TooltipContent class="text-xs">
                            <Show
                              when={!props.isPrecise && isDeltaBelowMinimum()}
                            >
                              <p>
                                Delta ${props.symbolDelta.toFixed(2)} is below $
                                {MIN_USD} minimum.
                              </p>
                            </Show>
                            <Show when={isBelowMinimum()}>
                              <p>
                                Position ${notional().toFixed(2)} below $
                                {MIN_USD} minimum.
                              </p>
                            </Show>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </Show>
                  </div>
                </td>
                {props.draft?.factors(props.symbol)}
                <For each={props.visibleMetricColumns}>
                  {columnId => renderMetricCell(columnId)}
                </For>
                <td
                  class={cn(
                    positionStickyBodyClass("actions", props.status),
                    stickyErrorBackgroundClass(),
                  )}
                  style={stickyCellStyle()}
                >
                  <div class={positionBodyCellInnerClass}>
                    <Show when={!props.draft}>
                      <kbd class={rowHintClass()}>d</kbd>
                    </Show>
                    <Button
                      variant="ghost"
                      size="icon"
                      class="h-6 w-6"
                      aria-label={
                        props.draft
                          ? "Remove leg"
                          : isClosing()
                            ? `Undo remove ${props.position().symbol}`
                            : `Remove ${props.position().symbol}`
                      }
                      onClick={event => {
                        event.stopPropagation()
                        if (isClosing()) {
                          props.onUndoRemove(props.position().symbol)
                        } else {
                          props.onRemove(props.symbol)
                        }
                      }}
                    >
                      <Show
                        when={isClosing()}
                        fallback={<Trash2 class="h-3 w-3" />}
                      >
                        <Undo2 class="h-3 w-3" />
                      </Show>
                    </Button>
                  </div>
                </td>
              </Show>{" "}
            </>
          }
        >
          <td
            ref={element => {
              leverageSliderEditorElement = element
            }}
            colSpan={leverageEditorSpan()}
            class={cn(
              "px-2 align-middle pointer-events-auto transition-[padding,opacity] duration-200 ease-out",
              isLeverageEditorExpanded()
                ? "py-2 opacity-100"
                : "py-0 opacity-0",
            )}
          >
            <Show when={isLeverageEditorExpanded()}>
              <div class="w-full max-w-[13.875rem]">
                <LeverageSliderEditor
                  symbol={props.position().symbol}
                  leverage={positionLeverage()}
                  maxLeverage={props.maxLeverage}
                  onLeverageChange={props.onLeverageChange}
                />
              </div>
            </Show>
          </td>
          <For each={props.visibleMetricColumns}>
            {columnId => (
              <td class={positionBodyCellClass(columnId)} aria-hidden="true" />
            )}
          </For>
          <td
            class={cn(
              positionStickyLeverageCloseClass(props.status),
              stickyErrorBackgroundClass(),
              "w-auto min-w-9 transition-[padding] duration-200 ease-out",
              isLeverageEditorExpanded() ? "py-2" : "py-0",
            )}
            style={stickyCellStyle()}
          >
            <div class="flex items-center justify-end gap-0.5">
              <kbd
                class={cn(
                  "inline-flex shrink-0 justify-center font-mono text-[8px] text-muted-foreground",
                  isLeverageEditorExpanded() ? "opacity-60" : "opacity-0",
                )}
              >
                esc
              </kbd>
              <Button
                variant="ghost"
                size="icon"
                class="h-6 w-6"
                aria-label={`Close leverage editor for ${props.position().symbol}`}
                onClick={() => {
                  closeLeverageEditor()
                }}
              >
                <X class="h-3 w-3" />
              </Button>
            </div>
          </td>
        </Show>
      </tr>
      <Show when={rebalanceError()}>
        <tr class="border-b border-border/30">
          <td
            colSpan={tableColumnCount()}
            class="px-2 pb-1.5 pt-0 text-[10px] leading-snug text-destructive bg-destructive/5"
          >
            {rebalanceError()}
          </td>
        </tr>
      </Show>
    </>
  )
}
