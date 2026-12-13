import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@solidjs/testing-library"
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/solid-query"
import { createSignal, type ParentProps } from "solid-js"

import { toast } from "solid-sonner"
import { MIN_USD, usePortfolioState } from "./usePortfolioState"
import {
  useDeriveAccountSnapshot,
  useDeriveBalance,
  useDeriveSessionCredentials,
  useHyperliquidAccountSummary,
  useHyperliquidLeverageLimits,
  useHyperliquidPositions,
  useRebalanceDerivePositions,
  useRebalanceHyperliquidPositions,
} from "@/hooks/useTrading"
import { useWallet } from "@/hooks/useWallet"

vi.mock("@/hooks/useTrading", () => ({
  useHyperliquidAccountSummary: vi.fn(),
  useHyperliquidPositions: vi.fn(),
  useHyperliquidLeverageLimits: vi.fn(),
  useRebalanceHyperliquidPositions: vi.fn(),
  useRebalanceDerivePositions: vi.fn(),
  useDeriveBalance: vi.fn(() => ({ data: undefined, isLoading: false })),
  useDeriveAccountSnapshot: vi.fn(() => ({
    data: undefined,
    isLoading: false,
    refetch: vi.fn(),
  })),
  useDeriveSessionCredentials: vi.fn(() => () => null),
}))

vi.mock("@/hooks/useWallet", () => ({
  useWallet: vi.fn(() => ({
    networkMode: () => "testnet",
    isConnected: () => true,
    isHyperliquidConnected: () => true,
    isDeriveConnected: () => false,
    isDeriveLocked: () => false,
  })),
}))

const readonlyPortfolioActions = vi.hoisted(() => ({
  addAddress: vi.fn(),
  removeAddress: vi.fn(),
  setIncludeInBeta: vi.fn(),
  clearAddresses: vi.fn(),
}))

vi.mock("./useReadonlyPortfolioState", () => ({
  useReadonlyPortfolioState: vi.fn(() => ({
    rows: [],
    betaPositions: [],
    isLoading: false,
    error: null,
    validationError: null,
    addAddress: readonlyPortfolioActions.addAddress,
    removeAddress: readonlyPortfolioActions.removeAddress,
    setIncludeInBeta: readonlyPortfolioActions.setIncludeInBeta,
    clearAddresses: readonlyPortfolioActions.clearAddresses,
  })),
}))

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (props: ParentProps) => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  )
}

