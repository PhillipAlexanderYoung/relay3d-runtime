// Invitations never put the decryption key into a request path or a WebSocket message.
export function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw Error('Invalid encoding')
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
  if (encode(bytes) !== value) throw Error('Invalid encoding')
  return bytes
}
export function parseInvite(fragment) {
  const parts = /^#view=([\w-]{22})\.([\w-]{43})\.([\w-]{43})$/.exec(fragment)
  if (!parts) throw Error('This invitation is incomplete. Scan a new code.')
  const [, room, token, secret] = parts
  for (const value of [room, token, secret]) decode(value)
  return { room, token, secret }
}
export function newSecret() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
}
export function sessionKey(secret) {
  return crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['encrypt', 'decrypt'])
}
const utf8 = new TextEncoder()
const algorithm = (room, iv) => ({ name: 'AES-GCM', iv, additionalData: utf8.encode('relay3d/1/' + room) })
export async function encrypt(key, room, state) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const payload = await crypto.subtle.encrypt(algorithm(room, iv), key, utf8.encode(JSON.stringify(state)))
  return encode(new Uint8Array([...iv, ...new Uint8Array(payload)]))
}
export async function decrypt(key, room, data) {
  if (typeof data !== 'string' || data.length > 2800) throw Error('Invalid frame')
  const bytes = decode(data)
  const plain = await crypto.subtle.decrypt(algorithm(room, bytes.subarray(0, 12)), key, bytes.subarray(12))
  const { seq, beta, gamma, battery, charging, pulses, active } = JSON.parse(new TextDecoder().decode(plain))
  const within = (n, limit, min = -limit) => n === null || (Number.isFinite(n) && n >= min && n <= limit)
  if (!Number.isSafeInteger(seq) || seq <= 0 || !within(beta, 180) || !within(gamma, 90) ||
      !within(battery, 100, 0) || ![true, false, null].includes(charging) ||
      !Number.isSafeInteger(pulses) || pulses < 0 || typeof active !== 'boolean') throw Error('Invalid telemetry')
  return { seq, beta, gamma, battery, charging, pulses, active }
}
