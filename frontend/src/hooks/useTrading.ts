import { loadExposure, type Exposure } from "@/pages/Portfolio/exposure"
import * as Effect from "effect/Effect"
import { createMemo, onCleanup } from "solid-js"
import { useQuery, useMutation, useQueryClient } from "@tanstack/solid-query"
import { useWallet } from "./useWallet"
import type {
  OrderResult,
  CurrentPosition,
  OrderSide,
} from "@/services/hyperliquid-client"
import {
  fetchHyperliquidMarkets,
  millisecondsUntilNextUtcMidnight,
  type HyperliquidMarketsResponse,
  type LeverageLimit,
} from "@/services/hyperliquid-markets"
import * as Hyperliquid from "@/services/hyperliquid"
import {
  cancelDeriveOrder,
  fetchDeriveAccountSnapshot,
  fetchDeriveBalance,
  fetchDeriveOpenOrders,
  placeAndMonitorDeriveOrders,
  requireDeriveSessionWithSubaccount,
  type DeriveApiOrder,
  type DeriveBatchOrderRequest,
  type DerivePlaceOrdersResult,
  type DeriveSessionCredentials,
} from "@/services/derive/index"
import type { RebalanceAction } from "@/pages/Portfolio/hooks/portfolioRebalancer"

export type {
  OrderSide,
  OrderResult,
  CurrentPosition,
  LeverageLimit,
  HyperliquidMarketsResponse,
  DerivePlaceOrdersResult,
}

const QUERY_KEYS = {
  balance: ["hyperliquid", "balance"],
  accountSummary: ["hyperliquid", "account-summary"],
  positions: ["hyperliquid", "positions"],
  markets: ["hyperliquid", "markets"],
  fundingRates: ["hyperliquid", "funding-rates"],
  deriveBalance: ["derive", "balance"],
  deriveAccount: ["derive", "account"],
  deriveOpenOrders: ["derive", "open-orders"],
} as const

const DATA_STALE_TIME_MS = 30_000

export const useHyperliquidClient = () => {
  const { client, credentials, networkMode, isHyperliquidConnected } =
    useWallet()
  return {
    client,
    credentials,
    isConnected: isHyperliquidConnected,
    networkMode,
  }
}

export const useHyperliquidMarkets = () => {
  const { networkMode } = useHyperliquidClient()
  const network = createMemo(() => networkMode())

  return useQuery(() => {
    const marketsCacheDurationMs = millisecondsUntilNextUtcMidnight()

    return {
      queryKey: [...QUERY_KEYS.markets, network()],
      queryFn: ({ signal }) =>
        Effect.runPromise(fetchHyperliquidMarkets(network(), signal)),
      staleTime: marketsCacheDurationMs,
      gcTime: marketsCacheDurationMs,
    }
  })
}

export const useHyperliquidBalance = () => {
  const { client, credentials, networkMode, isConnected } =
    useHyperliquidClient()

  return useQuery(() => ({
    queryKey: [
      ...QUERY_KEYS.balance,
      credentials()?.accountAddress,
      networkMode(),
    ],
    queryFn: () => Effect.runPromise(Hyperliquid.getBalance(client())),
    enabled: isConnected() && client() !== null,
    staleTime: Infinity,
  }))
}

export interface AccountSummary {
  accountValue: number
  totalNotionalPosition: number
  withdrawable: number
  crossAccountLeverage: number
}

export const useHyperliquidAccountSummary = () => {
  const { client, credentials, networkMode, isConnected } =
    useHyperliquidClient()

  return useQuery(() => ({
    queryKey: [
      ...QUERY_KEYS.accountSummary,
      credentials()?.accountAddress,
      networkMode(),
    ],
    queryFn: (): Promise<AccountSummary> =>
      Effect.runPromise(
        Hyperliquid.getAccountSummary(client()).pipe(
          Effect.map(summary => {
            const crossAccountLeverage =
              summary.accountValue > 0
                ? summary.totalNotionalPosition / summary.accountValue
                : 0
            return { ...summary, crossAccountLeverage }
          }),
        ),
      ),
    enabled: isConnected() && client() !== null,
    staleTime: DATA_STALE_TIME_MS,
  }))
}

