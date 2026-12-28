import { defaultChainRegistry, type ChainRegistry } from './chain-registry'
import { canonicalJson, type X402PaymentAction, type X402PaymentEvidence } from './receipt'
import { createX402PaymentEvidence } from './x402-evidence'

export type X402ExactExchangeInput = {
  /** A URL the router has independently approved for publication in a receipt. */
  publicResource: string
  paymentRequired: unknown
  paymentPayload: unknown
  settlementResponse: unknown
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Read and hash the same snapshot, even if the caller reuses its objects during a digest.
function snapshot(input: unknown) {
  try {
    const json = canonicalJson(input)
    const value: unknown = JSON.parse(json)
    if (isObject(value)) return { json, value }
  } catch {
    // Parsing errors can contain private input.
  }
  throw new TypeError('Expected a decoded x402 JSON object.')
}

function checkResource(url: string, required: unknown, supplied: unknown) {
  if (
    typeof url !== 'string' || !/^https:\/\//i.test(url) || /[\s\\?#]/.test(url)
    || !URL.canParse(url)
    || !isObject(required) || required.url !== url
    || (supplied !== undefined && (!isObject(supplied) || supplied.url !== url))
  ) {
    throw new TypeError('Expected matching public x402 resource URLs.')
  }

  const parsed = new URL(url)
  if (parsed.username || parsed.password) {
    throw new TypeError('Expected a public HTTPS resource without credentials.')
  }
}

function selectedAction(
  required: Record<string, unknown>,
  payment: Record<string, unknown>,
  resource: string,
): X402PaymentAction {
  if (
    required.x402Version !== 2 || payment.x402Version !== 2
    || !Array.isArray(required.accepts) || !isObject(payment.accepted)
    || !isObject(payment.payload)
  ) {
    throw new TypeError('Expected an x402 v2 challenge and payment payload.')
  }
  checkResource(resource, required.resource, payment.resource)

  const { scheme, network, amount, asset, payTo, maxTimeoutSeconds, extra } = payment.accepted
  if (
    scheme !== 'exact' || typeof amount !== 'string' || !/^[1-9][0-9]*$/.test(amount)
    || typeof network !== 'string' || typeof asset !== 'string' || !asset || asset.trim() !== asset
    || typeof payTo !== 'string' || !payTo || payTo.trim() !== payTo
    || typeof maxTimeoutSeconds !== 'number' || !Number.isSafeInteger(maxTimeoutSeconds)
    || maxTimeoutSeconds <= 0 || (extra !== undefined && !isObject(extra))
  ) {
    throw new TypeError('Invalid x402 exact payment terms.')
  }

  const selected = canonicalJson(payment.accepted)
  const matches = required.accepts.filter((offer) => canonicalJson(offer) === selected)
  if (matches.length !== 1) {
    throw new TypeError('The accepted terms must match exactly one offered option.')
  }

  return { kind: 'x402-payment', network, amount, asset, payTo, resource }
}

/** Capture an already verified exchange. The caller owns policy and settlement verification. */
export async function captureX402ExactExchange(
  input: X402ExactExchangeInput,
  registry: ChainRegistry = defaultChainRegistry,
): Promise<{ action: X402PaymentAction, evidence: X402PaymentEvidence }> {
  const required = snapshot(input.paymentRequired)
  const payment = snapshot(input.paymentPayload)
  const settlement = snapshot(input.settlementResponse)
  const action = selectedAction(required.value, payment.value, input.publicResource)
  const response = settlement.value
  const { transaction } = response
  if (
    response.success !== true || response.errorReason !== undefined
    || response.errorMessage !== undefined || response.network !== action.network
    || (response.amount !== undefined && response.amount !== action.amount)
    || typeof transaction !== 'string' || !transaction || transaction.trim() !== transaction
  ) {
    throw new TypeError('Expected a successful settlement matching the selected offer.')
  }

  const evidence = await createX402PaymentEvidence({
    ...action,
    protocolVersion: 2,
    scheme: 'exact',
    paymentRequired: required.json,
    paymentPayload: payment.json,
    settlement: { success: true, transactionHash: transaction, response: settlement.json },
  })
  const issues = registry.validateReceipt({ action, evidence, status: 'settled' })
  if (issues.length) {
    throw new TypeError('The exchange failed chain registry validation.')
  }

  return { action, evidence }
}
