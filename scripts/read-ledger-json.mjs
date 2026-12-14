import { readFile } from 'node:fs/promises'

// JSON.parse keeps the last value for a repeated key. In valid JSON every
// colon outside a string denotes one object member, even for escaped names.
// Comparing counts catches duplicates at any depth without a second parser.
export async function readLedgerJson(path) {
  const bytes = await readFile(path)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  let members = 0
  const parsed = JSON.parse(text, (_, value) => {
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
  return parsed
}
