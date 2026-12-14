import { readLedgerJson } from './read-ledger-json.mjs'
import { reviewTransactionReferences } from '../src/domain/reference-review.ts'

async function review(files) {
  const bundles = []
  for (const [i, path] of files.entries()) {
    try {
      bundles.push(await readLedgerJson(path))
    } catch {
      return { outcome: 'invalid', file: i + 1, code: 'unreadable_input' }
    }
  }
  return reviewTransactionReferences(bundles)
}

const result = await review(process.argv.slice(2))
console.log(JSON.stringify(result))
process.exitCode = { no_overlap: 0, review: 1, invalid: 2 }[result.outcome]
