import { readFile } from 'node:fs/promises'
import { reconcileDevnetReceipt } from './devnet-receipt.mjs'
import { devnetRpc } from './devnet-rpc.mjs'

async function check(args) {
  if (args.length !== 2) throw new Error('Usage: npm run receipt:devnet -- LEDGER.json RECEIPT_ID')
  let bundle
  try {
    const bytes = await readFile(args[0])
    bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { status: 'invalid', reason: 'Could not read the ledger file as UTF-8 JSON.' }
  }
  return reconcileDevnetReceipt(bundle, args[1], devnetRpc)
}

async function main(args) {
  const result = await check(args)
  console.log(JSON.stringify(result))
  process.exitCode = result.status === 'matched' ? 0 : result.status === 'unavailable' ? 2 : 1
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
