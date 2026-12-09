import { describe, expect, it, vi } from 'vitest'
import { signAndSendWithPhantom, type WalletListener } from './phantom'
import { createWalletSession } from './wallet-session'

const key = (address: string) => ({ toBase58: () => address })

function fixture() {
  const listeners = new Map<string, WalletListener>()
  const wallet = {
    publicKey: key('A') as ReturnType<typeof key> | null,
    connect: vi.fn(async () => ({ publicKey: key('A') })),
    signAndSendTransaction: vi.fn(async () => ({ signature: 'signed' })),
    request: vi.fn(async () => ({ signature: 'legacy' })),
    on: (event: string, listener: WalletListener) => listeners.set(event, listener),
    removeListener: (event: string, listener: WalletListener) => {
      if (listeners.get(event) === listener) listeners.delete(event)
    },
  }
  const changed = vi.fn()
  const session = createWalletSession(changed)
  function switchTo(address: string | null) {
    wallet.publicKey = address ? key(address) : null
    listeners.get('accountChanged')?.(wallet.publicKey)
  }
  return { changed, listeners, session, switchTo, wallet }
}

describe('Phantom payer session', () => {
  it('keeps the initial draft and retires an approval across account changes, including a round trip', async () => {
    const { session, changed, wallet, switchTo } = fixture()
    await session.connect(wallet)
    const initial = session.current()!
    expect(changed).toHaveBeenLastCalledWith('A', false)
    switchTo('A')
    expect(session.current()).toBe(initial)
    switchTo('B')
    expect(changed).toHaveBeenLastCalledWith('B', true)
    switchTo('A')
    expect(() => session.requireCurrent(initial, wallet)).toThrow(/changed/)
    expect(() => session.requireCurrent(session.current()!, wallet)).not.toThrow()
  })

  it('ignores a connect result overtaken by a disconnect and cleans up both listeners', async () => {
    const { session, wallet, changed, listeners } = fixture()
    let finish!: (value: { publicKey: ReturnType<typeof key> }) => void
    wallet.connect.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const connecting = session.connect(wallet)
    listeners.get('disconnect')!()
    finish({ publicKey: key('A') })
    await connecting
    expect(session.current()).toBeNull()
    expect(changed).toHaveBeenLastCalledWith(null, true)
    await session.connect(wallet)
    expect(session.current()?.address).toBe('A')
    session.dispose()
    expect(listeners.size).toBe(0)
    expect(session.current()).toBeNull()
  })

  it('checks the live payer before the prompt even when the extension omitted the event', async () => {
    const { session, wallet, changed } = fixture()
    await session.connect(wallet)
    const previous = session.current()!
    wallet.publicKey = key('B')
    await expect(signAndSendWithPhantom(wallet, { serializeMessage: () => new Uint8Array() },
      () => session.requireCurrent(previous, wallet))).rejects.toThrow(/changed/)
    expect(wallet.signAndSendTransaction).not.toHaveBeenCalled()
    expect(wallet.request).not.toHaveBeenCalled()
    expect(changed).toHaveBeenLastCalledWith('B', true)
  })

  it('rejects a replaced provider even if both providers report the same address', async () => {
    const { session, wallet, listeners } = fixture()
    await session.connect(wallet)
    expect(() => session.requireCurrent(session.current()!, fixture().wallet)).toThrow(/changed/)
    expect(session.current()).toBeNull()
    expect(listeners.size).toBe(0)
  })

  it('rechecks the payer before the legacy route after a provider method becomes unavailable', async () => {
    const { session, wallet, switchTo } = fixture()
    await session.connect(wallet)
    const initial = session.current()!
    wallet.signAndSendTransaction.mockImplementationOnce(async () => {
      switchTo(null)
      throw Object.assign(new Error('Method not found'), { code: -32601 })
    })
    await expect(signAndSendWithPhantom(wallet, { serializeMessage: () => new Uint8Array() },
      () => session.requireCurrent(initial, wallet))).rejects.toThrow(/changed/)
    expect(wallet.request).not.toHaveBeenCalled()
  })
})
