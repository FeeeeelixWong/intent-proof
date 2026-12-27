import {
  createReceipt,
  type AuditReceipt,
  type AuditReceiptInput,
} from './receipt'

type ReceiptInput = Omit<AuditReceiptInput, 'previousHash'>
type ReceiptFactory = typeof createReceipt

export function createReceiptAppender(
  onAppend: (receipt: AuditReceipt) => Promise<void> | void,
  factory: ReceiptFactory = createReceipt,
) {
  const committed: AuditReceipt[] = []
  let writeFailed = false
  let queue: Promise<void> = Promise.resolve()

  function appendReceipt(input: ReceiptInput): Promise<AuditReceipt> {
    const append = queue.then(async () => {
      const receipt = await factory({
        ...input,
        previousHash: committed.at(-1)?.hash ?? null,
      })
      await onAppend(receipt)
      committed.push(receipt)
      return receipt
    })

    queue = append.then(
      () => undefined,
      () => { writeFailed = true },
    )
    return append
  }

  // Register the read on the current tail before any later writer can run.
  // A failed write stops the next export. A retry reads only committed entries.
  function snapshot(): Promise<AuditReceipt[] | null> {
    return queue.then(() => {
      if (writeFailed) {
        writeFailed = false
        return null
      }
      return committed.slice()
    })
  }

  return Object.assign(appendReceipt, { snapshot })
}
