import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditReceipt } from './receipt'
import type { createSubmissionController } from './submission'

// Keep updates queued until render() so handlers can be tested before React commits a render.
const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: new Map<number, unknown>(),
  refs: new Map<number, { current: unknown }>(),
  updates: [] as Array<() => void>,
}))
const rpc = vi.hoisted(() => ({ latest: vi.fn(), confirm: vi.fn(), status: vi.fn() }))

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: <T,>(initial: T | (() => T)) => {
    const slot = hooks.cursor++
    if (!hooks.values.has(slot)) hooks.values.set(slot, typeof initial === 'function' ? (initial as () => T)() : initial)
    return [hooks.values.get(slot), (update: T | ((current: T) => T)) => {
      hooks.updates.push(() => hooks.values.set(slot, typeof update === 'function'
        ? (update as (current: T) => T)(hooks.values.get(slot) as T) : update))
    }]
  },
  useRef: <T,>(initial: T) => {
    const slot = hooks.cursor++
    if (!hooks.refs.has(slot)) hooks.refs.set(slot, { current: initial })
    return hooks.refs.get(slot)
  },
  useMemo: (factory: () => unknown) => factory(),
  useEffect: () => {},
}))

vi.mock('@solana/web3.js', () => ({
  PublicKey: class {
    value: string
    constructor(value: string) { this.value = value }
    toBase58() { return this.value }
  },
  Connection: class {
    getLatestBlockhash(...args: unknown[]) { return rpc.latest(...args) }
    confirmTransaction(...args: unknown[]) { return rpc.confirm(...args) }
    getSignatureStatuses(...args: unknown[]) { return rpc.status(...args) }
  },
  Transaction: class { add() { return this } },
  TransactionInstruction: class {},
  SystemProgram: { transfer: (instruction: unknown) => instruction },
  LAMPORTS_PER_SOL: 1e9,
}))

import App from '../App'

type Element = { type: unknown; props: Record<string, unknown> }
type Controller = ReturnType<typeof createSubmissionController>
const recipient = '11111111111111111111111111111111'
const payer = 'original-payer'
const firstSignature = `${'1'.repeat(63)}2`

function text(node: unknown): string {
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node && typeof node === 'object' && 'props' in node) return text((node as Element).props.children)
  return ''
}

function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node && typeof node === 'object' && 'props' in node) {
    const element = node as Element
    return [element, ...elements(element.props.children)]
  }
  return []
}

function fixture() {
  hooks.cursor = 0
  hooks.values.clear()
  hooks.refs.clear()
  hooks.updates.length = 0
  rpc.latest.mockReset().mockResolvedValue({ blockhash: 'synthetic-blockhash', lastValidBlockHeight: 123 })
  rpc.confirm.mockReset().mockResolvedValue({ value: { err: null } })
  rpc.status.mockReset().mockResolvedValue({ value: [{ confirmationStatus: 'confirmed', err: null }] })
  let signatures = 0
  const wallet = {
    isPhantom: true,
    connect: vi.fn(async () => ({ publicKey: { toBase58: (): string => payer } })),
    signAndSendTransaction: vi.fn(async () => ({ signature: `${'1'.repeat(63)}${'23456789'[signatures++]}` })),
  }
  vi.stubGlobal('window', { phantom: { solana: wallet } })
  let tree: unknown
  function render() {
    hooks.updates.splice(0).forEach(update => update())
    hooks.cursor = 0
    tree = App()
  }
  function button(label: string) {
    const result = elements(tree).find(e => e.type === 'button' && text(e.props.children).trim() === label)
    if (!result) throw new Error(`Button missing: ${label}`)
    return result
  }
  function click(label: string) { (button(label).props.onClick as () => void)() }
  function change(placeholder: string, value: string) {
    const field = elements(tree).find(e => e.props.placeholder === placeholder)
    if (!field) throw new Error(`Field missing: ${placeholder}`)
    const onChange = field.props.onChange as (event: { target: { value: string } }) => void
    onChange({ target: { value } })
  }
  function controller() {
    return [...hooks.refs.values()].map(ref => ref.current).find(value => (
      value && typeof value === 'object' && 'getState' in value
    )) as Controller
  }
  function receipts() {
    return [...hooks.refs.values()].map(ref => ref.current).find(Array.isArray) as AuditReceipt[]
  }
  async function assess() {
    click('Assess action')
    await vi.waitFor(() => {
      render()
      expect(elements(tree).some(e => e.props.className === 'decision-pill allow')).toBe(true)
      expect(button('Assess action').props.disabled).toBe(false)
    })
  }
  async function prepare(amount = '0.025') {
    render()
    change('Paste a Solana Devnet public key', recipient)
    render()
    click('Allow')
    await vi.waitFor(() => { render(); expect(text(tree)).toContain('Recipient added to the local allowlist.') })
    click('Connect Devnet wallet')
    await vi.waitFor(() => { render(); expect(text(tree)).toContain('Devnet wallet connected.') })
    const amountField = elements(tree).find(e => e.type === 'input' && e.props.inputMode === 'decimal')!
    const onAmountChange = amountField.props.onChange as (event: { target: { value: string } }) => void
    onAmountChange({ target: { value: amount } })
    render()
    await assess()
  }
  return { assess, button, change, click, controller, prepare, receipts, render, wallet, text: () => text(tree) }
}

