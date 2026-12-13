import { readFile } from 'node:fs/promises'
import { reviewTransactionReferences } from '../src/domain/reference-review.ts'

async function review(files) {
  const bundles = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const [i, path] of files.entries()) {
    try {
      bundles.push(JSON.parse(decoder.decode(await readFile(path))))
    } catch {
      return { outcome: 'invalid', file: i + 1, code: 'unreadable_input' }
    }
  }
  return reviewTransactionReferences(bundles)
}

const result = await review(process.argv.slice(2))
console.log(JSON.stringify(result))
process.exitCode = { no_overlap: 0, review: 1, invalid: 2 }[result.outcome]