describe("usePortfolioState", () => {
  const fixtureQueryClient = new QueryClient()
  const mutateAsync = vi.fn()
  const refetchPositions = vi.fn()
  const refetchAccountSummary = vi.fn()
  let settledOrders: Array<{
    symbol: string
    side: "buy" | "sell"
    status: "filled" | "working" | "timed_out" | "failed"
    message?: string
  }>

  const exchangePositions = {
    book: {
      rows: [],
      builders: [],
      long: 1000,
      short: 0,
      equity: [Date.now(), "1000"] as [number, string],
    },
    positions: [
      {
        symbol: "BTC/USDC:USDC",
        side: "buy" as const,
        leverage: 2,
        notional: 600,
        percentage: 60,
        entryPrice: 50_000,
        unrealizedPnl: 0,
      },
      {
        symbol: "ETH/USDC:USDC",
        side: "buy" as const,
        leverage: 3,
        notional: 400,
        percentage: 40,
        entryPrice: 4_000,
        unrealizedPnl: 0,
      },
    ],
    totalNotional: 1000,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    settledOrders = [
      { symbol: "BTC/USDC:USDC", side: "buy", status: "filled" },
      { symbol: "ETH/USDC:USDC", side: "buy", status: "filled" },
    ]
    refetchPositions.mockResolvedValue({ data: exchangePositions })
    refetchAccountSummary.mockResolvedValue({
      data: {
        accountValue: 1000,
        totalNotionalPosition: 1000,
        withdrawable: 500,
        crossAccountLeverage: 1,
      },
    })
    mutateAsync.mockImplementation(async () => settledOrders)

    vi.mocked(useWallet).mockReturnValue({
      networkMode: () => "testnet",
      isConnected: () => true,
      isHyperliquidConnected: () => true,
      isDeriveConnected: () => false,
      isDeriveLocked: () => false,
    } as ReturnType<typeof useWallet>)

    vi.mocked(useDeriveBalance).mockReturnValue({
      data: undefined,
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveBalance>)

    vi.mocked(useDeriveAccountSnapshot).mockReturnValue({
      data: undefined,
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveAccountSnapshot>)

    vi.mocked(useDeriveSessionCredentials).mockReturnValue(
      (() => null) as ReturnType<typeof useDeriveSessionCredentials>,
    )

    vi.mocked(useHyperliquidAccountSummary).mockReturnValue({
      ...new QueryObserver<
        NonNullable<ReturnType<typeof useHyperliquidAccountSummary>["data"]>
      >(fixtureQueryClient, {
        queryKey: ["account-summary"],
        enabled: false,
        initialData: {
          accountValue: 1000,
          totalNotionalPosition: 1000,
          withdrawable: 500,
          crossAccountLeverage: 1,
        },
      }).getCurrentResult(),
      refetch: refetchAccountSummary,
    })

    vi.mocked(useHyperliquidPositions).mockReturnValue({
      ...new QueryObserver<
        NonNullable<ReturnType<typeof useHyperliquidPositions>["data"]>
      >(fixtureQueryClient, {
        queryKey: ["positions"],
        enabled: false,
        initialData: exchangePositions,
      }).getCurrentResult(),
      refetch: refetchPositions,
    })

    vi.mocked(useHyperliquidLeverageLimits).mockReturnValue({
      data: [
        {
          symbol: "BTC/USDC:USDC",
          maxLeverage: 5,
          assetIndex: 0,
          onlyIsolated: false,
        },
        {
          symbol: "ETH/USDC:USDC",
          maxLeverage: 7,
          assetIndex: 1,
          onlyIsolated: false,
        },
        {
          symbol: "SOL/USDC:USDC",
          maxLeverage: 10,
          assetIndex: 2,
          onlyIsolated: false,
        },
      ],
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
    })

    vi.mocked(useRebalanceHyperliquidPositions).mockReturnValue({
      mutateAsync,
      isPending: false,
    } as unknown as ReturnType<typeof useRebalanceHyperliquidPositions>)

    vi.mocked(useRebalanceDerivePositions).mockReturnValue({
      mutateAsync: vi.fn(async () => []),
      isPending: false,
    } as unknown as ReturnType<typeof useRebalanceDerivePositions>)
  })

  afterEach(() => {
    fixtureQueryClient.clear()
    vi.restoreAllMocks()
  })

  it("exports MIN_USD", () => {
    expect(MIN_USD).toBe(11)
  })

  it("reserves fixed builder notional for leverage and weight edits", async () => {
    const base = vi.mocked(useHyperliquidPositions)()
    const builder = { coin: "xyz:GOLD", dex: "xyz", usd: 500, leverage: 2 }
    vi.mocked(useHyperliquidPositions).mockReturnValue({
      ...base,
      data: {
        ...exchangePositions,
        book: {
          rows: [builder],
          builders: [builder],
          long: 1500,
          short: 0,
          equity: [Date.now(), "500"],
        },
      },
    } as ReturnType<typeof useHyperliquidPositions>)
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })
    const btc = "BTC/USDC:USDC"
    await waitFor(() => {
      expect(result.currentCrossAccountLeverage).toBe(3)
    })

    result.handleWeightChange(btc, 70)
    expect(result.targetPortfolio[btc]?.notional).toBe(600)

    result.setManualWeightEntry(true)
    result.handleWeightChange(btc, 66.67)
    expect(result.targetPortfolio[btc]?.notional).toBe(1000)
    result.handleWeightChange(btc, 60)
    result.handleWeightChange(btc, 66.68)
    expect(result.targetPortfolio[btc]?.notional).toBeCloseTo(900)
    result.handleWeightChange(btc, 40)
    result.setManualWeightEntry(false)
    result.handleWeightChange(btc, 50)
    expect(result.targetPortfolio[btc]?.notional).toBeCloseTo(750)
    const trade = result.stagedTrades.find(staged => staged.underlying === btc)
    expect(trade?.previousWeight).toBeCloseTo(0.4)
    expect(trade?.newWeight).toBeCloseTo(0.5)

    result.handleCrossAccountLeverageChange(0.5)
    expect(result.targetTotalNotional).toBe(1000)

    result.handleCrossAccountLeverageChange(1)
    expect(result.targetTotalNotional).toBe(1000)

    result.handleCrossAccountLeverageChange(2)
    expect(result.targetPortfolio[btc]?.notional).toBeCloseTo(375)
    expect(result.targetTotalNotional).toBe(500)

    result.setManualWeightEntry(true)
    result.handleWeightChange(btc, 25)
    expect(result.targetAllocationPercent).toBeCloseTo(87.5)
    expect(result.hasUnderAllocation).toBe(true)
    result.setManualWeightEntry(false)
  })

  it("blocks sizing on old equity even after a successful fetch", async () => {
    const base = vi.mocked(useHyperliquidPositions)()
    vi.mocked(useHyperliquidPositions).mockReturnValue({
      ...base,
      data: {
        ...exchangePositions,
        book: {
          ...exchangePositions.book,
          equity: [Date.now() - 360000, "500"],
        },
      },
    } as ReturnType<typeof useHyperliquidPositions>)
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })
    await waitFor(() => {
      expect(result.sizingBlocked).toBe(true)
    })
    expect(result.snapshotWarning).toContain("older than 5 min")
    expect(result.canSubmit).toBe(false)
  })

  it("retains the last snapshot and blocks edits on refresh failure", async () => {
    const base = vi.mocked(useHyperliquidPositions)()
    vi.mocked(useHyperliquidPositions).mockReturnValue({
      ...base,
      isError: true,
      isRefetchError: true,
      status: "error",
      isSuccess: false,
      error: new Error("venue unavailable"),
    } as ReturnType<typeof useHyperliquidPositions>)
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })
    const btc = "BTC/USDC:USDC"
    await waitFor(() => {
      expect(result.currentPortfolio[btc]?.notional).toBe(600)
    })
    expect(result.sizingBlocked).toBe(true)
    expect(result.snapshotWarning).toContain("Stale portfolio")
    result.handleNotionalChange(btc, 50)
    result.handleWeightChange(btc, 10)
    result.handleCrossAccountLeverageChange(2)
    expect(result.targetPortfolio[btc]?.notional).toBe(600)
    expect(result.canSubmit).toBe(false)
  })

  it("loads current and target portfolios from exchange positions", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.currentPortfolio)).toHaveLength(2)
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    expect(result.currentPortfolio["BTC/USDC:USDC"]?.notional).toBe(600)
    expect(result.targetPortfolio["ETH/USDC:USDC"]?.notional).toBe(400)
    expect(result.currentTotalNotional).toBe(1000)
    expect(result.targetTotalNotional).toBe(1000)
  })

  const renderBothVenues = async () => {
    vi.mocked(useWallet).mockReturnValue({
      networkMode: () => "testnet",
      isConnected: () => true,
      isHyperliquidConnected: () => true,
      isDeriveConnected: () => true,
      isDeriveLocked: () => false,
    } as ReturnType<typeof useWallet>)

    vi.mocked(useDeriveSessionCredentials).mockReturnValue((() => ({
      deriveWallet: "0xabc",
      sessionAddress: "0xdef",
      sessionPrivateKey:
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      networkMode: "testnet" as const,
      subaccountId: 7,
    })) as ReturnType<typeof useDeriveSessionCredentials>)

    vi.mocked(useDeriveBalance).mockReturnValue({
      data: {
        accountValue: 500,
        positionsValue: 620,
        collateralsValue: 0,
        totals: {},
      },
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveBalance>)

    vi.mocked(useDeriveAccountSnapshot).mockReturnValue({
      data: {
        deriveWallet: "0xabc",
        subaccountIds: [7],
        subaccounts: [
          {
            subaccountId: 7,
            subaccountValue: "500",
            collateralsValue: "0",
            initialMargin: "0",
            maintenanceMargin: "0",
            positionsValue: "620",
            positions: [
              {
                symbol: "ETH-20260327-2000-C",
                side: "buy" as const,
                notional: 120,
                entryPrice: 100,
                unrealizedPnl: 20,
                leverage: 1,
                contracts: 1.2,
                markPrice: 100,
                positionKind: "option" as const,
              },
              {
                symbol: "ETH-PERP",
                side: "sell" as const,
                notional: 500,
                entryPrice: 2000,
                unrealizedPnl: -10,
                leverage: 1,
                contracts: 0.25,
                markPrice: 2000,
                positionKind: "perp" as const,
              },
            ],
          },
        ],
      },
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveAccountSnapshot>)

    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(result.currentPortfolio["ETH-20260327-2000-C"]).toBeDefined()
      expect(result.currentPortfolio["ETH-PERP"]).toBeDefined()
    })

    return result
  }

  it.each([
    ["ETH-PERP", "buy"],
    ["ETH-20260327-2000-C", "sell"],
  ] as const)(
    "blocks a Derive reversal of %s before either venue submits",
    async (symbol, side) => {
      const error = vi.spyOn(toast, "error")
      const submitDerive = vi.fn(async () => [])
      vi.mocked(useRebalanceDerivePositions).mockReturnValue({
        mutateAsync: submitDerive,
        isPending: false,
      } as unknown as ReturnType<typeof useRebalanceDerivePositions>)
      const result = await renderBothVenues()
      result.handleNotionalChange("BTC/USDC:USDC", 700)
      result.handleSideChange(symbol, side)
      result.handleRebalancePositions()
      expect(mutateAsync).not.toHaveBeenCalled()
      expect(submitDerive).not.toHaveBeenCalled()
      expect(error).toHaveBeenCalledWith(expect.stringContaining(symbol))
    },
  )

  it("merges derive open positions into current and target portfolios", async () => {
    const result = await renderBothVenues()
    expect(result.currentPortfolio["ETH-20260327-2000-C"]).toMatchObject({
      kind: "option",
      venue: "derive",
      notional: 120,
    })
    expect(result.currentPortfolio["ETH-PERP"]).toMatchObject({
      kind: "perp",
      venue: "derive",
      side: "sell",
      notional: 500,
    })
    expect(result.currentPortfolio["BTC/USDC:USDC"]?.venue).toBe("hyperliquid")
    expect(result.currentTotalNotional).toBe(1620)
    expect(result.targetPortfolio["ETH-20260327-2000-C"]?.venue).toBe("derive")
  })

  it.each(["cached", "missing", "after-submit"] as const)(
    "retains Derive positions and blocks submission after a failed %s snapshot",
    async mode => {
      const [failed, setFailed] = createSignal(false)
      vi.mocked(useWallet).mockReturnValue({
        networkMode: () => "testnet",
        isConnected: () => true,
        isHyperliquidConnected: () => true,
        isDeriveConnected: () => true,
        isDeriveLocked: () => false,
      } as ReturnType<typeof useWallet>)
      vi.mocked(useDeriveSessionCredentials).mockReturnValue((() => ({
        deriveWallet: `0x${"22".repeat(20)}`,
        sessionAddress: `0x${"33".repeat(20)}`,
        sessionPrivateKey: `0x${"11".repeat(32)}`,
        networkMode: "testnet",
        subaccountId: 7,
      })) as ReturnType<typeof useDeriveSessionCredentials>)
      const snapshot = {
        deriveWallet: `0x${"22".repeat(20)}`,
        subaccountIds: [7],
        subaccounts: [
          {
            subaccountId: 7,
            subaccountValue: "500",
            collateralsValue: "0",
            initialMargin: "0",
            maintenanceMargin: "0",
            positionsValue: "120",
            positions: [
              {
                symbol: "ETH-20260327-2000-C",
                side: "buy" as const,
                notional: 120,
                entryPrice: 100,
                unrealizedPnl: 20,
                leverage: 1,
                contracts: 1.2,
                markPrice: 100,
                positionKind: "option" as const,
              },
            ],
          },
        ],
      }
      vi.mocked(useDeriveAccountSnapshot).mockReturnValue({
        get data() {
          return failed() && mode !== "cached" ? undefined : snapshot
        },
        get isError() {
          return failed()
        },
        isLoading: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useDeriveAccountSnapshot>)
      vi.mocked(useDeriveBalance).mockReturnValue({
        data: {
          accountValue: 500,
          positionsValue: 120,
          collateralsValue: 0,
          totals: {},
        },
        isLoading: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useDeriveBalance>)
      const { result } = renderHook(() => usePortfolioState(), {
        wrapper: createWrapper(),
      })
      await waitFor(() => {
        expect(result.currentPortfolio["ETH-20260327-2000-C"]?.notional).toBe(
          120,
        )
      })
      result.setManualWeightEntry(true)
      result.handleNotionalChange("BTC/USDC:USDC", 620)
      result.handleNotionalChange("ETH/USDC:USDC", 380)
      expect(result.canSubmit).toBe(true)

      if (mode === "after-submit") {
        mutateAsync.mockImplementation(async () => {
          setFailed(true)
          return settledOrders
        })
        result.handleRebalancePositions()
        await waitFor(() => {
          expect(mutateAsync).toHaveBeenCalledTimes(1)
        })
        await waitFor(() => {
          expect(result.isRebalancing).toBe(false)
        })
        expect(result.currentPortfolio["ETH-20260327-2000-C"]?.notional).toBe(
          120,
        )
        expect(result.canSubmit).toBe(false)
        return
      }

      setFailed(true)
      await waitFor(() => {
        expect(result.currentPortfolio["ETH-20260327-2000-C"]?.notional).toBe(
          120,
        )
      })
      result.handleRebalancePositions()

      expect(mutateAsync).not.toHaveBeenCalled()
      expect(result.canSubmit).toBe(false)
    },
  )

  it("clears derive positions on venue disconnect without resetting hyperliquid", async () => {
    vi.mocked(useWallet).mockReturnValue({
      networkMode: () => "testnet",
      isConnected: () => true,
      isHyperliquidConnected: () => true,
      isDeriveConnected: () => true,
      isDeriveLocked: () => false,
    } as ReturnType<typeof useWallet>)

    vi.mocked(useDeriveSessionCredentials).mockReturnValue((() => ({
      deriveWallet: "0xabc",
      sessionAddress: "0xdef",
      sessionPrivateKey:
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      networkMode: "testnet" as const,
      subaccountId: 7,
    })) as ReturnType<typeof useDeriveSessionCredentials>)

    vi.mocked(useDeriveBalance).mockReturnValue({
      data: {
        accountValue: 500,
        positionsValue: 620,
        collateralsValue: 0,
        totals: {},
      },
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveBalance>)

    vi.mocked(useDeriveAccountSnapshot).mockReturnValue({
      data: {
        deriveWallet: "0xabc",
        subaccountIds: [7],
        subaccounts: [
          {
            subaccountId: 7,
            subaccountValue: "500",
            collateralsValue: "0",
            initialMargin: "0",
            maintenanceMargin: "0",
            positionsValue: "620",
            positions: [
              {
                symbol: "ETH-20260327-2000-C",
                side: "buy" as const,
                notional: 120,
                entryPrice: 100,
                unrealizedPnl: 20,
                leverage: 1,
                contracts: 1.2,
                markPrice: 100,
                positionKind: "option" as const,
              },
            ],
          },
        ],
      },
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveAccountSnapshot>)

    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(result.currentPortfolio["ETH-20260327-2000-C"]).toBeDefined()
      expect(result.currentPortfolio["BTC/USDC:USDC"]).toBeDefined()
    })

    result.handleNotionalChange("ETH-20260327-2000-C", 200)
    expect(result.stagedTrades.some(trade => trade.venue === "derive")).toBe(
      true,
    )

    result.handleDisconnectDerive()

    expect(result.currentPortfolio["ETH-20260327-2000-C"]).toBeUndefined()
    expect(result.targetPortfolio["ETH-20260327-2000-C"]).toBeUndefined()
    expect(result.currentPortfolio["BTC/USDC:USDC"]?.venue).toBe("hyperliquid")
    expect(result.targetPortfolio["BTC/USDC:USDC"]?.venue).toBe("hyperliquid")
    expect(result.stagedTrades.every(trade => trade.venue !== "derive")).toBe(
      true,
    )
    expect(readonlyPortfolioActions.clearAddresses).not.toHaveBeenCalled()
  })

  it("adds and removes token in target portfolio", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    result.handleAddToken("SOL/USDC:USDC", "perp", "hyperliquid")
    expect(result.targetPortfolio["SOL/USDC:USDC"]?.notional).toBe(MIN_USD)

    result.handleRemoveToken("SOL/USDC:USDC")
    expect(result.targetPortfolio["SOL/USDC:USDC"]).toBeUndefined()
  })

  it("adds derive option with side and notional into target and staged trades", async () => {
    vi.mocked(useWallet).mockReturnValue({
      networkMode: () => "testnet",
      isConnected: () => true,
      isHyperliquidConnected: () => true,
      isDeriveConnected: () => true,
      isDeriveLocked: () => false,
    } as ReturnType<typeof useWallet>)

    vi.mocked(useDeriveAccountSnapshot).mockReturnValue({
      data: {
        deriveWallet: "0xabc",
        subaccountIds: [],
        subaccounts: [],
      },
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveAccountSnapshot>)

    vi.mocked(useDeriveBalance).mockReturnValue({
      data: {
        accountValue: 0,
        positionsValue: 0,
        collateralsValue: 0,
        totals: {},
      },
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDeriveBalance>)

    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    const instrument = "BTC-20260829-100000-P"
    result.handleAddToken(instrument, "option", "derive", {
      side: "sell",
      notional: 250,
    })

    expect(result.targetPortfolio[instrument]).toEqual({
      kind: "option",
      venue: "derive",
      symbol: instrument,
      side: "sell",
      notional: 250,
      contracts: 0,
      markPrice: 0,
      entryPrice: 0,
    })

    await waitFor(() => {
      expect(
        result.stagedTrades.some(trade => trade.underlying === instrument),
      ).toBe(true)
    })

    const staged = result.stagedTrades.find(
      trade => trade.underlying === instrument,
    )
    expect(staged?.side).toBe("sell")
    expect(staged?.notional).toBe(250)
    expect(staged?.kind).toBe("option")
    expect(staged?.venue).toBe("derive")
  })

  it("clamps per-symbol leverage to max from leverage limits", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toContain("BTC/USDC:USDC")
    })

    result.handleLeverageChange("BTC/USDC:USDC", 999)
    expect(result.targetPortfolio["BTC/USDC:USDC"]).toMatchObject({
      kind: "perp",
      leverage: 5,
    })
  })

  it("builds staged trades from diff after target changes", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    result.handleNotionalChange("BTC/USDC:USDC", 700)

    await waitFor(() => {
      expect(result.stagedTrades.length).toBeGreaterThan(0)
    })

    expect(result.stagedTrades[0]?.underlying).toBe("BTC/USDC:USDC")
  })

  it("keeps allocation at 100% when raising one position notional", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(result.targetTotalNotional).toBe(1000)
    })

    result.handleNotionalChange("BTC/USDC:USDC", 700)

    expect(result.targetPortfolio["BTC/USDC:USDC"]?.notional).toBe(700)
    expect(result.targetTotalNotional).toBe(1100)
    expect(result.targetAllocationPercent).toBeCloseTo(100, 5)
  })

  it("does not double-count a notional bump when total is written absolutely", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(result.targetTotalNotional).toBe(1000)
    })

    result.handleNotionalChange("BTC/USDC:USDC", 700)
    // Second call with the same value must be a no-op on the budget.
    result.handleNotionalChange("BTC/USDC:USDC", 700)

    expect(result.targetTotalNotional).toBe(1100)
    expect(result.targetAllocationPercent).toBeCloseTo(100, 5)
  })

  it("blocks submit in non-precise mode when delta is below minimum", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toContain("BTC/USDC:USDC")
    })

    result.handleNotionalChange("BTC/USDC:USDC", 605)
    await waitFor(() => {
      expect(result.symbolsDeltaBelowMinimum).toContain("BTC/USDC:USDC")
    })

    expect(result.canSubmit).toBe(false)
  })

  it("allows submit in precise mode for small deltas", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toContain("BTC/USDC:USDC")
    })

    result.setIsPrecise(true)

    result.handleNotionalChange("BTC/USDC:USDC", 605)
    await waitFor(() => {
      expect(result.symbolsDeltaBelowMinimum).toContain("BTC/USDC:USDC")
    })

    expect(result.canSubmit).toBe(true)
  })

  it("allows submitting a full close to cash", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    result.setManualWeightEntry(true)
    result.handleWeightChange("BTC/USDC:USDC", 0)
    result.handleWeightChange("ETH/USDC:USDC", 0)

    expect(result.targetAllocationPercent).toBe(0)
    expect(result.symbolsBelowMinimum).toEqual([])
    expect(result.symbolsDeltaBelowMinimum).toEqual([])
    expect(result.canSubmit).toBe(true)

    result.handleRebalancePositions()

    expect(mutateAsync).toHaveBeenCalledWith({
      actions: [
        {
          kind: "close",
          symbol: "BTC/USDC:USDC",
          side: "buy",
          positionKind: "perp",
          venue: "hyperliquid",
        },
        {
          kind: "close",
          symbol: "ETH/USDC:USDC",
          side: "buy",
          positionKind: "perp",
          venue: "hyperliquid",
        },
      ],
    })

    await waitFor(() => {
      expect(refetchPositions).toHaveBeenCalled()
      expect(result.isRebalancing).toBe(false)
    })
  })

  it("blocks submit when target allocation is under 100%", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(result.targetTotalNotional).toBe(1000)
    })

    result.setManualWeightEntry(true)
    result.handleWeightChange("BTC/USDC:USDC", 40)
    // ETH stays at 400 -> 40%; unused capacity leaves allocation at 80%.

    expect(result.targetAllocationPercent).toBeCloseTo(80, 5)
    expect(result.canSubmit).toBe(false)
  })

  it("allows full close when every target position is dust", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    result.handleNotionalChange("BTC/USDC:USDC", 0.006)
    result.handleNotionalChange("ETH/USDC:USDC", 0.006)

    expect(result.symbolsBelowMinimum).toEqual([])
    expect(result.symbolsDeltaBelowMinimum).toEqual([])
    expect(result.canSubmit).toBe(true)
  })

  it("redistributes other positions when weight redistribution is enabled", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    const beforeEth = result.targetPortfolio["ETH/USDC:USDC"]?.notional ?? 0
    result.handleWeightChange("BTC/USDC:USDC", 80)
    const afterEth = result.targetPortfolio["ETH/USDC:USDC"]?.notional ?? 0

    expect(afterEth).toBeLessThan(beforeEth)
    expect(result.targetPortfolio["BTC/USDC:USDC"]?.notional).toBeCloseTo(
      800,
      3,
    )
  })

  it("clears readonly btc addresses when resetting for network change", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    result.resetPortfolioStateForNetworkChange()

    expect(readonlyPortfolioActions.clearAddresses).toHaveBeenCalledOnce()
  })

  it("clears readonly btc addresses when disconnecting", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    result.handleDisconnect()

    expect(readonlyPortfolioActions.clearAddresses).toHaveBeenCalledOnce()
  })

  it("submits rebalance payload with actions; precise toggle shapes diff not the API body", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toContain("BTC/USDC:USDC")
    })

    result.setIsPrecise(true)
    result.setManualWeightEntry(true)

    result.handleNotionalChange("BTC/USDC:USDC", 700)
    result.handleRebalancePositions()

    expect(mutateAsync).toHaveBeenCalledWith({
      actions: [
        expect.objectContaining({
          kind: "rebalance",
          symbol: "BTC/USDC:USDC",
          signedNotionalDelta: 100,
          leverage: 2,
          leverageChanged: false,
          positionKind: "perp",
          venue: "hyperliquid",
        }),
      ],
    })

    await waitFor(() => {
      expect(refetchPositions).toHaveBeenCalled()
      expect(result.isRebalancing).toBe(false)
    })
  })

  it("clears working and timed_out staged trades and keeps failed order errors", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    // Generate rebalance actions (not close) for both symbols.
    result.handleNotionalChange("BTC/USDC:USDC", 700)
    result.handleNotionalChange("ETH/USDC:USDC", 300)

    await waitFor(() => {
      expect(result.stagedTrades.length).toBeGreaterThan(0)
    })

    settledOrders = [
      {
        symbol: "BTC/USDC:USDC",
        side: "buy",
        status: "working",
      },
      {
        symbol: "ETH/USDC:USDC",
        side: "sell",
        status: "failed",
        message: "Order rejected: below minimum notional",
      },
    ]

    result.handleRebalancePositions()

    await waitFor(() => {
      expect(refetchPositions).toHaveBeenCalled()
      expect(result.isRebalancing).toBe(false)
    })

    expect(result.errorsBySymbol["BTC/USDC:USDC"]).toBeUndefined()
    expect(result.errorsBySymbol["ETH/USDC:USDC"]).toBe(
      "Order rejected: below minimum notional",
    )

    const btcTrade = result.stagedTrades.find(
      trade => trade.underlying === "BTC/USDC:USDC",
    )
    const ethTrade = result.stagedTrades.find(
      trade => trade.underlying === "ETH/USDC:USDC",
    )

    expect(btcTrade).toBeUndefined()
    expect(ethTrade).toBeDefined()
    expect(ethTrade?.orderError).toBe("Order rejected: below minimum notional")

    expect(consoleWarn).toHaveBeenCalledWith(
      "rebalance orders accepted on exchange; open orders left resting, staged cleared",
    )
  })

  it.each(["timed_out", "working", "filled"] as const)(
    "clears %s targets and preserves failures when the positions refresh fails",
    async status => {
      const base = vi.mocked(useHyperliquidPositions)()
      const [positions, setPositions] = createSignal(exchangePositions)
      const [refreshFailed, setRefreshFailed] = createSignal(false)
      vi.mocked(useHyperliquidPositions).mockReturnValue({
        ...base,
        get data() {
          return positions()
        },
        get isError() {
          return refreshFailed()
        },
      } as ReturnType<typeof useHyperliquidPositions>)
      const { result } = renderHook(() => usePortfolioState(), {
        wrapper: createWrapper(),
      })
      await waitFor(() => {
        expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
      })
      const symbol = "BTC/USDC:USDC"
      const accepted = "ETH/USDC:USDC"
      result.setIsPrecise(true)
      result.handleNotionalChange(symbol, 605)
      result.handleNotionalChange(accepted, 500)
      settledOrders = [
        // One precise rebalance can produce two results for the same symbol.
        { symbol, side: "sell", status: "filled" },
        { symbol, side: "buy", status: "failed" },
        { symbol: accepted, side: "buy", status },
      ]
      refetchPositions.mockImplementationOnce(async () => {
        setRefreshFailed(true)
        return { isError: true, data: exchangePositions }
      })
      result.handleRebalancePositions()
      await waitFor(() => {
        expect(result.errorsBySymbol[symbol]).toBe("Order was not filled")
      })
      expect(result.stagedTrades.map(trade => trade.underlying)).toEqual([
        symbol,
      ])
      expect(result.targetPortfolio[accepted]?.notional).toBe(400)
      expect(result.targetPortfolio[symbol]?.notional).toBe(605)
      expect(
        result.stagedTrades.find(trade => trade.underlying === symbol)
          ?.orderError,
      ).toBe("Order was not filled")
      expect(result.sizingBlocked).toBe(true)
      setPositions({
        ...exchangePositions,
        positions: exchangePositions.positions.map(position => ({
          ...position,
          notional: position.symbol === accepted ? 450 : 589,
        })),
        totalNotional: 1039,
      })
      setRefreshFailed(false)
      await waitFor(() => {
        expect(result.targetPortfolio[accepted]?.notional).toBe(450)
      })
      expect(result.stagedTrades.map(trade => trade.underlying)).toEqual([
        symbol,
      ])
      expect(result.targetPortfolio[symbol]?.notional).toBe(605)
      expect(result.stagedTrades[0]?.notional).toBe(16)
    },
  )

  it.each([
    { status: "working", refresh: "failed" },
    { status: "timed_out", refresh: "failed" },
    { status: "working", refresh: "succeeded" },
    { status: "timed_out", refresh: "succeeded" },
  ] as const)(
    "does not repeat a $status leg when its paired order failed and refresh $refresh",
    async ({ status, refresh }) => {
      const { result } = renderHook(() => usePortfolioState(), {
        wrapper: createWrapper(),
      })
      const symbol = "BTC/USDC:USDC"
      await waitFor(() => {
        expect(result.currentPortfolio[symbol]?.notional).toBe(600)
      })
      result.setIsPrecise(true)
      result.handleNotionalChange(symbol, 605)
      settledOrders = [
        { symbol, side: "sell", status: "failed" },
        { symbol, side: "buy", status },
      ]
      refetchPositions.mockResolvedValueOnce({
        isError: refresh === "failed",
        data: exchangePositions,
      })
      result.handleRebalancePositions()
      await waitFor(() => {
        expect(result.errorsBySymbol[symbol]).toContain("Order was not filled")
      })
      expect(result.stagedTrades).toHaveLength(0)
      result.handleRebalancePositions()
      expect(mutateAsync).toHaveBeenCalledTimes(1)
    },
  )

  it("restores an accepted close without sharing its editable row with the live position", async () => {
    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })
    const symbol = "BTC/USDC:USDC"
    await waitFor(() => {
      expect(result.currentPortfolio[symbol]?.notional).toBe(600)
    })
    result.handleRemoveToken(symbol)
    settledOrders = [{ symbol, side: "sell", status: "working" }]
    refetchPositions.mockResolvedValueOnce({
      isError: true,
      data: exchangePositions,
    })
    result.handleRebalancePositions()
    await waitFor(() => {
      expect(refetchPositions).toHaveBeenCalled()
    })
    await waitFor(() => {
      expect(result.targetPortfolio[symbol]?.notional).toBe(600)
    })
    result.handleNotionalChange(symbol, 650)
    expect(result.targetPortfolio[symbol]?.notional).toBe(650)
    expect(result.currentPortfolio[symbol]?.notional).toBe(600)
  })

  it("clears an existing symbol rebalance error when handlers change side, leverage, notional, or weight", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const { result } = renderHook(() => usePortfolioState(), {
      wrapper: createWrapper(),
    })

    await waitFor(() => {
      expect(Object.keys(result.targetPortfolio)).toHaveLength(2)
    })

    // Generate a rebalance action for BTC.
    result.handleNotionalChange("BTC/USDC:USDC", 700)

    await waitFor(() => {
      expect(
        result.stagedTrades.some(t => t.underlying === "BTC/USDC:USDC"),
      ).toBe(true)
    })

    const repopulateBtcError = async () => {
      settledOrders = [
        {
          symbol: "BTC/USDC:USDC",
          side: "buy",
          status: "failed",
        },
      ]
      result.handleRebalancePositions()

      await waitFor(() => {
        expect(result.errorsBySymbol["BTC/USDC:USDC"]).toBe(
          "Order was not filled",
        )
        const btcTrade = result.stagedTrades.find(
          trade => trade.underlying === "BTC/USDC:USDC",
        )
        expect(btcTrade).toBeDefined()
        expect(btcTrade?.orderError).toBe("Order was not filled")
        expect(result.isRebalancing).toBe(false)
      })
    }

    await repopulateBtcError()

    result.handleSideChange("BTC/USDC:USDC", "sell")
    await waitFor(() => {
      expect(result.errorsBySymbol["BTC/USDC:USDC"]).toBeUndefined()
      const btcTrade = result.stagedTrades.find(
        trade => trade.underlying === "BTC/USDC:USDC",
      )
      expect(btcTrade).toBeDefined()
      expect(btcTrade?.orderError).toBeUndefined()
    })

    await repopulateBtcError()

    result.handleLeverageChange("BTC/USDC:USDC", 4)
    await waitFor(() => {
      expect(result.errorsBySymbol["BTC/USDC:USDC"]).toBeUndefined()
      const btcTrade = result.stagedTrades.find(
        trade => trade.underlying === "BTC/USDC:USDC",
      )
      expect(btcTrade).toBeDefined()
      expect(btcTrade?.orderError).toBeUndefined()
    })

    await repopulateBtcError()

    result.handleNotionalChange("BTC/USDC:USDC", 710)
    await waitFor(() => {
      expect(result.errorsBySymbol["BTC/USDC:USDC"]).toBeUndefined()
      const btcTrade = result.stagedTrades.find(
        trade => trade.underlying === "BTC/USDC:USDC",
      )
      expect(btcTrade).toBeDefined()
      expect(btcTrade?.orderError).toBeUndefined()
    })

    await repopulateBtcError()

    result.handleWeightChange("BTC/USDC:USDC", 80)
    await waitFor(() => {
      expect(result.errorsBySymbol["BTC/USDC:USDC"]).toBeUndefined()
      const btcTrade = result.stagedTrades.find(
        trade => trade.underlying === "BTC/USDC:USDC",
      )
      expect(btcTrade).toBeDefined()
      expect(btcTrade?.orderError).toBeUndefined()
    })

    const unexpectedWarns = consoleWarn.mock.calls.filter(
      ([message]) =>
        message !== "rebalance finalize: non-filled orders kept staged target",
    )
    expect(unexpectedWarns).toEqual([])
  })
})
