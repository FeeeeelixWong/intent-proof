import { useId, useRef, useState, type ReactNode } from 'react'
import type { AuditReceipt } from './domain/receipt'
import { filterReceipts } from './receipt-filter'

function statusLabel(status: AuditReceipt['status']): string {
  if (status === 'submitted') return 'Submitted on Devnet'
  if (status === 'settled') return 'Settled'
  if (status === 'approved') return 'Approved locally'
  if (status === 'failed') return 'Settlement failed'
  return 'Blocked locally'
}

type ReceiptReviewProps = {
  receipts: readonly AuditReceipt[]
  children: (receipt: AuditReceipt) => ReactNode
}

export function ReceiptReview({ receipts, children }: ReceiptReviewProps) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const hintId = useId()
  const filtered = Boolean(query || status)
  const matches = filterReceipts(receipts, query, status)
  const statuses = new Set(receipts.map((receipt) => receipt.status))

  function resetFilters() {
    setQuery('')
    setStatus('')
    search.current?.focus()
  }

  return (
    <>
      {receipts.length > 1 && (
        <search className="receipt-filters" aria-label="Session receipts">
          <div className="field">
            <label>
              Find a receipt
              <input
                ref={search}
                type="search"
                autoComplete="off"
                spellCheck={false}
                aria-describedby={hintId}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <small id={hintId}>Search notes, reasons or resources. Use #1 for the first receipt in the export.</small>
          </div>
          <label className="field">
            Status
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">All statuses</option>
              {[...statuses].map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}
            </select>
          </label>
          <div className="receipt-results">
            <span role="status">
              {matches.length ? `Showing ${matches.length} of ${receipts.length}` : 'No matching receipts'}
            </span>
            <button className="button secondary" type="button" disabled={!filtered} onClick={resetFilters}>
              Reset filters
            </button>
          </div>
          {filtered && <p>Copy still uses the latest receipt. Export includes the full ledger.</p>}
        </search>
      )}
      <div className="ledger-list">
        {matches.map(({ receipt, position }) => (
          <article className="receipt" key={receipt.id} aria-label={`Receipt #${position}`}>
            <div className="receipt-top">
              <span className={`receipt-status ${receipt.status}`}>{statusLabel(receipt.status)}</span>
              <time dateTime={receipt.timestamp}>
                {new Date(receipt.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </time>
            </div>
            {children(receipt)}
            <details>
              <summary>Review receipt #{position}</summary>
              <dl>
                <dt>Decision</dt>
                <dd>{receipt.decision}</dd>
                <dt>Reason</dt>
                <dd dir="auto">{receipt.reason}</dd>
                {'intentNote' in receipt.action ? (
                  <>
                    <dt>Intent note</dt>
                    <dd dir="auto">{receipt.action.intentNote.trim() ? receipt.action.intentNote : 'No note provided'}</dd>
                  </>
                ) : (
                  <>
                    <dt>Resource</dt>
                    <dd dir="auto">{receipt.action.resource}</dd>
                  </>
                )}
                <dt>Agent</dt>
                <dd dir="auto">{receipt.agentId}</dd>
                <dt>Recorded</dt>
                <dd><time dateTime={receipt.timestamp}>{receipt.timestamp}</time></dd>
              </dl>
            </details>
          </article>
        ))}
      </div>
    </>
  )
}
