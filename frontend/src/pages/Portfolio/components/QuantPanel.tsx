import * as Effect from "effect/Effect"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { useQuery } from "@tanstack/solid-query"
import { getErrorMessage } from "@/lib/error-message"
import { postJson } from "@/lib/http"
import "./quant.css"

interface PickRow {
  readonly asset: string
  readonly beta: number
  readonly trend: number
  readonly z: number
  readonly momentum: number
  readonly reversion: number
  readonly score: number
}

interface Report {
  readonly cutoff: number
  readonly lag_bars: number
  readonly excluded: number
  readonly missing_close?: string[]
  readonly rows: PickRow[]
}

const defaults = {
  interval: "1h",
  benchmark: "BTC",
  beta: 480,
  momentum: 240,
  reversion: 48,
}

const signed = (score: number) => (score > 0 ? "+" : "") + score.toFixed(3)

const tone = (score: number) =>
  score > 0 ? "positive" : score < 0 ? "negative" : ""

const windows = ["beta", "momentum", "reversion"] as const

const key = "moneymentum.quant-picks.v1"

const read = (name: string) =>
  Effect.try(() => localStorage.getItem(key + name)).pipe(
    Effect.orElseSucceed(() => null),
    Effect.runSync,
  )

const validBenchmark = (ticker: string) => /^[a-zA-Z0-9_]+$/.test(ticker)

const validWindows = (settings: typeof defaults) =>
  windows.every(windowName => Number.isInteger(settings[windowName])) &&
  settings.beta <= 5000 &&
  settings.beta >= settings.momentum &&
  settings.momentum > settings.reversion &&
  settings.reversion >= 2

const lookbacks = (interval: string) => {
  const values = read("." + interval)
    ?.split(",")
    .map(Number)

  if (values?.length === 3) {
    const [beta = 0, momentum = 0, reversion = 0] = values
    if (validWindows({ ...defaults, beta, momentum, reversion })) {
      return { beta, momentum, reversion }
    }
  }

  return interval === "1d"
    ? { beta: 20, momentum: 10, reversion: 4 }
    : { beta: 480, momentum: 240, reversion: 48 }
}

const RankedSide = (props: {
  readonly side: "Long" | "Short"
  readonly rows: readonly PickRow[]
  readonly count: number
}) => {
  const picks = createMemo(() => {
    const ranked =
      props.side === "Long"
        ? props.rows.filter(row => row.score > 0)
        : props.rows.filter(row => row.score < 0).reverse()

    return ranked.slice(0, props.count)
  })

  return (
    <div>
      <h3 class={props.side === "Long" ? "positive" : "negative"}>
        {props.side} <small>{picks().length}</small>
      </h3>
      <div class="rank header">
        <span>Asset</span>
        <span>Momentum</span>
        <span>Reversion</span>
        <span>Blend</span>
      </div>
      <For each={picks()} fallback={<p>No qualifying scores</p>}>
        {row => (
          <details>
            <summary class="rank">
              <strong>{row.asset}</strong>
              <For each={[row.momentum, row.reversion, row.score]}>
                {score => <span class={tone(score)}>{signed(score)}</span>}
              </For>
            </summary>
            <p>
              Beta {signed(row.beta)} · Efficiency-adjusted return{" "}
              {signed(row.trend * 100)}% · Path z {signed(row.z)}
            </p>
          </details>
        )}
      </For>
    </div>
  )
}

