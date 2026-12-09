import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createRelayServer } from '../server.js'

async function fixture(t, options = {}) {
  const server = createRelayServer({ hostKey: '', origin: '', ...options })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const sockets = []
  t.after(async () => {
    for (const socket of sockets) socket.terminate()
    await new Promise(resolve => server.close(resolve))
  })

  async function connect(overrides = {}, path = '/link') {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + path, {
      origin, handshakeTimeout: 2000, ...overrides,
    })
    sockets.push(socket)
    const queue = []
    let wake
    socket.on('message', bytes => {
      queue.push(JSON.parse(bytes.toString()))
      wake?.()
    })
    const next = async () => {
      if (!queue.length) await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Expected a relay message')), 2000)
        wake = () => { clearTimeout(timeout); resolve() }
      })
      return queue.shift()
    }
    await once(socket, 'open')
    const closed = once(socket, 'close')
    const send = message => socket.send(JSON.stringify(message))
    return { socket, send, next, closed, ask: message => { send(message); return next() } }
  }

  async function create(key) {
    const source = await connect()
    const { type, room, token } = await source.ask({ type: 'create', key })
    assert.equal(type, 'created')
    assert.match(room, /^[\w-]{22}$/)
    assert.match(token, /^[\w-]{43}$/)
    return { source, invite: { type: 'join', room, token } }
  }

  async function pair(key) {
    const { source, invite } = await create(key)
    const viewer = await connect()
    assert.deepEqual(await viewer.ask(invite), { type: 'joined' })
    assert.deepEqual(await source.next(), { type: 'paired' })
    return { source, viewer, invite }
  }

  return { connect, create, pair, get: (path, options) => fetch(origin + path, options) }
}

