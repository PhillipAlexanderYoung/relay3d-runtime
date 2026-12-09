const THREE = typeof document === 'undefined' ? await import('three') : await import('./vendor/three.module.js')

const rad = Math.PI / 180
const clamp = THREE.MathUtils.clamp
const finite = value => Number.isFinite(value) && Math.abs(value) <= 1e5
const vector = (value, length) => Array.isArray(value) && value.length === length && value.every(finite)
const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const validSize = value => finite(value) && value > 0
const material = (color, metalness = 0.08, roughness = 0.48) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness })

function add(parent, geometry, surface, x = 0, y = 0, z = 0) {
  const part = new THREE.Mesh(geometry, surface)
  part.position.set(x, y, z)
  parent.add(part)
  return part
}

function release(root) {
  root.traverse(node => {
    node.geometry?.dispose()
    node.material?.map?.dispose()
    node.material?.dispose()
  })
}

function check(condition, message = 'This model contains invalid geometry.') {
  if (!condition) throw new Error(message)
}

// Decode a small, passive subset of Three.js JSON. Never invoke ObjectLoader,
// material constructors supplied by a pack, shaders, image decoders or URLs.
function geometryOf(g, budget) {
  const { width: w, height: h, depth: d, radius: r } = g
  if (g.type === 'BoxGeometry' && [w,h,d].every(validSize)) return new THREE.BoxGeometry(w,h,d)
  if (g.type === 'SphereGeometry' && validSize(r)) return new THREE.SphereGeometry(r,24,16)
  if (g.type === 'PlaneGeometry' && [w,h].every(validSize)) return new THREE.PlaneGeometry(w,h)
  if (g.type === 'CylinderGeometry' && [g.radiusTop,g.radiusBottom,h].every(validSize))
    return new THREE.CylinderGeometry(g.radiusTop,g.radiusBottom,h,32)
  if (g.type !== 'BufferGeometry') return null

  const pos = g.data?.attributes?.position
  const indices = g.data?.index?.array
  check(pos?.itemSize === 3 && Array.isArray(pos.array) && pos.array.length > 0 && pos.array.length % 3 === 0)
  const vertices = pos.array.length / 3
  const count = indices === undefined ? vertices : indices?.length
  check(count > 0 && count % 3 === 0)
  budget.vertices -= vertices
  budget.indices -= count
  check(budget.vertices >= 0 && budget.indices >= 0, 'Too many triangles for the mobile viewer.')
  check(pos.array.every(finite))
  if (indices !== undefined)
    check(Array.isArray(indices) && indices.every(i => Number.isInteger(i) && i >= 0 && i < vertices))
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos.array, 3))
  if (indices !== undefined) geometry.setIndex(indices)
  const norm = g.data.attributes.normal
  if (norm?.itemSize === 3 && vector(norm.array, pos.array.length))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(norm.array, 3))
  else geometry.computeVertexNormals()
  return geometry
}

function readAsset(parent, json, tint, budget) {
  check((budget.bytes -= json.length) >= 0, 'Embedded model data exceeds the mobile limit.')
  const asset = JSON.parse(json)
  check(Array.isArray(asset.geometries) && asset.geometries.length <= 512)
  check(!asset.materials || (Array.isArray(asset.materials) && asset.materials.length <= 512))
  const shapes = new Map(asset.geometries.map(g => [g.uuid, g]))
  const colors = new Map((asset.materials || []).map(m => [m.uuid, m.color]))
  function visit(node, owner, depth) {
    check(depth <= 24 && --budget.nodes >= 0, 'This model is too complex for the mobile viewer.')
    if (node.visible === false) return
    const group = new THREE.Group()
    owner.add(group)
    if (node.matrix !== undefined) {
      check(vector(node.matrix,16))
      group.matrix.fromArray(node.matrix)
      group.matrixAutoUpdate = false
    }
    const shape = shapes.get(node.geometry)
    if (node.type === 'Mesh' && shape) {
      const geometry = geometryOf(shape, budget)
      if (geometry) {
        const color = colors.get(Array.isArray(node.material) ? node.material[0] : node.material)
        const surface = material(tint ?? (Number.isInteger(color) && color >= 0 && color <= 0xffffff ? color : 0x9ab3c7))
        surface.side = THREE.DoubleSide
        add(group, geometry, surface)
        ++budget.meshes
      }
    }
    for (const child of node.children || []) visit(child, group, depth + 1)
  }
  visit(asset.object, parent, 0)
}

function solid(parent, spec, tint) {
  const { kind, width, depth } = spec?.profile ?? {}
  if (!['rect','circle'].includes(kind) || !validSize(width) || !validSize(spec.height)) return
  if (kind === 'rect' && !validSize(depth)) return
  const geo = kind === 'circle' ? new THREE.CylinderGeometry(width/2, width/2, spec.height, 36)
    : new THREE.BoxGeometry(width, spec.height, depth)
  add(parent, geo, material(tint ?? (hex(spec.color) ? spec.color : 0x9ab3c7)), 0, spec.height/2)
}

