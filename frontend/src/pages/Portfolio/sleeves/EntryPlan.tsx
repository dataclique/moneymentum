import { Index, Show, createMemo, createSignal } from "solid-js"
import { X } from "lucide-solid"
import { allocations, portions, type Sleeve } from "./model"
import { PearTriggers } from "./PearTriggers"
import type { TriggerState } from "./triggers"

type Addition = Sleeve["adds"][number]
export const EntryPlan = (props: {
  sleeve: Sleeve
  budget: number
  active?: TriggerState
  update: (adds: readonly Addition[]) => void
  adjust: (enabled: boolean) => void
  check: () => void
}) => {
  const [help, setHelp] = createSignal(false)
  const adds = () => props.sleeve.adds
  const chase = () => portions(props.sleeve)[0]
  const amounts = createMemo(() => {
    try {
      return allocations(props.sleeve, props.budget)
    } catch {
      return []
    }
  })
  const usd = (index: number) => {
    const cents = amounts()[index]
    return Number.isFinite(cents) ? "$" + (cents / 100).toFixed(2) : "—"
  }
  const update = (index: number, patch: Partial<Addition>) => {
    props.update(adds().map((a, j) => (index === j ? { ...a, ...patch } : a)))
  }
  const add = () => {
    props.update([
      ...adds(),
      {
        share: Math.max(1, Math.floor(chase() / 3)),
        days: 7,
        probability: adds().length ? 35 : 70,
        dip: 0,
      },
    ])
  }
  return (
    <details class="entry">
      <summary>
        Entry plan{" "}
        <span>
          Chase {usd(0)} · {Number(chase().toFixed(2))}%
        </span>
      </summary>
      <Show when={props.active}>
        {state => <PearTriggers state={state()} />}
      </Show>
      <div class="entry-line plan-top">
        <div class="flex items-center gap-1">
          <strong>Planned additions</strong>
          <button
            class="plan-help"
            type="button"
            aria-label="Entry plan help"
            aria-expanded={help()}
            onClick={() => setHelp(!help())}
          >
            ?
          </button>
        </div>
        <button type="button" onClick={add}>
          + Trigger
        </button>
      </div>
      <Show when={help()}>
        <small class="block mb-2 text-muted-foreground">
          Clear Touch % to set a dip manually. Check entries estimates the ratio
          from the basket mid. Touch measures how often daily closes reached the
          dip within the selected days. Intraday prices and fills can differ.
          Edits only change your plan.
        </small>
      </Show>
      <Show when={adds().length}>
        <div class="plan-head plan-row" aria-hidden="true">
          <span>Size %</span>
          <span>Notional</span>
          <span>Dip %</span>
          <span>Ratio</span>
          <span>Touch %</span>
          <span>Days</span>
        </div>
        <Index each={adds()}>
          {(a, i) => {
            const field = (name: string) => name + " · trigger " + String(i + 1)
            return (
              <div class="plan-row">
                <label>
                  <span>Size %</span>
                  <input
                    aria-label={field("Size %")}
                    type="number"
                    step="any"
                    value={a().share}
                    onChange={e => {
                      update(i, { share: Number(e.currentTarget.value) })
                    }}
                  />
                </label>
                <div>
                  <span>Notional</span>
                  {usd(i + 1)}
                </div>
                <label>
                  <span>Dip %</span>
                  <input
                    aria-label={field("Dip %")}
                    type="number"
                    step="any"
                    disabled={a().probability !== undefined}
                    placeholder="Auto"
                    value={a().dip || ""}
                    onChange={e => {
                      update(i, { dip: Number(e.currentTarget.value) })
                    }}
                  />
                </label>
                <div>
                  <span>Ratio</span>
                  {props.sleeve.anchor && a().dip > 0
                    ? (props.sleeve.anchor * (1 - a().dip / 100)).toPrecision(7)
                    : "—"}
                </div>
                <label>
                  <span>Touch %</span>
                  <input
                    aria-label={field("Touch %")}
                    type="number"
                    min="1"
                    max="100"
                    placeholder="Manual"
                    value={a().probability ?? ""}
                    onChange={e => {
                      update(i, {
                        probability: e.currentTarget.value
                          ? Number(e.currentTarget.value)
                          : undefined,
                        dip: 0,
                      })
                    }}
                  />
                </label>
                <label>
                  <span>Days</span>
                  <input
                    aria-label={field("Days")}
                    type="number"
                    min="1"
                    value={a().days ?? 7}
                    onChange={e => {
                      update(i, {
                        days: Number(e.currentTarget.value),
                        dip: a().probability === undefined ? a().dip : 0,
                      })
                    }}
                  />
                </label>
                <button
                  type="button"
                  aria-label={"Remove trigger " + String(i + 1)}
                  onClick={() => {
                    props.update(adds().filter((_, j) => i !== j))
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            )
          }}
        </Index>
      </Show>
      <div class="plan-foot">
        <label>
          <input
            type="checkbox"
            checked={props.sleeve.split === "adjust"}
            onChange={e => {
              props.adjust(e.currentTarget.checked)
            }}
          />{" "}
          Adjust split if needed
        </label>
        <button
          type="button"
          onClick={() => {
            props.check()
          }}
        >
          Check entries
        </button>
      </div>
    </details>
  )
}
