import assert from 'node:assert/strict'
import test from 'node:test'
import { readTwinPack } from '../public/twin.js'

const pack = (objects, importedMeshAssets) => ({
  name: 'Desk', format: 'PhysicalRemotePack', formatVersion: 1,
  secretsMode: 'stripped', objects, importedMeshAssets,
})
const block = id => ({
  id, components: { tint:'#aabbcc', constructiveSolid: {
    profile: { kind:'rect', width:2, depth:1 }, height:3,
  } },
})
function triangle() {
  return {
    object: { type:'Mesh', geometry:'g1', material:'m1' },
    materials: [{ uuid:'m1', type:'ShaderMaterial', color:0x112233, fragmentShader:'not executable' }],
    images: [{ url:'https://invalid.example/photo.png' }],
    geometries: [{ uuid:'g1', type:'BufferGeometry', data:{
      attributes: { position: { itemSize:3, array:[0,0,0, 1,0,0, 0,1,0] } },
      index: { array:[0,1,2] },
    }}],
  }
}

test('local transforms preserve simple solids and parent position', () => {
  const base = block('base')
  const dial = block('dial')
  base.edges = [{ kind:'contains', from:'base', to:'dial' }]
  base.components.transform = { position:[1,0,1] }
  dial.components.transform = { position:[0,3,0], space:'local' }
  dial.components.constructiveSolid.profile.kind = 'circle'
  const frame = readTwinPack(pack([base,dial]))
  assert.equal(frame.name, 'Desk')
  const root = frame.children[0]
  assert.equal(root.children.length,1)
  const [box,child] = root.children[0].children
  assert.equal(box.material.color.getHexString(), 'aabbcc')
  assert.equal(child.position.y,3)
  assert.equal(child.children[0].geometry.type, 'CylinderGeometry')
})

test('geometry uses inert local arrays and ordinary materials even when the pack declares shaders and media', () => {
  const frame = readTwinPack(pack([{id:'part'}],{ part:JSON.stringify(triangle()) }))
  let mesh
  frame.traverse(obj => { if (obj.isMesh) mesh = obj })
  assert.equal(mesh.geometry.getAttribute('position').count, 3)
  assert.equal(mesh.material.type, 'MeshStandardMaterial')
  assert.equal(mesh.material.color.getHex(), 0x112233)
  assert.equal(mesh.material.map, null)
})

test('encrypted, secret-bearing, catalog-only, malformed and oversized models fail closed', () => {
  const model = pack([block('x')])
  assert.throws(() => readTwinPack({...model, format:'PhysicalRemotePackEncrypted'}), /without secrets/)
  assert.throws(() => readTwinPack({...model, secretsMode:'included'}), /without secrets/)
  assert.throws(() => readTwinPack(pack([{ id:'metadata' }])), /No displayable/)
  assert.throws(() => readTwinPack(pack(Array.from({length:257},(_,i)=>block('id'+i)))), /256/)
  assert.throws(() => readTwinPack(pack([{id:'error'}],{error:'{'})), /unreadable/)
  const asset = triangle()
  asset.geometries[0].data.index.array[0] = 3
  assert.throws(() => readTwinPack(pack([{id:'x'}],{x:JSON.stringify(asset)})), /invalid geometry/)
})

test('reject recursive hierarchies and implausible mesh transforms', () => {
  const loop = block('loop')
  loop.components.transform = {space:'local'}
  loop.edges = [{from:'loop',to:'loop',kind:'contains'}]
  assert.throws(() => readTwinPack(pack([loop])), /parent loop/)
  const asset = triangle()
  asset.object.matrix = Array(16).fill(1e99)
  assert.throws(() => readTwinPack(pack([{id:'x'}],{x:JSON.stringify(asset)})), /invalid geometry/)
})

test('the bundled turntable has visible geometry and fits the local viewer', async () => {
  const { readFile } = await import('node:fs/promises')
  const data = await readFile(new URL('../examples/turntable.remote.json', import.meta.url))
  assert.ok(data.byteLength < 8 * 1024 * 1024)
  const pack = JSON.parse(data)
  // Studio uses these flags to expose each part in the editor.
  for (const part of pack.objects) {
    assert.equal(part.capabilities?.spatial, true, part.id)
    assert.equal(part.capabilities?.renderable, true, part.id)
  }
  const model = readTwinPack(pack)
  assert.equal(model.name, 'Marigold 45')
  let visibleMeshes = 0
  model.traverse(node => { if (node.isMesh && node.visible) visibleMeshes++ })
  assert.ok(visibleMeshes >= 4)
})
