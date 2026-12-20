import { useRef, useState } from 'react'
import { FileCheck2, FolderOpen } from 'lucide-react'
import { inspectLedger, maxBytes, maxReceipts, type Inspection } from './domain/inspect-ledger'

type Result = Inspection | { state: 'checking' }

function Summary({ result }: { result: Result }) {
  switch (result.state) {
    case 'checking': return <>Checking file…</>
    case 'unreadable': return <>Could not read this file. Choose a local copy.</>
    case 'unavailable': return <>Check unavailable. Retry in a secure browser context.</>
    case 'limit': return <>File exceeds the size or receipt limit.</>
    case 'malformed': return <>Expected a UTF-8 IntentProof v1 ledger export.</>
    case 'empty': return <>Empty ledger. There are no receipts to check.</>
    case 'consistent': return <>Internally consistent · {result.count} {result.count === 1 ? 'receipt' : 'receipts'}</>
    case 'invalid': {
      const first = result.issues[0]
      return <>
        <strong>Integrity check failed</strong>
        <div>{first.index < 0 ? 'Bundle' : 'Receipt #' + (first.index + 1)} · {first.code.replaceAll('_', ' ')}</div>
        {result.issues.length > 1 && <div>Additional issues: {result.issues.length - 1}</div>}
      </>
    }
  }
}

export function LedgerInspector() {
  const picker = useRef<HTMLInputElement>(null)
  const choose = useRef<HTMLButtonElement>(null)
  const revision = useRef(0)
  const [result, setResult] = useState<Result | null>(null)

  async function check(file: File) {
    const current = ++revision.current
    setResult({ state: 'checking' })
    const outcome = await inspectLedger(file)
    if (revision.current === current) setResult(outcome)
  }

  return (
    <section className="side-surface inspector" aria-label="Check an exported ledger">
      <div className="side-heading">
        <h2>Check an exported ledger</h2>
        <FileCheck2 size={18} aria-hidden="true" />
      </div>
      <p>Check receipt links, hashes and network rules locally. Files stay separate from this session.</p>
      <input hidden ref={picker} type="file" accept=".json,application/json" onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void check(file)
      }} />
      <div className="inspector-actions">
        <button ref={choose} type="button" className="button secondary" onClick={() => picker.current?.click()}>
          <FolderOpen size={16} aria-hidden="true" /> Choose JSON
        </button>
        {result && <button type="button" className="button secondary" onClick={() => {
          revision.current++
          setResult(null)
          choose.current?.focus()
        }}>Clear</button>}
      </div>
      <p>Up to {maxBytes / 1024 / 1024} MiB · {maxReceipts} receipts</p>
      <div role="status" aria-atomic="true" className="inspection" data-state={result?.state}>
        {result && <Summary result={result} />}
      </div>
      {result && <p>This checks internal consistency only. The issuer and on-chain payment remain unverified.</p>}
    </section>
  )
}
