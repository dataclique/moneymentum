import * as S from "effect/Schema"
import { stringToHex } from "viem"
import {
  ensureEvmAppKit,
  readConnectedEip1193Provider,
} from "@/reown/evmAppKit"
import { post } from "./gateway"
import { book, type Book } from "./model"
export const session = S.Struct({ wallet: S.String, token: S.String })
export type Session = typeof session.Type
export const signIn = async (wallet: string) => {
  const modal = await ensureEvmAppKit()
  if (!modal) throw Error("Wallet connection is not configured.")
  const provider = readConnectedEip1193Provider(modal)
  if (!provider) {
    throw Error("Wallet disconnected. Connect your wallet again.")
  }
  const [address] = await provider.request({ method: "eth_accounts" })
  if (typeof address !== "string") throw Error("Connect a wallet first.")
  if (address.toLowerCase() !== wallet) {
    throw Error("Wallet changed. Reconnect to continue.")
  }
  const chain = Number(await provider.request({ method: "eth_chainId" }))
  const { message } = S.decodeUnknownSync(S.Struct({ message: S.String }))(
    await post("challenge", { address, chain }),
  )
  if (
    !message.startsWith(
      location.host + " wants you to sign in with your Ethereum account:",
    ) ||
    !message.toLowerCase().includes(address.toLowerCase())
  ) {
    throw Error("Sign-in request mismatch.")
  }
  const signature = await provider.request({
    method: "personal_sign",
    params: [stringToHex(message), address],
  })
  return S.decodeUnknownSync(session)(
    await post("login", { message, signature }),
  )
}
export const sync = async (
  user: Session,
  update?: { revision: number; book: Book },
) => {
  const result = S.decodeUnknownSync(
    S.Struct({ revision: S.Number, book: S.NullOr(book), wallet: S.String }),
  )(await post("sync", update ?? null, user.token))
  if (result.wallet !== user.wallet) {
    throw Error("Wallet changed. Sign in again.")
  }
  return result
}
const key = "moneymentum.pear.pending"
const clientKey = "moneymentum.pear.client"
export const authorize = async (user: Session) => {
  const client =
    localStorage.getItem(clientKey) ??
    S.decodeUnknownSync(S.Struct({ client_id: S.String }))(
      await post("pear", { action: "register" }, user.token),
    ).client_id
  localStorage.setItem(clientKey, client)
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const state = crypto.randomUUID()
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  )
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "")
  sessionStorage.setItem(key, JSON.stringify({ user, client, verifier, state }))
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client,
    redirect_uri: location.origin + "/portfolio",
    scope: "mcp:read mcp:write",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  })
  location.assign(
    "https://pro-gateway.pearprotocol.io/authorize?" + query.toString(),
  )
}
export const callback = async () => {
  const query = new URLSearchParams(location.search)
  const raw = sessionStorage.getItem(key)
  if (!raw || !query.has("state")) return
  sessionStorage.removeItem(key)
  history.replaceState(history.state, "", location.pathname)
  const pending = S.decodeUnknownSync(
    S.parseJson(
      S.Struct({
        user: session,
        client: S.String,
        verifier: S.String,
        state: S.String,
      }),
    ),
  )(raw)
  const code = query.get("code")
  if (!code || pending.state !== query.get("state")) {
    throw Error("Pear authorization cancelled or invalid.")
  }
  const { user, client, verifier } = pending
  const result = S.decodeUnknownSync(S.Struct({ access_token: S.String }))(
    await post(
      "pear",
      { action: "exchange", code, client, verifier },
      user.token,
    ),
  )
  return { user, access: result.access_token }
}
