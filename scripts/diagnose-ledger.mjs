import { runnerImport } from 'vite'
import { fileURLToPath } from 'node:url'

const maxBytes = 4 * 1024 * 1024

async function main() {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > maxBytes) {
      process.stderr.write('Input exceeds 4 MiB.\n')
      return 2
    }
    chunks.push(chunk)
  }

  const source = fileURLToPath(new URL('../src/domain/ledger-diagnostics.ts', import.meta.url))
  const { module } = await runnerImport(source, { configFile: false, logLevel: 'silent' })
  const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  const report = await module.diagnoseLedgerJson(json)
  process.stdout.write(JSON.stringify(report) + '\n')
  if (report.result === 'checks_passed') return 0
  return report.result === 'issues_found' ? 1 : 2
}

try {
  process.exitCode = await main()
} catch {
  process.stderr.write('Ledger diagnostics could not run. Check the installation and UTF-8 input.\n')
  process.exitCode = 2
}
