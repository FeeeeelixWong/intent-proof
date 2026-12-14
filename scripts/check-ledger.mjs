import { readLedgerJson } from './read-ledger-json.mjs'
import { validateReceiptWithDefaultRegistry } from '../src/domain/chain-registry.ts'
import { verifyLedgerContinuation } from '../src/domain/ledger-continuity.ts'

async function readJson(path, label) {
  try {
    return await readLedgerJson(path)
  } catch {
    throw new Error(`Could not read ${label} as UTF-8 JSON with unique field names.`)
  }
}

async function main(args) {
  const [mode, first, second] = args
  const enroll = mode === '--enroll' && args.length === 2
  if (!enroll && !(mode === '--after' && args.length === 3)) {
    throw new Error('Usage: node scripts/check-ledger.mjs --enroll BUNDLE | --after CHECKPOINT BUNDLE')
  }
  const checkpoint = enroll ? { receiptCount: 0, tipHash: null } : await readJson(first, 'checkpoint')
  const bundle = await readJson(enroll ? first : second, 'export')
  let result
  try {
    result = await verifyLedgerContinuation(bundle, checkpoint, [validateReceiptWithDefaultRegistry])
  } catch {
    throw new Error('Could not verify the supplied ledger structure.')
  }
  if (!result.valid) {
    const issue = result.reason === 'invalid_bundle' ? result.issues[0] : undefined
    const detail = issue ? ` (${issue.code}, index ${issue.index})` : ''
    throw new Error(`Verification failed: ${result.reason}${detail}.`)
  }
  console.log(JSON.stringify(result.checkpoint))
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
