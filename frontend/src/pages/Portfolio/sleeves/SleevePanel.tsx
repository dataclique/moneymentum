import { createSignal, Index, Show, For } from "solid-js"
import * as S from "effect/Schema"
import {
  book,
  budgets,
  exposure,
  grossWeight,
  optimize,
  portions,
  sum,
  type Book,
  type Sleeve,
  type Leg,
} from "./model"
import { Pear } from "./Pear"
import "./sleeves.css"
const key = "moneymentum.sleeves.v1"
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
export const SleevePanel = () => {
  const [message, notify] = createSignal("")
  const load = () => {
    try {
      return decode(localStorage.getItem(key) ?? JSON.stringify(empty))
    } catch {
      notify("Cannot read drafts. Export a backup before editing.")
      return empty
    }
  }
  const [draft, setDraft] = createSignal(load())
  const [selected, select] = createSignal(0)
  const save = (next: Book) => {
    try {
      localStorage.setItem(key, JSON.stringify(S.decodeUnknownSync(book)(next)))
      setDraft(next)
      notify("")
    } catch {
      notify("Draft not saved. Check numbers and browser storage.")
    }
  }
  const append = (s: Sleeve) => {
    save({ ...draft(), sleeves: [...draft().sleeves, s] })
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
        confirm("Replace local drafts with this file?")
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
  const fit = (mode: "whole" | "fractional") => {
    try {
      change({ ...optimize(current(), total(), mode), anchor: 0 })
    } catch (e) {
      notify(problem(e))
    }
  }
  const invalid = () =>
    allocated() > 100.0000001 ||
    draft().sleeves.some(s => s.allocation < 0) ||
    conflicts().length > 0
  return (
    <section class="sleeves">
      <div class="strip">
        <label>
          Portfolio gross ${" "}
          <input
            type="number"
            min="0"
            value={draft().gross}
            onChange={e => {
              save({ ...draft(), gross: Number(e.currentTarget.value) })
            }}
          />
        </label>
        <b>{allocated().toFixed(2)}% allocated</b>
        <button
          onClick={() => {
            append(newSleeve(Math.max(0, 100 - allocated())))
          }}
        >
          + Sleeve
        </button>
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
      </div>
      <div class="strip">
        <For each={draft().sleeves}>
          {(s, i) => (
            <button
              aria-pressed={selected() === i()}
              onClick={() => select(i())}
            >
              {s.name} · {usd(budgets(draft())[i()])}
            </button>
          )}
        </For>
      </div>
      <Show when={invalid()}>
        <p role="alert">
          Check allocations or repeated contracts {conflicts().join(", ")}
        </p>
      </Show>
      <p role="status">{message()}</p>
      <Show
        when={current()}
        fallback={<p>Create a sleeve or import a weekly draft.</p>}
      >
        <div class="strip">
          <input
            class="name"
            aria-label="Sleeve name"
            value={current().name}
            onChange={e => {
              change({ name: e.currentTarget.value })
            }}
          />
          <label>
            Allocation %{" "}
            <input
              type="number"
              value={current().allocation}
              onChange={e => {
                change({ allocation: Number(e.currentTarget.value) })
              }}
            />
          </label>
          <button
            onClick={() => {
              append({
                ...current(),
                name: current().name + " copy",
                allocation: 0,
                anchor: 0,
              })
            }}
          >
            Duplicate
          </button>
          <button
            onClick={() => {
              if (confirm("Delete this local sleeve?")) {
                save({
                  ...draft(),
                  sleeves: draft().sleeves.filter((_, i) => i !== selected()),
                })
                select(0)
              }
            }}
          >
            Delete
          </button>
        </div>
        <div class="strip">
          <label>
            Market{" "}
            <input
              value={current().benchmark}
              onChange={e => {
                change({
                  benchmark: e.currentTarget.value,
                  legs: current().legs.map(l => ({
                    ...l,
                    market: null,
                    rates: null,
                  })),
                })
              }}
            />
          </label>
          <b>Market β {beta(exposure(current(), "market"))}</b>
          <b>2Y β {beta(exposure(current(), "rates"))}</b>
          <span>Gross {grossWeight(current()).toFixed(2)}%</span>
        </div>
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
                    <input
                      aria-label="Contract"
                      value={l().ticker}
                      onChange={e => {
                        leg(i, {
                          ticker: e.currentTarget.value.trim(),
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
                        leg(i, { weight: Number(e.currentTarget.value) })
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
                          legs: current().legs.filter((_, j) => i !== j),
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
        </table>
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
          <button
            onClick={() => {
              fit("whole")
            }}
          >
            Optimize · 1%
          </button>
          <button
            onClick={() => {
              fit("fractional")
            }}
          >
            Optimize · 0.01%
          </button>
        </div>
        <small>
          Enter joint daily betas. Positive weights are long. Optimization
          changes weights in place and clears the ratio.
        </small>
        <div class="strip">
          <b>Chase {usd((total() * portions(current())[0]) / 100)}</b>
          <label>
            Pear weighted mid{" "}
            <input
              type="number"
              step="any"
              value={current().anchor}
              onChange={e => {
                change({ anchor: Number(e.currentTarget.value) })
              }}
            />
          </label>
          <button
            onClick={() => {
              change({ adds: [...current().adds, { share: 0, dip: 0 }] })
            }}
          >
            + Basket trigger
          </button>
        </div>
        <Index each={current().adds}>
          {(a, i) => (
            <div class="strip">
              <For each={["share", "dip"] as const}>
                {k => (
                  <label>
                    {k === "share" ? "Size %" : "Dip %"}{" "}
                    <input
                      type="number"
                      step="any"
                      value={a()[k]}
                      onChange={e => {
                        change({
                          adds: current().adds.map((v, j) =>
                            i === j
                              ? { ...v, [k]: Number(e.currentTarget.value) }
                              : v,
                          ),
                        })
                      }}
                    />
                  </label>
                )}
              </For>
              <span>
                {usd((total() * a().share) / 100)} below{" "}
                {current().anchor > 0
                  ? (current().anchor * (1 - a().dip / 100)).toPrecision(8)
                  : "—"}
              </span>
              <button
                onClick={() => {
                  change({ adds: current().adds.filter((_, j) => i !== j) })
                }}
              >
                Remove
              </button>
            </div>
          )}
        </Index>
      </Show>
      <Show
        when={location.protocol === "chrome-extension:"}
        fallback={
          <p>
            Export the draft and import it in the Moneymentum Pear extension for
            account actions.
          </p>
        }
      >
        <Pear
          sleeve={current()}
          gross={draft().sleeves.length ? total() : 0}
          blocked={invalid()}
          append={append}
          replace={change}
        />
      </Show>
    </section>
  )
}
