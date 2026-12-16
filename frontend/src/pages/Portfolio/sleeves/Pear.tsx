import { createSignal, For, Show } from "solid-js"
import { gateway, fromSaved, type Catalog } from "./gateway"
import type { Sleeve } from "./model"
import { authorize, type Session } from "./auth"
type Api = ReturnType<typeof gateway>
export const Pear = (props: {
  user: Session
  access: string
  append: (s: Sleeve) => void
  run: (job: () => Promise<void>) => void
  busy: boolean
  onAccount: (id: string) => void
}) => {
  const [accounts, setAccounts] = createSignal<
    Awaited<ReturnType<Api["accounts"]>>
  >([])
  const [account, choose] = createSignal("")
  const [saved, setSaved] = createSignal<Awaited<ReturnType<Api["list"]>>>([])
  const [catalog, setCatalog] = createSignal<Catalog>([])
  const api = () => gateway(props.user.token, props.access, account())
  const importEntry = (entry: Awaited<ReturnType<Api["list"]>>[number]) => {
    const append = props.append
    const instruments = catalog()
    return () =>
      Promise.resolve().then(() => {
        append(fromSaved(entry, instruments))
      })
  }
  const connect = () => authorize(props.user)
  const load = async () => {
    setAccounts(await api().accounts())
    setCatalog(await api().catalog())
  }
  const list = async () => {
    setSaved(await api().list())
  }
  return (
    <div class="strip">
      <Show
        when={props.access}
        fallback={
          <>
            <button
              disabled={props.busy}
              onClick={() => {
                props.run(connect)
              }}
            >
              Connect Pear
            </button>
            <small>
              Pear’s write permission includes trading. This panel only saves
              templates.
            </small>
          </>
        }
      >
        <button
          disabled={props.busy}
          onClick={() => {
            props.run(load)
          }}
        >
          Load Pear accounts
        </button>
        <select
          aria-label="Pear account"
          disabled={props.busy}
          value={account()}
          onChange={e => {
            choose(e.currentTarget.value)
            setSaved([])
            props.onAccount(account())
          }}
        >
          <option value="">Choose account</option>
          <For each={accounts()}>
            {a => (
              <option value={a.id}>
                {a.alias} · {a.id.slice(-6)}
              </option>
            )}
          </For>
        </select>
        <button
          disabled={props.busy || !account()}
          onClick={() => {
            props.run(list)
          }}
        >
          Import from Pear
        </button>
        <For each={saved()}>
          {entry => (
            <button
              onClick={() => {
                props.run(importEntry(entry))
              }}
            >
              {entry.name}
            </button>
          )}
        </For>
      </Show>
    </div>
  )
}
