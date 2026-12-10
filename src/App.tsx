import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  BadgeCheck,
  Check,
  CircleAlert,
  ClipboardCheck,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  LoaderCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  TerminalSquare,
  Wallet,
  X,
} from 'lucide-react'
import type { Buffer } from 'buffer'
import type { Connection } from '@solana/web3.js'
import {
  actionFingerprint,
  evaluateAction,
  type ActionDraft,
  type AgentPolicy,
  type PolicyDecision,
} from './domain/policy'
import {
  describeProviderError,
  getPhantomProvider,
  signAndSendWithPhantom,
  type SolanaWalletProvider,
} from './domain/phantom'
import {
  NETWORK_IDS,
  defaultChainRegistry,
  validateReceiptWithDefaultRegistry,
} from './domain/chain-registry'
import { shortHash, type AuditReceipt } from './domain/receipt'
import { createReceiptAppender } from './domain/receipt-chain'
import {
  createReceiptLedgerBundle,
  verifyReceiptChain,
  verifyReceiptLedgerBundle,
} from './domain/receipt-ledger'
import {
  createSubmissionController,
  initialSubmissionState,
  isSubmissionBlocking,
  type SubmissionState,
} from './domain/submission'
import './App.css'

declare global {
  interface Window {
    phantom?: {
      solana?: SolanaWalletProvider
    }
    solana?: SolanaWalletProvider
  }
}

const DEVNET_RPC = 'https://api.devnet.solana.com'
const MEMO_PROGRAM_ADDRESS = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
const agentId = 'audit-agent.local'

const defaultPolicy: AgentPolicy = {
  allowedRecipients: [],
  dailyLimitSol: 0.2,
  maxAmountSol: 0.05,
  requireIntentNote: true,
}

function compactAddress(value: string): string {
  return value.length > 14 ? `${value.slice(0, 6)}...${value.slice(-6)}` : value
}

function statusLabel(status: AuditReceipt['status']): string {
  if (status === 'submitted') return 'Submitted on Devnet'
  if (status === 'settled') return 'Settled'
  if (status === 'approved') return 'Approved locally'
  if (status === 'failed') return 'Settlement failed'
  return 'Blocked locally'
}

function isSolanaAction(action: AuditReceipt['action']): action is ActionDraft {
  return 'amountSol' in action
}

function receiptTransactionUrl(receipt: AuditReceipt): string | null {
  if (!receipt.evidence) return null
  const transactionId = receipt.evidence.kind === 'x402-payment'
    ? receipt.evidence.settlement?.transactionHash
    : receipt.evidence.transactionSignature
  return transactionId
    ? defaultChainRegistry.transactionUrl(receipt.evidence.network, transactionId)
    : null
}

function submissionMessage(state: SubmissionState): string {
  if (state.status === 'sending') return 'Preparing the approved transfer for wallet review.'
  if (state.status === 'no_signature') return 'No signature returned. Check Phantom before assessing a new send; a wallet error does not prove nothing was broadcast.'
  if (state.status === 'unconfirmed') return 'Confirmation pending. Keep this tab open and check this transaction before sending another.'
  if (state.status === 'recording') return state.outcome === 'confirmed'
    ? 'Transfer confirmed. Its receipt still needs to be recorded before another send.'
    : 'Transfer failed on Devnet. Its receipt still needs to be recorded before another send.'
  if (state.status === 'confirmed') return 'Devnet transfer confirmed and recorded in the local evidence chain.'
  if (state.status === 'failed') return 'Devnet reported an execution failure. A failed receipt was recorded; assess again before another send.'
  return 'Ready to assess an agent action.'
}

