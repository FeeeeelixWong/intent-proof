import { readFile } from 'node:fs/promises'
import { reconcileDevnetReceipt } from './devnet-receipt.mjs'
import { devnetRpc } from './devnet-rpc.mjs'

async function main(args) {
  if (args.length !== 2) throw new Error('Usage: npm run receipt:devnet -- LEDGER.json RECEIPT_ID')
  let bundle
  try {
    bundle = JSON.parse(await readFile(args[0], 'utf8'))
  } catch {
    throw new Error('Could not read the ledger file as JSON.')
  }
  const result = await reconcileDevnetReceipt(bundle, args[1], devnetRpc)
  console.log(JSON.stringify(result))
  process.exitCode = result.status === 'matched' ? 0 : result.status === 'unavailable' ? 2 : 1
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
