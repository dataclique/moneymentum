import { loadPerpEquity } from "./exposure"
import { useQuery } from "@tanstack/solid-query"
import * as Effect from "effect/Effect"
import { createWalletLink } from "./sleeves/walletLink"
import { SleevePanel } from "./sleeves/SleevePanel"
import { createScratchpad } from "./sleeves/scratchpad"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  getOwner,
  onCleanup,
  onMount,
  Show,
} from "solid-js"
import { ModeToggle } from "@/components/ui/mode-toggle"
import { WalletHeader } from "@/components/wallet-header"
import { WalletProvider } from "@/contexts/WalletProvider"
import { cn } from "@/lib/cn"
import { useDockviewPanelProviders } from "@/lib/dockviewPanelProviders"
import {
  bindDockviewSolidOwner,
  releaseDockviewSolidOwner,
} from "@/lib/dockviewSolidOwner"
import { useNetwork } from "@/hooks/useNetwork"
import { useWallet } from "@/hooks/useWallet"
import {
  useHyperliquidFundingRates,
  useHyperliquidTickers,
} from "@/hooks/useTrading"
import "@arminmajerie/dockview-solid/styles/dockview.css"
import {
  DockviewDefaultTab,
  DockviewSolid,
  type DockviewApi,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "@arminmajerie/dockview-solid"

import { DerivePanel } from "./components/DerivePanel"
import { DeriveSettingsMenu } from "./components/DeriveSettingsMenu"
import { FactorsPanel } from "./components/FactorsPanel"
import { HyperliquidPanel } from "./components/HyperliquidPanel"
import { PerformancePanel } from "./components/PerformancePanel"
import { PortfolioSettingsMenu } from "./components/PortfolioSettingsMenu"
import { useFactorScores } from "./hooks/useFactorScores"
import {
  visiblePortfolioMetricColumns,
  usePortfolioMetricVisibility,
} from "./components/PositionsPanel/portfolioMetricVisibility"
import {
  readDeriveGreeksVisible,
  writeDeriveGreeksVisible,
} from "@/components/derive-options/deriveChromeStorage"
import { QuantPanel } from "./components/QuantPanel"
import { useBeta, type BetaBenchmark } from "./hooks/useBeta"
import {
  persistPortfolioDockviewLayout,
  restorePortfolioDockviewLayout,
  writePortfolioDockviewLayout,
  type PortfolioLayoutHost,
} from "./portfolioLayoutStorage"
import {
  PortfolioShellProvider,
  usePortfolioShell,
} from "./portfolioShellContext"
import {
  isKeyboardPanelId,
  PANEL_DIGIT_BY_ID,
  panelDigitForId,
  PortfolioHotkeyBar,
  PortfolioKeyboardContext,
  PortfolioKeyboardProvider,
  tryUsePortfolioKeyboardContext,
  type KeyboardPanelId,
  usePortfolioKeyboardContext,
} from "./keyboard"
import "./portfolio-dockview.css"

type PortfolioPanelId =
  | "portfolio"
  | "hyperliquid"
  | "derive"
  | "performance"
  | "factors"
  | "quant"

type ClosablePanelId = "performance" | "factors" | "quant"

type PanelCatalogEntry =
  | {
      id: ClosablePanelId
      title: string
      component: string
      tabComponent: string
      closable: true
    }
  | {
      id: Exclude<PortfolioPanelId, ClosablePanelId>
      title: string
      component: string
      tabComponent: string
      closable: false
    }

const panelCatalog: PanelCatalogEntry[] = [
  {
    id: "portfolio",
    title: "PORTFOLIO",
    component: "portfolio",
    tabComponent: "portfolioTab",
    closable: false,
  },
  {
    id: "hyperliquid",
    title: "HYPERLIQUID",
    component: "hyperliquid",
    tabComponent: "hyperliquidTab",
    closable: false,
  },
  {
    id: "derive",
    title: "DERIVE",
    component: "derive",
    tabComponent: "deriveTab",
    closable: false,
  },
  {
    id: "performance",
    title: "PERFORMANCE",
    component: "performance",
    tabComponent: "closableTab",
    closable: true,
  },
  {
    id: "quant",
    title: "QUANT PICKS",
    component: "quant",
    tabComponent: "closableTab",
    closable: true,
  },
  {
    id: "factors",
    title: "FACTORS",
    component: "factors",
    tabComponent: "closableTab",
    closable: true,
  },
]

const closablePanelIds: ClosablePanelId[] = panelCatalog
  .filter(
    (entry): entry is Extract<PanelCatalogEntry, { closable: true }> =>
      entry.closable,
  )
  .map(entry => entry.id)

const findPanelCatalogEntry = (
  panelId: string,
): PanelCatalogEntry | undefined =>
  panelCatalog.find(entry => entry.id === panelId)

const bitcoinBetaBenchmark: BetaBenchmark = {
  symbol: "BTC",
  label: "BTC perpetual on Hyperliquid",
  interval: "daily log returns",
  lookback: "365 calendar days",
}

const portfolioDockviewTheme: DockviewTheme = {
  name: "portfolio",
  className: "portfolio-dockview-theme",
  gap: 4,
}

const useDockviewPanelTitle = (props: IDockviewPanelHeaderProps) => {
  const [title, setTitle] = createSignal("")

  // createEffect: sync the title signal with the imperative Dockview API
  // subscription and dispose the listener on cleanup.
  createEffect(() => {
    const api = props.api
    if (api.title !== undefined) {
      setTitle(api.title)
    }
    const disposable = api.onDidTitleChange(event => {
      setTitle(event.title)
    })
    onCleanup(() => {
      disposable.dispose()
    })
  })

  return title
}

const LockedTab = (props: IDockviewPanelHeaderProps) => {
  const digit = () => panelDigitForId(props.api.id)

  return (
    <Show when={digit()} fallback={<DockviewDefaultTab {...props} hideClose />}>
      {resolvedDigit => (
        <LockedTabWithDigit {...props} digit={resolvedDigit()} />
      )}
    </Show>
  )
}

const LockedTabWithDigit = (
  props: IDockviewPanelHeaderProps & {
    displayTitle?: string
    digit: string
    trailing?: import("solid-js").JSX.Element
  },
) => {
  const title = useDockviewPanelTitle(props)

  return (
    <div
      data-testid="dockview-dv-default-tab"
      class="dv-default-tab portfolio-dockview-tab"
    >
      <span class="dv-default-tab-content portfolio-dockview-tab-title">
        {props.displayTitle ?? title()}
      </span>
      <kbd class="ml-1 rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
        {props.digit}
      </kbd>
      {props.trailing}
    </div>
  )
}

const ClosableTab = (props: IDockviewPanelHeaderProps) => (
  <DockviewDefaultTab {...props} />
)

const AddPanelMenu = (props: IDockviewHeaderActionsProps) => {
  const [menuOpen, setMenuOpen] = createSignal(false)
  let menuRef: HTMLDivElement | undefined

  onMount(() => {
    const handleDocumentClick = (event: MouseEvent) => {
      if (!menuOpen()) {
        return
      }
      if (menuRef && !menuRef.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }

    document.addEventListener("mousedown", handleDocumentClick)
    onCleanup(() => {
      document.removeEventListener("mousedown", handleDocumentClick)
    })
  })

  const closedClosablePanelIds = () =>
    closablePanelIds.filter(
      panelId => props.containerApi.getPanel(panelId) === undefined,
    )

  const addPanel = (panelId: ClosablePanelId) => {
    const config = findPanelCatalogEntry(panelId)
    if (!config) {
      return
    }

    const activePanel = props.activePanel
    const position =
      activePanel === undefined
        ? undefined
        : {
            referencePanel: activePanel,
            direction: "within" as const,
          }

    props.containerApi.addPanel({
      id: config.id,
      component: config.component,
      tabComponent: config.tabComponent,
      title: config.title,
      position,
    })

    setMenuOpen(false)
  }

  return (
    <div ref={menuRef} class="relative">
      <button
        type="button"
        class="portfolio-dockview-add-button"
        title="Add panel"
        onClick={() => {
          setMenuOpen(open => !open)
        }}
      >
        +
      </button>
      <Show when={menuOpen()}>
        <div class="portfolio-dockview-menu">
          <Show
            when={closedClosablePanelIds().length > 0}
            fallback={
              <div class="px-3 py-2 text-muted-foreground">All panels open</div>
            }
          >
            <For each={closedClosablePanelIds()}>
              {panelId => {
                const config = findPanelCatalogEntry(panelId)
                return (
                  <button
                    type="button"
                    class="portfolio-dockview-menu-item"
                    onClick={() => {
                      addPanel(panelId)
                    }}
                  >
                    {config?.title ?? panelId}
                  </button>
                )
              }}
            </For>
          </Show>
        </div>
      </Show>
    </div>
  )
}

const PortfolioPage = () => {
  const { isNetworkSwitching } = useNetwork()
  const { mainAddress, networkMode } = useWallet()
  const walletLink = createWalletLink()
  const equity = useQuery(() => {
    const user = mainAddress(),
      network = networkMode()
    return {
      queryKey: ["sizingEquity", user, network],
      enabled: !!user,
      refetchInterval: 60000,
      retry: 1,
      queryFn: ({ signal }) =>
        user ? Effect.runPromise(loadPerpEquity(user, network, signal)) : null,
    }
  })
  const pad = createScratchpad()
  const DockviewProviders = useDockviewPanelProviders()
  const { metricVisibility, setMetricColumnVisible } =
    usePortfolioMetricVisibility()
  const [deriveGreeksVisible, setDeriveGreeksVisible] = createSignal(
    readDeriveGreeksVisible(),
  )

  let dockviewContainer: HTMLDivElement | undefined
  let layoutChangeDisposable: { dispose: () => void } | undefined
  let pendingLayoutFrame: number | undefined
  let pendingLayoutSnapshot: ReturnType<DockviewApi["toJSON"]> | undefined
  let defaultLayoutSizingTimeout: number | undefined
  let defaultLayoutSizingCancelled = false
  const [dockviewApi, setDockviewApi] = createSignal<DockviewApi | undefined>()
  const [containerWidth, setContainerWidth] = createSignal(0)
  const [containerHeight, setContainerHeight] = createSignal(0)
  const [defaultLayoutSizing, setDefaultLayoutSizing] = createSignal<{
    api: DockviewApi
    portfolioPanel: ReturnType<DockviewApi["addPanel"]>
    performancePanel: ReturnType<DockviewApi["addPanel"]>
    quantPanel: ReturnType<DockviewApi["addPanel"]>
    factorsPanel: ReturnType<DockviewApi["addPanel"]>
  } | null>(null)

  // createEffect: persist Derive greeks visibility when gear / close toggle changes
  createEffect(() => {
    writeDeriveGreeksVisible(deriveGreeksVisible())
  })

  const scores = useFactorScores()
  const scoresByTicker = createMemo(
    () => new Map((scores.data ?? []).map(s => [s.ticker.toUpperCase(), s])),
  )
  const tickersQuery = useHyperliquidTickers()
  const fundingRatesQuery = useHyperliquidFundingRates()
  const screenerSymbols = () => tickersQuery.data ?? []
  const fundingRatesByBaseSymbol = () => fundingRatesQuery.data ?? {}

  const tabTitle = () => "PORTFOLIO (" + String(pad.count()) + ")"
  const betaResult = useBeta(
    pad.targets,
    () => [],
    () => bitcoinBetaBenchmark,
  )
  // createEffect: keep PORTFOLIO tab title count in sync
  createEffect(() => {
    const label = tabTitle()
    dockviewApi()?.getPanel("portfolio")?.api.setTitle(label)
  })

  onMount(() => {
    const container = dockviewContainer
    if (!container) {
      return
    }

    const resizeObserver = new ResizeObserver(() => {
      setContainerWidth(container.offsetWidth)
      setContainerHeight(container.offsetHeight)
    })

    resizeObserver.observe(container)
    setContainerWidth(container.offsetWidth)
    setContainerHeight(container.offsetHeight)

    onCleanup(() => {
      resizeObserver.disconnect()
    })
  })

  const KeyboardAwareDockviewProviders = (props: {
    children: import("solid-js").JSX.Element
  }) => {
    const keyboard = tryUsePortfolioKeyboardContext()
    return (
      <DockviewProviders>
        {keyboard ? (
          <PortfolioKeyboardContext.Provider value={keyboard}>
            {props.children}
          </PortfolioKeyboardContext.Provider>
        ) : (
          props.children
        )}
      </DockviewProviders>
    )
  }

  const PortfolioTab = (props: IDockviewPanelHeaderProps) => (
    <KeyboardAwareDockviewProviders>
      <LockedTabWithDigit
        {...props}
        displayTitle={tabTitle()}
        digit={PANEL_DIGIT_BY_ID.portfolio}
        trailing={
          <PortfolioSettingsMenu
            isPrecise={false}
            onPreciseChange={() => undefined}
            isManualWeightEntry={true}
            onManualWeightEntryChange={() => undefined}
            researchOnly
            metricVisibility={metricVisibility()}
            onMetricVisibilityChange={setMetricColumnVisible}
          />
        }
      />
    </KeyboardAwareDockviewProviders>
  )

  const HyperliquidTab = (props: IDockviewPanelHeaderProps) => (
    <KeyboardAwareDockviewProviders>
      <LockedTabWithDigit {...props} digit={PANEL_DIGIT_BY_ID.hyperliquid} />
    </KeyboardAwareDockviewProviders>
  )

  const DeriveTab = (props: IDockviewPanelHeaderProps) => {
    const title = useDockviewPanelTitle(props)

    return (
      <KeyboardAwareDockviewProviders>
        <div
          data-testid="dockview-dv-default-tab"
          class="dv-default-tab portfolio-dockview-tab"
        >
          <span class="dv-default-tab-content portfolio-dockview-tab-title">
            {title()}
          </span>
          <kbd class="ml-1 rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
            {PANEL_DIGIT_BY_ID.derive}
          </kbd>
          <DeriveSettingsMenu
            greeksVisible={deriveGreeksVisible}
            onGreeksVisibleChange={setDeriveGreeksVisible}
          />
        </div>
      </KeyboardAwareDockviewProviders>
    )
  }

  const panelComponents = {
    retiredPanel: () => null,
    portfolio: (_props: IDockviewPanelProps) => (
      <KeyboardAwareDockviewProviders>
        <div class="portfolio-dockview-panel-body">
          <div
            class="flex h-full flex-col"
            data-portfolio-panel="portfolio"
            tabIndex={-1}
          >
            <Show when={mainAddress()?.toLowerCase() ?? "guest"} keyed>
              {wallet => (
                <SleevePanel
                  walletLink={walletLink}
                  wallet={wallet}
                  equity={equity.data}
                  registerLeverage={pad.registerLeverage}
                  research={{
                    columns: visiblePortfolioMetricColumns(
                      metricVisibility(),
                    ).filter(id => id !== "beta"),
                    scores: scoresByTicker(),
                    funding: fundingRatesByBaseSymbol(),
                  }}
                  register={pad.register}
                  report={pad.report}
                />
              )}
            </Show>
          </div>
        </div>
      </KeyboardAwareDockviewProviders>
    ),
    hyperliquid: (_props: IDockviewPanelProps) => (
      <KeyboardAwareDockviewProviders>
        <div class="portfolio-dockview-panel-body">
          <HyperliquidPanel
            screenerSymbols={screenerSymbols}
            targetPortfolio={pad.selected(screenerSymbols())}
            deletedArchive={{}}
            fundingIsLoading={fundingRatesQuery.isLoading}
            fundingRatesByBaseSymbol={fundingRatesByBaseSymbol()}
            metricVisibility={metricVisibility()}
            onRemove={pad.toggle}
            onUndoRemove={pad.toggle}
            onAddSymbol={pad.toggle}
          />
        </div>
      </KeyboardAwareDockviewProviders>
    ),
    derive: (panelProps: IDockviewPanelProps) => {
      const [isPanelVisible, setIsPanelVisible] = createSignal(true)

      // createEffect: track dockview panel visibility for options stream lifecycle.
      createEffect(() => {
        // Dockview's isVisible is imperative; seed once then subscribe to changes.
        setIsPanelVisible(panelProps.api.isVisible)
        const disposable = panelProps.api.onDidVisibilityChange(event => {
          setIsPanelVisible(event.isVisible)
        })
        onCleanup(() => {
          disposable.dispose()
        })
      })

      return (
        <KeyboardAwareDockviewProviders>
          <div class="portfolio-dockview-panel-body">
            <DerivePanel
              isPanelVisible={isPanelVisible}
              greeksVisible={deriveGreeksVisible}
              onGreeksVisibleChange={setDeriveGreeksVisible}
            />
          </div>
        </KeyboardAwareDockviewProviders>
      )
    },
    performance: (_props: IDockviewPanelProps) => (
      <KeyboardAwareDockviewProviders>
        <div class="portfolio-dockview-panel-body">
          <PerformancePanel />
        </div>
      </KeyboardAwareDockviewProviders>
    ),
    quant: () => (
      <KeyboardAwareDockviewProviders>
        <div class="portfolio-dockview-panel-body">
          <QuantPanel />
        </div>
      </KeyboardAwareDockviewProviders>
    ),
    factors: (_props: IDockviewPanelProps) => (
      <KeyboardAwareDockviewProviders>
        <div class="portfolio-dockview-panel-body">
          <FactorsPanel
            beta={betaResult.beta}
            isBetaLoading={betaResult.isLoading}
            betaError={betaResult.error}
            excludedBetaSymbols={betaResult.excludedSymbols}
            betaDataAgeHours={betaResult.dataAgeHours}
            isBetaDataStale={betaResult.isDataStale}
            betaMethodology={betaResult.methodology}
          />
        </div>
      </KeyboardAwareDockviewProviders>
    ),
  }

  const applyDefaultLayout = (api: DockviewApi) => {
    const portfolioConfig = findPanelCatalogEntry("portfolio")
    const hyperliquidConfig = findPanelCatalogEntry("hyperliquid")
    const deriveConfig = findPanelCatalogEntry("derive")
    const performanceConfig = findPanelCatalogEntry("performance")
    const quantConfig = findPanelCatalogEntry("quant")
    const factorsConfig = findPanelCatalogEntry("factors")

    if (
      portfolioConfig === undefined ||
      hyperliquidConfig === undefined ||
      deriveConfig === undefined ||
      performanceConfig === undefined ||
      quantConfig === undefined ||
      factorsConfig === undefined
    ) {
      return
    }

    const portfolioPanel = api.addPanel({
      id: portfolioConfig.id,
      component: portfolioConfig.component,
      tabComponent: portfolioConfig.tabComponent,
      title: tabTitle(),
    })

    api.addPanel({
      id: hyperliquidConfig.id,
      component: hyperliquidConfig.component,
      tabComponent: hyperliquidConfig.tabComponent,
      title: hyperliquidConfig.title,
      position: { referencePanel: portfolioConfig.id, direction: "within" },
    })

    api.addPanel({
      id: deriveConfig.id,
      component: deriveConfig.component,
      tabComponent: deriveConfig.tabComponent,
      title: deriveConfig.title,
      position: { referencePanel: portfolioConfig.id, direction: "within" },
    })

    const performancePanel = api.addPanel({
      id: performanceConfig.id,
      component: performanceConfig.component,
      tabComponent: performanceConfig.tabComponent,
      title: performanceConfig.title,
      position: { referencePanel: portfolioConfig.id, direction: "right" },
    })

    const quantPanel = api.addPanel({
      id: quantConfig.id,
      component: quantConfig.component,
      tabComponent: quantConfig.tabComponent,
      title: quantConfig.title,
      position: { referencePanel: performanceConfig.id, direction: "below" },
    })

    const factorsPanel = api.addPanel({
      id: factorsConfig.id,
      component: factorsConfig.component,
      tabComponent: factorsConfig.tabComponent,
      title: factorsConfig.title,
      position: { referencePanel: quantConfig.id, direction: "right" },
    })

    setDefaultLayoutSizing({
      api,
      portfolioPanel,
      performancePanel,
      quantPanel,
      factorsPanel,
    })
  }

  // createEffect: retry default panel sizing until the dockview host is large
  // enough; cancel any pending timeout when the pending target changes.
  createEffect(() => {
    const pending = defaultLayoutSizing()
    if (pending === null) {
      return
    }

    const layoutWidth = containerWidth()
    const layoutHeight = containerHeight()
    if (layoutWidth < 100 || layoutHeight < 100) {
      return
    }

    if (defaultLayoutSizingTimeout !== undefined) {
      window.clearTimeout(defaultLayoutSizingTimeout)
      defaultLayoutSizingTimeout = undefined
    }

    const activeApi = dockviewApi()
    // setTimeout: wait one macrotask so Dockview finishes inserting panels
    // before setSize.
    defaultLayoutSizingTimeout = window.setTimeout(() => {
      defaultLayoutSizingTimeout = undefined
      if (defaultLayoutSizingCancelled) {
        return
      }
      if (activeApi !== pending.api) {
        setDefaultLayoutSizing(null)
        return
      }

      const leftWidth = Math.floor(layoutWidth * 0.48)
      const rightWidth = Math.max(layoutWidth - leftWidth, 1)
      const topHeight = Math.floor(layoutHeight * 0.45)
      const bottomHeight = Math.max(layoutHeight - topHeight, 1)

      pending.portfolioPanel.group.api.setSize({ width: leftWidth })
      pending.performancePanel.group.api.setSize({ width: rightWidth })
      pending.performancePanel.api.setSize({ height: topHeight })
      pending.quantPanel.group.api.setSize({
        width: Math.floor(rightWidth * 0.65),
        height: bottomHeight,
      })
      pending.factorsPanel.group.api.setSize({
        width: Math.floor(rightWidth * 0.35),
      })
      setDefaultLayoutSizing(null)
    }, 0)

    onCleanup(() => {
      if (defaultLayoutSizingTimeout !== undefined) {
        window.clearTimeout(defaultLayoutSizingTimeout)
        defaultLayoutSizingTimeout = undefined
      }
    })
  })

  const handleReady = (event: DockviewReadyEvent) => {
    setDockviewApi(event.api)

    const layoutHost: PortfolioLayoutHost = {
      lookup: findPanelCatalogEntry,
      removePanel: id => {
        const panel = event.api.getPanel(id)
        if (panel) event.api.removePanel(panel)
      },
      fromJSON: layout => {
        event.api.fromJSON(layout)
      },
      clear: () => {
        event.api.clear()
      },
      toJSON: () => event.api.toJSON(),
      hasPanel: panelId => event.api.getPanel(panelId) !== undefined,
    }

    if (
      restorePortfolioDockviewLayout(layoutHost) === "requires-default-layout"
    ) {
      applyDefaultLayout(event.api)
      persistPortfolioDockviewLayout(layoutHost)
    }

    const flushPendingLayoutWrite = () => {
      if (pendingLayoutFrame !== undefined) {
        window.cancelAnimationFrame(pendingLayoutFrame)
        pendingLayoutFrame = undefined
      }
      if (pendingLayoutSnapshot === undefined) {
        return
      }
      const layout = pendingLayoutSnapshot
      pendingLayoutSnapshot = undefined
      writePortfolioDockviewLayout(layout)
    }

    const layoutChange = event.api.onDidLayoutChange(() => {
      pendingLayoutSnapshot = event.api.toJSON()
      if (pendingLayoutFrame !== undefined) {
        return
      }
      pendingLayoutFrame = window.requestAnimationFrame(() => {
        pendingLayoutFrame = undefined
        flushPendingLayoutWrite()
      })
    })
    layoutChangeDisposable = {
      dispose: () => {
        flushPendingLayoutWrite()
        layoutChange.dispose()
      },
    }

    const activeChange = event.api.onDidActivePanelChange(panel => {
      const panelId = panel?.id
      if (panelId !== undefined && isKeyboardPanelId(panelId)) {
        keyboardBridge?.onPanelActivated(panelId)
      }
    })
    activePanelChangeDisposable = activeChange
  }

  onCleanup(() => {
    defaultLayoutSizingCancelled = true
    if (defaultLayoutSizingTimeout !== undefined) {
      window.clearTimeout(defaultLayoutSizingTimeout)
      defaultLayoutSizingTimeout = undefined
    }
    layoutChangeDisposable?.dispose()
    activePanelChangeDisposable?.dispose()
  })

  const keyboardActions = {
    ...pad.keys,
    isQuantActive: () => dockviewApi()?.activePanel?.id === "quant",
    activatePanel: (panelId: KeyboardPanelId) => {
      dockviewApi()?.getPanel(panelId)?.api.setActive()
    },
    getAllSymbolSymbols: screenerSymbols,
  }
  let keyboardBridge: ReturnType<typeof usePortfolioKeyboardContext> | undefined
  let activePanelChangeDisposable: { dispose: () => void } | undefined

  const KeyboardBridge = () => {
    keyboardBridge = usePortfolioKeyboardContext()
    return null
  }

  const ShellFocusBridge = () => {
    const shell = usePortfolioShell()

    // createEffect: activate the dockview panel when header/portfolio requests a venue.
    createEffect(() => {
      const request = shell.focusVenueRequest()
      if (request === null) {
        return
      }
      const panelId = request.venue === "hyperliquid" ? "hyperliquid" : "derive"
      dockviewApi()?.getPanel(panelId)?.api.setActive()
      keyboardBridge?.onPanelActivated(panelId)
    })

    return null
  }

  const HotkeyBarHost = () => {
    const keyboard = usePortfolioKeyboardContext()
    return (
      <PortfolioHotkeyBar researchOnly focusedPanel={keyboard.focusedPanel()} />
    )
  }

  /** Bind dockview portals under the keyboard provider owner so panels see hotkeys. */
  const DockviewOwnerBinder = () => {
    const ownerToken = bindDockviewSolidOwner(getOwner())
    onCleanup(() => {
      releaseDockviewSolidOwner(ownerToken)
    })
    return null
  }

  return (
    <PortfolioKeyboardProvider actions={keyboardActions}>
      <DockviewOwnerBinder />
      <KeyboardBridge />
      <ShellFocusBridge />
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
        <header class="flex shrink-0 items-center justify-between border-b border-border bg-muted/30 px-3 py-1.5">
          <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <span class="font-semibold">Moneymentum</span>
            <div class="h-4 border-l border-border" />
            <WalletHeader />
            <Show when={mainAddress()}>
              <div class="flex items-center gap-2 border-l border-border pl-4 text-xs whitespace-nowrap">
                <span class="text-muted-foreground">Account equity</span>
                <span
                  class="font-mono font-medium"
                  title={
                    equity.data
                      ? new Date(equity.data[0]).toLocaleString()
                      : undefined
                  }
                >
                  {equity.data
                    ? Number(equity.data[1]).toLocaleString("en-US", {
                        style: "currency",
                        currency: "USD",
                      })
                    : "—"}
                </span>
              </div>
            </Show>
          </div>
          <div class="flex gap-1">
            <GlobalSettings />
            <ModeToggle />
          </div>
        </header>

        <div
          ref={dockviewContainer}
          class={cn(
            "portfolio-dockview-shell min-h-0 flex-1 p-1",
            isNetworkSwitching() && "pointer-events-none opacity-50",
          )}
        >
          <DockviewSolid
            theme={portfolioDockviewTheme}
            components={panelComponents}
            tabComponents={{
              portfolioTab: PortfolioTab,
              lockedTab: LockedTab,
              hyperliquidTab: HyperliquidTab,
              deriveTab: DeriveTab,

              closableTab: ClosableTab,
            }}
            rightHeaderActionsComponent={AddPanelMenu}
            onReady={handleReady}
          />
        </div>

        <HotkeyBarHost />
      </div>
    </PortfolioKeyboardProvider>
  )
}

const PortfolioRoute = () => (
  <WalletProvider>
    <PortfolioShellProvider>
      <PortfolioPage />
    </PortfolioShellProvider>
  </WalletProvider>
)

export default PortfolioRoute

import { Settings2 } from "lucide-solid"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { defaults, preferences, settings, valid } from "./sleeves/chase"
const GlobalSettings = () => {
  const [problem, setProblem] = createSignal("")
  const load = () => {
    try {
      return settings()
    } catch {
      setProblem("Reset invalid preferences by saving again.")
      return defaults
    }
  }
  const [value, setValue] = createSignal(load())
  const [open, setOpen] = createSignal(false)
  return (
    <Popover
      open={open()}
      onOpenChange={next => {
        if (next) setValue(load())
        setOpen(next)
      }}
      placement="bottom-end"
    >
      <PopoverTrigger
        as={Button}
        size="icon"
        variant="outline"
        aria-label="Global settings"
      >
        <Settings2 size={16} />
      </PopoverTrigger>
      <PopoverContent aria-label="Global settings">
        <form
          class="grid gap-3 text-sm"
          onSubmit={e => {
            e.preventDefault()
            if (!valid(value())) return
            try {
              localStorage.setItem(preferences, JSON.stringify(value()))
              setProblem("")
              setOpen(false)
            } catch {
              setProblem("Could not store preferences.")
            }
          }}
        >
          <strong>Pear chase defaults</strong>
          <For
            each={
              [
                ["deadlineSec", "Deadline (s)", 10, 3600],
                ["repriceThresholdBps", "Reprice (bps)", 1, 100],
                ["repriceCooldownSec", "Cooldown (s)", 2, 60],
              ] as const
            }
          >
            {([key, label, min, max]) => (
              <label class="flex items-center justify-between">
                {label}
                <input
                  class="w-20 rounded border px-2 py-1 text-right"
                  type="number"
                  required
                  min={min}
                  max={max}
                  value={value()[key]}
                  onInput={e =>
                    setValue({
                      ...value(),
                      [key]: e.currentTarget.valueAsNumber,
                    })
                  }
                />
              </label>
            )}
          </For>
          <label class="grid gap-1">
            At deadline
            <select
              class="rounded border bg-background p-2"
              value={value().onDeadline}
              onChange={e =>
                setValue({
                  ...value(),
                  onDeadline:
                    e.currentTarget.value === "CROSS" ? "CROSS" : "CANCEL",
                })
              }
            >
              <option value="CANCEL">Cancel unfilled amounts</option>
              <option value="CROSS">Fill remainder at market</option>
            </select>
          </label>
          <Show when={problem()}>
            <span role="alert">{problem()}</span>
          </Show>
          <Button type="submit" disabled={!valid(value())}>
            Save settings
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
