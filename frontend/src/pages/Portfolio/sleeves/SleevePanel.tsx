import type { createWalletLink } from "./walletLink"
import { LeverageControl } from "../components/PositionsPanel/LeverageControl"
import { SleevePositions, type SleeveResearch } from "./SleevePositions"
import type { PositionsTableMeta } from "../components/PositionsPanel/positions-data-table"
import { createConfirmation } from "./confirmation"
import { focusPortfolioCell } from "../keyboard"
import { Ticker } from "./Ticker"
import { markets, venueRates } from "./markets"
import { ChevronRight, Ellipsis } from "lucide-solid"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  session as sessionSchema,
  authorize,
  signIn,
  sync,
  callback,
  type Session,
} from "./auth"
import {
  PearExpired,
  ServiceUnavailable,
  SessionExpired,
  gateway,
  quotes,
  minimums,
  snapshot,
} from "./gateway"
import {
  seriesFor,
  checkSplit,
  FundingUnavailable,
  history as historyData,
  plan,
  touches,
  type Split,
} from "./planning"
import {
  createMemo,
  createEffect,
  onCleanup,
  createResource,
  untrack,
  onMount,
  createSignal,
  Index,
  Show,
  For,
} from "solid-js"
import * as S from "effect/Schema"
import {
  book,
  optimize,
  budgets,
  exposure,
  allocations,
  portions,
  sum,
  type Book,
  type Sleeve,
  type Leg,
} from "./model"
import { Pear, LiveTrading, LiveBody, reconcile, type LiveSleeve } from "./Pear"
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
export const SleevePanel = (props: {
  research?: SleeveResearch
  walletLink?: ReturnType<typeof createWalletLink>
  wallet?: string
  equity?: readonly [number, string] | null

  registerLeverage?: (control?: {
    read: () => number
    write: (value: number) => void
  }) => void
  register?: (meta?: PositionsTableMeta) => void
  report?: (book: Book, active: number, add: (ticker: string) => void) => void
}) => {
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
  const layoutKey = key + ".fold"
  const restored = () => {
    try {
      const index = Number(localStorage.getItem(layoutKey) ?? 0)
      return Number.isInteger(index) &&
        index >= -1 &&
        index < draft().sleeves.length
        ? index
        : 0
    } catch {
      return 0
    }
  }
  const initial = untrack(restored)
  const [positions, publish] = createSignal<LiveSleeve[]>([])
  const unified = createMemo(() => reconcile(draft().sleeves, positions()))
  const live = (i: number) => unified().linked.get(i)
  const [editing, editTarget] = createSignal<number>()
  const liveLabel = (row: LiveSleeve) =>
    Number.isFinite(row.gross) ? "Live " + usd(row.gross) : "Live"
  const [selected, select] = createSignal(Math.max(0, initial))
  let submit: ((s: Sleeve, budget: number) => Promise<void>) | undefined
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
  const [now, setNow] = createSignal(Date.now())
  const equity = () => {
    const point = props.equity
    if (!point || now() - point[0] >= 300000 || point[0] - now() > 60000) {
      return 0
    }
    const amount = Number(point[1])
    return Number.isFinite(amount) && amount > 0 ? amount : 0
  }
  const leverage = () => (equity() ? draft().gross / equity() : 0)
  const scale = (multiple: number) => {
    if (equity() && !busy()) {
      save({ ...draft(), gross: Math.round(equity() * multiple * 100) / 100 })
    }
  }
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000)
    props.registerLeverage?.({ read: leverage, write: scale })
    onCleanup(() => {
      clearInterval(timer)
      props.registerLeverage?.()
    })
  })
  const setBudget = (index: number, amount: number) => {
    if (!Number.isFinite(amount) || amount < 0) {
      notify("Use a nonnegative sleeve notional.")
      return
    }
    const book = draft()
    const cents = Math.round(amount * 100)
    const other = budgets(book).map((value, i) =>
      i === index ? cents : Math.round(value * 100),
    )
    const gross = sum(other)
    if (!gross) {
      save({ ...book, gross: 0 })
      return
    }
    save({
      gross: gross / 100,
      sleeves: book.sleeves.map((s, i) => ({
        ...s,
        allocation: (other[i] * 100) / gross,
      })),
    })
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
  const [accounts, setAccounts] = createSignal<
    Awaited<ReturnType<ReturnType<typeof gateway>["accounts"]>>
  >([])
  const [phase, setPhase] = createSignal("")
  const [access, setAccess] = createSignal("")
  const [account, choose] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [revision, setRevision] = createSignal<number>()
  const [expanded, expand] = createSignal(initial !== -1)
  const [rates] = createResource(
    () => {
      if (!props.research?.columns.includes("rate") || !expanded()) return false
      if (selected() >= draft().sleeves.length) return false
      const names = current()
        .legs.filter(l => l.ticker)
        .map(l => (l.ticker.includes(":") ? l.ticker.split(":")[0] : ""))
      return names.length
        ? [Math.floor(now() / 60000), ...new Set(names.sort())].join(",")
        : false
    },
    key => venueRates(key.split(",").slice(1)),
  )
  const research = createMemo(() => {
    const base = props.research
    if (!base) return
    return { ...base, funding: { ...base.funding, ...rates() } }
  })
  const [settings, configure] = createSignal(false)
  const [pearPreview, setPearPreview] = createSignal<Sleeve>()
  const [receipt, setReceipt] = createSignal<{ sleeve: Sleeve; text: string }>()
  const [preview, propose] = createSignal<Sleeve>()
  const split = (): Split => current().split ?? "fixed"
  const setSplit = (split: Split) => {
    change({ split })
  }
  const [details, describe] = createSignal<string[]>([])
  const run = async (
    job: () => Promise<void>,
    onError = (text: string) => {
      notify(text)
    },
  ) => {
    if (busy()) return
    setBusy(true)
    notify("")
    try {
      await job()
    } catch (e) {
      if (e instanceof SessionExpired) logout()
      if (e instanceof PearExpired) disconnectPear()
      onError(problem(e))
    } finally {
      setPhase("")
      setBusy(false)
    }
  }
  const sessionKey = "moneymentum.session." + wallet
  const disconnectPear = () => {
    setReceipt(undefined)
    choose("")
    setAccess("")
    setAccounts([])
  }
  const logout = () => {
    sessionStorage.removeItem(sessionKey)
    setUser(undefined)
    setRevision(undefined)
    disconnectPear()
  }
  const [restoring, setRestoring] = createSignal(false)
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  const login = async (
    session: Session,
    mode: "manual" | "restore" = "manual",
  ) => {
    if (session.wallet.toLowerCase() !== wallet) {
      throw Error("Reconnect the portfolio wallet and sign in again.")
    }
    setRevision(undefined)
    const before = draft()
    const remote = await sync(session)
    if (disposed) return
    if (mode === "restore" && (draft().sleeves.length || draft() !== before)) {
      const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? "{}") as {
        revision?: number
      }
      setRevision(saved.revision)
      setUser(session)
      return
    }
    setRevision(remote.revision)
    setUser(session)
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
  createEffect(() => {
    const session = user()
    if (session) {
      sessionStorage.setItem(
        sessionKey,
        JSON.stringify({ ...session, revision: revision() }),
      )
    }
  })
  const requireUser = () => {
    const session = user()
    if (!session) throw Error("Sign in with your wallet first.")
    return session
  }
  const finishPear = async () => {
    setPhase("Connecting Pear…")
    const result = await callback()
    if (result) {
      await login(result.user)
      if (disposed) return
      const available = await gateway(
        result.user.token,
        result.access,
      ).accounts()
      if (!available.length) {
        throw Error("No Hyperliquid account found in Pear.")
      }
      setAccounts(available)
      setAccess(result.access)
      if (available.length === 1) choose(available[0].id)
      else setActions(true)
    }
  }
  onMount(() => {
    if (wallet !== "guest" && location.search.includes("state=")) {
      void run(finishPear)
    } else if (wallet !== "guest") {
      const raw = sessionStorage.getItem(sessionKey)
      if (raw) {
        let timer: ReturnType<typeof setTimeout> | undefined
        onCleanup(() => {
          clearTimeout(timer)
        })
        const restoreSession = async (delay: number): Promise<void> => {
          try {
            const session = S.decodeUnknownSync(S.parseJson(sessionSchema))(raw)
            await login(session, "restore")
          } catch (error) {
            if (disposed) return
            if (
              error instanceof ServiceUnavailable ||
              error instanceof TypeError ||
              (error instanceof DOMException && error.name === "TimeoutError")
            ) {
              timer = setTimeout(
                () => void restoreSession(Math.min(delay * 2, 30000)),
                delay,
              )
              return
            }
            if (error instanceof SessionExpired) logout()
            notify(problem(error))
          }
          setRestoring(false)
        }
        setRestoring(true)
        void restoreSession(1000)
      }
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
  const connected = () => props.walletLink?.address() === wallet
  const authenticate = async () => {
    if (!user() && !connected()) {
      if (!props.walletLink) throw Error("Wallet connection is not configured.")
      await props.walletLink.connect()
      return
    }
    if (!user()) {
      setPhase("Sign in with wallet…")
      const session = await signIn(wallet)
      if (disposed || !connected()) return
      await login(session)
    }
    if (disposed) return
    setPhase("Connecting Pear…")
    await authorize(requireUser())
  }
  createEffect(() => {
    const link = props.walletLink
    if (link?.waiting() && connected() && !busy() && !restoring()) {
      link.cancel()
      if (!access()) void run(authenticate)
    }
  })
  const connectionLabel = () => {
    if (phase()) return phase()
    if (restoring()) return "Connecting…"
    if (props.walletLink?.waiting()) return "Connecting wallet…"
    if (account()) return "Pear · …" + account().slice(-6)
    if (access()) return "Choose Pear account"
    if (user()) return "Connect Pear"
    return connected() ? "Sign & connect Pear" : "Connect wallet"
  }
  const reloadDraft = async () => login(requireUser())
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
    notify("Draft synced to Moneymentum · revision " + String(result.revision))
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
  const pearStatus = (text: string) => setReceipt({ sleeve: current(), text })
  const reportSaveError = (text: string) =>
    pearStatus("Save unconfirmed · " + text)
  const savePear = async () => {
    if (!account()) {
      if (access()) {
        setActions(true)
        document
          .querySelector<HTMLSelectElement>('[aria-label="Pear account"]')
          ?.focus()
      } else await authenticate()
      return
    }
    const original = current()
    const target = preview() ?? original
    const destination = account()
    const stale = () =>
      disposed || original !== current() || destination !== account()
    const label = "Pear account …" + destination.slice(-6)
    if (invalid()) throw Error("Check allocations and overlapping contracts.")
    pearStatus("Checking entry sizes…")
    const { catalog, minima } = await inspect(target)
    if (stale()) return
    if (target.legs.some(l => !Number.isInteger(l.weight))) {
      const rounded = {
        ...plan(measured(), total(), minima, split()),
        anchor: 0,
      }
      snapshot(rounded, catalog)
      setPearPreview(rounded)
      propose(rounded)
      describe([])
      pearStatus("Review whole percentages before saving.")
      return
    }
    const basket = snapshot(target, catalog)
    check(target, minima)
    setReceipt(undefined)
    const applying = target !== original
    if (
      !(await ask(
        (applying ? "Apply the proposed weights and save " : "Save ") +
          target.name +
          " to " +
          label +
          "? No orders will be placed.",
        applying ? "Apply and save to Pear" : "Save to Pear",
      ))
    ) {
      return
    }
    if (stale()) return
    pearStatus("Saving and verifying on Pear…")
    const name = await gateway(requireUser().token, access(), destination).save(
      basket,
    )
    if (stale()) return
    if (applying) {
      change(target)
      configure(false)
    }
    pearStatus(name + " verified in " + label + " · Saved Baskets")
  }
  const [data, { refetch: reload }] = createResource<
    Awaited<ReturnType<typeof historyData>>,
    string
  >(
    () =>
      draft().sleeves.some(s => s.legs.some(l => l.ticker))
        ? String(Math.floor(now() / 86400000)) +
          "-" +
          String(
            Math.max(
              60,
              ...draft().sleeves.map(s => Math.min(5000, s.lookback ?? 60)),
            ),
          )
        : false,
    (key, { refetching }) =>
      historyData(Number(key.split("-")[1]), refetching ? "fresh" : "cached"),
  )
  const [progress, setProgress] = createSignal("")
  const coverage = createMemo(() => {
    if (data.loading || !draft().sleeves.length) return ""
    if (data.error) {
      return data.error instanceof FundingUnavailable
        ? "funding"
        : "daily candles"
    }
    const daily = data()
    if (!daily) return ""
    const s = current()
    if (selected() >= draft().sleeves.length || !s.legs.some(l => l.ticker)) {
      return ""
    }
    const names = [s.benchmark, "para:2Y", ...s.legs.map(l => l.ticker)].filter(
      Boolean,
    )
    const yesterday = Math.floor(now() / 86400000) - 1
    const keys = names.map(name => name.replace(":", "-").toUpperCase())
    if (keys.some(key => !daily.prices.get(key)?.has(yesterday))) {
      return "daily candles"
    }
    return keys.some(key => !daily.funding.get(key)?.has(yesterday))
      ? "funding"
      : ""
  })
  createEffect(() => {
    const missing = coverage()
    setProgress("")
    if (!missing) return
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const { signal } = controller
    const later = (fn: () => void, ms: number) => {
      if (!signal.aborted) timer = setTimeout(fn, ms)
    }
    const again = () => {
      void reload()
    }
    const poll = async (method: "GET" | "POST") => {
      try {
        const source = missing === "funding" ? "?source=funding" : ""
        const response = await fetch("/api/candles/1d/refresh" + source, {
          method,
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          cache: "no-store",
        })
        signal.throwIfAborted()
        if (response.status === 429) {
          setProgress("Waiting for " + missing + "…")
          later(again, 30000)
          return
        }
        if (!response.ok) throw Error()
        const pending =
          method === "POST" || (await response.json()) === "Running"
        signal.throwIfAborted()
        if (pending) {
          setProgress(
            missing === "funding"
              ? "Funding ingestion pending…"
              : "Daily candle ingestion pending…",
          )
          later(() => void poll("GET"), 3000)
        } else again()
      } catch {
        if (!signal.aborted) {
          setProgress("Waiting for market data…")
          later(again, 5000)
        }
      }
    }
    setProgress("Updating " + missing + "…")
    later(() => void poll("POST"), 500)
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
  })
  const fit = createMemo(() => {
    const s = current()
    if (selected() >= draft().sleeves.length || data.loading) return
    try {
      if (coverage()) return
      const daily = data()
      if (!daily) return
      const legs = s.legs.filter(l => l.ticker)
      if (!legs.length) return
      const fitted = seriesFor(
        { ...s, legs },
        daily.prices,
        s.lookback ?? 60,
        daily.funding,
      ).fit()
      return {
        count: fitted.count,
        legs: s.legs.map((l, i) =>
          l.ticker
            ? fitted.legs[s.legs.slice(0, i).filter(v => v.ticker).length]
            : l,
        ),
      }
    } catch (error) {
      return { message: problem(error) }
    }
  })
  const measured = (): Sleeve => ({
    ...current(),
    legs:
      fit()?.legs ??
      current().legs.map(l => ({ ...l, market: null, rates: null })),
    sample: fit()?.count,
  })
  const estimate = async (mode: "optimize" | "check") => {
    const s = measured()
    const days = s.lookback ?? 60
    const daily = data.error ? undefined : data()
    if (mode === "optimize" && !s.sample) {
      throw Error(fit()?.message ?? "Waiting for daily returns.")
    }
    if (
      mode === "optimize" &&
      s.legs.some(l => l.ticker === s.benchmark) &&
      s.legs.some(l => l.ticker === "para:2Y") &&
      s.legs.length > 2
    ) {
      const minima =
        user() && total() ? (await inspect(s)).minima : s.legs.map(() => 1000)
      const target = optimize(s, total(), "fractional", minima)
      propose({ ...target, anchor: 0 })
      describe([])
      return
    }
    if (mode === "optimize" && (!user() || !total())) {
      const result = total()
        ? plan(
            s,
            total(),
            s.legs.map(() => 1000),
            split(),
          )
        : optimize(s, 0, "whole")
      propose({ ...result, anchor: 0 })
      describe([
        total()
          ? "$10 floor only. Check Pear minimums and triggers before saving."
          : "Weights only. Set a sleeve notional to check entry sizes.",
      ])
      return
    }
    const { minima, catalog } = await inspect(s)
    const result =
      mode === "optimize"
        ? plan(s, total(), minima, split())
        : checkSplit(s, total(), minima, split())
    snapshot(result, catalog)
    check(result, minima)
    const ratios =
      daily && s.adds.some(a => a.probability !== undefined)
        ? seriesFor(result, daily.prices, days).ratios
        : []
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

  // A continuation row belongs to the editor until a ticker is committed.
  const [continuation, setContinuation] = createSignal<Sleeve>()
  const editingSleeve = () => {
    const sleeve = measured()
    if (continuation() !== current()) return sleeve
    const blank = { ticker: "", weight: 0, market: null, rates: null }
    return { ...sleeve, legs: [...sleeve.legs, blank] }
  }
  const continueTickers = () => {
    const index = current().legs.length
    setContinuation(current())
    queueMicrotask(() => focusPortfolioCell(String(index), "ticker"))
  }
  const add = (ticker: string) => {
    const index = draft().sleeves.length ? current().legs.length : 0
    const item = {
      ticker: ticker.split("/")[0],
      weight: 0,
      market: null,
      rates: null,
    }
    if (!draft().sleeves.length) append({ ...newSleeve(100), legs: [item] })
    else {
      expand(true)
      change({ legs: [...current().legs, item], anchor: 0 })
    }
    if (!ticker) {
      queueMicrotask(() => focusPortfolioCell(String(index), "ticker"))
    }
  }
  // Keep the dashboard count and symbol picker scoped to this draft.
  createEffect(() => props.report?.(draft(), selected(), add))
  onCleanup(() => props.report?.(empty, 0, add))
  const invalid = () =>
    allocated() > 100.0000001 ||
    draft().sleeves.some(s => s.allocation < 0) ||
    conflicts().length > 0
  return (
    <>
      <section
        class="sleeves"
        onKeyDown={e => {
          if (
            e.target instanceof HTMLInputElement &&
            (e.key === "Enter" || e.key === "Escape")
          ) {
            e.target.blur()
          }
          if (e.target instanceof HTMLInputElement) {
            e.stopPropagation()
          }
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
            <button
              class="quiet"
              disabled={restoring() || props.walletLink?.waiting()}
              title={
                account()
                  ? "Pear account settings"
                  : "Connect wallet, sign in and authorize Pear. Pear write access includes trading. Trades require review."
              }
              onClick={() =>
                access() ? setActions(!actions()) : void run(authenticate)
              }
            >
              {connectionLabel()}
            </button>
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
                <Show when={user()}>
                  <button onClick={logout}>Sign out</button>
                </Show>{" "}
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
                  <button
                    disabled={revision() === undefined}
                    onClick={() => void run(cloud)}
                  >
                    Sync draft to Moneymentum
                  </button>
                  <button onClick={() => void run(reloadDraft)}>
                    Load Moneymentum draft
                  </button>
                </Show>
              </div>
            </Show>
            <Show when={!!access() && user()} keyed>
              {session => (
                <>
                  <Pear
                    user={session}
                    accounts={accounts()}
                    account={account()}
                    access={access()}
                    append={append}
                    run={job => void run(job)}
                    busy={busy()}
                    onAccount={id => {
                      setReceipt(undefined)
                      choose(id)
                    }}
                  />
                </>
              )}
            </Show>
          </div>
          <Show when={account()} keyed>
            {id => (
              <LiveTrading
                publish={publish}
                account={id}
                access={access()}
                token={requireUser().token}
                run={job => void run(job)}
                ask={ask}
                register={fn => {
                  submit = fn
                }}
                current={current}
                budget={total}
              />
            )}
          </Show>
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
                      (expanded() && selected() === i
                        ? "Collapse "
                        : "Expand ") + s().name
                    }
                    aria-expanded={expanded() && selected() === i}
                    onClick={() => {
                      editTarget(undefined)
                      expand(selected() !== i || !expanded())
                      select(i)
                      try {
                        localStorage.setItem(
                          layoutKey,
                          String(expanded() ? i : -1),
                        )
                      } catch {
                        notify("Could not remember layout.")
                      }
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
                        <span>{Number(s().allocation.toFixed(2))}</span>%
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
                        step="any"
                        value={Number(current().allocation.toFixed(4))}
                        onChange={e => {
                          change({ allocation: Number(e.currentTarget.value) })
                        }}
                      />
                      %
                    </label>
                  </Show>
                  <Show when={live(i)}>
                    {row => <span class="live-value">{liveLabel(row())}</span>}
                  </Show>
                  <label class="sleeve-budget">
                    <Show when={live(i)}>
                      <span class="text-muted-foreground">Target</span>
                    </Show>
                    $
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      aria-label={"Sleeve notional USD · " + s().name}
                      value={budgets(draft())[i].toFixed(2)}
                      onChange={e => {
                        const field = e.currentTarget
                        setBudget(i, field.valueAsNumber)
                        field.value = budgets(draft())[i].toFixed(2)
                      }}
                    />
                  </label>
                  <Show
                    when={selected() === i && expanded()}
                    fallback={<span class="action-space" />}
                  >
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
                          {live(i) ? "Delete target only" : "Delete"}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </Show>
                </div>
                <Show when={selected() === i && expanded()}>
                  <Show when={live(i)}>
                    {row => (
                      <>
                        <div class="strip">
                          <button
                            aria-pressed={editing() !== i}
                            onClick={() => {
                              editTarget(undefined)
                            }}
                          >
                            Live
                          </button>
                          <button
                            aria-pressed={editing() === i}
                            onClick={() => editTarget(i)}
                          >
                            Target
                          </button>
                        </div>
                        <Show when={editing() !== i}>
                          <LiveBody
                            row={row()}
                            target={measured()}
                            research={research()}
                            prices={data.error ? undefined : data()?.prices}
                          />
                        </Show>
                      </>
                    )}
                  </Show>
                  <Show when={!live(i) || editing() === i}>
                    <Show when={preview()} keyed>
                      {p => (
                        <div class="weight-preview">
                          <div class="strip">
                            <strong>Preview</strong>
                            <span>
                              {p.benchmark.split(":").pop()} β{" "}
                              {beta(exposure(p, "market"))}
                            </span>
                            <span>2Y β {beta(exposure(p, "rates"))}</span>
                            <For each={p.anchor ? allocations(p, total()) : []}>
                              {(size, i) => (
                                <div>
                                  {i() === 0 ? "Chase" : "Add " + String(i())} ·{" "}
                                  {usd(size / 100)} ·{" "}
                                  {portions(p)[i()].toFixed(2)}%{" "}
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
                            <button
                              onClick={() => {
                                change(p)
                                configure(false)
                              }}
                            >
                              Apply
                            </button>{" "}
                            <button
                              onClick={() => {
                                propose(undefined)
                                setReceipt(undefined)
                                configure(false)
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                          <Show when={details().length}>
                            <small>{details().join(" · ")}</small>
                          </Show>
                        </div>
                      )}
                    </Show>
                    <Show when={s().legs.length}>
                      <SleevePositions
                        research={research()}
                        prices={data.error ? undefined : data()?.prices}
                        sleeve={editingSleeve()}
                        continueTickers={continueTickers}
                        preview={preview()}
                        budget={total()}
                        register={props.register}
                        edit={leg}
                        warn={notify}
                        remove={index => {
                          change({
                            legs: current().legs.filter((_, j) => j !== index),
                            anchor: 0,
                          })
                        }}
                        asset={index => (
                          <Ticker
                            row={index}
                            dismiss={() => {
                              if (index === s().legs.length) {
                                setContinuation(undefined)
                              }
                            }}
                            label="Contract"
                            catalog={catalogSearch}
                            load={loadMarkets}
                            value={s().legs[index]?.ticker ?? ""}
                            commit={ticker => {
                              if (index === s().legs.length) {
                                add(ticker)
                              } else {
                                leg(index, {
                                  ticker,
                                  market: null,
                                  rates: null,
                                })
                              }
                            }}
                          />
                        )}
                      />
                    </Show>
                    <div class="strip">
                      <button
                        aria-keyshortcuts="l"
                        title="Add leg (L)"
                        onClick={() => {
                          add("")
                        }}
                      >
                        + Leg
                      </button>
                      <Show when={s().legs.length}>
                        <Show
                          when={
                            data.loading
                              ? "Loading daily returns…"
                              : progress() || fit()?.message
                          }
                        >
                          {status => <small role="status">{status()}</small>}
                        </Show>
                        <button
                          class="optimize"
                          hidden={!!preview()}
                          aria-expanded={settings()}
                          onClick={() => {
                            propose(undefined)
                            configure(!settings())
                            if (
                              settings() &&
                              s().legs.length > 1 &&
                              s().legs.every(l => l.weight)
                            ) {
                              void run(previewWeights)
                            }
                          }}
                        >
                          Optimize
                        </button>
                        <button
                          disabled={
                            restoring() ||
                            (props.walletLink?.waiting() ?? false) ||
                            (!!preview() && preview() !== pearPreview())
                          }
                          onClick={() => void run(savePear, reportSaveError)}
                        >
                          {!account()
                            ? access()
                              ? "Choose account to save"
                              : "Connect to save to Pear"
                            : preview() && preview() === pearPreview()
                              ? "Apply and save to Pear"
                              : "Save to Pear"}
                        </button>
                        <Show when={account() && !live(i)}>
                          <button
                            disabled={!!preview() || !total()}
                            onClick={() =>
                              void run(async () => {
                                if (submit) {
                                  await submit(untrack(current), untrack(total))
                                }
                              })
                            }
                          >
                            Review chase
                          </button>
                        </Show>
                      </Show>
                    </div>
                    <Show when={receipt()?.sleeve === s()}>
                      <small role="status">{receipt()?.text}</small>
                    </Show>
                    <Show when={s().legs.length}>
                      <Show when={settings()}>
                        <div class="strip tuning">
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
                            Days{" "}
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
                          <button
                            hidden={!!preview()}
                            onClick={() => void run(previewWeights)}
                          >
                            Preview weights
                          </button>
                        </div>
                      </Show>
                      <details class="entry">
                        <summary>
                          Entry plan{" "}
                          <span>
                            Chase{" "}
                            {usd((total() * portions(current())[0]) / 100)} (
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
                                    adds: current().adds.filter(
                                      (_, j) => i !== j,
                                    ),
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
                                    probability: current().adds.length
                                      ? 35
                                      : 70,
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
                            Touches use rolling daily closes of the signed
                            geometric basket relative to each start. Overlapping
                            windows count once per start. Intraday touches and
                            actual fills can differ. Clear Touch % for a manual
                            dip.
                          </small>
                        </details>
                      </details>
                    </Show>
                  </Show>
                </Show>
              </>
            )}
          </Index>
          <Index each={unified().extra}>
            {row => {
              const storage = () =>
                layoutKey + "." + account() + "." + row().position.positionId
              const [folded, fold] = createSignal<Record<string, boolean>>({})
              const open = () =>
                folded()[storage()] ??
                localStorage.getItem(storage()) === "open"
              const name = () =>
                row()
                  .legs.slice(0, 3)
                  .map(l => l.ticker)
                  .join(" / ") +
                (row().legs.length > 3
                  ? " +" + String(row().legs.length - 3)
                  : "")
              return (
                <>
                  <div class="strip groupbar">
                    <button
                      class="fold flex-1"
                      aria-label={(open() ? "Collapse " : "Expand ") + name()}
                      aria-expanded={open()}
                      onClick={() => {
                        const next = !open()
                        fold({ ...folded(), [storage()]: next })
                        localStorage.setItem(
                          storage(),
                          next ? "open" : "closed",
                        )
                      }}
                    >
                      <ChevronRight size={14} />
                      <span>{name()}</span>
                    </button>
                    <span class="live-value">{liveLabel(row())}</span>
                    <span class="action-space" />
                  </div>
                  <Show when={open()}>
                    <LiveBody row={row()} research={research()} />
                  </Show>
                </>
              )
            }}
          </Index>
        </fieldset>
      </section>
      <LeverageControl
        sizingBlocked={!equity() || busy()}
        targetCrossAccountLeverage={leverage()}
        onCrossAccountLeverageChange={scale}
      />
    </>
  )
}
