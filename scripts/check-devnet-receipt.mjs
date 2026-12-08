import { readFile } from 'node:fs/promises'
import { reconcileDevnetReceipt } from './devnet-receipt.mjs'

async function readDevnet(method, params) {
  const response = await fetch('https://api.devnet.solana.com', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('Devnet HTTP error.')
  const payload = await response.json()
  if (payload.id !== 1 || payload.jsonrpc !== '2.0' || payload.error || !('result' in payload)) {
    throw new Error('Invalid RPC response.')
  }
  return payload.result
}

async function main(args) {
  if (args.length !== 2) throw new Error('Usage: npm run receipt:devnet -- LEDGER.json RECEIPT_ID')
  let bundle
  try {
    bundle = JSON.parse(await readFile(args[0], 'utf8'))
  } catch {
    throw new Error('Could not read the ledger file as JSON.')
  }
  const result = await reconcileDevnetReceipt(bundle, args[1], readDevnet)
  console.log(JSON.stringify(result))
  process.exitCode = result.status === 'matched' ? 0 : result.status === 'unavailable' ? 2 : 1
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
