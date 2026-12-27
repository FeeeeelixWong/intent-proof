import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AuditReceipt } from './domain/receipt'
import { filterReceipts } from './receipt-filter'
import { ReceiptReview } from './ReceiptReview'

function draft(id: string, intentNote: string): AuditReceipt {
  return {
    id,
    action: { amountSol: 0, recipient: '', intentNote, network: 'sample' },
    agentId: 'demo',
    decision: 'BLOCK',
    reason: 'Recipient missing',
    schema: 'intentproof.audit-receipt.v1',
    status: 'blocked',
    timestamp: '2026-01-01T00:00:00.000Z',
    hash: 'sample',
    previousHash: null,
  }
}

const earlier = draft('a', 'Report for March')
const later = draft('b', 'Report for April')
const other: AuditReceipt = {
  ...draft('c', ''),
  status: 'failed',
  decision: 'DENY',
  reason: 'Unavailable',
  action: {
    kind: 'x402-payment',
    amount: '0',
    asset: 'sample',
    network: 'sample',
    payTo: 'example',
    resource: 'https://example.test/report',
  },
}
const receipts = Object.freeze([earlier, later, other])

describe('session receipt review', () => {
  it('combines the recorded status with a case-insensitive note, reason or resource search', () => {
    expect(filterReceipts(receipts, '  MARCH ', 'blocked')).toEqual([{ receipt: earlier, position: 1 }])
    expect(filterReceipts(receipts, 'missing', 'failed')).toEqual([])
    expect(filterReceipts(receipts, 'Unavailable', '')).toEqual([{ receipt: other, position: 3 }])
    expect(filterReceipts(receipts, 'example.test', 'failed')).toEqual([{ receipt: other, position: 3 }])
  })

  it('keeps original positions and newest-first order after an append without changing the input', () => {
    const appended = [...receipts, draft('d', 'Report for May')]
    const positions = filterReceipts(appended, 'report', 'blocked').map((row) => row.position)
    expect(positions).toEqual([4, 2, 1])
    expect(filterReceipts(receipts, ' ', '').map((row) => row.receipt)).toEqual([other, later, earlier])
    expect(appended[0]).toBe(earlier)
  })

  it('looks up an exact one-based export position, even with double-digit receipt numbers', () => {
    const rows = Array.from({ length: 11 }, (_, i) => draft(String(i), 'Review'))
    expect(filterReceipts(rows, '#1', '')).toEqual([{ receipt: rows[0], position: 1 }])
    expect(filterReceipts(rows, '#0', '')).toEqual([])
    expect(filterReceipts(rows, '#11', 'failed')).toEqual([])
  })

  it('names each disclosure, renders literal notes and resources, and labels the result count', () => {
    const html = renderToStaticMarkup(
      <ReceiptReview receipts={[draft('d', '<example>'), other]}>{() => null}</ReceiptReview>,
    )
    expect(html).toContain('role="status"')
    expect(html).toContain('Showing 2 of 2')
    expect(html).toContain('<summary>Review receipt #1</summary>')
    expect(html).toContain('<summary>Review receipt #2</summary>')
    expect(html).toContain('&lt;example&gt;')
    expect(html).toContain('https://example.test/report')
    expect(html).toContain('Recipient missing')
    expect(html).toContain(earlier.timestamp)
  })

  it('keeps a single receipt reviewable without unnecessary filters and identifies an empty note', () => {
    const html = renderToStaticMarkup(
      <ReceiptReview receipts={[draft('e', '   ')]}>{() => null}</ReceiptReview>,
    )
    expect(html).not.toContain('type="search"')
    expect(html).toContain('<summary>Review receipt #1</summary>')
    expect(html).toContain('No note provided')
  })
})
