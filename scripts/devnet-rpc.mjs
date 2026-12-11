export const publicDevnetRpc = 'https://api.devnet.solana.com'
export const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'

export async function devnetRpc(method, params) {
  const endpoint = new URL(process.env.SOLANA_RPC_URL ?? publicDevnetRpc)
  if (endpoint.username || endpoint.password) throw new Error('RPC URL userinfo is unsupported.')
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) {
    throw new Error('Use an HTTPS Devnet RPC or a local HTTP test server.')
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  }).catch(() => { throw new Error(`${method}: could not reach the configured RPC.`) })
  if (!response.ok) throw new Error(`${method}: RPC returned HTTP ${response.status}.`)
  const payload = await response.json().catch(() => null)
  if (payload?.id !== 1 || payload.jsonrpc !== '2.0' || payload.error || !('result' in payload)) {
    // Provider messages can echo credentials or the submitted request.
    const code = payload?.error?.code
    throw new Error(`${method}: ${Number.isInteger(code) ? 'RPC error ' + code : 'invalid RPC response'}.`)
  }
  return payload.result
}
