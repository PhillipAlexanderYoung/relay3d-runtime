import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'

// Deliberately no directory serving, URL-based file lookup, or file uploads.
const files = new Map([
  ['/', 'public/index.html'],
  ...['index.html', 'app.js', 'twin.js', 'style.css', 'link.js', 'phone.remote.json',
      'icon.svg'].map(name => ['/' + name, 'public/' + name]),
  ['/examples/turntable.remote.json', 'examples/turntable.remote.json'],
  ['/vendor/qrcode.js', 'node_modules/qrcode-generator/dist/qrcode.mjs'],
  ...['three.module.js', 'three.core.js'].map(name => ['/vendor/' + name, 'node_modules/three/build/' + name]),
])
const mime = { mjs: 'text/javascript', js: 'text/javascript', html: 'text/html', css: 'text/css', json: 'application/json', svg: 'image/svg+xml' }
const digest = value => createHash('sha256').update(value).digest()
const matches = (a, b) => typeof a === 'string' && timingSafeEqual(digest(a), digest(b))
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

function parseOrigin(value) {
  const url = new URL(value)
  if ((value !== url.origin && value !== url.origin + '/') ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname)))) {
    throw new Error('Use an HTTPS origin or localhost, without a path.')
  }
  return url
}

function allowedOrigin(req, expected) {
  try {
    const url = parseOrigin(req.headers.origin)
    return url.host === req.headers.host?.toLowerCase() && (!expected || expected.origin === url.origin)
  } catch {
    return false
  }
}

async function serve(req, res, config, handleRequest) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  if (handleRequest && await handleRequest(req, res)) return
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.writeHead(405, { Allow: 'GET, HEAD' }).end()
  }
  const path = req.url.split('?')[0]
  if (path === '/config.json') {
    return res.writeHead(200, { 'Content-Type': mime.json }).end(JSON.stringify(config))
  }
  const filename = files.get(path)
  if (!filename) return res.writeHead(404).end()
  const bytes = await readFile(new URL(filename, import.meta.url)).catch(() => null)
  if (!bytes) return res.writeHead(404).end()
  const type = mime[filename.split('.').pop()]
  if (type === mime.html) {
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; " +
      "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'")
  }
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Content-Length': bytes.length }).end(bytes)
}

function bucket(perSecond, burst) {
  let balance = burst
  let last = performance.now()
  return () => {
    const now = performance.now()
    balance = Math.min(burst, balance + (now - last) * perSecond / 1000)
    last = now
    if (balance < 1) return false
    balance--
    return true
  }
}

function validFrame(data) {
  return typeof data === 'string' && data.length > 0 && data.length <= 2731 &&
    /^[A-Za-z0-9_-]+$/.test(data) && Buffer.from(data, 'base64url').toString('base64url') === data
}

/**
 * Returns an unbound HTTP server. Serve behind a trusted TLS proxy on a phone.
 * A managed host must verify each create with authorizeCreate(key, upgradeRequest).
 * Optional handleRequest(req, res) returns true when it owns an HTTP response.
 */
