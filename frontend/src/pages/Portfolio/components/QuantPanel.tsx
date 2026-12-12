import * as Effect from "effect/Effect"
import { createEffect, createSignal, For, Show } from "solid-js"
import { useQuery } from "@tanstack/solid-query"
import { postJson } from "@/lib/http"
import "./quant.css"

interface PickRow {
  asset: string
  beta: number
  trend: number
  z: number
  momentum: number
  reversion: number
  score: number
}
interface Report {
  cutoff: number
  lag_bars: number
  excluded: number
  missing_close?: string[]
  rows: PickRow[]
}
const defaults = {
  interval: "1h",
  benchmark: "BTC",
  beta: 480,
  momentum: 240,
  reversion: 48,
}
const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(3)
const tone = (n: number) => (n > 0 ? "positive" : n < 0 ? "negative" : "")
const windows = ["beta", "momentum", "reversion"] as const

const key = "moneymentum.quant-picks.v1"
const read = (name: string) => {
  try {
    return localStorage.getItem(key + name)
  } catch {
    return null
  }
}
const validWindows = (v: typeof defaults) =>
  windows.every(k => Number.isInteger(v[k])) &&
  v.beta <= 5000 &&
  v.beta >= v.momentum &&
  v.momentum > v.reversion &&
  v.reversion >= 2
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

export const QuantPanel = () => {
  const interval =
    ["15m", "1h", "1d"].find(v => v === read(".interval")) ?? defaults.interval
  const benchmark =
    ["BTC", "ETH", "SOL"].find(v => v === read(".benchmark")) ??
    defaults.benchmark
  const initial = { interval, benchmark, ...lookbacks(interval) }
  const [draft, setDraft] = createSignal(initial)
  const [params, setParams] = createSignal(initial)
  const [count, setCount] = createSignal(
    [5, 10, 20, 50].find(v => v === Number(read(".count"))) ?? 10,
  )
  // createEffect: persist selections across Dockview remounts, ignoring partial number edits.
  createEffect(() => {
    const v = draft()
    try {
      localStorage.setItem(key + ".interval", v.interval)
      localStorage.setItem(key + ".benchmark", v.benchmark)
      localStorage.setItem(key + ".count", String(count()))
      if (validWindows(v)) {
        localStorage.setItem(
          key + "." + v.interval,
          windows.map(k => v[k]).join(","),
        )
      }
    } catch {
      /* Storage can be disabled. */
    }
  })
  const dirty = () =>
    windows.some(k => draft()[k] !== params()[k]) ||
    draft().interval !== params().interval ||
    draft().benchmark !== params().benchmark
  const valid = () => validWindows(draft())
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
          }).pipe(
            Effect.catchTag("HttpStatusError", error =>
              Effect.fail(
                new Error(
                  error.detail ??
                    `Ranking request failed (HTTP ${error.status})`,
                ),
              ),
            ),
          ),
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
        onSubmit={e => {
          e.preventDefault()
          if (valid()) apply()
        }}
      >
        <label>
          Benchmark
          <select
            value={draft().benchmark}
            onChange={e =>
              setDraft({ ...draft(), benchmark: e.currentTarget.value })
            }
          >
            <For each={["BTC", "ETH", "SOL"]}>{b => <option>{b}</option>}</For>
          </select>
        </label>
        <label>
          Bars
          <select
            value={draft().interval}
            onChange={e => {
              const interval = e.currentTarget.value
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
          {k => (
            <label>
              {k.charAt(0).toUpperCase() + k.slice(1)}
              <input
                type="number"
                min="2"
                max="5000"
                value={draft()[k]}
                onInput={e =>
                  setDraft({ ...draft(), [k]: e.currentTarget.valueAsNumber })
                }
              />
            </label>
          )}
        </For>
        <label>
          Per side
          <select
            value={String(count())}
            onChange={e => setCount(Number(e.currentTarget.value))}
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
          Use whole bars. Beta ≥ momentum &gt; reversion ≥ 2. Maximum 5,000.
        </p>
      </Show>
      <Show when={results.isError}>
        <p role="alert">
          {results.error?.message ?? "Ranking request failed."}
        </p>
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
              <For each={["Long", "Short"]}>
                {side => {
                  const picks = () =>
                    (side === "Long"
                      ? report().rows.filter(r => r.score > 0)
                      : report()
                          .rows.filter(r => r.score < 0)
                          .reverse()
                    ).slice(0, count())
                  return (
                    <div>
                      <h3 class={side === "Long" ? "positive" : "negative"}>
                        {side} <small>{picks().length}</small>
                      </h3>
                      <div class="rank header">
                        <span>Asset</span>
                        <span>Momentum</span>
                        <span>Reversion</span>
                        <span>Blend</span>
                      </div>
                      <For
                        each={picks()}
                        fallback={<p>No qualifying scores</p>}
                      >
                        {r => (
                          <details>
                            <summary class="rank">
                              <strong>{r.asset}</strong>
                              <For each={[r.momentum, r.reversion, r.score]}>
                                {n => <span class={tone(n)}>{signed(n)}</span>}
                              </For>
                            </summary>
                            <p>
                              Beta {signed(r.beta)} · Efficiency-adjusted return{" "}
                              {signed(r.trend * 100)}% · Path z {signed(r.z)}
                            </p>
                          </details>
                        )}
                      </For>
                    </div>
                  )
                }}
              </For>
            </div>
          </>
        )}
      </Show>
    </section>
  )
}
