import { createConfirmation } from "./confirmation"
import { Ticker } from "./Ticker"
import { markets } from "./markets"
import { createResource } from "solid-js"
import { ChevronRight, Ellipsis } from "lucide-solid"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { signIn, sync, callback, type Session } from "./auth"
import { gateway, quotes, minimums, snapshot } from "./gateway"
import {
  seriesFor,
  checkSplit,
  history as historyData,
  plan,
  touches,
  type Split,
} from "./planning"
import { untrack, onMount, createSignal, Index, Show, For } from "solid-js"
import * as S from "effect/Schema"
import {
  book,
  budgets,
  exposure,
  grossWeight,
  allocations,
  portions,
  sum,
  type Book,
  type Sleeve,
  type Leg,
} from "./model"
import { Pear } from "./Pear"
import "./sleeves.css"

const empty: Book = { gross: 0, sleeves: [] }
const decode = S.decodeUnknownSync(S.parseJson(book))
const usd = (x: number) => "$" + x.toFixed(2)
const beta = (x: number | null) => (x === null ? "—" : x.toFixed(4))
const problem = (error: unknown) =>
  error instanceof Error ? error.message : "Unable to complete request"
const newSleeve = (allocation: number): Sleeve => ({
  name: "New sleeve",
  allocation,
  benchmark: "BTC",
  legs: [],
  anchor: 0,
  adds: [],
})
export const SleevePanel = (props: { wallet?: string }) => {
  const wallet = untrack(() => props.wallet ?? "guest")
  const key = "moneymentum.sleeves.v2." + wallet
  const [message, notify] = createSignal("")
  const load = () => {
    try {
      return decode(localStorage.getItem(key) ?? JSON.stringify(empty))
    } catch {
      notify("Cannot read drafts. Export a backup before editing.")
      return empty
    }
  }
  const { ask, Confirmation } = createConfirmation()
  const [deleted, remember] = createSignal<{ sleeve: Sleeve; index: number }>()
  const [draft, setDraft] = createSignal(load())
  const [selected, select] = createSignal(0)
  const save = (next: Book) => {
    try {
      localStorage.setItem(key, JSON.stringify(S.decodeUnknownSync(book)(next)))
      propose(undefined)
      remember(undefined)
      setDraft(next)

      notify("")
      return true
    } catch {
      notify("Draft not saved. Check numbers and browser storage.")
      return false
    }
  }
  const append = (s: Sleeve) => {
    save({ ...draft(), sleeves: [...draft().sleeves, s] })
    configure(false)
    expand(true)
    select(draft().sleeves.length - 1)
  }
  const change = (patch: Partial<Sleeve>) => {
    save({
      ...draft(),
      sleeves: draft().sleeves.map((s, i) =>
        i === selected() ? { ...s, ...patch } : s,
      ),
    })
  }
  const current = () => draft().sleeves[selected()]
  const allocated = () => sum(draft().sleeves.map(s => s.allocation))
  const conflicts = () => {
    const all = draft()
      .sleeves.filter(s => s.allocation > 0)
      .flatMap(s => s.legs.map(l => l.ticker.trim().toUpperCase()))
      .filter(Boolean)
    return [...new Set(all.filter((x, i) => all.indexOf(x) !== i))]
  }
  const exportDraft = () => {
    const a = document.createElement("a")
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(draft(), null, 2)], {
        type: "application/json",
      }),
    )
    a.download = "sleeves.json"
    a.click()
    setTimeout(() => {
      URL.revokeObjectURL(a.href)
    }, 1000)
  }
  const importDraft = async (file?: File) => {
    if (!file) return
    try {
      const data = decode(await file.text())
      if (
        !draft().sleeves.length ||
        (await ask("Replace local drafts with this file?"))
      ) {
        save(data)
        select(0)
      }
    } catch {
      notify("Invalid sleeve file. Existing drafts retained.")
    }
  }
  const total = () => budgets(draft())[selected()]
  const leg = (index: number, patch: Partial<Leg>) => {
    change({
      legs: current().legs.map((l, i) =>
        i === index ? { ...l, ...patch } : l,
      ),
      anchor: 0,
    })
  }
  const [actions, setActions] = createSignal(false)
  const [user, setUser] = createSignal<Session>()
  const [searching, enableSearch] = createSignal(false)
  const [catalogSearch, { refetch }] = createResource(
    () => (searching() ? (user()?.token ?? "") : false),
    markets,
  )
  const loadMarkets = () => {
    if (
      catalogSearch.error ||
      (!catalogSearch.loading && catalogSearch()?.partial)
    ) {
      void refetch()
    } else enableSearch(true)
  }
  const [access, setAccess] = createSignal("")
  const [account, choose] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [revision, setRevision] = createSignal<number>()
  const [expanded, expand] = createSignal(true)
  const [settings, configure] = createSignal(false)
  const [preview, propose] = createSignal<Sleeve>()
  const split = (): Split => current().split ?? "fixed"
  const setSplit = (split: Split) => {
    change({ split })
  }
  const [details, describe] = createSignal<string[]>([])
  const run = async (job: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    notify("")
    try {
      await job()
    } catch (e) {
      notify(problem(e))
    } finally {
      setBusy(false)
    }
  }
  const login = async (session: Session) => {
    if (session.wallet.toLowerCase() !== wallet) {
      throw Error("Reconnect the portfolio wallet and sign in again.")
    }
    choose("")
    setAccess("")
    setRevision(undefined)
    setUser(session)
    const remote = await sync(session)
    setRevision(remote.revision)
    if (
      remote.book &&
      JSON.stringify(remote.book) !== JSON.stringify(draft())
    ) {
      if (
        !draft().sleeves.length ||
        (await ask("Load your saved portfolio and replace this browser draft?"))
      ) {
        save(remote.book)
        select(0)
      } else {
        setRevision(undefined)
        notify("Export your local draft before loading the remote version.")
      }
    }
  }
  const requireUser = () => {
    const session = user()
    if (!session) throw Error("Sign in with your wallet first.")
    return session
  }
  const finishPear = async () => {
    const result = await callback()
    if (result) {
      await login(result.user)
      setAccess(result.access)
      setActions(true)
    }
  }
  onMount(() => {
    if (wallet !== "guest" && location.search.includes("state=")) {
      void run(finishPear)
    }
  })
  const previous = () =>
    ["moneymentum.sleeves.v1", "moneymentum.sleeves.v2.guest"].filter(
      k => k !== key && localStorage.getItem(k),
    )
  const restore = async (source: string) => {
    try {
      const data = decode(localStorage.getItem(source) ?? "")
      if (
        !draft().sleeves.length ||
        (await ask("Replace this draft with the browser copy?"))
      ) {
        save(data)
        select(0)
      }
    } catch {
      notify("Could not read that browser draft.")
    }
  }
  const authenticate = async () => login(await signIn())
  const cloud = async () => {
    const version = revision()
    if (version === undefined) {
      throw Error("Sign in to load your latest revision.")
    }
    const result = await sync(requireUser(), {
      revision: version,
      book: draft(),
    })
    setRevision(result.revision)
    notify("Portfolio saved · revision " + String(result.revision))
  }
  const inspect = async (s: Sleeve) => {
    const [catalog, mids] = await Promise.all([
      gateway(requireUser().token).catalog(),
      quotes(s),
    ])
    const minima = minimums(s, catalog, mids)
    const anchor = Math.exp(
      sum(s.legs.map(l => (l.weight * Math.log(Number(mids[l.ticker]))) / 100)),
    )
    return { catalog, minima, anchor }
  }
  const check = (s: Sleeve, minima: number[]) => {
    for (const size of allocations(s, total())) {
      s.legs.forEach((l, i) => {
        if (size * Math.abs(l.weight) < 100 * minima[i]) {
          throw Error(
            l.ticker +
              " needs " +
              usd(minima[i] / 100) +
              " per entry. Optimize or change the split.",
          )
        }
      })
    }
  }
  const savePear = async () => {
    const s = current()
    if (invalid() || !account()) {
      throw Error("Check allocation, overlapping contracts and Pear account.")
    }
    const { catalog, minima } = await inspect(s)
    const basket = snapshot(s, catalog)
    check(s, minima)
    if (
      await ask(
        "Save " +
          s.name +
          " to Pear account …" +
          account().slice(-6) +
          "? No orders will be placed.",
        "Save to Pear",
      )
    ) {
      const name = await gateway(requireUser().token, access(), account()).save(
        basket,
      )
      notify("Saved " + name + " to Pear.")
    }
  }
  const estimate = async (mode: "optimize" | "check") => {
    const s = current()
    const days = s.lookback ?? 60
    const names = [...s.legs.map(l => l.ticker), s.benchmark, "para:2Y"]
    const [data, { minima, catalog }] = await Promise.all([
      mode === "optimize" || s.adds.some(a => a.probability !== undefined)
        ? historyData(names)
        : null,
      inspect(s),
    ])
    const fitted =
      mode === "optimize" && data ? seriesFor(s, data, days).fit() : null
    const result = fitted
      ? plan(
          { ...s, legs: fitted.legs, sample: fitted.count },
          total(),
          minima,
          split(),
        )
      : checkSplit(s, total(), minima, split())
    snapshot(result, catalog)
    check(result, minima)
    const ratios = data ? seriesFor(result, data, days).ratios : []
    const notes: string[] = []
    const adds = result.adds.map((a, i) => {
      if (a.probability === undefined) return a
      const t = touches(ratios, a.days ?? 7, a.probability)
      notes.push(
        "Add " +
          String(i + 1) +
          " · " +
          String(t.hits) +
          "/" +
          String(t.count) +
          " windows",
      )
      return { ...a, dip: t.dip }
    })
    if (adds.some(a => !(a.dip > 0 && a.dip < 100))) {
      throw Error("Use dips between 0% and 100%.")
    }
    const { anchor, minima: fresh } = await inspect(result)
    check(result, fresh)
    propose({ ...result, adds, anchor })
    describe(notes)
  }
  const checkEntries = () => estimate("check")
  const previewWeights = () => estimate("optimize")
  const trigger = (i: number, patch: Partial<Sleeve["adds"][number]>) => {
    change({
      adds: current().adds.map((a, j) => (i === j ? { ...a, ...patch } : a)),
      anchor: 0,
    })
  }

  const invalid = () =>
    allocated() > 100.0000001 ||
    draft().sleeves.some(s => s.allocation < 0) ||
    conflicts().length > 0
  return (
    <section
      class="sleeves"
      onKeyDown={e => {
        e.stopPropagation()
      }}
    >
      <Confirmation />
      <fieldset class="workspace" disabled={busy()}>
        <div class="strip toolbar">
          <label>
            Gross ${" "}
            <input
              type="number"
              min="0"
              value={draft().gross}
              onChange={e => {
                save({ ...draft(), gross: Number(e.currentTarget.value) })
              }}
            />
          </label>
          <span class="allocation">
            {Number(allocated().toFixed(2))}% allocated
          </span>
          <button
            onClick={() => {
              append(newSleeve(Math.max(0, 100 - allocated())))
            }}
          >
            + Sleeve
          </button>
          <Show
            when={user()}
            fallback={
              <button
                class="quiet"
                title="Sign in with wallet"
                onClick={() => void run(authenticate)}
              >
                Sign in
              </button>
            }
          >
            <button class="quiet" onClick={() => void run(cloud)}>
              Save
            </button>
          </Show>
          <button
            class="more"
            aria-label="Portfolio actions"
            aria-expanded={actions()}
            title="Files and accounts"
            onClick={() => setActions(!actions())}
          >
            •••
          </button>
        </div>
        <div hidden={!actions()} class="actions">
          <Show when={actions()}>
            <div class="strip">
              <For each={previous()}>
                {source => (
                  <button
                    onClick={() => {
                      void restore(source)
                    }}
                  >
                    {source.endsWith("guest")
                      ? "Import guest"
                      : "Import legacy"}
                  </button>
                )}
              </For>
              <button onClick={exportDraft}>Export</button>
              <label class="file">
                Import
                <input
                  type="file"
                  accept=".json"
                  onChange={e => {
                    void importDraft(e.currentTarget.files?.[0])
                    e.currentTarget.value = ""
                  }}
                />
              </label>
              <Show when={user()}>
                <button onClick={() => void run(authenticate)}>
                  Reload saved
                </button>
              </Show>
            </div>
          </Show>
          <Show when={user()} keyed>
            {session => (
              <>
                <Pear
                  user={session}
                  access={access()}
                  append={append}
                  run={job => void run(job)}
                  busy={busy()}
                  onAccount={choose}
                />
              </>
            )}
          </Show>
        </div>
        <Show when={invalid()}>
          <p role="alert">
            Check allocations or repeated contracts {conflicts().join(", ")}
          </p>
        </Show>
        <Show when={message()}>
          <p role="status">{message()}</p>
        </Show>
        <Show when={deleted()} keyed>
          {removed => (
            <div class="strip" role="status">
              {removed.sleeve.name} removed
              <button
                onClick={() => {
                  const rows = draft().sleeves
                  if (
                    save({
                      ...draft(),
                      sleeves: [
                        ...rows.slice(0, removed.index),
                        removed.sleeve,
                        ...rows.slice(removed.index),
                      ],
                    })
                  ) {
                    select(removed.index)
                    expand(true)
                  }
                }}
              >
                Undo
              </button>
            </div>
          )}
        </Show>
        <Index each={draft().sleeves}>
          {(s, i) => (
            <>
              <div class="strip groupbar">
                <button
                  class="fold"
                  aria-label={
                    (expanded() && selected() === i ? "Collapse " : "Expand ") +
                    s().name
                  }
                  aria-expanded={expanded() && selected() === i}
                  onClick={() => {
                    expand(selected() !== i || !expanded())
                    select(i)
                    propose(undefined)
                    configure(false)
                  }}
                >
                  <ChevronRight size={14} />
                  <Show when={selected() !== i || !expanded()}>
                    <span>{s().name}</span>
                  </Show>
                </button>
                <Show
                  when={selected() === i && expanded()}
                  fallback={
                    <span class="share">
                      {Number(s().allocation.toFixed(2))}%
                    </span>
                  }
                >
                  <input
                    class="name"
                    aria-label="Sleeve name"
                    value={current().name}
                    onChange={e => {
                      change({ name: e.currentTarget.value })
                    }}
                  />
                  <label class="share">
                    <input
                      type="number"
                      aria-label="Allocation %"
                      title="Sleeve allocation"
                      value={current().allocation}
                      onChange={e => {
                        change({ allocation: Number(e.currentTarget.value) })
                      }}
                    />
                    %
                  </label>
                </Show>
                <strong>{usd(budgets(draft())[i])}</strong>
                <Show when={selected() === i && expanded()}>
                  <DropdownMenu placement="bottom-end">
                    <DropdownMenuTrigger aria-label="Sleeve actions">
                      <Ellipsis size={16} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem
                        onSelect={() => {
                          append({
                            ...current(),
                            name: current().name + " copy",
                            allocation: 0,
                            anchor: 0,
                          })
                        }}
                      >
                        Duplicate
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          const removed = { sleeve: s(), index: i }
                          if (
                            save({
                              ...draft(),
                              sleeves: draft().sleeves.filter(
                                (_, index) => index !== i,
                              ),
                            })
                          ) {
                            remember(removed)
                            select(0)
                            configure(false)
                          }
                        }}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </Show>
              </div>
              <Show when={selected() === i && expanded()}>
                <Show when={s().legs.length}>
                  <div class="leg-grid">
                    <table>
                      <thead>
                        <tr>
                          <th>Contract</th>
                          <th>Signed %</th>
                          <th>USD</th>
                          <th>{current().benchmark} β</th>
                          <th>2Y β</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        <Index each={current().legs}>
                          {(l, i) => (
                            <tr>
                              <td>
                                <Ticker
                                  label="Contract"
                                  catalog={catalogSearch}
                                  load={loadMarkets}
                                  value={l().ticker}
                                  commit={ticker => {
                                    leg(i, {
                                      ticker,
                                      market: null,
                                      rates: null,
                                    })
                                  }}
                                />
                              </td>
                              <td>
                                <input
                                  aria-label="Signed weight"
                                  type="number"
                                  step="any"
                                  value={l().weight}
                                  onChange={e => {
                                    leg(i, {
                                      weight: Number(e.currentTarget.value),
                                    })
                                  }}
                                />
                              </td>
                              <td>{usd((total() * l().weight) / 100)}</td>
                              <For each={["market", "rates"] as const}>
                                {k => (
                                  <td>
                                    <input
                                      type="number"
                                      aria-label={k + " beta"}
                                      placeholder="—"
                                      step="any"
                                      value={l()[k] ?? ""}
                                      onChange={e => {
                                        leg(i, {
                                          [k]:
                                            e.currentTarget.value === ""
                                              ? null
                                              : Number(e.currentTarget.value),
                                        })
                                      }}
                                    />
                                  </td>
                                )}
                              </For>
                              <td>
                                <button
                                  aria-label="Remove leg"
                                  onClick={() => {
                                    change({
                                      legs: current().legs.filter(
                                        (_, j) => i !== j,
                                      ),
                                      anchor: 0,
                                    })
                                  }}
                                >
                                  ×
                                </button>
                              </td>
                            </tr>
                          )}
                        </Index>
                      </tbody>
                      <tfoot>
                        <tr>
                          <th>Gross</th>
                          <td>{Number(grossWeight(current()).toFixed(2))}%</td>
                          <td>
                            {usd((total() * grossWeight(current())) / 100)}
                          </td>
                          <td>{beta(exposure(current(), "market"))}</td>
                          <td>{beta(exposure(current(), "rates"))}</td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </Show>
                <div class="strip">
                  <button
                    onClick={() => {
                      change({
                        legs: [
                          ...current().legs,
                          { ticker: "", weight: 0, market: null, rates: null },
                        ],
                        anchor: 0,
                      })
                    }}
                  >
                    + Leg
                  </button>
                  <Show when={s().legs.length}>
                    <button
                      class="optimize"
                      aria-expanded={settings()}
                      onClick={() => configure(!settings())}
                    >
                      Optimize
                    </button>
                    <button
                      hidden={!account()}
                      disabled={!account()}
                      onClick={() => {
                        select(i)
                        expand(true)
                        propose(undefined)
                        void run(savePear)
                      }}
                    >
                      Save to Pear
                    </button>
                  </Show>
                </div>
                <Show when={s().legs.length}>
                  <details class="entry">
                    <summary>
                      Entry plan{" "}
                      <span>
                        Chase {usd((total() * portions(current())[0]) / 100)} (
                        {Number(portions(current())[0].toFixed(2))}%)
                      </span>
                    </summary>
                    <Index each={current().adds}>
                      {(a, i) => (
                        <div class="strip">
                          <label>
                            Size %{" "}
                            <input
                              type="number"
                              step="any"
                              value={a().share}
                              onChange={e => {
                                trigger(i, {
                                  share: Number(e.currentTarget.value),
                                })
                              }}
                            />
                          </label>
                          <label>
                            Touch %{" "}
                            <input
                              type="number"
                              min="1"
                              max="100"
                              placeholder="Manual"
                              value={a().probability ?? ""}
                              onChange={e => {
                                trigger(i, {
                                  probability: e.currentTarget.value
                                    ? Number(e.currentTarget.value)
                                    : undefined,
                                  dip: 0,
                                })
                              }}
                            />
                          </label>
                          <label>
                            Days{" "}
                            <input
                              type="number"
                              min="1"
                              value={a().days ?? 7}
                              onChange={e => {
                                trigger(i, {
                                  days: Number(e.currentTarget.value),
                                  dip: 0,
                                })
                              }}
                            />
                          </label>
                          <label>
                            Dip %{" "}
                            <input
                              type="number"
                              step="any"
                              disabled={a().probability !== undefined}
                              value={a().dip || ""}
                              onChange={e => {
                                trigger(i, {
                                  dip: Number(e.currentTarget.value),
                                })
                              }}
                            />
                          </label>
                          <span>
                            {usd((total() * a().share) / 100)} ·{" "}
                            {current().anchor && a().dip > 0
                              ? (
                                  current().anchor *
                                  (1 - a().dip / 100)
                                ).toPrecision(7)
                              : "Estimate pending"}
                          </span>
                          <button
                            onClick={() => {
                              change({
                                adds: current().adds.filter((_, j) => i !== j),
                              })
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </Index>
                    <div class="strip">
                      <button
                        onClick={() => {
                          change({
                            adds: [
                              ...current().adds,
                              {
                                share: Math.max(
                                  1,
                                  Math.floor(portions(current())[0] / 3),
                                ),
                                days: 7,
                                probability: current().adds.length ? 35 : 70,
                                dip: 0,
                              },
                            ],
                          })
                        }}
                      >
                        + Basket trigger
                      </button>
                      <button onClick={() => void run(checkEntries)}>
                        Check entries
                      </button>
                      <label>
                        <input
                          type="checkbox"
                          checked={split() === "adjust"}
                          onChange={e => {
                            setSplit(
                              e.currentTarget.checked ? "adjust" : "fixed",
                            )
                          }}
                        />{" "}
                        Adjust split if needed
                      </label>
                    </div>
                    <details class="method">
                      <summary>How touch probability works</summary>
                      <small>
                        Touches use rolling daily closes of the signed geometric
                        basket relative to each start. Overlapping windows count
                        once per start. Intraday touches and actual fills can
                        differ. Clear Touch % for a manual dip.
                      </small>
                    </details>
                  </details>
                  <Show when={settings()}>
                    <div class="strip">
                      <label>
                        Benchmark{" "}
                        <Ticker
                          label="Benchmark"
                          catalog={catalogSearch}
                          load={loadMarkets}
                          value={current().benchmark}
                          commit={ticker => {
                            change({
                              benchmark: ticker,
                              anchor: 0,
                              sample: undefined,
                              legs: current().legs.map(l => ({
                                ...l,
                                market: null,
                                rates: null,
                              })),
                            })
                          }}
                        />
                      </label>
                      <label>
                        Max leg %
                        <input
                          type="number"
                          min="1"
                          max="100"
                          value={current().cap ?? 100}
                          onChange={e => {
                            change({ cap: Number(e.currentTarget.value) })
                          }}
                        />
                      </label>
                      <label>
                        Daily lookback{" "}
                        <input
                          type="number"
                          value={current().lookback ?? 60}
                          onChange={e => {
                            change({
                              lookback: Number(e.currentTarget.value),
                              sample: undefined,
                              anchor: 0,
                              legs: current().legs.map(l => ({
                                ...l,
                                market: null,
                                rates: null,
                              })),
                            })
                          }}
                        />
                      </label>
                      <button onClick={() => void run(previewWeights)}>
                        Preview weights
                      </button>
                    </div>
                    <small>
                      Joint regression on daily market and para:2Y returns. Add
                      hedge contracts as signed legs. Whole percentages preserve
                      sides and must cover every entry.
                    </small>
                  </Show>
                  <Show when={preview()} keyed>
                    {p => (
                      <fieldset>
                        <legend>
                          Preview · {p.sample ?? "—"} matched days
                        </legend>
                        <div class="strip">
                          Market β {beta(exposure(p, "market"))} · 2Y β{" "}
                          {beta(exposure(p, "rates"))} · basket mid{" "}
                          {p.anchor.toPrecision(7)}
                        </div>
                        <div class="strip">
                          <For each={p.legs}>
                            {(l, i) => (
                              <span>
                                {l.ticker}{" "}
                                {current().legs[i()].weight.toFixed(2)} →{" "}
                                {l.weight}%
                              </span>
                            )}
                          </For>
                        </div>
                        <For each={allocations(p, total())}>
                          {(size, i) => (
                            <div>
                              {i() === 0 ? "Chase" : "Add " + String(i())} ·{" "}
                              {usd(size / 100)} · {portions(p)[i()].toFixed(2)}%{" "}
                              {i() > 0
                                ? " · −" +
                                  p.adds[i() - 1].dip.toFixed(3) +
                                  "% at " +
                                  (
                                    p.anchor *
                                    (1 - p.adds[i() - 1].dip / 100)
                                  ).toPrecision(7)
                                : ""}
                            </div>
                          )}
                        </For>
                        <div>{details().join(" · ")}</div>
                        <button
                          onClick={() => {
                            change(p)
                          }}
                        >
                          Apply
                        </button>{" "}
                        <button
                          onClick={() => {
                            propose(undefined)
                          }}
                        >
                          Cancel
                        </button>
                      </fieldset>
                    )}
                  </Show>
                </Show>
              </Show>
            </>
          )}
        </Index>
      </fieldset>
    </section>
  )
}
