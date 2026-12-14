import { readFile } from 'node:fs/promises'
import { reviewTransactionReferences } from '../src/domain/reference-review.ts'

// JSON.parse keeps the last value for a repeated key. In valid JSON every
// colon outside a string denotes one object member, even for escaped names.
// Comparing counts catches duplicates at any depth without a second parser.
function parseExport(text) {
  let members = 0
  const bundle = JSON.parse(text, (_, value) => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      members += Object.keys(value).length
    }
    return value
  })

  let quoted = false
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '"') quoted = !quoted
    else if (!quoted && text[i] === ':') members--
  }
  if (members !== 0) throw new SyntaxError('Duplicate JSON member')
  return bundle
}

async function review(files) {
  const bundles = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const [i, path] of files.entries()) {
    try {
      bundles.push(parseExport(decoder.decode(await readFile(path))))
    } catch {
      return { outcome: 'invalid', file: i + 1, code: 'unreadable_input' }
    }
  }
  return reviewTransactionReferences(bundles)
}

const result = await review(process.argv.slice(2))
console.log(JSON.stringify(result))
process.exitCode = { no_overlap: 0, review: 1, invalid: 2 }[result.outcome]
