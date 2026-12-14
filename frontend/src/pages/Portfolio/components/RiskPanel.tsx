import { Show } from "solid-js"
import type { Exposure } from "../exposure"
export const RiskPanel = (props: { book?: Exposure }) => (
  <div class="space-y-2 p-3 overflow-auto h-full">
    <h3>Hyperliquid · open positions</h3>
    <Show when={props.book} fallback="Exposure unavailable">
      {book => (
        <>
          <div>Long ${book().long.toFixed(2)}</div>
          <div>Short ${book().short.toFixed(2)}</div>
          <div>Gross ${(book().long + book().short).toFixed(2)}</div>
          <div>Net ${(book().long - book().short).toFixed(2)}</div>
          <p class="text-muted-foreground">
            All perp venues, excluding staged changes.
          </p>
        </>
      )}
    </Show>
  </div>
)
