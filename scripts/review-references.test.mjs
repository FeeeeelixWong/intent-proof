import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { NETWORK_IDS } from '../src/domain/chain-registry'
import { createReceipt } from '../src/domain/receipt'
import { createReceiptLedgerBundle } from '../src/domain/receipt-ledger'

const script = fileURLToPath(new URL('./review-references.mjs', import.meta.url))

it('reads two files offline, reports positions only, and never emits partial results', async () => {
  const fixture = {
    action: {
      amountSol: 1, network: NETWORK_IDS.solanaDevnet,
      intentNote: 'private "memo": C:\\bills\\', recipient: '1'.repeat(32),
    },
    agentId: 'local', decision: 'ALLOW', status: 'submitted',
    transactionSignature: '1'.repeat(64), reason: 'private reason',
  }
  const first = await createReceipt({ ...fixture, previousHash: null })
  const second = await createReceipt({ ...fixture, previousHash: first.hash })
  const dir = mkdtempSync(join(tmpdir(), 'receipt review '))
  const a = join(dir, 'monday.json')
  const b = join(dir, 'tuesday.json')
  function run(code, ...files) {
    const result = spawnSync(process.execPath, [script, ...files], { encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(code)
    expect(result.stdout).not.toContain('private')
    return JSON.parse(result.stdout)
  }

  try {
    writeFileSync(a, '\uFEFF' + JSON.stringify(createReceiptLedgerBundle([first]), null, 2))
    writeFileSync(b, JSON.stringify(createReceiptLedgerBundle([first, second])))
    expect(run(0, a, a)).toMatchObject({ outcome: 'no_overlap', repeats: 1 })
    expect(run(1, a, b)).toEqual({
      outcome: 'review', rows: 3, repeats: 1, excluded: 0, distinctReferences: 1,
      shared: [[{ file: 1, row: 1 }, { file: 2, row: 2 }]], missing: [],
    })
    // Both objects look valid after the usual last-key-wins JSON parse.
    const valid = JSON.stringify(createReceiptLedgerBundle([first]))
    const duplicateList = '{"receipts":[],' + valid.slice(1)
    const duplicateAmount = valid.replace('"amountSol":', '"amount\\u0053ol":2,"amountSol":')
    for (const text of [duplicateList, duplicateAmount]) {
      expect(text).not.toBe(valid)
      expect(JSON.parse(text)).toEqual(JSON.parse(valid))
      writeFileSync(b, text)
      expect(run(2, a, b)).toEqual({ outcome: 'invalid', file: 2, code: 'unreadable_input' })
    }
    const damaged = Buffer.from(valid)
    const timestamp = damaged.indexOf(JSON.stringify(JSON.parse(valid).exportedAt))
    expect(timestamp).toBeGreaterThan(0)
    damaged[timestamp + 1] = 0xff
    writeFileSync(b, damaged)
    expect(run(2, a, b)).toEqual({ outcome: 'invalid', file: 2, code: 'unreadable_input' })
    writeFileSync(b, '{"private":')
    expect(run(2, a, b)).toEqual({ outcome: 'invalid', file: 2, code: 'unreadable_input' })
    expect(run(2)).toEqual({ outcome: 'invalid', file: 0, code: 'no_input' })
  } finally {
    rmSync(a, { force: true })
    rmSync(b, { force: true })
    rmdirSync(dir)
  }
})