const nativePortfolio = (book: Exposure) => {
  const native = book.rows.filter(row => !row.dex)
  const totalNotional = native.reduce((sum, row) => sum + Math.abs(row.usd), 0)
  const positions = native.map(row => ({
    symbol: row.coin.toUpperCase() + "/USDC:USDC",
    side: row.usd > 0 ? ("buy" as const) : ("sell" as const),
    leverage: row.leverage,
    notional: Math.abs(row.usd),
    percentage:
      totalNotional > 0 ? (Math.abs(row.usd) * 100) / totalNotional : 0,
  }))
  return { book, positions, totalNotional }
}

export const useHyperliquidPositions = () => {
  const { credentials, mainAddress, networkMode, isHyperliquidConnected } =
    useWallet()
  return useQuery(() => {
    const user = credentials()?.accountAddress ?? mainAddress()
    const network = networkMode()
    return {
      queryKey: [...QUERY_KEYS.positions, user, network],
      enabled: isHyperliquidConnected() && !!user,
      staleTime: DATA_STALE_TIME_MS,
      refetchInterval: 60000,
      retry: 1,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        Effect.runPromise(
          Effect.gen(function* () {
            if (!user) {
              return yield* Effect.fail(new Hyperliquid.WalletNotConnected())
            }

            const snapshot = yield* loadExposure(user, network, signal)
            return nativePortfolio(snapshot)
          }),
        ),
    }
  })
}

export const useHyperliquidTickers = () => {
  const marketsQuery = useHyperliquidMarkets()
  const tickers = createMemo(() => marketsQuery.data?.tickers)

  return {
    get data() {
      return tickers()
    },
    get isLoading() {
      return marketsQuery.isLoading
    },
    get isSuccess() {
      return marketsQuery.isSuccess
    },
    get isError() {
      return marketsQuery.isError
    },
    get error() {
      return marketsQuery.error
    },
  }
}

export const useHyperliquidLeverageLimits = () => {
  const marketsQuery = useHyperliquidMarkets()
  const leverageLimits = createMemo(() => marketsQuery.data?.leverageLimits)

  return {
    get data() {
      return leverageLimits()
    },
    get isLoading() {
      return marketsQuery.isLoading
    },
    get isSuccess() {
      return marketsQuery.isSuccess
    },
    get isError() {
      return marketsQuery.isError
    },
    get error() {
      return marketsQuery.error
    },
  }
}

export const useHyperliquidFundingRates = () => {
  const { client, networkMode, isConnected } = useHyperliquidClient()

  return useQuery(() => ({
    queryKey: [...QUERY_KEYS.fundingRates, networkMode()],
    queryFn: () => Effect.runPromise(Hyperliquid.getFundingRates(client())),
    enabled: isConnected() && client() !== null,
    staleTime: DATA_STALE_TIME_MS,
  }))
}

export interface RebalanceParams {
  actions: RebalanceAction[]
}

export const useRebalanceHyperliquidPositions = () => {
  const { client } = useHyperliquidClient()

  return useMutation(() => ({
    mutationFn: (params: RebalanceParams) =>
      Effect.runPromise(
        Hyperliquid.rebalancePositions(client(), params.actions),
      ),
    // Portfolio `finalizeRebalance` owns post-trade refresh. Invalidating here
    // races that settle and can briefly reapply a stale snapshot.
  }))
}

export interface DeriveRebalanceParams {
  requests: DeriveBatchOrderRequest[]
}

const sameDeriveSession = (
  left: DeriveSessionCredentials,
  right: DeriveSessionCredentials | null,
): boolean =>
  right !== null &&
  left.deriveWallet === right.deriveWallet &&
  left.sessionAddress === right.sessionAddress &&
  left.sessionPrivateKey === right.sessionPrivateKey &&
  left.networkMode === right.networkMode &&
  left.subaccountId === right.subaccountId

/**
 * Place + monitor Derive limit orders (same path as the Derive Test trading
 * tab). Callers map portfolio actions to requests before mutate.
 *
 * Stops further submissions when the Derive session, subaccount, network,
 * hosting provider, or Hyperliquid main address changes mid-batch, retaining
 * any already-accepted prefix as `terminal: "cancelled"`.
 */
