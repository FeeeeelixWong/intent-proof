import {
  defaultChainRegistry as registry,
  evmChainAdapter,
  solanaChainAdapter,
  validateReceiptWithDefaultRegistry,
} from './chain-registry'
import { isX402PaymentAction } from './receipt'
import { verifyReceiptLedgerBundle, type ReceiptLedgerBundle } from './receipt-ledger'

export type AssetLimit = { network: string; asset: string; limit: string }

function atomic(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value)
}

function invalid(reason: string, index?: number) {
  return { status: 'invalid' as const, reason, index }
}

// Indexes refer to the input array (limits or receipts). Never return partial totals.
export async function checkX402Budget(input: ReceiptLedgerBundle, limits: readonly AssetLimit[]) {
  const buckets = new Map<string, AssetLimit & { spent: bigint; count: number }>()
  if (!Array.isArray(limits) || !limits.length) return invalid('missing_limits')
  for (const [index, rule] of limits.entries()) {
    if (!rule || typeof rule.asset !== 'string' || !registry.getNetwork(rule.network)
      || !atomic(rule.limit)) return invalid('invalid_limit', index)
    const { network, limit } = rule
    const asset = registry.normalizeAddress(network, rule.asset)
    const adapter = network.startsWith('eip155:') ? evmChainAdapter : solanaChainAdapter
    if (!asset || !adapter.validateAddress(asset)) return invalid('invalid_limit', index)
    const key = network + '/' + asset
    if (buckets.has(key)) return invalid('duplicate_limit', index)
    buckets.set(key, { network, asset, limit, spent: 0n, count: 0 })
  }

  let bundle: ReceiptLedgerBundle
  try {
    // Hold the same snapshot across asynchronous verification and accounting.
    bundle = structuredClone(input)
    if (!Array.isArray(bundle.receipts)) return invalid('invalid_ledger')
    const result = await verifyReceiptLedgerBundle(bundle, [validateReceiptWithDefaultRegistry])
    if (!result.valid) return invalid('invalid_ledger', result.issues[0]?.index)
  } catch {
    return invalid('invalid_ledger')
  }

  let settled = 0
  const seen = new Set<string>()
  for (const [index, receipt] of bundle.receipts.entries()) {
    const { action, evidence, status } = receipt
    if (!action || typeof action !== 'object' ||
      !['approved', 'failed', 'blocked', 'submitted', 'settled'].includes(status)) {
      return invalid('invalid_receipt', index)
    }
    if (!isX402PaymentAction(action)) {
      if (status === 'settled' || 'asset' in action || 'payTo' in action) {
        return invalid('ambiguous_action', index)
      }
      continue
    }
    const payment = evidence?.kind === 'x402-payment' ? evidence : undefined
    if (status !== 'settled') {
      if (payment?.settlement && payment.settlement.success !== false) {
        return invalid('conflicting_status', index)
      }
      continue
    }
    const hash = payment?.settlement?.transactionHash
    if (!payment || payment.scheme !== 'exact' || typeof hash !== 'string' || !hash.trim()
      || !atomic(action.amount) || action.amount === '0') {
      return invalid('ambiguous_settlement', index)
    }
    const { network, amount } = action
    const ref = network + '/' + (network.startsWith('eip155:') ? hash.trim().toLowerCase() : hash.trim())
    if (seen.has(ref)) return invalid('repeated_transaction', index)
    seen.add(ref)
    const bucket = buckets.get(network + '/' + registry.normalizeAddress(network, action.asset))
    if (!bucket) return invalid('unbudgeted_asset', index)
    bucket.spent += BigInt(amount)
    bucket.count++
    settled++
  }

  if (!settled) return invalid('no_x402_settlements')
  const totals = Array.from(buckets.values(), ({ spent, ...rule }) => ({
    ...rule, spent: spent.toString(), exceeded: spent > BigInt(rule.limit),
  }))
  return {
    status: totals.some(row => row.exceeded) ? 'exceeded' as const : 'within' as const,
    settled,
    excluded: bundle.receipts.length - settled,
    totals,
  }
}
