import { createMemo, createSignal } from "solid-js"
import type { PositionsTableMeta } from "../components/PositionsPanel/positions-data-table"
import type { PortfolioInterface } from "../hooks/usePortfolioState"
import type { PortfolioKeyboardActions } from "../keyboard"
import { budgets, type Book } from "./model"

export const createScratchpad = () => {
  const [editor, register] = createSignal<PositionsTableMeta>()
  const [draft, reportDraft] = createSignal<{
    book: Book
    active: number
    add: (symbol: string) => void
  }>()
  const report = (book: Book, active: number, add: (symbol: string) => void) =>
    reportDraft({ book, active, add })
  const active = () => draft()?.book.sleeves[draft()?.active ?? 0]
  const indexOf = (symbol: string) =>
    active()?.legs.findIndex(l => l.ticker === symbol.split("/")[0]) ?? -1
  const toggle = (symbol: string) => {
    const index = indexOf(symbol)
    if (index < 0) draft()?.add(symbol)
    else editor()?.onRemove(String(index))
  }
  const targets = createMemo((): Record<string, PortfolioInterface> => {
    const book = draft()?.book
    if (!book) return {}
    const totals = budgets(book)
    return Object.fromEntries(
      book.sleeves.flatMap((s, index) =>
        s.legs
          .filter(l => l.ticker && l.weight && totals[index] > 0)
          .map(l => [
            l.ticker,
            {
              symbol: l.ticker,
              venue: "hyperliquid",
              kind: "perp",
              leverage: 1,
              side: l.weight < 0 ? "sell" : "buy",
              notional: (totals[index] * Math.abs(l.weight)) / 100,
            },
          ]),
      ),
    )
  })
  const selected = (symbols: readonly string[]) =>
    Object.fromEntries(
      symbols.flatMap(symbol => {
        const position = editor()?.targetPortfolio[String(indexOf(symbol))]
        return position ? [[symbol, position]] : []
      }),
    )
  const [control, registerLeverage] = createSignal<{
    read: () => number
    write: (value: number) => void
  }>()
  const keys: PortfolioKeyboardActions = {
    researchOnly: true,
    onAddLeg: () => draft()?.add(""),
    isQuantActive: () => false,
    activatePanel: () => undefined,
    getAllSymbolSymbols: () => [],
    getPortfolioSymbols: () => Object.keys(editor()?.targetPortfolio ?? {}),
    isPinDialogOpen: () => false,
    connectionState: () => "chooseVenue",
    isDeriveSessionLocked: () => false,
    onRemove: key => editor()?.onRemove(key),
    onUndoRemove: () => undefined,
    onSideChange: (key, side) => editor()?.onSideChange(key, side),
    getPositionSide: key => editor()?.targetPortfolio[key]?.side,
    isPositionClosing: () => false,
    onAllSymbolEnter: toggle,
    getPositionLeverage: () => undefined,
    getMaxLeverage: () => undefined,
    getCrossAccountLeverage: () => control()?.read() ?? 1,
    onLeverageChange: () => undefined,
    onCrossAccountLeverageChange: value => control()?.write(value),
    onStagedSubmit: () => undefined,
    onStagedClearAll: () => undefined,
    onOpenWalletPinDialog: () => undefined,
  }
  return {
    register,
    registerLeverage,
    report,
    keys,
    targets,
    selected,
    toggle,
    count: () =>
      draft()
        ?.book.sleeves.flatMap(s => s.legs)
        .filter(l => l.ticker).length ?? 0,
  }
}
