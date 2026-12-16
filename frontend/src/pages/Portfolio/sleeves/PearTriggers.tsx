import { For, Show } from "solid-js"
import type { TriggerState } from "./triggers"
export const PearTriggers = (props: { state: TriggerState }) => {
  const rows = () => {
    const state = props.state
    return Array.isArray(state) ? state : []
  }
  return (
    <section class="pear-entries" aria-label="Pear entry triggers">
      <div class="entry-line">
        <strong>Pear triggers</strong>
        <span class="text-muted-foreground">
          {props.state === "loading"
            ? "Checking…"
            : props.state === "unavailable"
              ? "Unavailable · retrying…"
              : rows().length
                ? String(rows().length) + " active"
                : "No matching entries"}
        </span>
      </div>
      <For each={rows()}>
        {t => (
          <div class="entry-line" title={t.id}>
            <span>
              {t.intent === "OPEN" ? "Separate open" : "Add to position"}
            </span>
            <span class="font-mono">{t.condition}</span>
            <Show when={t.amount} fallback={<span>—</span>}>
              {n => <strong class="font-mono">{"$" + n().toFixed(2)}</strong>}
            </Show>
          </div>
        )}
      </For>
    </section>
  )
}
