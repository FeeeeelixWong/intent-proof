import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createReceipt } from '../src/domain/receipt.ts'
import { createReceiptLedgerBundle } from '../src/domain/receipt-ledger.ts'

const cli = fileURLToPath(new URL('./check-ledger.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

test('checkpoint exchange through files, stdout and exit status', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'intentproof-ledger-'))
  const bundle = join(directory, 'export.json')
  const checkpoint = join(directory, 'checkpoint.json')
  t.after(async () => {
    for (const path of [bundle, checkpoint]) {
      await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error })
    }
    await rmdir(directory)
  })

  const draft = {
    action: {
      amountSol: 0.1, network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
      recipient: '11111111111111111111111111111111', intentNote: 'Test invoice',
    },
    agentId: 'fixture', decision: 'ALLOW', reason: 'Policy allowed', status: 'approved',
  }
  const first = await createReceipt({ ...draft, previousHash: null })
  const next = await createReceipt({ ...draft, previousHash: first.hash })
  const saveExport = rows => writeFile(bundle, JSON.stringify(createReceiptLedgerBundle(rows)))
  await saveExport([first])
  const enrolled = run('--enroll', bundle)
  assert.equal(enrolled.status, 0, enrolled.stderr)
  assert.deepEqual(JSON.parse(enrolled.stdout), { receiptCount: 1, tipHash: first.hash })
  await writeFile(checkpoint, enrolled.stdout)
  await saveExport([first, next])
  const accepted = run('--after', checkpoint, bundle)
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.deepEqual(JSON.parse(accepted.stdout), { receiptCount: 2, tipHash: next.hash })

  const sibling = await createReceipt({ ...draft, previousHash: null })
  await saveExport([sibling])
  const fork = run('--after', checkpoint, bundle)
  assert.equal(fork.status, 1)
  assert.match(fork.stderr, /different_history/)
  assert.equal(fork.stdout, '')
  await writeFile(bundle, 'null')
  const malformed = run('--after', checkpoint, bundle)
  assert.equal(malformed.status, 1)
  assert.equal(malformed.stdout, '')
  assert.equal(await readFile(checkpoint, 'utf8'), enrolled.stdout)
})
