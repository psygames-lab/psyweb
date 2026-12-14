import {Bridge, clock, now} from './bridge.js'

const lines = rows => rows.map(row => JSON.stringify(row) + '\n').join('')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function markerRules(config, pulses) {
  if (!config) return []
  const rules = structuredClone(config.rules)
  if (!config.catalog_id || !config.catalog_version || !Array.isArray(rules))
    throw new Error('Invalid marker catalog')
  for (const [i, {id,code,match}] of rules.entries()) {
    if (!Number.isInteger(code) || code < 1 || code > 255) throw new Error('Invalid marker code')
    if (pulses && [241,242,243].includes(code)) throw new Error('Reserved pulse code')
    if (![id,match?.event_type,match?.event_tag].every(v => typeof v === 'string' && v))
      throw new Error('Invalid marker rule')
    for (const [key, value] of Object.entries(match)) {
      if (key === 'event_type' || key === 'event_tag') continue
      if (!key.startsWith('payload.') || key.split('.').includes('') ||
          !(typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)))
        throw new Error('Invalid selector ' + key)
    }
    for (const previous of rules.slice(0, i)) {
      if (Object.keys(match).every(key => !Object.hasOwn(previous.match,key) || previous.match[key] === match[key]))
        throw new Error('Ambiguous marker rules: ' + id)
    }
  }
  return rules
}

function snapshot(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected an object')
  return JSON.parse(JSON.stringify(payload, (_, value) => {
    if (value === undefined || typeof value === 'number' && !Number.isFinite(value))
      throw new Error('Use finite JSON values')
    return value
  }))
}

export class Session {
  constructor(config) {
    this.config = config
    this.rows = []
    this.droppedSamples = 0
    this.block = 0
    this.next = {episode: 0, probe: 0}
  }

  async start(equipment) {
    if (this.manifest) throw new Error('Create a new Session for each run')
    const {game_name, study_id, participant_label, build_version, metadata, marker_config} = this.config
    if (!game_name || (marker_config && marker_config.game_name !== game_name))
      throw new Error('Check game_name and marker_config')
    this.rules = markerRules(marker_config, equipment?.pulses || equipment?.record)
    this.id = 'web_' + crypto.randomUUID()
    const info = {...snapshot(metadata || {}), sdk: 'psyweb', sdk_version: '0.1.0', clock_id: clock}
    if (marker_config) info.event_catalog = {id: marker_config.catalog_id, version: marker_config.catalog_version}
    this.manifest = {schema_version: '0.2.0', session_id: this.id, game_name,
      study_id: study_id || game_name, participant_label: participant_label || 'anonymous',
      build_version: build_version || 'dev', platform: 'Web', metadata: info,
      time_origin_usec: now(), wall_time_iso: new Date().toISOString(), recording: {complete: false}}
    this.active = true
    this.log('session', 'session_start', {}, this.manifest.time_origin_usec)
    if (equipment) {
      const {driver = 'mock', record = false, pulses = false} = equipment
      info.equipment = {driver, record, pulses: pulses || record, protocol: '0.1'}
      this.bridge = new Bridge(this.id, reason => {
        this.finish('interrupted')
        this.config.onInterrupt?.(reason)
      })
      try {
        if (pulses || record) {
          this.audio = new AudioContext()
          await this.audio.resume()
        }
        await this.bridge.open(equipment, info.event_catalog)
        if (record) await delay(3500)
        if (this.audio) await this.syncPulse('start')
        if (!this.active) throw new Error(this.bridge.error)
      } catch (e) {
        this.bridge.fail(e.message)
        throw e
      }
    }
    if (typeof document !== 'undefined') this.observe()
    return this
  }

