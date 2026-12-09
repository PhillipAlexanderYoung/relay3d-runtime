import test from 'node:test'
import assert from 'node:assert/strict'
import { parseInvite, sessionKey, newSecret, encrypt, decrypt, encode } from '../public/link.js'
const room = encode(crypto.getRandomValues(new Uint8Array(16)))
const frame = { seq: 1, beta: 90, gamma: 12, battery: null, charging: null, pulses: 0, active: true }
test('invitation requires three independent, correctly sized fields', () => {
  const token = newSecret(), secret = newSecret()
  const invite = '#view=' + [room, token, secret].join('.')
  assert.deepEqual(parseInvite(invite), {room, token, secret})
  for (const invalid of [invite.slice(0,-1), invite+'#', '', '?view='+invite.slice(6)]) assert.throws(() => parseInvite(invalid))
})
test('frames are confidential, bound to one room and accept only known readings', async () => {
  const key = await sessionKey(newSecret())
  const cipher = await encrypt(key, room, {...frame, note:'unknown'})
  assert.deepEqual(await decrypt(key, room, cipher), frame)
  assert.notEqual(cipher, await encrypt(key, room, frame))
  await assert.rejects(decrypt(await sessionKey(newSecret()), room, cipher))
  await assert.rejects(decrypt(key, room+'x', cipher))
  await assert.rejects(decrypt(key, room, cipher.slice(1)))
  for (const sample of [{seq: 0}, {gamma: 100}, {battery: -1}, {charging: 1}, {pulses:-1}]) {
    await assert.rejects(decrypt(key, room, await encrypt(key, room, {...frame, ...sample})))
  }
})
