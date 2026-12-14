import {
  createMemo,
  createSignal,
  createUniqueId,
  createEffect,
  onCleanup,
  For,
  Show,
  type Resource,
} from "solid-js"
import { Portal } from "solid-js/web"
import { matches, type markets, type Market } from "./markets"

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
})
export const Ticker = (props: {
  dismiss?: () => void
  row?: number
  label: string
  value: string
  catalog: Resource<Awaited<ReturnType<typeof markets>>>
  load: () => void
  commit: (ticker: string) => void
}) => {
  const id = createUniqueId()
  const [query, setQuery] = createSignal<string>()
  const [active, highlight] = createSignal(0)
  const [position, place] = createSignal({ left: 0, top: 0 })
  let input!: HTMLInputElement
  const open = () => query() !== undefined
  const options = createMemo(() =>
    open() && !props.catalog.error && !props.catalog.loading
      ? matches(props.catalog()?.items ?? [], query() ?? "")
      : [],
  )
  const choose = (item: Market) => {
    setQuery(undefined)
    input.value = item.ticker
    if (item.ticker !== props.value) props.commit(item.ticker)
  }
  const close = () => {
    setQuery(undefined)
    input.value = props.value
  }
  const start = () => {
    if (open()) return
    props.load()
    highlight(0)
    setQuery(props.value)
  }
  createEffect(() => {
    if (!open()) return
    const move = () => {
      const rect = input.getBoundingClientRect()
      place({
        left: Math.max(4, Math.min(rect.left, window.innerWidth - 264)),
        top:
          rect.bottom + 240 > window.innerHeight && rect.top > 240
            ? rect.top - 236
            : rect.bottom + 3,
      })
    }
    move()
    window.addEventListener("resize", move)
    window.addEventListener("scroll", move, true)
    onCleanup(() => {
      window.removeEventListener("resize", move)
      window.removeEventListener("scroll", move, true)
    })
  })
  return (
    <>
      <input
        ref={input}
        data-portfolio-cell={props.row === undefined ? undefined : "ticker"}
        data-portfolio-symbol={props.row}
        role="combobox"
        aria-label={props.label}
        placeholder="Ticker"
        autocomplete="off"
        aria-autocomplete="list"
        aria-expanded={open()}
        aria-controls={open() ? id : undefined}
        aria-activedescendant={
          options()[active()] ? id + "-" + String(active()) : undefined
        }
        value={props.value}
        onFocus={() => {
          start()
          input.select()
        }}
        onClick={start}
        onInput={e => {
          start()
          setQuery(e.currentTarget.value)
          highlight(0)
        }}
        onBlur={() => {
          const exact = options().find(
            x => x.ticker.toLowerCase() === input.value.trim().toLowerCase(),
          )
          if (exact) choose(exact)
          else close()
          props.dismiss?.()
        }}
        on:keydown={e => {
          if (e.isComposing) return
          if (e.key === "Tab") {
            if (
              query()?.trim() &&
              query() !== props.value &&
              active() < options().length
            ) {
              choose(options()[active()])
            }
            return
          }
          if (e.key === "Escape") {
            close()
            return
          }
          if (e.key === "Enter") {
            e.preventDefault()
            const item = options()[active()]
            if (!query()?.trim()) {
              if (!props.value) {
                e.stopPropagation()
                input.blur()
              }
              return
            }
            if (active() < options().length) choose(item)
            else if (query() !== props.value) e.stopPropagation()
            return
          }
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
          e.preventDefault()
          start()
          const size = options().length
          if (!size) return
          highlight((active() + (e.key === "ArrowDown" ? 1 : -1) + size) % size)
          document
            .getElementById(id + "-" + String(active()))
            ?.scrollIntoView({ block: "nearest" })
        }}
      />
      <Show when={open()}>
        <Portal>
          <div
            class="ticker-menu"
            style={{
              left: String(position().left) + "px",
              top: String(position().top) + "px",
            }}
            onMouseDown={e => {
              e.preventDefault()
            }}
          >
            <div role="listbox" id={id} aria-label={props.label + " matches"}>
              <For
                each={options()}
                fallback={
                  <div role="status">
                    {props.catalog.error
                      ? "Markets unavailable. Refocus to retry."
                      : props.catalog.loading
                        ? "Loading markets…"
                        : "No matching contracts"}
                  </div>
                }
              >
                {(item, i) => (
                  <div
                    role="option"
                    id={id + "-" + String(i())}
                    aria-selected={i() === active()}
                    onClick={() => {
                      choose(item)
                    }}
                  >
                    <strong>{item.ticker}</strong>
                    <span>{dollars.format(item.interest)} OI</span>
                  </div>
                )}
              </For>
            </div>
            <Show
              when={
                !props.catalog.error &&
                !props.catalog.loading &&
                props.catalog()?.partial
              }
            >
              <div role="status">Some venues unavailable</div>
            </Show>
          </div>
        </Portal>
      </Show>
    </>
  )
}
