import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

async function main(args) {
  if (args.length !== 2) return { status: 'invalid', reason: 'expected_ledger_and_limits_paths' }
  const source = fileURLToPath(new URL('../src/domain/x402-budget.ts', import.meta.url))
  const { module } = await runnerImport(source, { configFile: false, envFile: false })
  const [ledger, limits] = await Promise.all(args.map(async path => JSON.parse(await readFile(path, 'utf8'))))
  return module.checkX402Budget(ledger, limits)
}

const result = await main(process.argv.slice(2)).catch(() => ({
  status: 'invalid', reason: 'cannot_load_inputs_or_module',
}))
console.log(JSON.stringify(result))
process.exitCode = { within: 0, exceeded: 1, invalid: 2 }[result.status]