export const QuantPanel = () => {
  const interval =
    ["15m", "1h", "1d"].find(option => option === read(".interval")) ??
    defaults.interval
  const savedBenchmark = read(".benchmark")
  const benchmark =
    savedBenchmark && validBenchmark(savedBenchmark)
      ? savedBenchmark
      : defaults.benchmark
  const initial = { interval, benchmark, ...lookbacks(interval) }
  const [draft, setDraft] = createSignal(initial)
  const [params, setParams] = createSignal(initial)
  const [count, setCount] = createSignal(
    [5, 10, 20, 50].find(option => option === Number(read(".count"))) ?? 10,
  )

  // createEffect: persist selections across Dockview remounts, ignoring partial number edits.
  createEffect(() => {
    const settings = draft()
    const perSide = count()

    Effect.try(() => {
      localStorage.setItem(key + ".interval", settings.interval)
      if (validBenchmark(settings.benchmark)) {
        localStorage.setItem(key + ".benchmark", settings.benchmark)
      }
      localStorage.setItem(key + ".count", String(perSide))
      if (validWindows(settings)) {
        localStorage.setItem(
          key + "." + settings.interval,
          windows.map(windowName => settings[windowName]).join(","),
        )
      }
    }).pipe(Effect.ignore, Effect.runSync)
  })

  const dirty = () =>
    windows.some(windowName => draft()[windowName] !== params()[windowName]) ||
    draft().interval !== params().interval ||
    draft().benchmark !== params().benchmark

  const valid = () => validBenchmark(draft().benchmark) && validWindows(draft())

  const results = useQuery(() => {
    const body = params()
    return {
      queryKey: ["quant-picks", body],
      retry: false,
      refetchOnWindowFocus: false,
      queryFn: ({ signal }) =>
        Effect.runPromise(
          postJson<Report>(`${import.meta.env.BASE_URL}api/quant`, body, {
            signal,
          }),
        ),
    }
  })

  const apply = () => {
    if (dirty()) setParams({ ...draft() })
    else void results.refetch()
  }

  return (
    <section class="quant">
      <form
        on:keydown={event => {
          // Keep native Enter submission ahead of the dashboard's blur shortcut.
          if (
            event.key === "Enter" &&
            event.target instanceof HTMLInputElement
          ) {
            event.stopPropagation()
          }
        }}
        onSubmit={event => {
          event.preventDefault()
          if (valid()) apply()
        }}
      >
        <label>
          Benchmark
          <input
            list="quant-benchmarks"
            value={draft().benchmark}
            onInput={event =>
              setDraft({
                ...draft(),
                benchmark: event.currentTarget.value.trim(),
              })
            }
          />
          <datalist id="quant-benchmarks">
            <For each={["BTC", "ETH", "SOL"]}>
              {benchmarkName => <option value={benchmarkName} />}
            </For>
          </datalist>
        </label>
        <label>
          Bars
          <select
            value={draft().interval}
            onChange={event => {
              const interval = event.currentTarget.value
              setDraft({
                ...draft(),
                interval,
                ...lookbacks(interval),
              })
            }}
          >
            <option>15m</option>
            <option>1h</option>
            <option>1d</option>
          </select>
        </label>
        <For each={windows}>
          {windowName => (
            <label>
              {windowName.charAt(0).toUpperCase() + windowName.slice(1)}
              <input
                type="number"
                min="2"
                max="5000"
                value={draft()[windowName]}
                onInput={event =>
                  setDraft({
                    ...draft(),
                    [windowName]: event.currentTarget.valueAsNumber,
                  })
                }
              />
            </label>
          )}
        </For>
        <label>
          Per side
          <select
            value={String(count())}
            onChange={event => setCount(Number(event.currentTarget.value))}
          >
            <option>5</option>
            <option>10</option>
            <option>20</option>
            <option>50</option>
          </select>
        </label>
        <button
          type="submit"
          disabled={!valid() || (!dirty() && results.isFetching)}
        >
          {dirty() ? "Apply" : results.isFetching ? "Loading…" : "Refresh"}
        </button>
      </form>
      <Show when={!valid()}>
        <p role="alert">
          Use a native ticker and whole bars. Beta ≥ momentum &gt; reversion ≥
          2. Maximum 5,000.
        </p>
      </Show>
      <Show when={results.isError}>
        <p role="alert">{getErrorMessage(results.error)}</p>
      </Show>
      <Show when={results.data}>
        {report => (
          <>
            <Show when={report().lag_bars > 0}>
              <p role="status" class="text-amber-500">
                Stale · {report().lag_bars} completed bars behind at refresh.
                Showing the latest eligible window with complete prices and
                hourly funding for ranked assets.
              </p>
            </Show>
            <p class="summary">
              {params().benchmark} · {params().interval} · {params().beta} /{" "}
              {params().momentum} / {params().reversion} bars ·{" "}
              {report().rows.length} ranked · {report().excluded} excluded at
              cutoff ·{" "}
              {new Date(report().cutoff)
                .toISOString()
                .slice(0, 16)
                .replace("T", " ")}{" "}
              UTC
            </p>
            <Show when={report().missing_close?.length}>
              <p role="status" class="text-amber-500">
                Included in exclusions · missing cutoff candle for{" "}
                {report().missing_close?.join(", ")}
              </p>
            </Show>
            <details>
              <summary>How the scores work</summary>
              <p>
                Coverage counts native assets with at least one candle in the
                beta window, excluding the benchmark. Each bar uses
                close-to-close return minus hourly funding settled during that
                bar. Estimate beta as covariance with the benchmark divided by
                its variance. Subtract beta times benchmark return from each
                return.
              </p>
              <p>
                Momentum is compounded hedged return multiplied by path
                efficiency (absolute sum of log changes divided by the sum of
                their magnitudes). Reversion favors a low ending value of the
                shorter compounded path. Its z-score compares that value with
                the mean and sample deviation of prior path levels, including
                the starting level of 1.
              </p>
              <p>
                Rank both across complete native perps from −1 to +1, reversing
                the z-score rank. Ties share the midpoint. Blend is their
                average. Positive scores go long, negative go short, zero stays
                out. The benchmark and incomplete or undefined signals are
                excluded. Expand a row for raw inputs.
              </p>
            </details>
            <div class="books">
              <RankedSide side="Long" rows={report().rows} count={count()} />
              <RankedSide side="Short" rows={report().rows} count={count()} />
            </div>
          </>
        )}
      </Show>
    </section>
  )
}