afterEach(() => vi.unstubAllGlobals())

describe('App submission integration with queued React updates', () => {
  it('uses committed spend when assessment runs after append but before the ledger render', async () => {
    const f = fixture()
    await f.prepare('0.05')
    for (let index = 0; index < 4; index++) {
      f.click('Approve & send on Devnet')
      await vi.waitFor(() => {
        expect(f.controller().getState()).toMatchObject({ status: 'confirmed', busy: false })
        expect(f.wallet.signAndSendTransaction).toHaveBeenCalledTimes(index + 1)
      })
      if (index < 3) { f.render(); await f.assess() }
    }
    // Deliberately call the old Assess handler: its rendered budget still excludes send #4.
    expect(hooks.updates.length).toBeGreaterThan(0)
    f.click('Assess action')
    await vi.waitFor(() => {
      f.render()
      expect(f.text()).toContain('Action blocked: Daily budget.')
    })
    f.click('Approve & send on Devnet')
    expect(f.wallet.signAndSendTransaction).toHaveBeenCalledTimes(4)
    expect(f.receipts().filter(receipt => receipt.status === 'submitted')).toHaveLength(4)
    expect(f.text()).toContain('0.200 / 0.200')
  })

  it('guards Assess and Send during recovery and records the old snapshot after form and payer changes', async () => {
    const f = fixture()
    await f.prepare()
    rpc.confirm.mockRejectedValueOnce(new Error('synthetic confirmation timeout'))
    f.click('Approve & send on Devnet')
    f.click('Approve & send on Devnet')
    await vi.waitFor(() => expect(f.controller().getState()).toMatchObject({ status: 'unconfirmed', busy: false }))
    f.render()
    expect(f.text()).toContain(firstSignature)
    expect(f.button('Assess action').props.disabled).toBe(true)
    expect(f.button('Approve & send on Devnet').props.disabled).toBe(true)
    const before = f.receipts().length
    f.change('Paste a Solana Devnet public key', 'changed-recipient')
    f.change('Why should this agent perform the action?', 'An edited intent after signing')
    f.wallet.connect.mockResolvedValueOnce({ publicKey: { toBase58: () => 'changed-payer' } })
    f.click('original-payer')
    await vi.waitFor(() => { f.render(); expect(f.text()).toContain('changed-payer') })
    f.click('Assess action')
    f.click('Approve & send on Devnet')
    expect(f.receipts()).toHaveLength(before)
    expect(f.controller().getState().snapshot).toMatchObject({ payer, action: { recipient, amountSol: 0.025 } })

    f.click('Check transaction status')
    f.click('Check transaction status')
    await vi.waitFor(() => expect(f.controller().getState()).toMatchObject({ status: 'confirmed', busy: false }))
    f.render()
    expect(rpc.status).toHaveBeenCalledExactlyOnceWith([firstSignature], { searchTransactionHistory: true })
    expect(rpc.latest).toHaveBeenCalledOnce()
    expect(f.wallet.signAndSendTransaction).toHaveBeenCalledOnce()
    expect(f.receipts().filter(receipt => receipt.status === 'submitted')).toEqual([
      expect.objectContaining({
        transactionSignature: firstSignature,
        action: expect.objectContaining({ recipient, amountSol: 0.025, intentNote: 'Settle the approved devnet invoice' }),
      }),
    ])
    expect(f.text()).toContain('Devnet transfer confirmed and recorded')
    expect(f.button('Approve & send on Devnet').props.disabled).toBe(true)
  })

  it('describes preparation errors as no signature returned and requires a new assessment', async () => {
    const f = fixture()
    await f.prepare()
    rpc.latest.mockRejectedValueOnce(new Error('synthetic blockhash failure'))
    f.click('Approve & send on Devnet')
    await vi.waitFor(() => expect(f.controller().getState()).toMatchObject({ status: 'no_signature', busy: false }))
    f.render()
    expect(f.text()).toContain('No signature returned.')
    expect(f.text()).toContain('does not prove nothing was broadcast')
    expect(f.button('Approve & send on Devnet').props.disabled).toBe(true)
    expect(f.wallet.signAndSendTransaction).not.toHaveBeenCalled()
    expect(f.receipts().some(receipt => receipt.status === 'submitted')).toBe(false)
  })
})