  observe() {
    this.listeners = new AbortController()
    const listen = (target, type, fn) =>
      target.addEventListener(type, fn, {signal: this.listeners.signal})
    for (const type of ['blur', 'focus']) listen(window, type, () => this.log('session', type))
    listen(document, 'visibilitychange', () =>
      this.log('session', 'visibility', {state: document.visibilityState}))
    if (this.config.capture_input) {
      for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup']) {
        listen(window, type, e => this.log('input', 'input_raw', e.code ?
          {type, code: e.code, repeat: e.repeat} : {type, button: e.button, x: e.clientX, y: e.clientY}))
      }
    }
  }

  log(event_type, event_tag, payload = {}, timestamp_usec = now()) {
    if (!this.active || this.closing) throw new Error('Session is not active')
    return this.#append(event_type, event_tag, payload, timestamp_usec)
  }

  #append(event_type, event_tag, payload, timestamp_usec = now()) {
    if (!Number.isSafeInteger(timestamp_usec) || timestamp_usec > now() || timestamp_usec < (this.rows.at(-1)?.timestamp_usec ?? this.manifest.time_origin_usec))
      throw new Error('Expected nondecreasing integer microseconds')
    const row = {event_id: 'EV_' + String(this.rows.length + 1).padStart(8, '0'),
      event_type, event_tag, timestamp_usec,
      session_elapsed_usec: timestamp_usec - this.manifest.time_origin_usec,
      payload: snapshot(payload)}
    if (this.inBlock) row.block_index = this.block
    if (this.episode) row.episode_id = this.episode
    if (this.probe) row.probe_id = this.probe
    this.rows.push(row)
    return {...row, payload: structuredClone(row.payload)}
  }

  logWithMarker(type, tag, payload = {}, timestamp = now()) {
    const row = this.log(type, tag, payload, timestamp)
    const match = this.rules.find(rule => Object.entries(rule.match).every(([path, value]) =>
      path.split('.').reduce((obj, key) =>
        obj && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key)
          ? obj[key] : undefined, row) === value))
    if (match) {
      const {code, id} = match
      if (this.bridge) this.bridge.marker(row, code)
      else this.log('marker', 'marker_sent', {marker: {code, label: id, driver: 'mock',
        linked_event_id: row.event_id}}, timestamp)
    }
    return row
  }

  beginBlock() {
    if (!this.active || this.closing) throw new Error('Session is not active')
    if (this.inBlock) return
    if (this.resting) this.log('block', 'break_end', {after_block: this.block})
    this.resting = false
    this.inBlock = true
    this.log('block', 'block_start', {block: ++this.block})
  }

  endBlock(rest = false) {
    if (!this.inBlock) return
    this.log('block', 'block_end', {block: this.block})
    this.inBlock = false
    this.resting = rest
    if (rest) this.log('block', 'break_start', {after_block: this.block})
  }

  startScope(kind, type, metadata = {}) {
    if (!this.active || this.closing) throw new Error('Session is not active')
    if (!['episode', 'probe'].includes(kind) || this[kind]) throw new Error('Invalid or active scope')
    const id = (kind === 'episode' ? 'E_' : 'P_') + String(++this.next[kind]).padStart(5, '0')
    this[kind] = id
    const payload = {[kind + '_id']: id, [kind + '_type']: type, metadata}
    if (kind === 'episode') payload.episode_index = this.next.episode
    this.log(kind, kind + '_start', payload)
    return id
  }

  endScope(kind, metadata = {}) {
    if (!['episode', 'probe'].includes(kind) || !this[kind]) return
    this.log(kind, kind + '_end', {[kind + '_id']: this[kind], metadata})
    this[kind] = null
  }

  sampleFrames(sample, interval = 1) {
    if (!this.active || this.closing) throw new Error('Session is not active')
    if (!Number.isInteger(interval) || interval < 1) throw new Error('Expected a positive frame interval')
    let index = 0
    const tick = () => {
      this.frame = requestAnimationFrame(tick)
      if (++index % interval !== 0) return
      try {
        this.log('frame', 'frame_sample', sample() ?? null)
      } catch (error) {
        if (++this.droppedSamples === 1) console.warn('Frame sample dropped', error)
      }
    }
    if (this.frame != null) cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(tick)
  }

  async syncPulse(label = 'check') {
    if (!this.audio || !this.active || this.closing) throw new Error('Enable pulses when starting the session')
    await this.#pulse(label)
  }

  async #pulse(label) {
    const bars = document.createElement('div')
    bars.style.cssText = 'position:fixed;inset:0;margin:auto;width:108px;height:30px;z-index:2147483647;pointer-events:none;background:linear-gradient(to right,magenta 33.33%,lime 33.33% 66.67%,magenta 66.67%)'
    document.body.append(bars)
    const tone = this.audio.createOscillator()
    const gain = this.audio.createGain()
    gain.gain.value = 0.12
    tone.frequency.value = 1000
    tone.connect(gain).connect(this.audio.destination)
    tone.start()
    tone.stop(this.audio.currentTime + 0.1)
    const code = label === 'start' ? 241 : label === 'end' ? 242 : 243
    const row = this.#append('media', 'sync_pulse', {label, code})
    if (this.bridge.driver !== 'none') this.bridge.marker(row, code)
    await delay(200)
    bars.remove()
    await delay(200)
  }

  async end(reason = 'completed') {
    if (!this.active || this.closing) return
    this.finishTask()
    this.closing = true
    if (this.audio) await this.#pulse('end')
    if (this.active && this.bridge) await this.bridge.close()
    this.finish(reason)
  }

  finishTask() {
    this.listeners?.abort()
    if (this.frame != null) cancelAnimationFrame(this.frame)
    this.endScope('probe')
    this.endScope('episode')
    this.endBlock()
    if (this.resting) this.log('block', 'break_end', {after_block: this.block})
    this.resting = false
  }

  finish(reason) {
    if (!this.active) return
    this.finishTask()
    this.audio?.close()
    this.#append('session', 'session_end', {reason})
    this.active = false
    if (this.bridge) this.manifest.transport = this.bridge.summary()
    this.manifest.recording = {status: 'closed', complete: this.droppedSamples === 0, accepted_events: this.rows.length,
      written_events: this.rows.length, dropped_events: 0, dropped_samples: this.droppedSamples, write_error: 0}
  }

  files() {
    if (this.active || !this.manifest) throw new Error('End the session before export')
    const files = {
      [this.id + '_raw_events.jsonl']: lines(this.rows),
      [this.id + '_session_manifest.json']: JSON.stringify(this.manifest, null, 2)
    }
    if (this.bridge) {
      files['marker_requests.jsonl'] = lines(this.bridge.audit)
      files['clock_pairs.jsonl'] = lines(this.bridge.pairs)
    }
    return files
  }

  async saveTo(parent) {
    const dir = await parent.getDirectoryHandle(this.id, {create: true})
    for (const [name, data] of Object.entries(this.files())) {
      const file = await dir.getFileHandle(name, {create: true})
      const stream = await file.createWritable()
      await stream.write(data)
      await stream.close()
    }
  }
}