// Only visible, static geometry is imported. Local transforms follow contains
// edges. World transforms are independent. Non-renderable records are skipped.
export function readTwinPack(pack) {
  check(pack?.format === 'PhysicalRemotePack' && pack.formatVersion === 1 && pack.secretsMode !== 'included',
    'Choose an unencrypted Relay3D v1 pack exported without secrets.')
  check(Array.isArray(pack.objects) && pack.objects.length > 0 && pack.objects.length <= 256,
    'Choose a model with 1 to 256 objects.')
  const root = new THREE.Group()
  const nodes = new Map()
  const parentOf = new Map()
  const budget = { nodes: 512, bytes: 8 * 1024 * 1024, vertices: 125000, indices: 450000, meshes: 0 }
  try {
    for (const item of pack.objects) {
      check(typeof item?.id === 'string' && item.id.length <= 512 && !nodes.has(item.id))
      const group = new THREE.Group()
      nodes.set(item.id, group)
      root.add(group)
      const c = item.components ?? {}
      const t = c.transform ?? {}
      for (const edge of item.edges ?? []) {
        if (edge.kind === 'contains') parentOf.set(edge.to, edge.from)
        else if (edge.kind === 'locatedIn') parentOf.set(edge.from, edge.to)
      }
      if (t.position !== undefined) {
        check(vector(t.position,3))
        group.position.fromArray(t.position)
      }
      if (t.rotation !== undefined) {
        const { x, y, z, w } = t.rotation
        check([x,y,z,w].every(finite))
        group.quaternion.set(x,y,z,w).normalize()
      }
      const scale = t.scale ?? c.scale ?? 1
      if (vector(scale,3)) group.scale.fromArray(scale)
      else {
        check(finite(scale))
        group.scale.setScalar(scale)
      }
      if (c.hidden === true) continue
      const tint = hex(c.tint) ? c.tint : undefined
      const data = Object.hasOwn(pack.importedMeshAssets ?? {}, item.id) ? pack.importedMeshAssets[item.id] : null
      const before = budget.meshes
      if (typeof data === 'string') readAsset(group, data, tint, budget)
      if (budget.meshes === before) solid(group, c.constructiveSolid, tint)
    }

    for (const {id, components: c} of pack.objects) {
      if ((c?.transform?.space ?? c?.geometrySemantics?.transformSpace) !== 'local') continue
      const parent = nodes.get(parentOf.get(id))
      if (!parent) continue
      const node = nodes.get(id)
      for (let branch = parent; branch; branch = branch.parent) check(branch !== node, 'The model contains a parent loop.')
      parent.add(node)
    }
    const box = new THREE.Box3().setFromObject(root)
    const size = box.getSize(new THREE.Vector3()).length()
    check(!box.isEmpty() && Number.isFinite(size) && size > 1e-7 && size < 1e8,
      'No displayable embedded meshes or simple solids were found in this pack.')
    root.position.copy(box.getCenter(new THREE.Vector3())).negate()
    const frame = new THREE.Group()
    frame.add(root)
    frame.scale.setScalar(2.2 / size)
    frame.name = typeof pack.name === 'string' && pack.name.trim() ? pack.name.trim().slice(0,80) : 'My twin'
    return frame
  } catch (error) {
    release(root)
    if (error instanceof TypeError || error instanceof SyntaxError) throw new Error('This model has unreadable embedded data.')
    throw error
  }
}

function rounded(w, h, r, depth = 0) {
  const x = w/2, y = h/2
  const shape = new THREE.Shape()
  shape.moveTo(-x+r, -y)
  shape.lineTo(x-r, -y)
  shape.absarc(x-r,-y+r,r,-Math.PI/2,0)
  shape.lineTo(x,y-r)
  shape.absarc(x-r,y-r,r,0,Math.PI/2)
  shape.lineTo(-x+r,y)
  shape.absarc(-x+r,y-r,r,Math.PI/2,Math.PI)
  shape.lineTo(-x,-y+r)
  shape.absarc(-x+r,-y+r,r,Math.PI,Math.PI*1.5)
  if (depth) return new THREE.ExtrudeGeometry(shape, {
    depth, bevelSegments: 3, bevelSize: .008, bevelThickness: .008, curveSegments: 8,
  }).translate(0,0,-depth/2)
  const surface = new THREE.ShapeGeometry(shape)
  const { uv, position } = surface.attributes
  for (let i = 0; i < uv.count; i++) uv.setXY(i,position.getX(i)/w+.5,position.getY(i)/h+.5)
  return surface
}

