import { readFile } from 'node:fs/promises'
import { disclosureRoles, verifyX402Disclosure } from '../src/domain/x402-disclosure.ts'

const [ledgerFile, receiptId, role, format, documentFile] = process.argv.slice(2)
if (process.argv.length !== 7 || !receiptId || !disclosureRoles.includes(role) || !['text', 'json'].includes(format)) {
  console.error('Usage: verify-x402-disclosure <ledger.json> <receipt-id> <paymentRequired|paymentPayload|settlementResponse> <text|json> <document-file>')
  process.exitCode = 2
} else {
  try {
    const bundle = JSON.parse(await readFile(ledgerFile, 'utf8'))
    // Text mode preserves a leading BOM because the writer hashes the exact string.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(documentFile))
    const document = format === 'text' ? text : JSON.parse(text)
    if (format === 'json' && (!document || typeof document !== 'object' || Array.isArray(document))) {
      throw new TypeError('Expected a JSON object')
    }
    const result = await verifyX402Disclosure(bundle, receiptId, role, document)
    console.log(result)
    process.exitCode = result === 'matched' ? 0 : 1
  } catch {
    // Native parser errors can quote the input, including authorization material.
    console.error('Unable to read the ledger or disclosed document in the requested format.')
    process.exitCode = 2
  }
}
