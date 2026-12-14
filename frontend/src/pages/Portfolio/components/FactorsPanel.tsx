import { Show } from "solid-js"
import { clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"

interface FactorsPanelProps {
  beta: number | null
  isBetaLoading: boolean
  betaError: unknown
  excludedBetaSymbols: string[]
  betaDataAgeHours: number | null
  isBetaDataStale: boolean
  betaMethodology: {
    exposureLabel: string
    benchmark: string
    interval: string
    lookback: string
  }
}

export const FactorsPanel = (props: FactorsPanelProps) => {
  const betaHasError = () =>
    props.betaError !== null && props.betaError !== undefined
  const betaHasKnownAge = () => props.betaDataAgeHours !== null
  const betaCanRender = () =>
    !props.isBetaLoading && !betaHasError() && betaHasKnownAge()

  return (
    <div class="relative flex h-full min-h-0 w-full min-w-0 flex-col">
      <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-2 scrollbar-hide">
        {/* Exposures */}
        <div class="space-y-1.5">
          <div class="text-[10px] text-muted-foreground font-medium">
            Exposures
          </div>
          <div class="flex items-center justify-between">
            <TooltipProvider>
              <Tooltip openDelay={0}>
                <TooltipTrigger class="text-muted-foreground truncate">
                  {props.betaMethodology.exposureLabel}
                </TooltipTrigger>
                <TooltipContent class="max-w-[260px]">
                  <div>Benchmark: {props.betaMethodology.benchmark}</div>
                  <div>Interval: {props.betaMethodology.interval}</div>
                  <div>Lookback: {props.betaMethodology.lookback}</div>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <span class="font-mono">
              <Show
                when={betaCanRender()}
                fallback={
                  <Show
                    when={betaHasError()}
                    fallback={
                      <Show
                        when={props.isBetaLoading}
                        fallback={<span class="text-muted-foreground">--</span>}
                      >
                        <Skeleton class="inline-block h-3 w-10 align-middle" />
                      </Show>
                    }
                  >
                    <span class="text-[10px] text-rose-500">unavailable</span>
                  </Show>
                }
              >
                <Show
                  when={props.beta !== null && betaHasKnownAge()}
                  fallback={<span class="text-muted-foreground">--</span>}
                >
                  <span
                    class={twMerge(
                      clsx(
                        (props.beta ?? 0) > 0 && "text-green-500",
                        (props.beta ?? 0) < 0 && "text-red-500",
                      ),
                    )}
                  >
                    {(props.beta ?? 0) >= 0 ? "+" : ""}
                    {(props.beta ?? 0).toFixed(2)}
                  </span>
                </Show>
              </Show>
            </span>
          </div>
          <Show when={props.excludedBetaSymbols.length > 0}>
            <div class="text-[10px] text-amber-500">
              Renormalized without {props.excludedBetaSymbols.join(", ")}
            </div>
          </Show>
          <Show when={props.isBetaDataStale && props.betaDataAgeHours !== null}>
            <div class="text-[10px] text-amber-500">
              Beta data is {props.betaDataAgeHours}h old
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