function phone(screen) {
  const device = new THREE.Group()
  function disk(x,y,z,radius,color,depth=.008) {
    const part = add(device,new THREE.CylinderGeometry(radius,radius,depth,40),material(color,.35,.28),x,y,z)
    part.rotation.x = Math.PI/2
  }
  add(device,rounded(1,2.08,.15,.108),material(0x9db5cc,.45,.22))
  add(device,rounded(.987,2.067,.145,.012),material(0x0a121e,.37,.18),0,0,.064)
  add(device,rounded(.925,2.005,.12),new THREE.MeshBasicMaterial({map:screen}),0,0,.08)
  disk(0,.943,.082,.025,0x030713)
  disk(.003,.948,.088,.010,0x193452)
  add(device,rounded(.968,2.05,.143,.012),material(0x253b55,.26),0,0,-.064)
  add(device,rounded(.436,.476,.095,.035),material(0x465f77,.42),.203,.716,-.09)
  for (const [x,y] of [[.31,.831],[.31,.607],[.10,.72]]) {
    disk(x,y,-.119,.099,0x8297ac,.022)
    disk(x,y,-.134,.086,0x050b14)
    disk(x,y,-.140,.054,0x142843)
    disk(x+.012,y+.015,-.145,.016,0x397792)
  }
  disk(.094,.875,-.12,.035,0xffedbd)
  for (const [x,y,h] of [[-.514,.43,.23],[-.514,.16,.14],[.514,.32,.25]]) {
    add(device,rounded(.017,h,.008,.043),material(0x7e99b0,.35),x,y)
  }
  return device
}

function paintScreen(ctx, data) {
  const { beta, gamma, battery, active, charging } = data
  const ink = active ? '#63f5cd' : '#79c8ff'
  const bg = ctx.createLinearGradient(0,0,380,820)
  bg.addColorStop(0,'#183452')
  bg.addColorStop(.55,'#0b203e')
  bg.addColorStop(1,'#071123')
  ctx.fillStyle = bg
  ctx.fillRect(0,0,380,820)
  ctx.textAlign = 'center'
  const label = (content, x, y, size, color) => {
    ctx.fillStyle = color
    ctx.font = '600 '+size+'px system-ui, sans-serif'
    ctx.fillText(content,x,y)
  }
  label('Relay3D',190,122,35,'#ebf8ff')
  const start = .77 * Math.PI, sweep = 1.46 * Math.PI
  const arc = (r, from, to, color, width) => {
    ctx.beginPath()
    ctx.arc(190,333,r,from,to)
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.stroke()
  }
  ctx.lineCap = 'round'
  arc(129,start,start+sweep,'#365272',16)
  if (battery != null && battery > 0) arc(129,start,start+sweep*battery/100,ink,16)
  for (let i=0; i<=32; i++) {
    const a = start + sweep*i/32
    arc(105,a,a+.003,'#7fa7c6',i%4 === 0 ? 7 : 3)
  }
  label(battery == null ? '—' : Math.round(battery)+'%',190,353,62,'#f2fbff')
  label(charging ? 'CHARGING' : 'BATTERY',190,403,20,ink)
  for (const [x,value,text] of [[105,beta,'PITCH'],[275,gamma,'ROLL']]) {
    label(text,x,539,20,'#a9c3dd')
    label(value == null ? '—' : Math.round(value)+'°',x,593,40,'#f2fbff')
  }
  label(active ? 'CONNECTED' : 'STANDBY',190,720,24,ink)
  ctx.fillStyle = '#91abc1'
  ctx.fillRect(137,793,106,5)
}

function readings(raw) {
  const sample = (v,min,max) => Number.isFinite(v) ? clamp(v,min,max) : null
  return {
    beta: sample(raw.beta,-180,180), gamma: sample(raw.gamma,-90,90),
    battery: sample(raw.battery,0,100), charging: raw.charging === true, active: raw.active === true,
  }
}

// Keep telemetry visible even when a phone browser can't allocate a WebGL context.
function flatTwin(container, screen) {
  screen.style.cssText = 'display:block;height:86%;width:auto;max-width:90%;margin:auto;border:3px solid #7897b2;border-radius:9%;position:relative;top:5%'
  screen.setAttribute('role','img')
  screen.setAttribute('aria-label','Phone telemetry in two dimensions')
  container.append(screen)
  const update = raw => {
    const data = readings(raw)
    paintScreen(screen.getContext('2d'),data)
    screen.style.transform = 'perspective(500px) rotateX('+(.32*data.beta)+'deg) rotateZ('+(.45*data.gamma)+'deg)'
  }
  update({})
  return {
    update,
    reset: () => {},
    loadPack() { throw new Error('3D models require WebGL 2. Live readings still work here.') },
    dispose: () => screen.remove(),
  }
}