export const useRebalanceDerivePositions = () => {
  const session = useDeriveSessionCredentials()
  const { mainAddress } = useWallet()
  const queryClient = useQueryClient()
  const activeBatchLifetimes = new Set<{ current: boolean }>()

  onCleanup(() => {
    for (const lifetime of activeBatchLifetimes) {
      lifetime.current = false
    }
    activeBatchLifetimes.clear()
  })

  return useMutation(() => ({
    mutationFn: (
      params: DeriveRebalanceParams,
    ): Promise<DerivePlaceOrdersResult> => {
      if (params.requests.length === 0) {
        return Promise.resolve([] as OrderResult[])
      }

      const initiatingSession = session()
      const initiatingMainAddress = mainAddress()
      const batchLifetime = { current: true }
      activeBatchLifetimes.add(batchLifetime)

      return Effect.runPromise(
        requireDeriveSessionWithSubaccount(initiatingSession).pipe(
          Effect.flatMap(credentials =>
            placeAndMonitorDeriveOrders(credentials, params.requests, {
              isSessionCurrent: () =>
                batchLifetime.current &&
                sameDeriveSession(credentials, session()) &&
                (initiatingMainAddress === null
                  ? mainAddress() === null
                  : mainAddress()?.toLowerCase() ===
                    initiatingMainAddress.toLowerCase()),
            }),
          ),
        ),
      ).finally(() => {
        activeBatchLifetimes.delete(batchLifetime)
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.deriveOpenOrders,
      })
    },
  }))
}

export const formatUsdBalance = (value: number): string =>
  value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

export const useWalletSettings = () => {
  const {
    credentials,
    mainAddress,
    deriveCredentials,
    storedDeriveWallet,
    networkMode,
    isConnected,
    isHyperliquidConnected,
    isDeriveConnected,
    hasStoredSession,
    hasStoredDeriveSession,
    canTrade,
  } = useWallet()

  const hyperliquidSummary = useHyperliquidAccountSummary()
  const deriveBalance = useDeriveBalance()

  const data = createMemo(() => {
    const hyperliquidAddress =
      credentials()?.accountAddress ?? mainAddress() ?? null
    const deriveAddress =
      deriveCredentials()?.deriveWallet ?? storedDeriveWallet()

    return {
      isTestnet: networkMode() === "testnet",
      venues: [
        {
          id: "hyperliquid" as const,
          connected: isHyperliquidConnected(),
          address: hyperliquidAddress,
          balanceUsd: isHyperliquidConnected()
            ? (hyperliquidSummary.data?.accountValue ?? null)
            : null,
          canRevoke:
            isHyperliquidConnected() && (hasStoredSession() || canTrade()),
        },
        {
          id: "derive" as const,
          connected: isDeriveConnected(),
          address: deriveAddress,
          balanceUsd: isDeriveConnected()
            ? (deriveBalance.data?.accountValue ?? null)
            : null,
          canRevoke: false,
        },
      ],
    }
  })

  return {
    data,
    isConnected,
    isHyperliquidConnected,
    isDeriveConnected,
    hasStoredDeriveSession,
  }
}

export const useDeriveSessionCredentials = () => {
  const { deriveCredentials, networkMode } = useWallet()

  const sessionCredentials = createMemo((): DeriveSessionCredentials | null => {
    const unlocked = deriveCredentials()
    if (unlocked === null) {
      return null
    }
    if (unlocked.networkMode !== networkMode()) {
      return null
    }

    return {
      deriveWallet: unlocked.deriveWallet,
      sessionAddress: unlocked.sessionAddress,
      sessionPrivateKey: unlocked.sessionPrivateKey,
      networkMode: unlocked.networkMode,
      subaccountId: unlocked.subaccountId,
    }
  })

  return sessionCredentials
}

export const useDeriveBalance = () => {
  const session = useDeriveSessionCredentials()
  const { isDeriveConnected, isDeriveLocked } = useWallet()

  return useQuery(() => {
    const credentials = session()
    return {
      queryKey: [
        ...QUERY_KEYS.deriveBalance,
        credentials?.deriveWallet,
        credentials?.subaccountId,
        credentials?.networkMode,
      ],
      queryFn: () => Effect.runPromise(fetchDeriveBalance(credentials)),
      enabled: isDeriveConnected() && !isDeriveLocked() && credentials !== null,
      staleTime: DATA_STALE_TIME_MS,
    }
  })
}

