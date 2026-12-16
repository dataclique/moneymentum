import { createSignal, untrack, onCleanup, onMount } from "solid-js"
import {
  ensureEvmAppKit,
  readEvmAddressFromAccountState,
  readConnectedEip1193Provider,
} from "@/reown/evmAppKit"

// The wallet picker can replace the guest panel. Keep the click intent above
// the keyed panel, and consume it only in the panel for the connected address.
export const createWalletLink = () => {
  const [address, setAddress] = createSignal("")
  const [waiting, setWaiting] = createSignal(false)
  let disposed = false
  let closeTimer: ReturnType<typeof setTimeout> | undefined
  let offAccount: (() => void) | undefined
  let offProvider: (() => void) | undefined
  let offModal: (() => void) | undefined
  const cancel = () => {
    clearTimeout(closeTimer)
    setWaiting(false)
  }
  onCleanup(() => {
    disposed = true
    cancel()
    offAccount?.()
    offProvider?.()
    offModal?.()
  })
  onMount(() => {
    void ensureEvmAppKit()
      .then(modal => {
        if (!modal || disposed) return
        const update = (value?: string | null) => {
          setAddress(
            readConnectedEip1193Provider(modal)
              ? (value?.toLowerCase() ?? "")
              : "",
          )
        }
        update(modal.getAddress("eip155"))
        offAccount = modal.subscribeAccount(state => {
          update(readEvmAddressFromAccountState(state))
        }, "eip155")
        offProvider = modal.subscribeProviders(() => {
          update(modal.getAddress("eip155"))
        })
        offModal = modal.subscribeState(state => {
          if (!state.open && !untrack(address) && untrack(waiting)) {
            clearTimeout(closeTimer)
            closeTimer = setTimeout(() => {
              if (!modal.getAddress("eip155")) cancel()
            }, 500)
          }
        })
      })
      .catch(() => undefined)
  })
  const connect = async () => {
    const modal = await ensureEvmAppKit()
    if (!modal) throw Error("Wallet connection is not configured.")
    clearTimeout(closeTimer)
    setWaiting(true)
    try {
      await modal.open({ view: "Connect" })
    } catch (error) {
      cancel()
      throw error
    }
  }
  return { address, waiting, connect, cancel }
}
