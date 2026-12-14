import type { SerializedDockview } from "@arminmajerie/dockview-solid"

export const PORTFOLIO_DOCKVIEW_LAYOUT_STORAGE_KEY = "portfolio-dockview-layout"

/** Panels the workspace cannot operate without; their absence forces a repair. */
export const REQUIRED_PORTFOLIO_PANEL_IDS = [
  "portfolio",
  "hyperliquid",
  "derive",
  "staged",
] as const

const layoutHasRequiredPanels = (
  value: unknown,
): value is SerializedDockview => {
  if (typeof value !== "object" || value === null) {
    return false
  }
  if (!("panels" in value)) {
    return false
  }
  const panels = value.panels
  if (typeof panels !== "object" || panels === null || Array.isArray(panels)) {
    return false
  }
  const panelIds = Object.keys(panels)
  return REQUIRED_PORTFOLIO_PANEL_IDS.every(panelId =>
    panelIds.includes(panelId),
  )
}

/**
 * Loads the persisted dockview layout. Drops layouts that still use the
 * pre-multi-venue `allSymbols` panel id (or are missing `hyperliquid` /
 * `derive`) so the default layout can be applied instead.
 */
export const readPortfolioDockviewLayout = (): SerializedDockview | null => {
  try {
    if (
      typeof localStorage === "undefined" ||
      typeof localStorage.getItem !== "function"
    ) {
      return null
    }

    const raw = localStorage.getItem(PORTFOLIO_DOCKVIEW_LAYOUT_STORAGE_KEY)
    if (raw === null) {
      return null
    }

    const parsed: unknown = JSON.parse(raw)
    if (!layoutHasRequiredPanels(parsed)) {
      if (typeof parsed === "object" && parsed !== null) {
        localStorage.removeItem(PORTFOLIO_DOCKVIEW_LAYOUT_STORAGE_KEY)
      }
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export const writePortfolioDockviewLayout = (
  layout: SerializedDockview,
): void => {
  try {
    if (
      typeof localStorage === "undefined" ||
      typeof localStorage.setItem !== "function"
    ) {
      return
    }

    localStorage.setItem(
      PORTFOLIO_DOCKVIEW_LAYOUT_STORAGE_KEY,
      JSON.stringify(layout),
    )
  } catch {
    return
  }
}

/** The slice of the Dockview API that layout restoration drives. */
export interface PortfolioLayoutHost {
  lookup: (
    id: string,
  ) => { component: string; tabComponent: string } | undefined
  removePanel: (id: string) => void
  fromJSON: (layout: SerializedDockview) => void
  clear: () => void
  toJSON: () => SerializedDockview
  hasPanel: (panelId: string) => boolean
}

export type PortfolioLayoutRestoration = "restored" | "requires-default-layout"

/**
 * Restores the persisted workspace. Reports `requires-default-layout` -- with
 * the dockview left empty -- when no layout is stored, when Dockview rejects
 * the stored one, or when the stored one predates a required panel. The caller
 * then builds the default layout and persists it so the repair survives the
 * next reload.
 */
export const restorePortfolioDockviewLayout = (
  host: PortfolioLayoutHost,
): PortfolioLayoutRestoration => {
  const savedLayout = readPortfolioDockviewLayout()
  if (savedLayout === null) {
    return "requires-default-layout"
  }

  if (restoreSavedLayout(host, savedLayout)) {
    return "restored"
  }

  host.clear()
  return "requires-default-layout"
}

/** Snapshots the live workspace so a repaired layout survives a reload. */
export const persistPortfolioDockviewLayout = (
  host: PortfolioLayoutHost,
): void => {
  try {
    writePortfolioDockviewLayout(host.toJSON())
  } catch {
    // Serializing a half-built dockview: keep trading; drop persistence.
  }
}

/** `true` when Dockview accepted the layout and every required panel exists. */
const restoreSavedLayout = (
  host: PortfolioLayoutHost,
  layout: SerializedDockview,
): boolean => {
  try {
    // Resolve renderers before Solid mounts them. Older Dockview snapshots
    // also carry a nested view that takes precedence over contentComponent.
    const entries = Object.entries(layout.panels).map(([id, panel]) => ({
      id,
      panel,
      renderer: host.lookup(id),
    }))
    const panels = Object.fromEntries(
      entries.map(({ id, panel, renderer }) => [
        id,
        {
          ...panel,
          id,
          view: undefined,
          contentComponent: renderer?.component ?? "retiredPanel",
          tabComponent: renderer?.tabComponent,
        },
      ]),
    )
    host.fromJSON({ ...layout, panels })
    // Let Dockview repair active tabs and prune empty groups itself.
    const retired = entries.filter(entry => !entry.renderer)
    for (const { id } of retired) host.removePanel(id)
    if (retired.length) persistPortfolioDockviewLayout(host)
  } catch {
    return false
  }

  return REQUIRED_PORTFOLIO_PANEL_IDS.every(panelId => host.hasPanel(panelId))
}
