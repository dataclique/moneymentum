import { forPosition, type TriggerState } from "./triggers"
import { PearTriggers } from "./PearTriggers"
import { isolatedLimits } from "./gateway"
import { SleevePositions, type SleeveResearch } from "./SleevePositions"
import { createMemo, createSignal, For } from "solid-js"
import { gateway, fromSaved, type Catalog } from "./gateway"
import type { Sleeve } from "./model"
import type { Session } from "./auth"
type Api = ReturnType<typeof gateway>
export const Pear = (props: {
  user: Session
  access: string
  accounts: Awaited<ReturnType<Api["accounts"]>>
  account: string
  append: (s: Sleeve) => void
  run: (job: () => Promise<void>) => void
  busy: boolean
  onAccount: (id: string) => void
}) => {
  const [saved, setSaved] = createSignal<Awaited<ReturnType<Api["list"]>>>([])
  const [catalog, setCatalog] = createSignal<Catalog>([])
  const api = () => gateway(props.user.token, props.access, props.account)
  const importEntry = (entry: Awaited<ReturnType<Api["list"]>>[number]) => {
    const append = props.append
    const instruments = catalog()
    return () =>
      Promise.resolve().then(() => {
        append(fromSaved(entry, instruments))
      })
  }
  const list = async () => {
    const [entries, instruments] = await Promise.all([
      api().list(),
      api().catalog(),
    ])
    setCatalog(instruments)
    setSaved(entries)
  }
  return (
    <div class="strip">
      <select
        aria-label="Pear account"
        disabled={props.busy}
        value={props.account}
        onChange={e => {
          setSaved([])
          props.onAccount(e.currentTarget.value)
        }}
      >
        <option value="">Choose account</option>
        <For each={props.accounts}>
          {a => (
            <option value={a.id}>
              {a.alias} · {a.id.slice(-6)}
            </option>
          )}
        </For>
      </select>
      <button
        disabled={props.busy || !props.account}
        onClick={() => {
          props.run(list)
        }}
      >
        Import from Pear
      </button>
      <For each={saved()}>
        {entry => (
          <button
            onClick={() => {
              props.run(importEntry(entry))
            }}
          >
            {entry.name}
          </button>
        )}
      </For>
    </div>
  )
}

import { Show, onCleanup } from "solid-js"
import { trading, quotes } from "./gateway"
import { type Position, scale, order, drift, holdings, settings } from "./chase"
import { untrack, onMount } from "solid-js"
export type LiveSleeve = {
  triggers: () => TriggerState
  position: Position
  legs: { ticker: string; qty: number; usd: number }[]
  gross: number
  scale: (pct: number) => void
  rebalance: () => void
  locked: () => boolean
}
export const reconcile = (sleeves: readonly Sleeve[], live: LiveSleeve[]) => {
  const matches = live.map(row =>
    sleeves.flatMap((s, i) =>
      s.legs.length > 0 &&
      new Set(s.legs.map(l => l.ticker)).size === s.legs.length &&
      s.legs.length === row.legs.length &&
      s.legs.every(l =>
        row.legs.some(
          r =>
            r.ticker === l.ticker && Math.sign(l.weight) === Math.sign(r.qty),
        ),
      )
        ? [i]
        : [],
    ),
  )
  const linked = new Map<number, LiveSleeve>()
  const extra: LiveSleeve[] = []
  live.forEach((row, i) => {
    const candidates = matches[i]
    const funded = candidates.filter(j => sleeves[j].allocation > 0)
    const possible = funded.length ? funded : candidates
    if (
      possible.length === 1 &&
      matches.filter(m => m.includes(possible[0])).length === 1
    ) {
      linked.set(possible[0], row)
    } else extra.push(row)
  })
  return { linked, extra }
}
export const LiveBody = (props: {
  row: LiveSleeve
  target?: Sleeve
  research?: SleeveResearch
  prices?: Map<string, Map<number, number>>
}) => {
  const holdingsView = createMemo((): Sleeve => {
    const { legs, gross } = props.row
    const target = props.target
    const order = new Map(target?.legs.map((leg, i) => [leg.ticker, i]))
    const sorted = [...legs].sort((a, b) =>
      target
        ? (order.get(a.ticker) ?? Infinity) - (order.get(b.ticker) ?? Infinity)
        : Math.sign(b.qty) - Math.sign(a.qty) ||
          a.ticker.localeCompare(b.ticker),
    )
    return {
      ...(target ?? {
        name: "Pear",
        benchmark: "BTC",
        allocation: 0,
        anchor: 0,
        adds: [],
      }),
      legs: sorted.map(({ ticker, qty, usd }) => {
        const leg = target?.legs.find(l => l.ticker === ticker)
        return {
          ticker,
          market: leg?.market ?? null,
          rates: leg?.rates ?? null,
          zeroSide: qty < 0 ? "sell" : "buy",
          weight: gross === 0 ? 0 : (Math.sign(qty) * 100 * usd) / gross,
        }
      }),
    }
  })
  const [change, setChange] = createSignal<{ id: string; value: number }>()
  const pct = () => {
    const entry = change()
    return entry?.id === props.row.position.positionId ? entry.value : 0
  }
  const disabled = () =>
    props.row.locked() || !!props.row.position.activeExecution
  return (
    <>
      <SleevePositions
        readOnly
        sleeve={holdingsView()}
        budget={props.row.gross}
        research={props.research}
        prices={props.prices}
      />
      <PearTriggers state={props.row.triggers()} />
      <div class="strip">
        <label>
          Change %{" "}
          <input
            aria-label="Change %"
            type="number"
            step="any"
            min="-99.99"
            value={pct()}
            onInput={e =>
              setChange({
                id: props.row.position.positionId,
                value: e.currentTarget.valueAsNumber,
              })
            }
          />
        </label>
        <button
          disabled={disabled() || !pct() || pct() <= -100}
          onClick={() => {
            props.row.scale(pct())
          }}
        >
          Scale
        </button>
        <button
          disabled={disabled()}
          onClick={() => {
            props.row.rebalance()
          }}
        >
          Auto-rebalance
        </button>
        <button
          class="ml-auto text-rose-500"
          disabled={disabled()}
          onClick={() => {
            props.row.scale(-100)
          }}
        >
          Close
        </button>
      </div>
    </>
  )
}

