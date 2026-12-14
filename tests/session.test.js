import test from 'node:test'
import assert from 'node:assert/strict'
import {Session} from '../src/index.js'

test('frame errors count as data loss and later samples still arrive', async t => {
  let tick, index = 0
  globalThis.requestAnimationFrame = fn => { tick = fn; return 1 }
  globalThis.cancelAnimationFrame = () => { tick = null }
  t.after(() => {
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  })
  const warn = t.mock.method(console, 'warn', () => {})
  const s = await new Session({game_name:'target'}).start()
  s.sampleFrames(() => {
    if (++index === 2) throw new Error('sample failed')
    if (index === 4) return
    return {x: index === 3 ? NaN : index}
  })
  for (let i = 0; i < 5; i++) tick()
  await s.end()
  assert.equal(tick, null)
  assert.equal(warn.mock.callCount(), 1)
  assert.deepEqual(s.rows.filter(r => r.event_type === 'frame').map(r => r.payload.x), [1,5])
  assert.equal(s.manifest.recording.complete, false)
  assert.equal(s.manifest.recording.dropped_samples, 3)
})

test('pure sessions snapshot payloads, track scopes and mark only matched explicit calls', async () => {
  const s = await new Session({game_name:'target', marker_config:{
    game_name:'target', catalog_id:'task', catalog_version:'1',
    rules:[{id:'hit',code:17,match:{event_type:'gameplay',event_tag:'response','payload.hit':true}}]
  }}).start()
  const payload = {hit:true}
  s.beginBlock()
  s.startScope('episode', 'round')
  s.startScope('probe','target')
  const hit = s.logWithMarker('gameplay','response',payload)
  payload.hit = false
  s.logWithMarker('gameplay','response',payload)
  s.log('gameplay','response',{hit:true})
  assert.throws(() => s.files())
  await s.end()
  const files = s.files()
  const rows = files[s.id + '_raw_events.jsonl'].trim().split('\n').map(JSON.parse)
  const markers = rows.filter(row => row.event_type === 'marker')
  assert.equal(markers.length, 1)
  assert.equal(markers[0].payload.marker.linked_event_id, hit.event_id)
  assert.deepEqual(rows.find(row => row.event_id === hit.event_id).payload, {hit:true})
  assert.deepEqual(rows.slice(-4).map(row => row.event_tag), ['probe_end','episode_end','block_end','session_end'])
  assert.equal(s.manifest.recording.written_events, rows.length)
  assert.throws(() => s.log('game','event'))
})

test('a failed pairing cannot silently continue as a behavioral session', async () => {
  const s = new Session({game_name:'target'})
  await assert.rejects(s.start({port:1, token:'wrong'}))
  assert.equal(s.manifest.transport.status, 'interrupted')
  assert.equal(s.active, false)
})

test('invalid rules are refused before pairing and invalid events cannot poison the export', async () => {
  const rule = {id:'a',code:17,match:{event_type:'gameplay',event_tag:'hit'}}
  const session = rules => new Session({game_name:'demo',marker_config:{
    game_name:'demo',catalog_id:'demo',catalog_version:'1',rules}})
  await assert.rejects(session([rule,rule]).start(), /Ambiguous/)
  await assert.rejects(session([{...rule,code:17.5}]).start(), /Invalid marker code/)
  await assert.rejects(session([{...rule,code:241}]).start({pulses:true}), /Reserved/)
  const s = await session([rule]).start()
  assert.throws(() => s.logWithMarker('gameplay','hit',{},Number.MAX_SAFE_INTEGER))
  assert.throws(() => s.logWithMarker('gameplay','hit',{v:1n}))
  await s.end()
  assert.equal(s.rows.length,2)
  assert.equal(Object.keys(s.files()).length,2)
})

test('input handlers stop before the asynchronous closing handshake', async () => {
  const session = await new Session({game_name:'demo'}).start()
  const listeners = session.listeners = new AbortController()
  session.beginBlock()
  session.startScope('episode','round')
  session.startScope('probe','test')
  session.bridge = {
    close: async () => assert.ok(listeners.signal.aborted),
    summary: () => ({status:'closed'})
  }
  await session.end()
  assert.deepEqual(session.rows.slice(-4).map(r => r.event_tag), ['probe_end','episode_end','block_end','session_end'])
})

test('selectors follow JSON object keys without indexing arrays', async () => {
  const s = await new Session({game_name:'demo',marker_config:{
    game_name:'demo',catalog_id:'demo',catalog_version:'1',
    rules:[{id:'hit', code:17, match:{event_type:'gameplay',event_tag:'test','payload.hits.0':true}}]
  }}).start()
  s.logWithMarker('gameplay','test',{hits:[true]})
  const source = s.logWithMarker('gameplay','test',{hits:{'0':true}})
  await s.end()
  const markers = s.rows.filter(r => r.event_type === 'marker')
  assert.equal(markers.length,1)
  assert.equal(markers[0].payload.marker.linked_event_id, source.event_id)
})
