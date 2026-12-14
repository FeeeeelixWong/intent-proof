import type { SolanaWalletProvider, WalletListener } from './phantom'

type Payer = { provider: SolanaWalletProvider; address: string }

/** A snapshot identifies one connection, including when a user switches away and back. */
export function createWalletSession(changed: (address: string | null, invalidate: boolean) => void) {
  let payer: Payer | null = null
  let provider: SolanaWalletProvider | null = null
  let sequence = 0
  let unsubscribe = () => {}

  function update(next: string | null) {
    if (next !== null && next === payer?.address) return
    const invalidate = payer !== null || next === null
    payer = provider && next ? { provider, address: next } : null
    changed(next, invalidate)
  }

  function dispose() {
    sequence++
    const detach = unsubscribe
    unsubscribe = () => {}
    payer = null
    provider = null
    detach()
  }

  async function connect(next: SolanaWalletProvider) {
    if (next !== provider) {
      if (provider) update(null)
      dispose()
      provider = next
      if (next.on && next.removeListener) {
        const account: WalletListener = (key) => {
          // The same provider can reconnect before an old event is delivered.
          if (unsubscribe !== detach) return
          sequence++
          update(key?.toBase58() ?? null)
        }
        const disconnect = () => {
          if (unsubscribe !== detach) return
          dispose()
          changed(null, true)
        }
        const detach = () => {
          next.removeListener?.('accountChanged', account)
          next.removeListener?.('disconnect', disconnect)
        }
        unsubscribe = detach
        next.on('accountChanged', account)
        next.on('disconnect', disconnect)
      }
    }
    const attempt = ++sequence
    try {
      const result = await next.connect()
      if (attempt === sequence) {
        const address = result.publicKey.toBase58()
        update('publicKey' in next ? next.publicKey?.toBase58() ?? null : address)
      }
    } catch (error) {
      if (attempt !== sequence) return
      if (!payer) dispose()
      throw error
    }
  }

  function requireCurrent(expected: Payer, active: SolanaWalletProvider | null) {
    if (expected === payer) {
      if (active !== provider) {
        update(null)
        dispose()
      } else if (active && 'publicKey' in active) {
        const observed = active.publicKey?.toBase58() ?? null
        if (observed !== expected.address) update(observed)
      } else if (!active?.on || !active.removeListener) {
        throw new Error('Phantom could not confirm the active account. Reconnect before signing.')
      }
    }
    if (expected !== payer) throw new Error('The wallet session changed. Assess the action again.')
  }

  return { connect, dispose, current: () => payer, requireCurrent }
}