export const useDeriveAccountSnapshot = () => {
  const session = useDeriveSessionCredentials()
  const { isDeriveConnected, isDeriveLocked } = useWallet()

  return useQuery(() => {
    const credentials = session()
    // Always list every subaccount for the picker; selected id only filters balance.
    const listCredentials =
      credentials === null
        ? null
        : {
            ...credentials,
            subaccountId: null,
          }
    return {
      queryKey: [
        ...QUERY_KEYS.deriveAccount,
        listCredentials?.deriveWallet,
        listCredentials?.networkMode,
      ],
      queryFn: () =>
        Effect.runPromise(fetchDeriveAccountSnapshot(listCredentials)),
      enabled:
        isDeriveConnected() && !isDeriveLocked() && listCredentials !== null,
      staleTime: DATA_STALE_TIME_MS,
    }
  })
}

/** Refresh account projections while orders rest, including final disappearance. */
export const useDeriveOpenOrders = () => {
  const session = useDeriveSessionCredentials()
  const { isDeriveConnected, isDeriveLocked } = useWallet()
  const queryClient = useQueryClient()

  return useQuery(() => {
    const credentials = session()
    const canFetch =
      isDeriveConnected() &&
      !isDeriveLocked() &&
      credentials !== null &&
      credentials.subaccountId !== null

    const queryKey = [
      ...QUERY_KEYS.deriveOpenOrders,
      credentials?.sessionAddress ?? null,
      credentials?.subaccountId ?? null,
      credentials?.networkMode ?? null,
    ] as const

    return {
      queryKey,
      queryFn: async () => {
        // Re-read session at fetch time -- refetch() ignores `enabled`.
        const initiatingSession = session()
        const orders = await Effect.runPromise(
          requireDeriveSessionWithSubaccount(initiatingSession).pipe(
            Effect.flatMap(credentials => fetchDeriveOpenOrders(credentials)),
          ),
        )
        const previousOrders =
          queryClient.getQueryData<DeriveApiOrder[]>(queryKey)
        const hadOpenOrders =
          previousOrders !== undefined && previousOrders.length > 0

        if (
          initiatingSession !== null &&
          session() === initiatingSession &&
          (orders.length > 0 || hadOpenOrders)
        ) {
          await Promise.all([
            queryClient.invalidateQueries({
              queryKey: [
                ...QUERY_KEYS.deriveBalance,
                initiatingSession.deriveWallet,
                initiatingSession.subaccountId,
                initiatingSession.networkMode,
              ],
              exact: true,
            }),
            queryClient.invalidateQueries({
              queryKey: [
                ...QUERY_KEYS.deriveAccount,
                initiatingSession.deriveWallet,
                initiatingSession.networkMode,
              ],
              exact: true,
            }),
          ])
          console.debug(
            "[derive] account query refresh settled after order snapshot",
            {
              openOrderCount: orders.length,
            },
          )
        }
        return orders
      },
      enabled: canFetch,
      staleTime: DATA_STALE_TIME_MS,
      // Refresh cadence is owned by DeriveOpenOrdersPanel's timer ring.
      refetchInterval: false,
    }
  })
}

export const useCancelDeriveOrder = () => {
  const session = useDeriveSessionCredentials()
  const queryClient = useQueryClient()

  return useMutation(() => ({
    mutationFn: (params: { id: string; symbol: string }) =>
      Effect.runPromise(
        requireDeriveSessionWithSubaccount(session()).pipe(
          Effect.flatMap(credentials => cancelDeriveOrder(credentials, params)),
        ),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.deriveOpenOrders,
      })
    },
  }))
}

export const useFullVenueRefresh = () => {
  const queryClient = useQueryClient()

  return () => {
    void queryClient.invalidateQueries({ queryKey: ["hyperliquid"] })
    void queryClient.invalidateQueries({ queryKey: ["derive"] })
  }
}

export const useSwitchNetwork = () => {
  const { setNetworkMode } = useWallet()
  const queryClient = useQueryClient()

  return useMutation(() => ({
    mutationFn: async (network: "testnet" | "mainnet") => {
      await queryClient.cancelQueries({ queryKey: ["hyperliquid"] })
      await queryClient.cancelQueries({ queryKey: ["derive"] })
      setNetworkMode(network)
      await queryClient.invalidateQueries({ queryKey: ["hyperliquid"] })
      await queryClient.invalidateQueries({ queryKey: ["derive"] })
      return network
    },
  }))
}
