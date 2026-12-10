import { actionFingerprint, type ActionDraft } from './policy'
import type { AuditReceiptInput } from './receipt'

export type SubmissionInput = Readonly<{
  action: Readonly<ActionDraft>
  agentId: string
  payer: string
}>

export type SubmissionSnapshot = SubmissionInput & Readonly<{ fingerprint: string }>

export type KnownBroadcast = Readonly<{
  blockhash: string
  lastValidBlockHeight: number
  signature: string
}>

type Outcome = 'confirmed' | 'failed'
type ExecutionResult = { err: unknown }
export type SignatureObservation = ExecutionResult & {
  confirmationStatus?: string | null
}

export type SubmissionState = Readonly<{
  broadcast: KnownBroadcast | null
  busy: boolean
  error: string | null
  outcome: Outcome | null
  snapshot: SubmissionSnapshot | null
  status: 'idle' | 'sending' | 'no_signature' | 'unconfirmed' | 'recording' | Outcome
}>

export const initialSubmissionState: SubmissionState = Object.freeze({
  broadcast: null,
  busy: false,
  error: null,
  outcome: null,
  snapshot: null,
  status: 'idle',
})

export type SubmissionTransport = {
  broadcast: (snapshot: SubmissionSnapshot) => Promise<KnownBroadcast>
  confirm: (broadcast: KnownBroadcast) => Promise<ExecutionResult>
  readStatus: (broadcast: KnownBroadcast) => Promise<SignatureObservation | null>
}

type ReceiptInput = Omit<AuditReceiptInput, 'previousHash'>
type SubmissionOptions = {
  appendReceipt: (receipt: ReceiptInput) => Promise<unknown> | unknown
  onChange: (state: SubmissionState) => void
  retireApproval: () => void
}

export function isSubmissionBlocking(state: SubmissionState): boolean {
  return state.busy || state.status === 'sending'
    || state.status === 'unconfirmed' || state.status === 'recording'
}

const errorMessage = (error: unknown) => (
  error instanceof Error ? error.message : 'The request did not complete.'
)

/** One session-local attempt. A rejected append must not have committed a receipt. */
export function createSubmissionController(options: SubmissionOptions) {
  let state = initialSubmissionState
  let busy = false
  let transport: SubmissionTransport | null = null

  function publish(update: Partial<SubmissionState>) {
    state = Object.freeze({ ...state, ...update })
    try {
      options.onChange(state)
    } catch {
      // A view callback must not interrupt settlement or discard a known signature.
    }
  }

  function run(work: () => Promise<void>): Promise<void> {
    // Lock before invoking any observer, signer or appender, including synchronous callbacks.
    busy = true
    return Promise.resolve().then(async () => {
      publish({ busy: true })
      await work()
    }).finally(() => {
      // Keep the lock during notification so reentrant callbacks cannot start another check.
      publish({ busy: false })
      busy = false
    })
  }

  async function recordOutcome() {
    const { snapshot, broadcast, outcome } = state
    if (!snapshot || !broadcast || !outcome) return
    publish({ error: null, status: 'recording' })
    try {
      await options.appendReceipt({
        action: { ...snapshot.action },
        agentId: snapshot.agentId,
        decision: 'ALLOW',
        evidence: {
          kind: 'solana-transfer',
          network: snapshot.action.network,
          transactionSignature: broadcast.signature,
        },
        reason: outcome === 'confirmed'
          ? 'Devnet transfer confirmed after local policy approval.'
          : 'Devnet reported a transaction execution failure.',
        status: outcome === 'confirmed' ? 'submitted' : 'failed',
        transactionSignature: broadcast.signature,
      })
      publish({ error: null, status: outcome })
    } catch (error) {
      // Keep both the outcome and signing lock until the receipt is committed.
      publish({ error: errorMessage(error), status: 'recording' })
    }
  }

  function setOutcome(result: ExecutionResult): boolean {
    if (result.err === undefined) {
      publish({ error: 'Devnet did not return an execution result.', status: 'unconfirmed' })
      return false
    }
    publish({ error: null, outcome: result.err === null ? 'confirmed' : 'failed' })
    return true
  }

  function submit(input: SubmissionInput, io: SubmissionTransport): Promise<void> {
    if (busy || isSubmissionBlocking(state)) {
      return Promise.reject(new Error('Resolve the current transfer before requesting another signature.'))
    }
    const snapshot = Object.freeze({
      ...input,
      action: Object.freeze({ ...input.action }),
      fingerprint: actionFingerprint(input.action),
    })
    transport = { ...io }
    const activeTransport = transport
    return run(async () => {
      publish({ broadcast: null, error: null, outcome: null, snapshot, status: 'sending' })
      try {
        options.retireApproval()
        const broadcast = Object.freeze({ ...await activeTransport.broadcast(snapshot) })
        if (!broadcast.signature) throw new Error('The wallet did not return a transaction signature.')
        publish({ broadcast, status: 'unconfirmed' })
      } catch (error) {
        publish({ error: errorMessage(error), status: 'no_signature' })
        return
      }

      try {
        if (!setOutcome(await activeTransport.confirm(state.broadcast!))) return
      } catch (error) {
        publish({ error: errorMessage(error), status: 'unconfirmed' })
        return
      }
      await recordOutcome()
    })
  }

  function recheck(): Promise<void> {
    // Ignore duplicates rather than returning our own in-flight promise to a reentrant appender.
    if (busy || !state.broadcast || !transport || !isSubmissionBlocking(state)) {
      return Promise.resolve()
    }
    const activeTransport = transport
    return run(async () => {
      if (!state.outcome) {
        try {
          const result = await activeTransport.readStatus(state.broadcast!)
          if (!result || (result.confirmationStatus !== 'confirmed' && result.confirmationStatus !== 'finalized')) {
            publish({ error: 'The transaction outcome is still unconfirmed. Check again later.', status: 'unconfirmed' })
            return
          }
          if (!setOutcome(result)) return
        } catch (error) {
          publish({ error: errorMessage(error), status: 'unconfirmed' })
          return
        }
      }
      // An append retry uses the retained chain outcome; it never signs or queries again.
      await recordOutcome()
    })
  }

  return {
    getState: () => state,
    isBlocked: () => busy || isSubmissionBlocking(state),
    recheck,
    submit,
  }
}
