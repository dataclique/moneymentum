import { createSignal, onCleanup } from "solid-js"
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"

export const createConfirmation = () => {
  const [pending, setPending] = createSignal<{
    action: string
    message: string
    resolve: (answer: boolean) => void
  }>()
  const finish = (answer: boolean) => {
    pending()?.resolve(answer)
    setPending(undefined)
  }
  onCleanup(() => {
    finish(false)
  })
  const ask = (message: string, action = "Replace draft") =>
    new Promise<boolean>(resolve => setPending({ message, action, resolve }))
  const Confirmation = () => (
    <Dialog
      open={!!pending()}
      onOpenChange={open => {
        if (!open) finish(false)
      }}
    >
      <DialogContent class="max-w-sm">
        <DialogTitle>{pending()?.action}</DialogTitle>
        <DialogDescription class="max-h-[55vh] overflow-y-auto whitespace-pre-line tabular-nums">
          {pending()?.message}
        </DialogDescription>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              finish(false)
            }}
          >
            Cancel
          </Button>
          <Button
            onClick={() => {
              finish(true)
            }}
          >
            {pending()?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { ask, Confirmation }
}
