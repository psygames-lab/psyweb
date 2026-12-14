import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Replay, Session} from '../src/index.js'

function fixture() {
  const read = name => readFileSync(new URL('../../psyspec/examples/replay/replay_demo_' + name, import.meta.url), 'utf8')
  return Replay.fromJSONL(read('session_manifest.json'), read('raw_events.jsonl'))
}

test('overlay and state follow the same clock in both directions', () => {
  const r = fixture()
  r.seek(13000)
  assert.equal(r.controls['gamepad:0'].south, 1)
  assert.equal(r.controls['keyboard:0'].KeyD, 0)
  r.seek(23000)
  assert.deepEqual(Object.keys(r.controls), [])
  r.seek(3000)
  assert.equal(r.controls['keyboard:0'].KeyD, 1)
  r.speed = 2
  r.play()
  r.advance(0.006)
  r.pause()
  r.advance(1)
  assert.equal(r.positionUsec, 15000)
  assert.equal(r.controls['gamepad:0'].south, 0)
  r.interpolateFields = ['x']
  let shown
  r.applyState = state => { shown = state.x }
  r.seek(15000)
  assert.equal(shown, 1.25)
  assert.equal(r.rows[r.frames[1]].payload.x, 1)
  r.step()
  assert.equal(r.positionUsec, 20000)
  r.step(-1)
  assert.equal(r.positionUsec, 10000)
})

test('simulation stops at first mismatch and keeps recorded state', () => {
  const r = fixture()
  let x
  const reset = profile => ({x: x = profile.initial_state.x})
  const update = (actions, dt) => {
    assert.equal(dt, 0.01)
    x += actions[0].value
    return {x}
  }
  r.simulate(reset, update)
  assert.equal(r.simulated[2].x, 1.5)
  r.rows[9].payload.actions[0].value = 0
  assert.throws(() => r.simulate(reset, update), /Divergence at tick 2/)
  r.seek(20000)
  assert.equal(r.state.x, 1.5)
  assert.equal(r.simulated, null)
  r.manifest.recording.complete = false
  assert.throws(() => r.simulate(reset, update), /Incomplete/)
  delete r.manifest.metadata.replay
  assert.throws(() => r.simulate(reset, update), /unavailable/)
})

test('exported steps can be read and simulated without live input', async () => {
  const s = await new Session({game_name:'test', metadata:fixture().manifest.metadata}).start()
  s.recordInput('keyboard:0', 'KeyD', 1)
  const actions = [{action:'move_x', value:1}]
  s.recordStep(1, actions, {x:1})
  actions.length = 0
  await s.end()
  const files = s.files()
  const r = Replay.fromJSONL(files[s.id + '_session_manifest.json'], files[s.id + '_raw_events.jsonl'])
  r.simulate(() => ({x:0}), a => ({x:a[0].value}))
  r.seekRow(r.frames[0])
  assert.equal(r.controls['keyboard:0'].KeyD, 1)
  assert.equal(r.state.x, 1)
})

test('full device layout persists and Godot native controls map to standard positions', () => {
  const rows = [
    {keycode:81, physical_keycode:4194325, location:2, pressed:true},
    {class:'InputEventMouseButton', x:5, y:3, button_index:3, pressed:true},
    {class:'InputEventJoypadButton', device:1, button_index:9, pressed:true},
    {class:'InputEventJoypadMotion', device:1, axis:5, axis_value:0.7}
  ].map((payload,i) => ({event_type:'input', event_tag:'input_raw', payload, session_elapsed_usec:i+1}))
  const r = new Replay({}, rows)
  assert.deepEqual(r.devices, ['keyboard:0','pointer:0','gamepad:1'])
  assert.deepEqual(Object.keys(r.controls), [])
  r.seek(4)
  assert.equal(r.controls['keyboard:0'].ShiftRight, 1)
  assert.equal(r.controls['pointer:0'].button1, 1)
  assert.equal(r.controls['gamepad:1'].button4, 1)
  assert.equal(r.controls['gamepad:1'].button7, 0.7)
  r.seek(1)
  assert.equal(r.devices.length, 3)
  assert.deepEqual(Object.keys(r.controls), ['keyboard:0'])
})
