import {drawInputs} from './input-overlay.js'
export {drawInputs}

// Offline playback in elapsed microseconds. No dependency on live sessions or devices.
function upperBound(list, value) {
  let lo = 0, hi = list.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (list[mid] <= value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function matches(a, b) {
  if (typeof a === 'number') return Number.isFinite(b) && Math.abs(a - b) <= 1e-5
  if (!a || typeof a !== 'object') return a === b
  return b && typeof b === 'object' && Array.isArray(a) === Array.isArray(b) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && matches(a[k], b[k]))
}

// Translate Godot 4 native key identifiers in existing recordings.
function godotKey(p) {
  const k = p.physical_keycode || p.keycode
  if (k < 4194304) {
    const ch = String.fromCodePoint(k)
    return ({96:'Backquote',45:'Minus',61:'Equal',91:'BracketLeft',93:'BracketRight',
      92:'Backslash',59:'Semicolon',39:'Quote',44:'Comma',46:'Period',47:'Slash',32:'Space'})[k] ?? ch
  }
  const n = k-4194304
  if (n>=28 && n<=39) return 'F'+(n-27)
  if (n>=134 && n<=143) return 'Numpad'+(n-134)
  if (n>=21 && n<=24) return ['Shift','Control','Meta','Alt'][n-21]+(p.location===2?'Right':'Left')
  return ({1:'Escape',2:'Tab',3:'Tab',4:'Backspace',5:'Enter',6:'NumpadEnter',7:'Insert',
    8:'Delete',9:'Pause',10:'PrintScreen',13:'Home',14:'End',15:'Left',16:'Up',17:'Right',
    18:'Down',19:'PageUp',20:'PageDown',25:'CapsLock',26:'NumLock',27:'ScrollLock',66:'ContextMenu',
    129:'NumpadMultiply',130:'NumpadDivide',131:'NumpadSubtract',132:'NumpadDecimal',133:'NumpadAdd'})[n] ?? String(k)
}

function applyInput(controls, {event_tag: tag, payload: p}) {
  function set(device, control, value) {
    const values = controls[device] ??= Object.create(null)
    values[control] = value
  }
  if (tag === 'input_reset' && p.device) delete controls[p.device]
  else if (['blur', 'focus_lost', 'session_end', 'input_reset'].includes(tag) ||
      (tag === 'visibility' && p.state === 'hidden')) {
    for (const key of Object.keys(controls)) delete controls[key]
  } else if (tag === 'direction_key') set('keyboard:0', p.key, +p.pressed)
  else if (tag === 'input_raw') {
    if (p.control != null) set(p.device, p.control, p.value)
    else if (p.code != null) set('keyboard:0', p.code, +(p.type === 'keydown'))
    else if (p.keycode != null) set('keyboard:0', godotKey(p), +p.pressed)
    else if (p.axis != null) {
      const key = p.axis === 4 ? 'button6' : p.axis === 5 ? 'button7' : 'axis' + p.axis
      set('gamepad:' + p.device, key, p.axis_value)
    } else if (p.class === 'InputEventJoypadButton') {
      const index = [0,1,2,3,8,16,9,10,11,4,5,12,13,14,15][p.button_index]
      if (index != null) set('gamepad:' + p.device, 'button' + index, +p.pressed)
    } else if (p.x != null && p.y != null) {
      set('pointer:0', 'x', p.x)
      set('pointer:0', 'y', p.y)
      const button = p.button ?? ({1:0,2:2,3:1,8:3,9:4})[p.button_index]
      if (p.type !== 'pointermove' && button != null)
        set('pointer:0', 'button' + button, +(p.pressed ?? (p.type === 'pointerdown')))
    }
  }
}

export class Replay extends EventTarget {
  static fromJSONL(manifest, text) {
    return new Replay(typeof manifest === 'string' ? JSON.parse(manifest) : manifest,
      text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)))
  }

  constructor(manifest, rows) {
    super()
    if (!rows.length) throw new Error('Empty recording')
    this.manifest = manifest
    this.rows = rows
    this.times = []
    this.frames = []
    this.events = []
    this.inputRows = []
    const devices = Object.create(null)
    rows.forEach((row, i) => {
      const t = row.session_elapsed_usec
      if (!Number.isSafeInteger(t) || t < (this.times.at(-1) ?? 0) || !row.event_tag ||
          !row.event_type || !row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload))
        throw new Error('Invalid replay row ' + i)
      this.times.push(t)
      if (row.event_tag === 'frame_sample') this.frames.push(i)
      else if (row.event_type === 'gameplay') this.events.push(i)
      if (['input_raw','direction_key'].includes(row.event_tag)) applyInput(devices,row)
      if (['input_raw','direction_key','blur','focus_lost','visibility','session_end','input_reset'].includes(row.event_tag))
        this.inputRows.push(i)
    })
    this.devices = Object.keys(devices)
    this.duration = this.times.at(-1)
    this.index = -1
    this.controls = Object.create(null)
    this.inputCursor = 0
    this.playing = false
    this.speed = 1
    this.interpolateFields = []
    this.seek(0)
  }

  play() {
    if (this.positionUsec >= this.duration) this.seek(0)
    this.playing = true
  }

  pause() { this.playing = false }

  advance(deltaSeconds) {
    if (!this.playing || deltaSeconds < 0 || !(this.speed > 0)) return
    this.seek(this.positionUsec + deltaSeconds * this.speed * 1e6)
    if (this.positionUsec >= this.duration) this.pause()
  }

  seek(usec) {
    if (!Number.isFinite(usec)) throw new Error('Invalid replay time')
    this.positionUsec = Math.min(this.duration, Math.max(usec, 0))
    this.#select(upperBound(this.times, this.positionUsec) - 1)
  }

  seekRow(i) {
    i = Math.min(this.rows.length - 1, Math.max(0, i))
    this.positionUsec = this.times[i]
    this.#select(i)
  }

  step(direction = 1) {
    this.pause()
    if (!this.frames.length) return this.seekRow(this.index + direction)
    const n = direction < 0 ? upperBound(this.frames, this.index - 1) - 1 : upperBound(this.frames, this.index)
    this.seekRow(this.frames[Math.max(0, Math.min(this.frames.length - 1, n))])
  }

  #select(i) {
    if (i < this.index) {
      this.controls = Object.create(null)
      this.inputCursor = 0
    }
    this.index = i
    while (this.inputRows[this.inputCursor] <= i) {
      applyInput(this.controls, this.rows[this.inputRows[this.inputCursor++]])
    }
    const n = upperBound(this.frames, i) - 1
    const sample = j => this.simulated?.[j] ?? this.rows[this.frames[j]]?.payload
    this.state = n < 0 ? null : structuredClone(sample(n))
    const a = this.state, b = sample(n + 1)
    if (a && b && !a.paused && !b.paused && (a.tick == null || b.tick === a.tick + 1) &&
        ['life_index','level','phase','segment'].every(k => a[k] === b[k])) {
      const start = this.times[this.frames[n]], end = this.times[this.frames[n + 1]]
      if (start < this.positionUsec && end > start) {
        for (const k of this.interpolateFields) {
          if (Number.isFinite(a[k]) && Number.isFinite(b[k]))
            a[k] += (b[k] - a[k]) * (this.positionUsec - start) / (end - start)
        }
      }
    }
    if (a) this.applyState?.(structuredClone(a))
    this.dispatchEvent(new Event('change'))
  }

  useRecorded() {
    this.simulated = null
    this.#select(this.index)
  }

  simulate(reset, update) {
    this.useRecorded()
    const {metadata, recording, transport, build_version} = this.manifest
    const profile = metadata?.replay
    if (profile?.version !== 'draft-1' || !profile.input_map || typeof profile.input_map !== 'string' ||
        !profile.state_schema || typeof profile.state_schema !== 'string' || profile.seed == null ||
        !profile.initial_state || typeof profile.initial_state !== 'object' || Array.isArray(profile.initial_state) ||
        !Number.isFinite(profile.step_usec) || profile.step_usec <= 0)
      throw new Error('Simulation unavailable for this recording')
    if (!recording?.complete || recording.status !== 'closed' || recording.write_error ||
        recording.dropped_events || recording.dropped_samples || recording.accepted_events !== this.rows.length ||
        recording.written_events !== this.rows.length || (transport && transport.status !== 'closed'))
      throw new Error('Incomplete recording')
    const result = []
    let tick = 0, pending = false
    let state = reset(structuredClone(profile), build_version)
    if (!state) throw new Error('Incompatible simulation adapter')
    for (const {event_type, event_tag, payload: p} of this.rows) {
      if (event_tag === 'input_step') {
        if (event_type !== 'input' || pending || p.tick !== tick + 1 || !Array.isArray(p.actions))
          throw new Error('Invalid input step at tick ' + (tick + 1))
        tick++
        pending = true
        state = update(structuredClone(p.actions), profile.step_usec / 1e6, tick)
      } else if (event_tag === 'frame_sample') {
        if (event_type !== 'frame' || p.tick !== tick || (!pending && (tick > 0 || result.length)))
          throw new Error('Missing input at tick ' + (tick + 1))
        if (!state || !matches(p, {...state, tick})) throw new Error('Divergence at tick ' + tick)
        result.push(structuredClone({...state, tick}))
        pending = false
      }
    }
    if (pending || !tick) throw new Error('Missing simulation steps or samples')
    this.simulated = result
    this.#select(this.index)
  }
}

