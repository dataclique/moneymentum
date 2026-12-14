import { createSignal, For } from "solid-js"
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
type Pending = { id: string; close: boolean; position?: string }
export const LiveTrading = (props: {
  account: string
  access: string
  token: string
  run: (job: () => Promise<void>) => void
  ask: (message: string, action: string) => Promise<boolean>
  register: (callback?: (s: Sleeve, budget: number) => Promise<void>) => void
  current: () => Sleeve | undefined
  budget: () => number
}) => {
  const {
    account: id,
    token,
    access,
    run,
    ask,
    register,
    current,
    budget,
  } = untrack(() => ({ ...props }))
  const key = "moneymentum.pear.pending." + id
  const api = trading(token, access, id)
  const catalog = () => gateway(token).catalog()
  const [rows, setRows] = createSignal<Position[]>()
  const [note, setNote] = createSignal("")
  const [locked, lock] = createSignal(!!localStorage.getItem(key))
  const [watching, watch] = createSignal(false)
  let ended = false
  const disposed = () => ended
  const refresh = async () => {
    const list = await api.positions()
    setRows(list.filter(p => p.origin === "PEAR"))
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
    const c = closing ? [] : await catalog()
    const legs =
      closing && p
        ? p.legs.map(l => ({
            ticker: l.asset,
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
    const title = closing ? "Close basket" : p ? "Scale basket" : "Open basket"
    const summary = tickets
      .map(
        t =>
          t.side +
          "  " +
          t.symbol +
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
        throw Error("Exposure changed. Refresh positions.")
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
    if (
      disposed() ||
      Date.now() - before > 60000 ||
      ("s" in target &&
        (target.s !== current() || target.budget !== budget())) ||
      localStorage.getItem(key)
    ) {
      throw Error("Review expired. Check again.")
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
    register((s, amount) => submit({ s, budget: amount }))
    if (locked() && localStorage.getItem(key) !== "unknown") {
      void resume().catch(() => setNote("Check pending execution on Pear"))
    }
  })
  onCleanup(() => {
    ended = true
    register()
  })
  return (
    <>
      <div class="strip">
        <button
          onClick={() => {
            run(refresh)
          }}
        >
          {rows() ? "Refresh positions" : "Open positions"}
        </button>
        <Show when={rows()}>
          <button
            onClick={() => {
              setRows(undefined)
            }}
          >
            Hide
          </button>
        </Show>
        <Show when={locked() && !watching()}>
          <button
            onClick={() => {
              run(resume)
            }}
          >
            Check pending trade
          </button>
        </Show>
        <small role="status">{note()}</small>
      </div>
      <Show when={rows()?.length === 0}>No open Pear baskets</Show>
      <For each={rows()}>
        {p => {
          const [pct, setPct] = createSignal(0)
          return (
            <details class="border-b py-2">
              <summary class="cursor-pointer">
                Pear · …{p.positionId.slice(-6)} · {p.legs.length} legs ·{" "}
                {p.legs
                  .slice(0, 3)
                  .map(l => l.asset)
                  .join(", ")}
              </summary>
              <div class="grid grid-cols-2 gap-x-4 py-2">
                <For each={p.legs}>
                  {l => (
                    <div class="flex justify-between">
                      <span>{l.asset}</span>
                      <span>{l.remaining.quantity}</span>
                    </div>
                  )}
                </For>
              </div>
              <div class="strip">
                <label>
                  Change %{" "}
                  <input
                    aria-label="Change %"
                    type="number"
                    step="any"
                    min="-99.99"
                    value={pct()}
                    onChange={e => setPct(e.currentTarget.valueAsNumber)}
                  />
                </label>
                <button
                  disabled={
                    locked() || !!p.activeExecution || !pct() || pct() <= -100
                  }
                  onClick={() => {
                    const change = pct()
                    run(() => submit({ p, pct: change }))
                  }}
                >
                  Scale
                </button>
                <button
                  disabled={locked() || !!p.activeExecution}
                  onClick={() => {
                    run(() => submit({ p, pct: -100 }))
                  }}
                >
                  Close
                </button>
                <button
                  disabled={locked() || !!p.activeExecution}
                  onClick={() => {
                    run(async () => {
                      if (
                        await ask(
                          "Enable initial-weight rebalancing at the estimated minimum tradable drift for …" +
                            p.positionId.slice(-6) +
                            "?",
                          "Enable auto-rebalance",
                        )
                      ) {
                        setNote("")
                        await automate(p.positionId)
                      }
                    })
                  }}
                >
                  Auto-rebalance
                </button>
              </div>
            </details>
          )
        }}
      </For>
    </>
  )
}
