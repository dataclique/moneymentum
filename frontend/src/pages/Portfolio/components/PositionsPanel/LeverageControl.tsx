import { Slider } from "@/components/ui/slider"
import {
  CROSS_ACCOUNT_LEVERAGE_MAX,
  CROSS_ACCOUNT_LEVERAGE_MIN,
  CROSS_ACCOUNT_LEVERAGE_STEP,
} from "./crossAccountLeverage"
import { createSignal, createEffect, Show } from "solid-js"
import { Skeleton } from "@/components/ui/skeleton"
export const LeverageControl = (props: {
  targetCrossAccountLeverage: number
  onCrossAccountLeverageChange: (value: number) => void
  isBalanceLoading?: boolean
  sizingBlocked?: boolean
}) => {
  const [leverageInput, setLeverageInput] = createSignal("")
  const [isLeverageInputFocused, setIsLeverageInputFocused] =
    createSignal(false)

  // createEffect: keep leverage input in sync when not focused
  createEffect(() => {
    if (!isLeverageInputFocused()) {
      setLeverageInput(props.targetCrossAccountLeverage.toFixed(2))
    }
  })

  const applyLeverageInput = (raw: string) => {
    setLeverageInput(raw)
    if (raw === "") {
      return
    }
    const value = parseFloat(raw)
    if (!Number.isNaN(value)) {
      const clamped = Math.max(
        CROSS_ACCOUNT_LEVERAGE_MIN,
        Math.min(CROSS_ACCOUNT_LEVERAGE_MAX, value),
      )
      props.onCrossAccountLeverageChange(clamped)
    }
  }

  return (
    <div class="shrink-0 border-t border-border bg-background/80 backdrop-blur px-3 pb-3">
      <div class="flex items-center pt-3 text-[12px]">
        <div class="flex flex-1 items-center gap-3">
          <span class="whitespace-nowrap font-semibold text-muted-foreground">
            Leverage
          </span>
          <Show
            when={!props.isBalanceLoading}
            fallback={<Skeleton class="h-4 w-full" />}
          >
            <Slider
              aria-label="Portfolio leverage"
              disabled={props.sizingBlocked}
              value={[props.targetCrossAccountLeverage]}
              onChange={([selectedLeverage]) => {
                props.onCrossAccountLeverageChange(selectedLeverage)
              }}
              minValue={CROSS_ACCOUNT_LEVERAGE_MIN}
              maxValue={CROSS_ACCOUNT_LEVERAGE_MAX}
              step={CROSS_ACCOUNT_LEVERAGE_STEP}
              class="flex-1"
            />
            <input
              disabled={props.sizingBlocked}
              aria-label="Portfolio leverage"
              type="number"
              value={leverageInput()}
              onFocus={() => setIsLeverageInputFocused(true)}
              onBlur={() => {
                setIsLeverageInputFocused(false)
                setLeverageInput(props.targetCrossAccountLeverage.toFixed(2))
              }}
              onInput={leverageInputChangeEvent => {
                applyLeverageInput(leverageInputChangeEvent.currentTarget.value)
              }}
              min={CROSS_ACCOUNT_LEVERAGE_MIN}
              max={CROSS_ACCOUNT_LEVERAGE_MAX}
              step={CROSS_ACCOUNT_LEVERAGE_STEP}
              class="w-16 rounded-md border border-border bg-transparent px-2 py-1 text-center font-medium [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <span class="text-sm font-medium">x</span>
          </Show>
        </div>
      </div>
    </div>
  )
}