/**
 * Render in a container with a CSS height. Pass a complete latest reading to
 * update(). Angles use degrees, battery uses percent and null means unknown.
 * A loaded pack stays local to this view. It replaces the phone until reset().
 */
export function mountTwin(container) {
  const screen = document.createElement('canvas')
  screen.width = 380
  screen.height = 820
  const canvas = document.createElement('canvas')
  let renderer
  try {
    const context = canvas.getContext('webgl2', { antialias: true, alpha: true })
    if (!context) return flatTwin(container, screen)
    renderer = new THREE.WebGLRenderer({ canvas, context, antialias:true, alpha:true })
  } catch {
    return flatTwin(container,screen)
  }
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:pan-y;cursor:grab'
  canvas.setAttribute('role','img')
  canvas.setAttribute('aria-label','Phone digital twin. Drag sideways to rotate.')
  container.append(canvas)
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1,2))
  const display = new THREE.CanvasTexture(screen)
  display.colorSpace = THREE.SRGBColorSpace
  const device = phone(display)
  const stage = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(29,1,.1,40)
  camera.position.set(0,.04,5)
  const pivot = new THREE.Group()
  stage.add(pivot)
  pivot.add(device)
  stage.add(new THREE.HemisphereLight(0xe4f2ff,0x7e9db6,1.65))
  for (const [color,strength,x,y,z] of [[0xffffff,2.3,3,4,3],[0x53ddff,3,-3,2,-2],[0xb8adff,2.2,2,-2,-2]]) {
    const source = new THREE.DirectionalLight(color,strength)
    source.position.set(x,y,z)
    stage.add(source)
  }

  let data = readings({})
  let custom = null, scheduled = 0, yaw = 0, drag = null
  let lastPaint = '', disposed = false
  const target = new THREE.Quaternion()
  const pose = new THREE.Euler(0,0,0,'YXZ')
  const requestDraw = () => {
    if (!scheduled && !disposed && !document.hidden) scheduled = requestAnimationFrame(draw)
  }
  function draw() {
    scheduled = 0
    pivot.quaternion.slerp(target, .26)
    if (pivot.quaternion.angleTo(target) < .001) pivot.quaternion.copy(target)
    else requestDraw()
    if (!custom) {
      const key = [data.active,data.charging,data.battery, data.beta?.toFixed(),data.gamma?.toFixed()].join('|')
      if (key !== lastPaint) {
        paintScreen(screen.getContext('2d'),data)
        display.needsUpdate = true
        lastPaint = key
      }
    }
    renderer.render(stage,camera)
  }
  function orient() {
    // Compress extreme phone angles so the readout stays visible at full tilt.
    pose.set((custom ? .33 : -.09) + .23*rad*data.beta,
      yaw + (custom ? -.52 : -.36) + .23*rad*data.gamma,
      (custom ? 0 : -.10) - .55*rad*data.gamma)
    target.setFromEuler(pose)
    requestDraw()
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = container
    if (!w || !h) return
    renderer.setSize(w,h,false)
    camera.aspect = w/h
    camera.zoom = Math.min(1,camera.aspect * (custom ? 1 : 1.4))
    camera.updateProjectionMatrix()
    requestDraw()
  }
  function select(model) {
    if (custom) {
      pivot.remove(custom)
      release(custom)
    }
    custom = model
    device.visible = !custom
    if (custom) pivot.add(custom)
    canvas.setAttribute('aria-label',(custom?.name ?? 'Phone')+' digital twin. Drag sideways to rotate.')
    yaw = 0
    orient()
    resize()
  }
  const events = new AbortController()
  const { signal } = events
  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return
    drag = { x: event.clientX, yaw }
    canvas.setPointerCapture(event.pointerId)
  },{signal})
  canvas.addEventListener('pointermove',event => {
    if (!drag || !event.isPrimary) return
    yaw = drag.yaw + (event.clientX - drag.x) * .018
    orient()
  },{signal})
  canvas.addEventListener('lostpointercapture', () => { drag = null },{signal})
  canvas.addEventListener('webglcontextrestored', requestDraw,{signal})
  document.addEventListener('visibilitychange', requestDraw,{signal})
  const observer = new ResizeObserver(resize)
  observer.observe(container)
  orient()
  pivot.quaternion.copy(target)
  resize()
  return {
    update(next) { data = readings(next); orient() },
    loadPack(pack) {
      const model = readTwinPack(pack)
      select(model)
      return model.name
    },
    reset() { select(null) },
    dispose() {
      disposed = true
      events.abort()
      observer.disconnect()
      cancelAnimationFrame(scheduled)
      release(pivot)
      renderer.dispose()
      canvas.remove()
    },
  }
}