function App() {
  const [policy, setPolicy] = useState(defaultPolicy)
  const [recipient, setRecipient] = useState('')
  const [amount, setAmount] = useState('0.025')
  const [intentNote, setIntentNote] = useState('Settle the approved devnet invoice')
  const [walletAddress, setWalletAddress] = useState<string | null>(null)
  const [networkState, setNetworkState] = useState<'checking' | 'online' | 'offline'>('checking')
  const [decision, setDecision] = useState<PolicyDecision | null>(null)
  const [assessedActionFingerprint, setAssessedActionFingerprint] = useState<string | null>(null)
  const approvedActionFingerprintRef = useRef<string | null>(null)
  const [receipts, setReceipts] = useState<AuditReceipt[]>([])
  const committedReceiptsRef = useRef<AuditReceipt[]>([])
  const receiptAppenderRef = useRef<ReturnType<typeof createReceiptAppender> | null>(null)
  if (!receiptAppenderRef.current) {
    receiptAppenderRef.current = createReceiptAppender((receipt) => {
      // Policy reads must see the commit even before React renders the new ledger.
      const committed = [...committedReceiptsRef.current, receipt]
      setReceipts(committed)
      committedReceiptsRef.current = committed
    })
  }
  const appendReceipt = receiptAppenderRef.current
  const isAssessingRef = useRef(false)
  const [isAssessing, setIsAssessing] = useState(false)
  const [submission, setSubmission] = useState(initialSubmissionState)
  const submissionControllerRef = useRef<ReturnType<typeof createSubmissionController> | null>(null)
  if (!submissionControllerRef.current) {
    submissionControllerRef.current = createSubmissionController({
      appendReceipt,
      onChange: setSubmission,
      retireApproval: () => {
        approvedActionFingerprintRef.current = null
        setAssessedActionFingerprint(null)
        setDecision(null)
      },
    })
  }
  const submissionController = submissionControllerRef.current
  const submissionBlocked = isSubmissionBlocking(submission)
  const isSending = submission.status === 'sending'
  const broadcastUrl = submission.broadcast && submission.snapshot
    ? defaultChainRegistry.transactionUrl(submission.snapshot.action.network, submission.broadcast.signature)
    : null
  const [ledgerIntegrity, setLedgerIntegrity] = useState<'empty' | 'checking' | 'invalid' | 'verified'>('empty')
  const [notice, setNotice] = useState('Ready to assess an agent action.')

  const actionDraft = useMemo<ActionDraft>(
    () => ({
      amountSol: Number(amount),
      intentNote,
      network: NETWORK_IDS.solanaDevnet,
      recipient,
    }),
    [amount, intentNote, recipient],
  )
  const currentActionFingerprint = useMemo(() => actionFingerprint(actionDraft), [actionDraft])
  const isAssessmentCurrent = decision?.decision === 'ALLOW'
    && assessedActionFingerprint === currentActionFingerprint
    && approvedActionFingerprintRef.current === currentActionFingerprint
  const spentTodaySol = useMemo(
    () => receipts
      .filter((receipt) => receipt.status === 'submitted' && isSolanaAction(receipt.action))
      .reduce((sum, receipt) => sum + (isSolanaAction(receipt.action) ? receipt.action.amountSol : 0), 0),
    [receipts],
  )

  function committedSpend() {
    return committedReceiptsRef.current
      .filter((receipt) => receipt.status === 'submitted' && isSolanaAction(receipt.action))
      .reduce((sum, receipt) => sum + (isSolanaAction(receipt.action) ? receipt.action.amountSol : 0), 0)
  }
  useEffect(() => {
    let mounted = true

    async function checkDevnet() {
      try {
        const response = await fetch(DEVNET_RPC, {
          body: JSON.stringify({
            id: 1,
            jsonrpc: '2.0',
            method: 'getLatestBlockhash',
            params: [{ commitment: 'confirmed' }],
          }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        })
        const body = await response.json() as { error?: unknown; result?: unknown }
        if (!response.ok || body.error || !body.result) throw new Error('Devnet did not return a blockhash.')
        if (mounted) setNetworkState('online')
      } catch {
        if (mounted) setNetworkState('offline')
      }
    }

    void checkDevnet()
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (receipts.length === 0) {
      setLedgerIntegrity('empty')
      return
    }

    let active = true
    setLedgerIntegrity('checking')
    void verifyReceiptChain(receipts, [validateReceiptWithDefaultRegistry]).then((verification) => {
      if (active) {
        setLedgerIntegrity(verification.valid ? 'verified' : 'invalid')
      }
    })
    return () => {
      active = false
    }
  }, [receipts])

  function invalidateApproval() {
    const hadApproval = approvedActionFingerprintRef.current !== null
    approvedActionFingerprintRef.current = null
    setAssessedActionFingerprint(null)
    if (decision?.decision === 'ALLOW') {
      setDecision(null)
    }
    if (hadApproval) {
      setNotice('The draft changed after approval. Assess it again before submitting.')
    }
  }

  async function addRecipientToAllowlist() {
    try {
      const { PublicKey } = await import('@solana/web3.js')
      const normalized = new PublicKey(recipient.trim()).toBase58()
      setPolicy((current) => ({
        ...current,
        allowedRecipients: current.allowedRecipients.includes(normalized)
          ? current.allowedRecipients
          : [...current.allowedRecipients, normalized],
      }))
      invalidateApproval()
      setRecipient(normalized)
      setNotice('Recipient added to the local allowlist.')
    } catch {
      setNotice('Enter a valid Solana public key before adding an allowlist entry.')
    }
  }

  async function recordDecision(
    nextDecision: PolicyDecision,
    status: AuditReceipt['status'],
    action: ActionDraft = actionDraft,
  ) {
    return appendReceipt({
      action,
      agentId,
      decision: nextDecision.decision,
      reason: nextDecision.reason,
      status,
    })
  }

  async function assessAction() {
    if (isAssessingRef.current || submissionController.isBlocked()) return
    isAssessingRef.current = true
    setIsAssessing(true)
    try {
      const assessedAction = { ...actionDraft }
      const nextDecision = evaluateAction(assessedAction, policy, committedSpend())
      const fingerprint = actionFingerprint(assessedAction)
      setDecision(nextDecision)
      setAssessedActionFingerprint(fingerprint)
      approvedActionFingerprintRef.current = nextDecision.decision === 'ALLOW' ? fingerprint : null
      await recordDecision(nextDecision, nextDecision.decision === 'ALLOW' ? 'approved' : 'blocked', assessedAction)
      setNotice(nextDecision.decision === 'ALLOW' ? 'Agent action is approved locally. Connect a Devnet wallet to submit.' : `Action blocked: ${nextDecision.reason}.`)
    } finally {
      isAssessingRef.current = false
      setIsAssessing(false)
    }
  }

  async function connectWallet() {
    const provider = getPhantomProvider(window)
    if (!provider) {
      setNotice('Phantom was not detected. Install Phantom and switch it to Devnet to submit a transfer.')
      return
    }

    try {
      const response = await provider.connect()
      setWalletAddress(response.publicKey.toBase58())
      setNotice('Devnet wallet connected. No transaction has been requested.')
    } catch {
      setNotice('Wallet connection was cancelled.')
    }
  }

  async function sendApprovedAction() {
    if (isAssessingRef.current || submissionController.isBlocked()) {
      setNotice('Finish the current assessment or resolve the current transfer before sending.')
      return
    }
    if (!isAssessmentCurrent || approvedActionFingerprintRef.current !== currentActionFingerprint) {
      setNotice('Assess this exact draft and resolve any blocked safeguards before submitting.')
      return
    }

    const finalDecision = evaluateAction(actionDraft, policy, committedSpend())
    if (finalDecision.decision !== 'ALLOW') {
      setDecision(finalDecision)
      setAssessedActionFingerprint(null)
      approvedActionFingerprintRef.current = null
      await recordDecision(finalDecision, 'blocked')
      setNotice(`Action blocked before wallet signing: ${finalDecision.reason}.`)
      return
    }

    const provider = getPhantomProvider(window)
    if (!walletAddress || !provider) {
      setNotice('Connect a Phantom wallet on Devnet before submitting.')
      return
    }

    setNotice('Preparing the approved Devnet transfer for wallet review.')
    let connection: Connection
    try {
      await submissionController.submit({ action: actionDraft, agentId, payer: walletAddress }, {
        broadcast: async (snapshot) => {
          const solana = await import('@solana/web3.js')
          connection = new solana.Connection(DEVNET_RPC, 'confirmed')
          const payer = new solana.PublicKey(snapshot.payer)
          const recipientKey = new solana.PublicKey(snapshot.action.recipient.trim())
          const transaction = new solana.Transaction().add(
            solana.SystemProgram.transfer({
              fromPubkey: payer,
              lamports: Math.round(snapshot.action.amountSol * solana.LAMPORTS_PER_SOL),
              toPubkey: recipientKey,
            }),
            new solana.TransactionInstruction({
              data: new TextEncoder().encode(`IntentProof:${snapshot.action.intentNote.trim()}`) as unknown as Buffer,
              keys: [],
              programId: new solana.PublicKey(MEMO_PROGRAM_ADDRESS),
            }),
          )
          const latest = await connection.getLatestBlockhash('confirmed')
          transaction.feePayer = payer
          transaction.recentBlockhash = latest.blockhash
          const { signature } = await signAndSendWithPhantom(provider, transaction)
          return { ...latest, signature }
        },
        confirm: async (known) => (await connection.confirmTransaction(known, 'confirmed')).value,
        readStatus: async (known) => {
          const result = (await connection.getSignatureStatuses([known.signature], { searchTransactionHistory: true })).value[0]
          return result ? { confirmationStatus: result.confirmationStatus ?? null, err: result.err } : null
        },
      })
      setNotice(submissionMessage(submissionController.getState()))
    } catch (error) {
      setNotice(describeProviderError(error))
    }
  }

  async function recheckSubmission() {
    await submissionController.recheck()
    setNotice(submissionMessage(submissionController.getState()))
  }

  async function copyLatestReceipt() {
    const receipt = receipts.at(-1)
    if (!receipt) {
      setNotice('Assess an action first to create a receipt.')
      return
    }
    await navigator.clipboard.writeText(JSON.stringify(receipt, null, 2))
    setNotice('Latest receipt copied as JSON.')
  }

  async function exportReceipts() {
    const bundle = createReceiptLedgerBundle(receipts)
    const verification = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
    if (!verification.valid) {
      setNotice('Export stopped because the local evidence chain did not pass integrity verification.')
      return
    }

    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'intent-proof-ledger.json'
    link.click()
    URL.revokeObjectURL(url)
    setNotice(`Verified ledger exported with ${verification.receiptCount} receipt${verification.receiptCount === 1 ? '' : 's'}.`)
  }

  function loadBlockedExample() {
    invalidateApproval()
    setAmount('0.125')
    setIntentNote('Attempt a budget-breaking transfer')
    setNotice('Loaded a deliberately blocked example. Select Assess action to inspect the safeguards.')
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true"><Fingerprint size={20} /></div>
          <div>
            <div className="brand-name">IntentProof</div>
            <div className="brand-caption">Local controls for Solana agents</div>
          </div>
        </div>
        <div className="topbar-actions">
          <span className={`network-chip ${networkState}`}>
            <Activity size={14} />
            {networkState === 'checking' ? 'Checking Devnet' : networkState === 'online' ? 'Devnet online' : 'Devnet unavailable'}
          </span>
          <button className="button secondary" type="button" onClick={connectWallet} title="Connect a Phantom wallet on Solana Devnet">
            <Wallet size={16} />
            {walletAddress ? compactAddress(walletAddress) : 'Connect Devnet wallet'}
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="main-column" aria-label="Agent action review">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Agent action review</p>
              <h1>Approve the intent, then sign the transaction.</h1>
              <p className="section-copy">IntentProof keeps the policy decision, user-approved Devnet transaction, and an exportable evidence chain in one local session.</p>
            </div>
            <button className="icon-button" type="button" title="Load a blocked policy example" onClick={loadBlockedExample}>
              <RefreshCw size={18} />
            </button>
          </div>

          <section className="work-surface" aria-labelledby="draft-title">
            <div className="surface-heading">
              <div>
                <span className="step-number">01</span>
                <h2 id="draft-title">Draft an agent action</h2>
              </div>
              <span className="local-chip"><KeyRound size={14} /> Local-only policy</span>
            </div>

            <div className="form-grid">
              <label className="field field-wide">
                <span>Recipient public key</span>
                <div className="input-with-action">
                  <input value={recipient} onChange={(event) => { invalidateApproval(); setRecipient(event.target.value) }} placeholder="Paste a Solana Devnet public key" spellCheck="false" />
                  <button className="text-button" type="button" onClick={() => void addRecipientToAllowlist()}>Allow</button>
                </div>
              </label>
              <label className="field">
                <span>Amount</span>
                <div className="amount-input"><input value={amount} onChange={(event) => { invalidateApproval(); setAmount(event.target.value) }} inputMode="decimal" /><span>SOL</span></div>
              </label>
              <label className="field">
                <span>Agent identity</span>
                <div className="read-only"><BadgeCheck size={16} /> {agentId}</div>
              </label>
              <label className="field field-wide">
                <span>Intent note</span>
                <textarea value={intentNote} onChange={(event) => { invalidateApproval(); setIntentNote(event.target.value) }} rows={3} placeholder="Why should this agent perform the action?" />
                <small>Written into the Devnet transaction memo after policy approval.</small>
              </label>
            </div>

            <div className="surface-footer">
              <div className="notice"><TerminalSquare size={16} />{notice}</div>
              <button className="button primary" type="button" disabled={isAssessing || submissionBlocked} onClick={() => void assessAction()}>
                {isAssessing ? <LoaderCircle className="spin" size={17} /> : <ShieldCheck size={17} />}
                {isAssessing ? 'Assessing...' : 'Assess action'}
              </button>
            </div>
          </section>

          <section className="work-surface policy-surface" aria-labelledby="policy-title">
            <div className="surface-heading">
              <div>
                <span className="step-number">02</span>
                <h2 id="policy-title">Policy result</h2>
              </div>
              {decision && <span className={`decision-pill ${decision.decision.toLowerCase()}`}>{decision.decision === 'ALLOW' ? <Check size={14} /> : <X size={14} />}{decision.decision}</span>}
            </div>

            {decision ? (
              <div className="check-list">
                {decision.checks.map((check) => (
                  <div className={`check-row ${check.passed ? 'passed' : 'failed'}`} key={check.label}>
                    <span className="check-icon">{check.passed ? <Check size={16} /> : <CircleAlert size={16} />}</span>
                    <div><strong>{check.label}</strong><p>{check.detail}</p></div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state"><ClipboardCheck size={22} /><p>{submissionBlocked ? 'Resolve the current transfer before assessing another action.' : 'Run the local policy engine to see each decision check.'}</p></div>
            )}

            <div className="surface-footer">
              <span className="policy-summary">Per action <strong>{policy.maxAmountSol.toFixed(3)} SOL</strong> · Daily <strong>{policy.dailyLimitSol.toFixed(3)} SOL</strong></span>
              <button className="button primary" type="button" disabled={!isAssessmentCurrent || isAssessing || submissionBlocked} onClick={() => void sendApprovedAction()}>
                {isSending ? <LoaderCircle className="spin" size={17} /> : <Send size={17} />}
                {isSending ? 'Submitting...' : 'Approve & send on Devnet'}
              </button>
            </div>
            {submission.snapshot && (
              <section className="submission-status" aria-label="Transfer status">
                <h3>Transfer status</h3>
                <p role="status">{submissionMessage(submission)}</p>
                <p>{submission.snapshot.action.amountSol} SOL to <code>{submission.snapshot.action.recipient}</code></p>
                <p>From <code>{submission.snapshot.payer}</code></p>
                {submission.broadcast && <p>Signature <code>{submission.broadcast.signature}</code></p>}
                {broadcastUrl && <a href={broadcastUrl} target="_blank" rel="noreferrer">View this transaction on Solana Explorer <ArrowUpRight size={13} /></a>}
                {submission.error && <p className="submission-error">{submission.error}</p>}
                {(submission.status === 'unconfirmed' || submission.status === 'recording') && (
                  <>
                    <button className="button secondary" type="button" disabled={submission.busy} onClick={() => void recheckSubmission()}>
                      {submission.busy && <LoaderCircle className="spin" size={16} />}
                      {submission.status === 'recording' ? 'Retry receipt recording' : 'Check transaction status'}
                    </button>
                    <small>Checking the existing transaction never requests a new signature. Reloading clears this session, including this transfer status.</small>
                  </>
                )}
              </section>
            )}
          </section>
        </section>

        <aside className="side-column" aria-label="Policy and receipt ledger">
          <section className="side-surface">
            <div className="side-heading"><h2>Active guardrails</h2><ShieldCheck size={18} /></div>
            <div className="metric-row"><span>Per-action ceiling</span><strong>{policy.maxAmountSol.toFixed(3)} SOL</strong></div>
            <div className="metric-row"><span>Daily committed</span><strong>{spentTodaySol.toFixed(3)} / {policy.dailyLimitSol.toFixed(3)}</strong></div>
            <div className="metric-row"><span>Memo evidence</span><strong>Required</strong></div>
            <div className="metric-row"><span>Evidence registry</span><strong>{defaultChainRegistry.listNetworks().length} networks</strong></div>
            <div className="allowlist">
              <span>Approved recipients</span>
              {policy.allowedRecipients.length === 0 ? <p>No recipients approved yet.</p> : policy.allowedRecipients.map((address) => <code key={address}>{compactAddress(address)}</code>)}
            </div>
          </section>

          <section className="side-surface ledger-surface">
            <div className="side-heading">
              <div>
                <h2>Evidence chain</h2>
                <p>{receipts.length} local receipt{receipts.length === 1 ? '' : 's'}</p>
              </div>
              <div className="ledger-heading-actions">
                {ledgerIntegrity !== 'empty' && (
                  <span className={`integrity-chip ${ledgerIntegrity}`}>
                    {ledgerIntegrity === 'checking' ? 'Checking' : ledgerIntegrity === 'verified' ? 'Verified' : 'Invalid'}
                  </span>
                )}
                <div className="ledger-actions">
                  <button className="icon-button small" type="button" title="Copy latest receipt JSON" onClick={() => void copyLatestReceipt()}><Copy size={15} /></button>
                  <button className="icon-button small" type="button" disabled={receipts.length === 0 || ledgerIntegrity === 'invalid'} title="Export verified evidence bundle" onClick={() => void exportReceipts()}><Download size={15} /></button>
                </div>
              </div>
            </div>
            {receipts.length === 0 ? (
              <div className="ledger-empty">No decisions recorded. Each assessment creates a hash-linked receipt in this browser session.</div>
            ) : (
              <div className="ledger-list">
                {[...receipts].reverse().map((receipt) => (
                  <article className="receipt" key={receipt.id}>
                    <div className="receipt-top"><span className={`receipt-status ${receipt.status}`}>{statusLabel(receipt.status)}</span><time>{new Date(receipt.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
                    <p>
                      {isSolanaAction(receipt.action)
                        ? `${receipt.action.amountSol.toFixed(3)} SOL · ${compactAddress(receipt.action.recipient || 'No recipient')}`
                        : `${receipt.action.amount} ${receipt.action.asset} · ${compactAddress(receipt.action.payTo)}`}
                    </p>
                    <code>{shortHash(receipt.hash)}</code>
                    {receiptTransactionUrl(receipt) && <a href={receiptTransactionUrl(receipt) ?? undefined} target="_blank" rel="noreferrer">View transaction <ArrowUpRight size={13} /></a>}
                  </article>
                ))}
              </div>
            )}
          </section>
        </aside>
      </main>
    </div>
  )
}

export default App