export function createRelayServer({
  origin = process.env.RELAY3D_ORIGIN,
  hostKey = process.env.RELAY3D_HOST_KEY,
  authorizeCreate,
  ownerForCreate,
  handleRequest,
  readiness = () => true,
  billingMode,
  metricsKey,
  probeKey,
  managed = false,
  maxRooms = 32,
  handshakeMs = 10_000,
  pairMs = 120_000,
  idleMs = 60_000,
  lifetimeMs = 4 * 60 * 60_000,
  framesPerSecond = 30,
} = {}) {
  const expected = origin ? parseOrigin(origin) : null
  if (!Number.isSafeInteger(maxRooms) || maxRooms < 1 || maxRooms > 10000) throw Error('Invalid room limit.')
  if (ownerForCreate && authorizeCreate) throw Error('Choose one creation policy.')
  for (const secret of [metricsKey, probeKey]) {
    if (secret != null && (!/^[a-zA-Z0-9_-]{32,256}$/.test(secret) || secret === hostKey)) {
      throw Error('Use separate random monitoring keys of at least 32 characters.')
    }
  }
  if (metricsKey && metricsKey === probeKey) throw Error('Use separate monitoring keys.')
  const requiresKey = !managed && Boolean(authorizeCreate || hostKey)
  const config = managed ? { managed: true, requiresKey } : { requiresKey }
  if (managed && billingMode) config.billingMode = billingMode
  const authorize = authorizeCreate ?? (key => !managed && (!hostKey || matches(key, hostKey)))
  const rooms = new Map()
  const owners = new Set()
  let probeRooms = 0
  const counters = { created: 0, denied: 0, frames: 0 }
  function metrics() {
    let paired = 0
    for (const room of rooms.values()) if (!room.probe && room.viewer) paired++
    return { rooms: rooms.size - probeRooms, capacity: maxRooms, paired, connections: peers.size,
      probeRooms, ...counters }
  }
  async function isReady() {
    try { return (await readiness()) === true } catch { return false }
  }
  async function checks(req, res) {
    const path = req.url.split('?')[0]
    if (req.method === 'GET' || req.method === 'HEAD') {
      const reply = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
        return true
      }
      if (path === '/healthz') return reply(200, { ok: true })
      if (path === '/readyz') {
        const ok = await isReady()
        return reply(ok ? 200 : 503, { ok })
      }
      if (metricsKey && path === '/internal/metrics' && matches(req.headers.authorization, 'Bearer ' + metricsKey)) {
        return reply(200, { ...metrics(), ready: await isReady(), billingAvailable: false,
          monthlyRecurringCents: null, activeSubscriptions: null, pastDue: null })
      }
    }
    return handleRequest ? handleRequest(req, res) : false
  }
  const peers = new Set()
  const acceptUpgrade = bucket(10, 64)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 3072, perMessageDeflate: false })
  const server = createServer((req, res) => {
    serve(req, res, config, checks).catch(() => {
      if (res.headersSent) res.destroy()
      else res.writeHead(500).end()
    })
  })

  function finish(peer, error) {
    if (!peers.has(peer)) return
    const room = peer.room
    if (room && rooms.delete(room.id)) {
      if (room.owner) owners.delete(room.owner)
      if (room.probe) probeRooms--
    }
    for (const member of room ? [room.source, room.viewer] : [peer]) {
      if (!member || !peers.delete(member)) continue
      member.room = null
      if (member.socket.readyState !== WebSocket.OPEN) continue
      const failed = error && member === peer
      member.socket.send(JSON.stringify(failed ? { type: 'error', message: error } : { type: 'ended' }))
      member.socket.close(failed ? 1008 : 1000)
    }
  }

  function expired(room, now) {
    return now - room.started >= (room.probe ? Math.min(lifetimeMs, 30_000) : lifetimeMs) ||
      now - room.lastFrame >= (room.viewer ? idleMs : pairMs)
  }

  async function receive(peer, bytes, binary) {
    if (!peers.has(peer)) return
    const fail = message => finish(peer, message)
    if (binary || peer.authorizing) return fail('Unexpected message.')
    let msg
    try { msg = JSON.parse(bytes.toString()) } catch { return fail('Invalid message.') }
    if (peer.room) {
      const room = peer.room
      if (expired(room, performance.now())) return finish(peer)
      if (peer !== room.source || !room.viewer || msg?.type !== 'frame' || !validFrame(msg.data)) {
        return fail('Unexpected frame.')
      }
      if (!peer.takeFrame()) return fail('Sending too quickly.')
      const viewer = room.viewer.socket
      if (viewer.readyState !== WebSocket.OPEN || viewer.bufferedAmount > 64 * 1024) return finish(peer)
      if (!room.probe) counters.frames++
      room.lastFrame = performance.now()
      viewer.send(JSON.stringify({ type: 'frame', data: msg.data }))
      return
    }
    if (performance.now() >= peer.deadline) return fail('Connection timed out.')
    if (msg?.type === 'create') {
      if ((requiresKey && !msg.key) || (msg.key !== undefined && typeof msg.key !== 'string')) {
        return fail('Access denied.')
      }
      peer.authorizing = true
      const probe = Boolean(probeKey && matches(msg.key, probeKey))
      const owner = !probe && ownerForCreate ? await ownerForCreate(peer.request) : null
      const ok = probe || (ownerForCreate
        ? typeof owner === 'string' && owner.length > 0 && owner.length <= 256
        : await authorize(msg.key, peer.request))
      peer.request = null
      peer.authorizing = false
      if (!peers.has(peer) || peer.socket.readyState !== WebSocket.OPEN) return
      if (performance.now() >= peer.deadline) return fail('Connection timed out.')
      // No await between the quota check and reserving both the room and owner.
      if (ok !== true) { counters.denied++; return fail('Access denied.') }
      if (owner && owners.has(owner)) return fail('End the other session on this account first.')
      if (probe ? probeRooms : rooms.size - probeRooms >= maxRooms) return fail('Relay is full. Try again later.')
      const id = randomBytes(16).toString('base64url')
      const token = randomBytes(32).toString('base64url')
      const now = performance.now()
      peer.room = { id, token, owner, probe, source: peer, viewer: null, started: now, lastFrame: now }
      rooms.set(id, peer.room)
      if (owner) owners.add(owner)
      if (probe) probeRooms++
      else counters.created++
      peer.socket.send(JSON.stringify({ type: 'created', room: id, token }))
      return
    }
    if (msg?.type !== 'join') return fail('Choose a role first.')
    const room = rooms.get(msg.room)
    if (room && expired(room, performance.now())) finish(room.source)
    if (!room || room.viewer || !rooms.has(room.id) || !matches(msg.token, room.token)) {
      return fail('Invite invalid or expired.')
    }
    peer.request = null
    room.token = null
    room.viewer = peer
    peer.room = room
    room.lastFrame = performance.now()
    peer.socket.send(JSON.stringify({ type: 'joined' }))
    room.source.socket.send(JSON.stringify({ type: 'paired' }))
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (req.url !== '/link' || !allowedOrigin(req, expected)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    if (sockets.clients.size >= maxRooms * 2 + 12 || !acceptUpgrade()) {
      return socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n')
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      const now = performance.now()
      const peer = {
        socket: ws, request: req, room: null, authorizing: false, deadline: now + handshakeMs,
        takeFrame: bucket(framesPerSecond, framesPerSecond * 2), pingAt: now, pongAt: now,
      }
      peers.add(peer)
      ws.on('message', (bytes, binary) => receive(peer, bytes, binary).catch(() => finish(peer, 'Request failed.')))
      ws.on('pong', () => { peer.pongAt = performance.now() })
      ws.once('close', () => finish(peer))
      ws.on('error', () => finish(peer))
    })
  })
  const timer = setInterval(() => {
    const now = performance.now()
    for (const peer of peers) {
      if (!peer.room && now >= peer.deadline) finish(peer, 'Connection timed out.')
      else if (peer.room && expired(peer.room, now)) finish(peer)
      else if (now - peer.pongAt >= 45_000) peer.socket.terminate()
      else if (now - peer.pingAt >= 15_000) {
        peer.pingAt = now
        peer.socket.ping()
      }
    }
  }, Math.max(10, Math.min(1000, handshakeMs, pairMs, idleMs, lifetimeMs)))
  timer.unref()
  server.once('close', () => {
    clearInterval(timer)
    sockets.close()
  })
  server.relayMetrics = metrics
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1'
  const port = Number(process.env.PORT || 8787)
  createRelayServer({
    metricsKey: process.env.RELAY3D_METRICS_KEY,
    probeKey: process.env.RELAY3D_PROBE_KEY,
  }).listen(port, host, () => console.log('Relay3D listening on %s:%d', host, port))
}