test('only public assets and nonsecret settings are available', async t => {
  const { get } = await fixture(t, { hostKey: 'never public' })
  const root = await get('/')
  assert.equal(root.status, 200)
  assert.match(root.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(root.headers.get('referrer-policy'), 'no-referrer')
  const example = await get('/examples/turntable.remote.json')
  assert.equal(example.status, 200)
  assert.match(example.headers.get('content-type'), /^application\/json/)
  const turntable = await example.json()
  assert.equal(turntable.format, 'PhysicalRemotePack')
  assert.equal(turntable.secretsMode, 'stripped')
  const config = await get('/config.json')
  assert.equal(config.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await config.json(), { requiresKey: true })
  for (const path of ['/server.js', '/.env', '/package.json', '/vendor/%2e%2e%2fserver.js', '/node_modules/ws/index.js']) {
    assert.equal((await get(path)).status, 404)
  }
  for (const name of ['qrcode.js', 'three.module.js', 'three.core.js']) {
    const res = await get('/vendor/' + name, { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^text\/javascript/)
    assert.equal(await res.text(), '')
  }
  assert.equal((await get('/config.json', { method: 'POST' })).status, 405)
})

test('rejects missing, cross-site, insecure remote origins and URL secrets', async t => {
  const { connect } = await fixture(t)
  for (const origin of [undefined, 'null', 'https://example.org', 'http://localhost:1']) {
    await assert.rejects(connect({ origin }), /403/)
  }
  await assert.rejects(connect({ origin: 'http://example.org', headers: { host: 'example.org' } }), /403/)
  await assert.rejects(connect({}, '/link?token=abc'), /403/)
  const secure = await connect({ origin: 'https://example.org', headers: { host: 'example.org' } })
  assert.equal((await secure.ask({ type: 'create' })).type, 'created')
})

test('an explicit public origin restricts even matching Host and Origin', async t => {
  const { connect } = await fixture(t, { origin: 'https://relay.example' })
  await assert.rejects(connect(), /403/)
  const peer = await connect({ origin: 'https://relay.example', headers: { host: 'relay.example' } })
  assert.equal((await peer.ask({ type: 'create' })).type, 'created')
  assert.throws(() => createRelayServer({ origin: 'http://public.example' }), /HTTPS/)
})

test('a source can share with one viewer and only forward the opaque payload', async t => {
  const { connect, pair } = await fixture(t, { hostKey: 'owner-only' })
  for (const key of [undefined, 'incorrect']) {
    const unauthorized = await connect()
    assert.equal((await unauthorized.ask({ type: 'create', key })).type, 'error')
    assert.equal((await unauthorized.closed)[0], 1008)
  }
  const { source, invite, viewer } = await pair('owner-only')
  const intruder = await connect()
  assert.equal((await intruder.ask(invite)).type, 'error')
  const data = Buffer.alloc(2048, 255).toString('base64url')
  source.send({ type: 'frame', data, additionalField: 'dropped' })
  assert.deepEqual(await viewer.next(), { type: 'frame', data })
  viewer.socket.close()
  assert.deepEqual(await source.next(), { type: 'ended' })
  const late = await connect()
  assert.equal((await late.ask(invite)).type, 'error')
})

test('wrong tokens never claim a room, source exit revokes the invitation', async t => {
  const { connect, create } = await fixture(t)
  const { source, invite } = await create()
  const intruder = await connect()
  assert.equal((await intruder.ask({ ...invite, token: 'wrong' })).type, 'error')
  const viewer = await connect()
  assert.equal((await viewer.ask(invite)).type, 'joined')
  source.socket.terminate()
  assert.deepEqual(await viewer.next(), { type: 'ended' })
  const late = await connect()
  assert.equal((await late.ask(invite)).type, 'error')
})

test('a viewer cannot transmit and neither side can change roles', async t => {
  const { pair } = await fixture(t)
  const { source, viewer } = await pair()
  assert.equal((await viewer.ask({ type: 'frame', data: 'YWJj' })).type, 'error')
  assert.deepEqual(await source.next(), { type: 'ended' })
  const second = await pair()
  assert.equal((await second.source.ask({ type: 'create' })).type, 'error')
  assert.deepEqual(await second.viewer.next(), { type: 'ended' })
})

test('malformed messages, binary frames, noncanonical and oversized payloads are refused', async t => {
  const { connect, pair } = await fixture(t)
  for (const invalid of ['{', Buffer.from('{}'), 'null']) {
    const peer = await connect()
    peer.socket.send(invalid)
    assert.equal((await peer.next()).type, 'error')
  }
  for (const data of ['=', 'a', 'abc=', 42, Buffer.alloc(2049).toString('base64url')]) {
    const { source, viewer } = await pair()
    assert.equal((await source.ask({ type: 'frame', data })).type, 'error')
    assert.deepEqual(await viewer.next(), { type: 'ended' })
  }
  const huge = await connect()
  huge.socket.send('x'.repeat(4000))
  assert.equal((await huge.closed)[0], 1009)
})

test('capacity and source frame limits are enforced and rooms reclaimed', async t => {
  const { connect, pair } = await fixture(t, { maxRooms: 1, framesPerSecond: 1 })
  const { source, viewer } = await pair()
  const other = await connect()
  assert.equal((await other.ask({ type: 'create' })).type, 'error')
  const frame = { type: 'frame', data: 'YWJj' }
  for (let i = 0; i < 3; i++) source.send(frame)
  assert.equal((await source.next()).type, 'error')
  assert.deepEqual(await viewer.next(), frame)
  assert.deepEqual(await viewer.next(), frame)
  assert.deepEqual(await viewer.next(), { type: 'ended' })
  await pair()
})

test('unclaimed invites, idle pairs and session lifetime all expire', async t => {
  const unclaimed = await fixture(t, { pairMs: 70 })
  const { source, invite } = await unclaimed.create()
  assert.deepEqual(await source.next(), { type: 'ended' })
  assert.equal((await (await unclaimed.connect()).ask(invite)).type, 'error')
  for (const limit of [{ idleMs: 90 }, { lifetimeMs: 150 }]) {
    const { pair } = await fixture(t, limit)
    const linked = await pair()
    assert.deepEqual(await linked.source.next(), { type: 'ended' })
    assert.deepEqual(await linked.viewer.next(), { type: 'ended' })
  }
})

test('managed creation verifies the upgrade cookie and refuses missing authorization', async t => {
  const denied = await fixture(t, { managed: true })
  assert.deepEqual(await (await denied.get('/config.json')).json(), { requiresKey: false, managed: true })
  assert.equal((await (await denied.connect()).ask({ type: 'create' })).type, 'error')
  const { connect, get } = await fixture(t, {
    managed: true,
    async handleRequest(req, res) {
      if (req.url !== '/custom') return false
      res.end('custom route')
      return true
    },
    async authorizeCreate(key, req) {
      return key === undefined && req.headers.cookie === 'session=valid'
    },
  })
  assert.equal(await (await get('/custom')).text(), 'custom route')
  assert.equal((await get('/unknown')).status, 404)
  assert.equal((await (await connect()).ask({ type: 'create' })).type, 'error')
  const owner = await connect({ headers: { cookie: 'session=valid' } })
  assert.equal((await owner.ask({ type: 'create' })).type, 'created')
})

test('authorizer failures, concurrent messages and timeouts fail closed', async t => {
  const { connect } = await fixture(t, {
    managed: true, handshakeMs: 120,
    async authorizeCreate(key) {
      if (key === 'throw') throw new Error('private information')
      return new Promise(resolve => setTimeout(() => resolve(true), 200))
    },
  })
  const first = await connect()
  assert.deepEqual(await first.ask({ type: 'create', key: 'throw' }), { type: 'error', message: 'Request failed.' })
  const second = await connect()
  second.send({ type: 'create' })
  second.send({ type: 'create' })
  assert.equal((await second.next()).type, 'error')
  const third = await connect()
  assert.equal((await third.ask({ type: 'create' })).type, 'error')
})

test('rooms are isolated and payloads cannot be queued before pairing', async t => {
  const { create, pair } = await fixture(t)
  const unpaired = await create()
  const frame = { type: 'frame', data: 'YWJj' }
  assert.equal((await unpaired.source.ask(frame)).type, 'error')
  const first = await pair()
  const second = await pair()
  first.source.send(frame)
  assert.deepEqual(await first.viewer.next(), frame)
  second.source.socket.close()
  assert.deepEqual(await second.viewer.next(), { type: 'ended' })
  first.source.send(frame)
  assert.deepEqual(await first.viewer.next(), frame)
})

test('readiness fails closed while liveness stays public and counts require separate opt-in', async t => {
  const { get } = await fixture(t, { readiness() { throw Error('internal detail') } })
  assert.deepEqual(await (await get('/healthz')).json(), { ok: true })
  const ready = await get('/readyz')
  assert.equal(ready.status, 503)
  assert.deepEqual(await ready.json(), { ok: false })
  assert.equal((await get('/internal/metrics')).status, 404)
  assert.throws(() => createRelayServer({ metricsKey: 'weak' }), /monitoring/)
  assert.throws(() => createRelayServer({ probeKey: 'a'.repeat(43), metricsKey: 'a'.repeat(43) }), /separate/)
})

test('private relay metrics report the same readiness as the public check', async t => {
  let available = false
  const metricsKey = 'm'.repeat(43)
  const { get } = await fixture(t, {
    metricsKey,
    async readiness() { if (!available) throw Error('dependency unavailable'); return true },
  })
  for (available of [false, true]) {
    const status = await get('/readyz')
    const metrics = await get('/internal/metrics', { headers: { authorization: 'Bearer ' + metricsKey } })
    assert.equal(status.status, available ? 200 : 503)
    assert.equal(metrics.status, 200)
    assert.equal((await metrics.json()).ready, available)
  }
})

test('owner grants are atomic, opaque and released when either side disconnects', async t => {
  const metricsKey = 'h'.repeat(43)
  const { connect, get } = await fixture(t, {
    managed: true, metricsKey,
    async ownerForCreate(req) {
      await new Promise(resolve => setImmediate(resolve))
      return req.headers.cookie === 'session=valid' ? 'opaque-user' : null
    },
  })
  const options = { headers: { cookie: 'session=valid' } }
  const contenders = await Promise.all([connect(options), connect(options)])
  const replies = await Promise.all(contenders.map(peer => peer.ask({ type: 'create' })))
  assert.deepEqual(replies.map(r => r.type).sort(), ['created', 'error'])
  assert.equal((await (await connect()).ask({ type: 'create' })).type, 'error')
  const index = replies.findIndex(r => r.type === 'created')
  const { room, token } = replies[index]
  const viewer = await connect()
  assert.equal((await viewer.ask({ type: 'join', room, token })).type, 'joined')
  assert.equal((await get('/internal/metrics')).status, 404)
  const stats = await (await get('/internal/metrics', { headers: { authorization: 'Bearer ' + metricsKey } })).json()
  assert.equal(stats.rooms, 1)
  assert.equal(stats.paired, 1)
  assert.doesNotMatch(JSON.stringify(stats), new RegExp([room, token, 'opaque-user', 'valid', metricsKey].join('|')))
  viewer.socket.close()
  const source = contenders[index]
  await source.closed
  assert.equal((await (await connect(options)).ask({ type: 'create' })).type, 'created')
})

test('a synthetic pair has its own slot and never grants another device a source room', async t => {
  const probeKey = 's'.repeat(43)
  const { connect, pair } = await fixture(t, { maxRooms: 1, managed: true, probeKey,
    ownerForCreate: req => req.headers.cookie === 'pass' ? 'member' : null })
  await pair(probeKey)
  assert.equal((await (await connect()).ask({ type: 'create', key: probeKey })).type, 'error')
  assert.equal((await (await connect()).ask({ type: 'create', key: 'wrong' })).type, 'error')
  const user = await connect({ headers: { cookie: 'pass' } })
  assert.equal((await user.ask({ type: 'create' })).type, 'created')
})