type Pending = { id: string; close: boolean; position?: string }
export const LiveTrading = (props: {
  account: string
  exchangeIdentifier?: string
  access: string
  token: string
  run: (job: () => Promise<void>) => void
  ask: (message: string, action: string) => Promise<boolean>
  publish: (rows: LiveSleeve[]) => void
  register: (callback?: (s: Sleeve, budget: number) => Promise<void>) => void
  current: () => Sleeve | undefined
  budget: () => number
}) => {
  const {
    account: id,
    exchangeIdentifier,
    token,
    access,
    run,
    ask,
    register,
    publish,
    current,
    budget,
  } = untrack(() => ({ ...props }))
  const key = "moneymentum.pear.pending." + id
  const api = trading(token, access, id)
  const catalog = () => gateway(token).catalog()
  const [loading, setLoading] = createSignal("Loading Pear sleeves…")
  const [entries, setEntries] = createSignal<TriggerState>("loading")
  let version = 0
  const [note, setNote] = createSignal("")
  const [locked, lock] = createSignal(!!localStorage.getItem(key))
  const [watching, watch] = createSignal(false)
  let ended = false
  const disposed = () => ended
  let instruments: Catalog | undefined
  const refresh = async () => {
    const token = ++version
    try {
      const list = (await api.positions()).filter(p => p.origin === "PEAR")
      if (list.length) {
        void api
          .triggers()
          .then(rows => {
            if (!disposed() && version === token) setEntries(rows)
          })
          .catch(() => {
            if (!disposed() && version === token) setEntries("unavailable")
          })
      }
      if (list.length && !instruments) instruments = await catalog()
      const markets = new Map(instruments?.map(i => [i.id, i.base]))
      const labels = list.map(p => p.legs.map(l => markets.get(l.asset)))
      if (labels.some(set => set.includes(undefined))) instruments = undefined
      const tickers = [
        ...new Set(labels.flat().filter((t): t is string => !!t)),
      ]
      const mids = await quotes({
        legs: tickers.map(ticker => ({
          ticker,
          weight: 0,
          market: null,
          rates: null,
        })),
      }).catch((): Record<string, string> => ({}))
      if (disposed() || token !== version) return
      publish(
        list.map((p, i) => {
          const legs = p.legs.map((l, j) => {
            const ticker = labels[i][j] ?? "Unknown asset"
            const qty = Number(l.remaining.quantity)
            return { ticker, qty, usd: Math.abs(qty * Number(mids[ticker])) }
          })
          return {
            position: p,
            triggers: () => {
              const e = entries()
              return Array.isArray(e) ? forPosition(e, p, list) : e
            },
            legs,
            gross: legs.reduce((sum, l) => sum + l.usd, 0),
            locked: () =>
              locked() || !!loading() || labels[i].includes(undefined),
            scale: (pct: number) => {
              run(() => submit({ p, pct }))
            },
            rebalance: () => {
              run(async () => {
                if (
                  await ask(
                    "Enable initial-weight rebalancing at the estimated minimum tradable drift for " +
                      legs.map(l => l.ticker).join(", ") +
                      "?",
                    "Enable auto-rebalance",
                  )
                ) {
                  setNote("")
                  await automate(p.positionId)
                }
              })
            },
          }
        }),
      )
      setLoading("")
    } catch {
      if (!disposed() && token === version) {
        setEntries("unavailable")
        setLoading("Pear sleeves unavailable · retrying…")
      }
    }
  }
  const automate = async (position: string) => {
    const [info, c] = await Promise.all([api.detail(position), catalog()])
    const p = info.ledger
    if (p.positionId !== position || p.origin !== "PEAR" || p.activeExecution) {
      throw Error("Position unavailable for auto-rebalance.")
    }
    const threshold = drift(p, c, await quotes({ legs: holdings(p, c) }))
    const existing =
      info.autoRebalance.find(a => a.status === "ACTIVE") ??
      info.autoRebalance.find(a => a.weightSource === "INITIAL_WEIGHT")
    if (existing && existing.weightSource !== "INITIAL_WEIGHT") {
      throw Error("Live beta automation already active. Review on Pear.")
    }
    if (disposed()) return
    if (
      existing?.status !== "ACTIVE" ||
      Number(existing.minimumDriftPct) !== Number(threshold)
    ) {
      await api.automate(position, threshold, existing?.id)
    }
    const verified = (await api.detail(position)).autoRebalance.some(
      a =>
        a.positionId === position &&
        a.status === "ACTIVE" &&
        a.weightSource === "INITIAL_WEIGHT" &&
        Number(a.minimumDriftPct) === Number(threshold),
    )
    if (!verified) throw Error("Auto-rebalance unconfirmed. Review on Pear.")
    setNote(
      n =>
        n +
        " · Auto-rebalance active at " +
        (100 * Number(threshold)).toFixed(2) +
        "% drift",
    )
  }
  const track = async (p: Pending) => {
    watch(true)
    try {
      while (!disposed()) {
        const state = await api.status(p.id)
        if (disposed()) return
        if (state.id !== p.id) throw Error("Execution mismatch")
        setNote(
          "Pear …" +
            p.id.slice(-6) +
            " · " +
            state.status +
            " · " +
            (state.fulfillment ?? "Awaiting fills"),
        )
        if (["COMPLETED", "FAILED", "CANCELLED"].includes(state.status)) {
          const position = p.position ?? state.position?.id
          if (
            !p.close &&
            state.status === "COMPLETED" &&
            state.fulfillment === "COMPLETE" &&
            position
          ) {
            try {
              await automate(position)
            } catch (e) {
              setNote(
                n =>
                  n +
                  " · Check auto-rebalance on Pear. " +
                  (e instanceof Error ? e.message : ""),
              )
            }
          } else if (state.fulfillment !== "COMPLETE") {
            setNote(n => n + " · Check fills and automation on Pear")
          }
          localStorage.removeItem(key)
          lock(false)
          await refresh()
          return
        }
        await new Promise(resolve => setTimeout(resolve, 3000))
      }
    } finally {
      watch(false)
    }
  }
  const resume = async () => {
    const stored = localStorage.getItem(key)
    if (!stored) {
      lock(false)
      return
    }
    if (stored === "unknown") {
      if (
        await ask(
          "Verify orders and fills on Pear first. Clearing this warning does not cancel a trade.",
          "I checked Pear",
        )
      ) {
        localStorage.removeItem(key)
        lock(false)
        setNote("")
        await refresh()
      }
      return
    }
    await track(JSON.parse(stored) as Pending)
  }
  const submit = async (
    target: { s: Sleeve; budget: number } | { p: Position; pct: number },
  ) => {
    if (untrack(locked) || localStorage.getItem(key)) {
      lock(true)
      throw Error("Review pending trade first.")
    }
    const cfg = settings()
    const p = "p" in target ? target.p : undefined
    const closing = "pct" in target && target.pct === -100
    const c = closing ? (instruments ?? []) : await catalog()
    const legs =
      closing && p
        ? p.legs.map(l => ({
            ticker: c.find(i => i.id === l.asset)?.base ?? "Unknown asset",
            weight: 0,
            market: null,
            rates: null,
          }))
        : "s" in target
          ? target.s.legs
          : holdings(target.p, c)
    const mids = closing ? {} : await quotes({ legs })
    const tickets =
      "s" in target
        ? order(target.s, target.budget, c, mids)
        : closing
          ? []
          : scale(target.p, target.pct, c, mids)
    const limits =
      "s" in target || target.pct > 0
        ? await isolatedLimits(
            tickets,
            c,
            exchangeIdentifier,
            cfg.maxIsolatedLeverage,
          )
        : []
    const marginReview = limits.length
      ? "\n\nIsolated leverage · account-wide per market\n" +
        limits
          .map(
            i =>
              i.coin +
              " " +
              String(i.previous) +
              "× → " +
              String(i.leverage) +
              "×",
          )
          .join("\n") +
        "\nChanges persist if the chase fails."
      : ""
    const title = closing ? "Close basket" : p ? "Scale basket" : "Open basket"
    const summary = tickets
      .map(
        t =>
          t.side +
          "  " +
          (c.find(i => i.id === t.symbol)?.base ?? t.symbol) +
          "   " +
          (t.mode === "USD" ? "$" : "× ") +
          t.amount,
      )
      .join("\n")
    const label =
      "s" in target
        ? target.s.name + " · Initial chase only"
        : "…" +
          target.p.positionId.slice(-6) +
          " · " +
          (closing ? "Close all legs" : String(target.pct) + "% change")
    const before = Date.now()
    if (
      disposed() ||
      !(await ask(
        "Pear …" +
          id.slice(-6) +
          " · " +
          label +
          "\n\n" +
          (summary || legs.map(l => l.ticker).join(", ")) +
          marginReview +
          "\n\nReprice " +
          String(cfg.repriceThresholdBps) +
          " bps / " +
          String(cfg.repriceCooldownSec) +
          "s. After " +
          String(cfg.deadlineSec) +
          "s " +
          (cfg.onDeadline === "CROSS"
            ? "fill remainder at market."
            : "cancel remainder.") +
          (closing
            ? ""
            : "\nAfter full fill, enable initial-weight auto-rebalance at the estimated minimum tradable drift. No triggers submitted."),
        title,
      ))
    ) {
      return
    }
    const fresh = await api.positions()
    if (p) {
      const active = fresh.find(x => x.positionId === p.positionId)
      if (
        !active ||
        active.activeExecution ||
        JSON.stringify(active.legs) !== JSON.stringify(p.legs)
      ) {
        await refresh()
        throw Error("Exposure changed. Review the updated sleeve.")
      }
    } else if (
      fresh.some(
        x =>
          x.legs.length === tickets.length &&
          x.legs.every(l => tickets.some(t => t.symbol === l.asset)),
      )
    ) {
      throw Error("Already open. Scale the existing basket.")
    }
    const checkReview = () => {
      if (
        disposed() ||
        Date.now() - before > 60000 ||
        ("s" in target &&
          (target.s !== current() || target.budget !== budget())) ||
        localStorage.getItem(key)
      ) {
        throw Error("Review expired. Check again.")
      }
    }
    checkReview()
    if (limits.length) {
      const latest = await isolatedLimits(
        tickets,
        c,
        exchangeIdentifier,
        cfg.maxIsolatedLeverage,
      )
      if (JSON.stringify(latest) !== JSON.stringify(limits)) {
        throw Error("Leverage changed. Review again.")
      }
      checkReview()
      await api.setIsolated(limits)
      checkReview()
    }
    localStorage.setItem(key, "unknown")
    lock(true)
    setNote("Submission unconfirmed · Check Pear before retrying")
    const result = await api.chase(tickets, cfg, closing, p?.positionId)
    const pending = { id: result.id, close: closing, position: p?.positionId }
    localStorage.setItem(key, JSON.stringify(pending))
    setNote("Pear accepted …" + result.id.slice(-6))
    void track(pending).catch(() => setNote("Check pending execution on Pear"))
  }
  onMount(() => {
    void refresh()
    const timer = setInterval(() => {
      if (!document.hidden) void refresh()
    }, 30000)
    onCleanup(() => {
      clearInterval(timer)
    })
    register((s, amount) => submit({ s, budget: amount }))
    if (locked() && localStorage.getItem(key) !== "unknown") {
      void resume().catch(() => setNote("Check pending execution on Pear"))
    }
  })
  onCleanup(() => {
    ended = true
    publish([])
    register()
  })
  return (
    <Show when={loading() || note() || locked()}>
      <div class="strip">
        <Show when={locked() && !watching()}>
          <button
            onClick={() => {
              run(resume)
            }}
          >
            Check pending trade
          </button>
        </Show>
        <small role="status">{note() || loading()}</small>
      </div>
    </Show>
  )
}