export function mountReplay(root, replay) {
  const create = tag => root.appendChild(document.createElement(tag))
  const canvas = create('canvas')
  canvas.style.maxWidth = '100%'
  canvas.style.display = 'block'
  const slider = create('input')
  slider.type = 'range'
  slider.min = 0
  slider.max = replay.duration
  slider.setAttribute('aria-label', 'Session time in microseconds')
  slider.oninput = () => { replay.pause(); replay.seek(+slider.value) }
  const prev = create('button'), play = create('button'), next = create('button')
  prev.textContent = 'Previous'
  prev.onclick = () => replay.step(-1)
  next.textContent = 'Next'
  next.onclick = () => replay.step(1)
  play.onclick = () => replay.playing ? replay.pause() : replay.play()
  const rates = create('select')
  rates.setAttribute('aria-label', 'Playback speed')
  for (const rate of [0.25, 0.5, 1, 2]) rates.add(new Option(rate + '×', rate, false, rate === 1))
  rates.onchange = () => { replay.speed = +rates.value }
  const render = () => {
    slider.value = replay.positionUsec
    drawInputs(canvas, replay.controls, replay.devices)
  }
  render()
  replay.addEventListener('change', render)
  let last = performance.now(), frame
  function animate(t) {
    replay.advance(Math.max(0, t-last)/1000)
    play.textContent = replay.playing ? 'Pause' : 'Play'
    last = t
    frame = requestAnimationFrame(animate)
  }
  animate(last)
  return () => {
    cancelAnimationFrame(frame)
    replay.removeEventListener('change', render)
    for (const node of [canvas, slider, prev, play, next, rates]) node.remove()
  }
}
