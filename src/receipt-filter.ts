import type { AuditReceipt } from './domain/receipt'

export function filterReceipts(receipts: readonly AuditReceipt[], query: string, status: string) {
  const term = query.trim().toLowerCase()
  const byPosition = /^#\d+$/.test(term)

  // The export uses append order. Assign positions before filtering or reversing.
  return receipts
    .map((receipt, index) => ({ receipt, position: index + 1 }))
    .filter(({ receipt, position }) => {
      if (status && receipt.status !== status) return false
      if (!term) return true
      if (byPosition) return term === `#${position}`

      const { action, reason } = receipt
      const description = 'intentNote' in action ? action.intentNote : action.resource
      return description.toLowerCase().includes(term) || reason.toLowerCase().includes(term)
    })
    .reverse()
}
