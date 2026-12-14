import { createSignal, For, Show } from "solid-js"
import {
  fromSaved,
  gateway,
  minimums,
  planFor,
  readyPosition,
  snapshot,
} from "./gateway"
import { optimize, type Sleeve } from "./model"

type Account = Awaited<
  ReturnType<ReturnType<typeof gateway>["accounts"]>
>[number]
type Saved = Awaited<ReturnType<ReturnType<typeof gateway>["list"]>>[number]
type Action = "save" | "chase" | number
const attemptKey = (account: string, tickers: string[]) =>
  "pear:" + JSON.stringify([account, [...tickers].sort()])
export const Pear = (props: {
  sleeve?: Sleeve
  gross: number
  blocked: boolean
  append: (s: Sleeve) => void
  replace: (s: Sleeve) => void
}) => {
  const [key, setKey] = createSignal("")
  const [accounts, setAccounts] = createSignal<readonly Account[]>([])
  const [account, choose] = createSignal("")
  const [saved, list] = createSignal<readonly Saved[]>([])
  const [busy, setBusy] = createSignal(false)
  const [status, report] = createSignal("")
  const api = () => gateway(key(), account())
  const run = async (action: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    report("")
    try {
      await action()
    } catch (e) {
      report(e instanceof Error ? e.message.slice(0, 200) : "Request failed")
    } finally {
      setBusy(false)
    }
  }
  const reset = () => {
    choose("")
    list([])
    setAccounts([])
    setKey("")
    report("")
  }
  const review = async (action: Action) => {
    const s = props.sleeve
    if (!s || !account()) throw Error("Choose an account and a sleeve.")
    const gross = props.gross
    const service = api()
    const catalog = await service.catalog()
    if (s !== props.sleeve || gross !== props.gross) {
      throw Error("Draft changed. Review again.")
    }
    const body = snapshot(s, catalog)
    const who = accounts().find(a => a.id === account())
    const recap = [
      s.name.slice(0, 60),
      who?.alias,
      account(),
      ...s.legs.map(
        (l, i) =>
          l.ticker + " #" + body.legs[i].symbol + " " + String(l.weight) + "%",
      ),
    ].join("\n")
    if (action === "save") {
      if (confirm("Save a new Pear template?\n" + recap)) {
        report("Saved " + (await service.save(body)))
      }
      return
    }
    if (props.blocked || gross <= 0) {
      throw Error("Resolve allocation and contract conflicts first.")
    }
    const checkDraft = () => {
      if (s !== props.sleeve || gross !== props.gross || props.blocked) {
        throw Error("Draft changed. Review again.")
      }
    }
    const plan = planFor(s, gross, catalog)
    const summary = (legs: typeof plan.chase.legs) =>
      [
        "Account " + account(),
        "Gross $" +
          legs.reduce((acc, l) => acc + Number(l.amount), 0).toFixed(2),
        ...legs.map((l, i) =>
          [l.side, s.legs[i].ticker, "$" + l.amount].join(" "),
        ),
      ].join("\n")
    const id = attemptKey(
      account(),
      body.legs.map(l => l.symbol),
    )
    const signature = JSON.stringify([body.legs, plan.chase, s.adds, gross])
    const submit = async () => {
      const chase = localStorage.getItem(id)
      checkDraft()
      if (action === "chase") {
        if (chase) {
          throw Error(
            "Chase already recorded. Check Pear before clearing the record.",
          )
        }
        if (
          !confirm(
            "LIVE chase on Hyperliquid. Cancel unfilled remainder after 60 seconds.\n" +
              summary(plan.chase.legs),
          )
        ) {
          return
        }
        localStorage.setItem(id, "unknown")
        const result = await service.chase(plan.chase)
        localStorage.setItem(id, result.id)
        localStorage.setItem(id + ":plan", signature)
        report(
          "Execution " +
            result.id +
            " · " +
            result.status +
            ". Verify fills on Pear before adding.",
        )
        return
      }
      if (!chase || localStorage.getItem(id + ":plan") !== signature) {
        throw Error(
          "Requires a recorded chase with these exact legs and sizes.",
        )
      }
      const positionId = readyPosition(await service.status(chase))
      checkDraft()
      const trigger = plan.adds[action]
      const threshold = trigger.condition.data.threshold
      if (!(threshold > 0 && Number.isFinite(threshold))) {
        throw Error("Enter the Pear weighted mid after the chase fills.")
      }
      const guard = id + ":" + chase + ":" + String(action)
      if (localStorage.getItem(guard)) {
        throw Error("Already attempted. Verify this trigger on Pear.")
      }
      const firstAnchor = localStorage.getItem(id + ":" + chase + ":anchor")
      if (firstAnchor && Number(firstAnchor) !== s.anchor) {
        throw Error("Use the original anchor " + firstAnchor)
      }
      if (
        !confirm(
          "LIVE market addition when weighted mid falls below " +
            String(threshold) +
            ". May fire immediately. Cancel unused triggers on Pear at review.\nPosition " +
            positionId +
            "\n" +
            summary(trigger.payload.legs),
        )
      ) {
        return
      }
      localStorage.setItem(guard, "unknown")
      localStorage.setItem(id + ":" + chase + ":anchor", String(s.anchor))
      const result = await service.trigger({ ...trigger, positionId })
      localStorage.setItem(guard, result.id)
      report("Trigger " + result.id + " · " + result.status)
    }
    await navigator.locks.request(id, submit)
  }
  const refit = async () => {
    const s = props.sleeve
    if (!s) return
    const floors = minimums(s, await api().catalog())
    if (s !== props.sleeve) throw Error("Draft changed. Refit again.")
    props.replace({
      ...optimize(s, props.gross, "fractional", floors),
      anchor: 0,
    })
  }
  const connect = async () => {
    const a = await api().accounts()
    setAccounts(a)
    if (!a.length) report("No Hyperliquid accounts")
  }
  const loadSaved = async () => {
    const items = await api().list()
    list(items)
    report(String(items.length) + " saved baskets")
  }
  const importSaved = async (entry: Saved) => {
    props.append(fromSaved(entry, await api().catalog()))
  }
  const clearRecord = async (s: () => Sleeve) => {
    const id = attemptKey(
      account(),
      snapshot(s(), await api().catalog()).legs.map(l => l.symbol),
    )
    if (
      confirm(
        "Only clear after reconciling fills and open orders on Pear. This does not cancel orders. Record: " +
          (localStorage.getItem(id) ?? "none"),
      )
    ) {
      localStorage.removeItem(id)
    }
  }
  return (
    <fieldset disabled={busy()}>
      <legend>Pear · live Hyperliquid</legend>
      <div class="strip">
        <input
          class="name"
          type="password"
          aria-label="Pear API key"
          autocomplete="off"
          placeholder="Pear API key"
          value={key()}
          onInput={e => {
            reset()
            setKey(e.currentTarget.value)
          }}
        />
        <button disabled={!key()} onClick={() => run(connect)}>
          Connect
        </button>
        <button onClick={reset}>Disconnect</button>
      </div>
      <Show when={accounts().length}>
        <select
          aria-label="Account"
          value={account()}
          onChange={e => {
            choose(e.currentTarget.value)
            list([])
            report("")
          }}
        >
          <option value="">Select account</option>
          <For each={accounts()}>
            {a => (
              <option value={a.id}>
                {a.alias} · {a.id}
              </option>
            )}
          </For>
        </select>
      </Show>
      <Show when={account()}>
        <div class="strip">
          <button onClick={() => run(loadSaved)}>Load saved</button>
          <For each={saved()}>
            {entry => (
              <button onClick={() => run(importSaved.bind(null, entry))}>
                Import {entry.name}
              </button>
            )}
          </For>
        </div>
        <Show when={props.sleeve}>
          {s => (
            <>
              <div class="strip">
                <button onClick={() => run(review.bind(null, "save"))}>
                  Save new basket
                </button>
                <button onClick={() => run(refit)}>
                  Refit with Pear minimums
                </button>
                <button
                  disabled={props.blocked}
                  onClick={() => run(review.bind(null, "chase"))}
                >
                  Review chase
                </button>
                <For each={s().adds}>
                  {(_, i) => (
                    <button
                      disabled={props.blocked}
                      onClick={() => run(review.bind(null, i()))}
                    >
                      Review trigger {i() + 1}
                    </button>
                  )}
                </For>
                <button onClick={() => run(clearRecord.bind(null, s))}>
                  Clear local chase record
                </button>
              </div>
            </>
          )}
        </Show>
        <small>
          Minimum estimate uses Pear buffers plus 1% sell slippage. Check venue
          limits and leverage. If a request fails, verify on Pear before
          retrying.
        </small>
      </Show>
      <p role="status">{busy() ? "Contacting Pear…" : status()}</p>
    </fieldset>
  )
}
