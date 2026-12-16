import { createSignal, For, Show } from "solid-js"
import { Settings2 } from "lucide-solid"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { defaults, preferences, settings, valid } from "./sleeves/chase"
export const GlobalSettings = () => {
  const [problem, setProblem] = createSignal("")
  const load = () => {
    try {
      return settings()
    } catch {
      setProblem("Reset invalid preferences by saving again.")
      return defaults
    }
  }
  const [value, setValue] = createSignal(load())
  const [threshold, setThreshold] = createSignal("")
  const reset = (next: typeof defaults) => {
    setValue(next)
    setThreshold((next.repriceThresholdBps / 100).toFixed(2))
  }
  const draft = () => {
    const bps = Number(threshold()) * 100
    const rounded = Math.round(bps)
    return {
      ...value(),
      repriceThresholdBps: Math.abs(bps - rounded) < 1e-8 ? rounded : NaN,
    }
  }
  const [open, setOpen] = createSignal(false)
  return (
    <Popover
      open={open()}
      onOpenChange={next => {
        if (next) reset(load())
        setOpen(next)
      }}
      placement="bottom-end"
    >
      <PopoverTrigger
        as={Button}
        size="icon"
        variant="outline"
        aria-label="Global settings"
      >
        <Settings2 size={16} />
      </PopoverTrigger>
      <PopoverContent
        class="w-80 max-w-[calc(100vw-1rem)] max-h-[80dvh] overflow-y-auto"
        aria-label="Global settings"
      >
        <form
          class="grid gap-3 text-sm"
          onSubmit={e => {
            e.preventDefault()
            if (!valid(draft())) return
            try {
              localStorage.setItem(preferences, JSON.stringify(draft()))
              setProblem("")
              setOpen(false)
            } catch {
              setProblem("Could not store preferences.")
            }
          }}
        >
          <strong>Global settings</strong>
          <label class="flex items-center justify-between gap-2">
            Max isolated leverage
            <span class="flex items-center gap-1">
              <input
                aria-label="Max isolated leverage"
                class="w-16 rounded border px-2 py-1 text-right"
                type="number"
                required
                min={1}
                max={255}
                value={value().maxIsolatedLeverage}
                onInput={e =>
                  setValue({
                    ...value(),
                    maxIsolatedLeverage: e.currentTarget.valueAsNumber,
                  })
                }
              />
              ×
            </span>
          </label>
          <strong class="border-t pt-3">Pear Chase</strong>
          <label class="flex items-center justify-between">
            Chase threshold (%)
            <input
              class="w-20 rounded border px-2 py-1 text-right"
              type="number"
              min="0.01"
              max="1"
              step="any"
              required
              value={threshold()}
              onInput={e => setThreshold(e.currentTarget.value)}
            />
          </label>
          <For
            each={
              [
                ["deadlineSec", "Deadline (s)", 10, 3600],
                ["repriceCooldownSec", "Cooldown (s)", 2, 60],
              ] as const
            }
          >
            {([key, label, min, max]) => (
              <label class="flex items-center justify-between">
                {label}
                <input
                  class="w-20 rounded border px-2 py-1 text-right"
                  type="number"
                  required
                  min={min}
                  max={max}
                  value={value()[key]}
                  onInput={e =>
                    setValue({
                      ...value(),
                      [key]: e.currentTarget.valueAsNumber,
                    })
                  }
                />
              </label>
            )}
          </For>
          <label class="grid gap-1">
            At deadline
            <select
              class="rounded border bg-background p-2"
              value={value().onDeadline}
              onChange={e =>
                setValue({
                  ...value(),
                  onDeadline:
                    e.currentTarget.value === "CROSS" ? "CROSS" : "CANCEL",
                })
              }
            >
              <option value="CROSS">Fill at market</option>
              <option value="CANCEL">Cancel the rest</option>
            </select>
          </label>
          <Show when={problem()}>
            <span role="alert">{problem()}</span>
          </Show>
          <div class="flex justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                reset({ ...defaults })
                setProblem("")
              }}
            >
              Reset defaults
            </Button>
            <Button size="sm" type="submit" disabled={!valid(draft())}>
              Save settings
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
