import qr from './vendor/qrcode.js'
import { mountTwin } from './twin.js'
import { parseInvite, sessionKey, newSecret, encrypt, decrypt } from './link.js'

const $ = id => document.getElementById(id)
const show = (id, value = true) => { $(id).hidden = !value }
const write = (id, value) => { $(id).textContent = value }
const warn = message => { write('error', message); show('error', Boolean(message)) }
const twin = mountTwin($('twin'))
const initial = () => ({ beta: null, gamma: null, battery: null, charging: null, pulses: 0, active: false })
let current = null, config, offer, ringTimer, reconnect, accessRequest = 0
function takeFragment() {
  const fragment = location.hash
  if (fragment) history.replaceState(null, '', location.pathname)
  return fragment
}
window.addEventListener('hashchange', () => {
  const value = takeFragment()
  if (!value || current) return
  try { invite(value) } catch { warn('Invalid link. Ask for a fresh invitation.') }
})
function screen(name, step, title, description, status) {
  for (const id of ['idle','offer','qr','approval','transmit','receive']) show(id, id === name)
  show('stop', name !== 'idle')
  show('pack', ['idle','transmit','receive'].includes(name))
  document.body.dataset.screen = name
  write('step', step); write('title', title); write('description', description); write('status', status)
}
function paint(state) {
  for (const key of ['beta','gamma']) write(key, state[key] == null ? '—' : Math.round(state[key]) + '°')
  write('battery', state.battery == null ? '—' : state.battery + '%' + (state.charging ? ' +' : ''))
  if (state.pulses > Number($('pulses').textContent)) {
    show('pulseRing'); clearTimeout(ringTimer); ringTimer = setTimeout(() => show('pulseRing', false), 540)
  }
  write('pulses', String(state.pulses))
  twin.update(state)
}
function idle(message = '') {
  warn(message); offer = null
  screen('idle','Twin viewer','Open a digital twin.','Explore a Relay3D model in your browser. Drag to turn it, or link a phone to see it move with you.','Local preview')
  show('paste', false)
  const managed = config?.managed
  const account = managed && typeof config.signedIn === 'boolean'
  show('cloud', Boolean(managed))
  show('login', Boolean(account && !config.signedIn))
  show('logout', Boolean(account && config.signedIn))
  show('payment', Boolean(managed && !config.active && (!account || config.signedIn && config.canCheckout)))
  show('portal', Boolean(managed && (account ? config.canManage : config.active)))
  write('joinOption', reconnect === 'viewer' ? 'Open a new invitation' : managed ? 'View another phone for free' : 'View another phone')
  $('start').firstChild.textContent = reconnect === 'source' ? 'Create a fresh invitation ' : 'Share this phone '
  if (reconnect) {
    write('title', 'Pair again.')
    write('description', reconnect === 'viewer' ? 'Ask the source for a new link or scan its new QR code. The old link has expired.' :
      'Create a new link and confirm the viewer again. Sensors stay off until you approve.')
  }
  show('sender', Boolean(config && (!config.managed || config.active)))
  show('keyLabel', Boolean(config?.requiresKey))
  $('key').value = $('invitation').value = ''
  paint(initial())
}
function end(message) {
  const s = current
  current = null
  reconnect = message && s?.room ? (s.viewer ? 'viewer' : 'source') : null
  if (s) {
    clearTimeout(ringTimer)
    show('pulseRing', false)
    write('age', 'Waiting for the first reading…')
    clearInterval(s.timer); clearTimeout(s.timeout)
    s.socket?.close()
    window.removeEventListener('deviceorientation', s.tilt)
    $('code').width = 0
    $('fallback').value = ''
    show('fallback', false)
    write('copy', 'Copy private link')
  }
  idle(message)
  if (!config || config.managed) void loadAccess()
}
function invite(value) {
  offer = parseInvite(value)
  warn('')
  screen('offer','Viewer · 1 of 2','Watch this phone.','Join the session, then compare the confirmation code on both phones.','Invitation')
}
function drawCode(link) {
  const q = qr(0, 'M')
  q.addData(link); q.make()
  const canvas = $('code'), ctx = canvas.getContext('2d')
  const size = q.getModuleCount()
  canvas.width = canvas.height = (size + 8) * 5
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.fillStyle = '#090e14'
  for (let r=0;r<size;r++) for (let c=0;c<size;c++) if(q.isDark(r,c)) ctx.fillRect((c+4)*5,(r+4)*5,5,5)
}
function stale(s) {
  if (s !== current || !s.last) return
  const age = (performance.now() - s.last) / 1000
  if (age > 5) {
    write('status','Signal lost'); write('age','No recent readings. Check that the source tab is open.')
    paint({ ...initial(), pulses:s.state.pulses })
  } else {
    write('age',s.state.active ? 'Last reading ' + (age < 1 ? 'just now' : Math.floor(age) + 's ago') : 'Sharing paused on the source phone.')
  }
}
async function send(s) {
  if (s !== current || !s.allowed || s.sending || s.socket.readyState !== 1 || s.socket.bufferedAmount > 4096) return
  s.sending = true
  try {
    const live = !s.paused && !document.hidden
    const reading = live ? { ...s.state, active:true } : { ...initial(), pulses:s.state.pulses }
    if (live && s.battery) {
      reading.battery = Math.round(s.battery.level * 100)
      reading.charging = s.battery.charging
    }
    const data = await encrypt(s.key, s.room, { ...reading, seq: ++s.seq })
    if (s !== current || s.socket.readyState !== 1) return
    s.socket.send(JSON.stringify({type:'frame', data}))
    paint(reading)
    write('status', live ? 'Sharing' : 'Paused')
    write('sensor', live ? (reading.beta == null ? 'Tilt unavailable. Send a pulse to test the link.' : 'Tilt the phone to move your twin. Keep this tab visible.') : 'Sensor readings are paused.')
  } finally { s.sending = false }
}
function tick(s) {
  void send(s).catch(() => { if (s === current) end('Could not protect the readings. Start a new link.') })
}
function watchSensors(s) {
  s.tilt = e => {
    if (document.hidden || s.paused) return
    const angle = (n,max) => Number.isFinite(n) && Math.abs(n)<=max ? Math.round(n*10)/10 : null
    s.state.beta = angle(e.beta,180)
    s.state.gamma = angle(e.gamma,90)
  }
  const permission = window.DeviceOrientationEvent?.requestPermission
  const motion = permission ? permission.call(window.DeviceOrientationEvent) : Promise.resolve('granted')
  motion.then(result => {
    if (s === current && result === 'granted') window.addEventListener('deviceorientation', s.tilt)
  }).catch(()=>{})
  navigator.getBattery?.().then(b => { if (current === s) s.battery = b }).catch(()=>{})
}
async function handle(s, m) {
  if (s !== current) return
  if (m.type === 'error' || m.type === 'ended') {
    end(m.type === 'error' ? String(m.message || 'Link refused.') : 'The link ended. Create a new invitation to reconnect.')
  } else if (m.type === 'created' && !s.viewer && !s.room) {
    clearTimeout(s.timeout)
    s.room = m.room
    s.link = location.origin + '/#view=' + m.room + '.' + m.token + '.' + s.secret
    drawCode(s.link)
    screen('qr','Source · 1 of 3','Scan with phone two.','Use the other phone’s camera, open the link and choose Join as viewer.','Waiting')
  } else if ((m.type === 'joined' && s.viewer) || (m.type === 'paired' && !s.viewer)) {
    if (s.connected) return
    s.connected = true
    clearTimeout(s.timeout)
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s.secret + '.' + s.room))
    if (s !== current) return
    const code = String(new DataView(bytes).getUint32(0) % 1000000).padStart(6,'0')
    screen(s.viewer ? 'receive' : 'approval', s.viewer ? 'Viewer · 2 of 2' : 'Source · 2 of 3', 'Check ' + code.slice(0,3) + ' ' + code.slice(3),
      s.viewer ? 'Match this code on the source phone and tap Allow viewing there.' : 'A viewer wants to see this phone’s tilt, battery and pulses.', 'Connected')
    if (s.viewer) s.timer = setInterval(() => stale(s), 500)
    else { $('code').width = 0; s.link = null; $('fallback').value = ''; show('fallback', false) }
  } else if (m.type === 'frame' && s.viewer && s.connected) {
    const state = await decrypt(s.key, s.room, m.data)
    if (s !== current || state.seq <= s.seq) return
    if (!s.last) screen('receive','Viewer · Read only','Live twin.','Move the source phone or send a pulse to see it here.','Live')
    s.last = performance.now() || 1
    s.seq = state.seq; s.state = state
    write('status',state.active ? 'Live' : 'Paused')
    paint(state); stale(s)
  }
}
async function connect(invitation) {
  if (current) return
  if (!window.isSecureContext || !crypto.subtle) { warn('Use HTTPS to pair phones. Local testing also works on localhost.'); return }
  warn('')
  reconnect = null
  const s = current = { viewer:Boolean(invitation), room:invitation?.room, state:initial(), seq:0 }
  const access = $('key').value
  $('key').value = ''
  screen('connecting','Phone link','Connecting…','Opening a private browser session.','Connecting')
  try {
    s.secret = invitation?.secret ?? newSecret()
    s.key = await sessionKey(s.secret)
    if (s !== current) return
    const ws = s.socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/link')
    s.timeout = setTimeout(() => { if (s===current) end('Relay timed out. Try again.') }, 15000)
    ws.onopen = () => {
      if (s !== current) return ws.close()
      ws.send(JSON.stringify(invitation ? {type:'join',room:s.room,token:invitation.token} : {type:'create',key:access}))
    }
    ws.onmessage = async e => {
      try { await handle(s, JSON.parse(e.data)) }
      catch { if (current===s) end('Invalid link data. Start a new session.') }
    }
    ws.onclose = () => { if (s === current) end('Link closed. Start a new session to reconnect.') }
  } catch { if (s === current) end('Could not open this relay. Check the secure connection.') }
}
$('start').onclick = () => connect()
$('accept').onclick = () => connect(offer)
$('allow').onclick = () => {
  const s = current
  if (!s?.connected || s.viewer || s.allowed) return
  s.allowed = true
  screen('transmit','Source · 3 of 3','You’re sharing.','Your viewer sees the readings below. Switching tabs pauses the sensors.','Sharing')
  write('pause','Pause sharing'); $('ping').disabled=false
  watchSensors(s)
  s.timer = setInterval(()=>tick(s), 100)
  tick(s)
}
$('ping').onclick = () => { if (current?.allowed && !current.paused) current.state.pulses++ }
$('pause').onclick = () => {
  const s = current
  s.paused = !s.paused
  write('pause', s.paused ? 'Resume sharing' : 'Pause sharing')
  $('ping').disabled = s.paused
  tick(s)
}
document.addEventListener('visibilitychange', () => { if (current?.allowed) tick(current) })
window.addEventListener('pagehide', () => { if (current || offer) end('') })
$('stop').onclick = () => end('')
$('joinOption').onclick = () => { show('paste', $('paste').hidden); $('invitation').focus() }
$('openInvite').onclick = () => {
  try {
    const url = new URL($('invitation').value.trim())
    if (url.origin !== location.origin || url.pathname !== '/') throw Error()
    invite(url.hash); $('invitation').value=''
  } catch { warn('Use a complete invitation from this relay, or scan the QR code directly.') }
}
$('copy').onclick = async () => {
  const s = current
  try { await navigator.clipboard.writeText(s.link); if (s===current) write('copy','Link copied') }
  catch {
    if (s===current && s.link) { $('fallback').value = s.link; show('fallback'); $('fallback').select() }
  }
}
let modelRequest = 0
async function openModel(read) {
  const request = ++modelRequest
  try {
    const pack = await read()
    if (request !== modelRequest) return
    const name = twin.loadPack(pack)
    write('model', name)
    show('reset')
    write('fileMessage', 'Drag sideways to rotate. This model stays in your browser.')
  } catch (error) {
    if (request === modelRequest) {
      write('fileMessage', error instanceof SyntaxError ? 'Choose a valid package JSON file.' : error.message)
    }
  }
}
$('sample').onclick = () => openModel(async () => {
  const response = await fetch('/examples/turntable.remote.json', { redirect: 'error' })
  if (!response.ok) throw Error('Could not open the turntable. Try again or open a local twin.')
  return response.json()
})
$('file').onchange = event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (file) void openModel(async () => {
    if (file.size > 8 * 1024 * 1024) throw Error('Choose a file no larger than 8 MiB.')
    return JSON.parse(await file.text())
  })
}
$('reset').onclick = () => {
  ++modelRequest
  twin.reset()
  write('model', 'Phone twin')
  show('reset', false)
  write('fileMessage', '')
}
async function billing(button, path, host) {
  button.disabled=true
  try {
    const response = await fetch('/billing/'+path, {method:'POST',redirect:'error'})
    const body = await response.json()
    const url = new URL(body.url)
    if (!response.ok || url.origin !== 'https://' + host || url.username || url.password) throw Error()
    location.assign(body.url)
  } catch { warn('Billing is unavailable. Please try again later.'); button.disabled=false }
}
$('buy').onclick = () => billing($('buy'),'checkout','checkout.stripe.com')
$('portal').onclick = () => billing($('portal'),'portal','billing.stripe.com')
$('login').onsubmit = async event => {
  event.preventDefault()
  $('sendLogin').disabled = true
  warn('')
  write('loginNote', 'Sending your sign-in link…')
  try {
    const res = await fetch('/billing/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: $('email').value.trim() }), redirect: 'error' })
    if (!res.ok || (await res.json()).ok !== true) throw Error()
    $('email').value = ''
    write('loginNote', 'Check your email. Open the link on the phone you want to share, then confirm sign-in.')
  } catch { write('loginNote', 'Could not send a sign-in link. Check the address and try again later.') }
  finally { $('sendLogin').disabled = false }
}
$('logout').onclick = async () => {
  $('logout').disabled = true
  try {
    const res = await fetch('/billing/logout', { method: 'POST', redirect: 'error' })
    if (!res.ok || (await res.json()).ok !== true) throw Error()
    location.replace('/')
  } catch { warn('Could not sign out. Check your connection and try again.'); $('logout').disabled = false }
}
function plan(body) {
  const test = body.test
  const amount = '$' + (body.priceCents / 100).toFixed(2) + '/month'
  const label = test ? 'Relay Cloud · Test' : 'Relay Cloud · Paid'
  write('host', label)
  write('planTitle', body.active ? 'Your plan is active' : label)
  const price = test ? amount + ' in test mode. No real charge.' : amount + ', billed monthly until canceled.'
  const note = body.active ? 'One source session at a time.' :
    body.signedIn && !body.canCheckout ? 'Check your subscription to resume sharing.' : 'Only the source needs a plan.'
  write('price', price + ' ' + note)
  write('buy', test ? 'Try test checkout' : 'Subscribe for ' + amount)
  write('portal', test ? 'Manage test subscription' : 'Manage subscription')
}
async function loadAccess() {
  const request = ++accessRequest
  try {
    const res = await fetch('/config.json', { cache:'no-store', redirect:'error' })
    if (!res.ok) throw Error()
    const next = await res.json()
    if (next.managed) {
      const access = await fetch('/billing/access', { cache:'no-store', redirect:'error' })
      const body = await access.json()
      const live = next.billingMode === 'live'
      if (!access.ok || body.test !== !live || !Number.isSafeInteger(body.priceCents) ||
          body.priceCents <= 0 || (live && typeof body.signedIn !== 'boolean')) throw Error()
      Object.assign(next, { active: body.active === true, signedIn: body.signedIn, test: body.test,
        priceCents: body.priceCents, canManage: body.canManage === true, canCheckout: body.canCheckout === true })
    }
    if (request !== accessRequest) return
    config = next
    if (config.managed) plan(config)
    else write('host','Self-hosted · Free')
    if (!current && !offer) idle($('error').textContent)
  } catch {
    if (request !== accessRequest) return
    config=null
    if (!current && !offer) idle('Could not verify relay access. Reload this page to try again.')
  }
}
window.addEventListener('pageshow', e => {
  if (e.persisted && !current && !offer) {
    $('buy').disabled = $('portal').disabled = false
    void loadAccess()
  }
})
function boot() {
  const fragment = takeFragment()
  if (fragment) {
    try { invite(fragment); write('host','Private invitation'); return }
    catch { warn('Invalid link. Ask for a fresh invitation.') }
  }
  void loadAccess()
}
boot()
