import {journal, listRuns, readRun, removeRun} from './archive.js'
import {Bridge, clock, now} from './bridge.js'

export {mountStudyTools} from './study-panel.js'
export {Replay, mountReplay, drawInputs} from './replay.js'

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

function sessionName(subject, game, date) {
  const part = (text, length) => {
    const safe = String(text || '').trim().replace(/[^\p{L}\p{N}_-]+/gu, '-')
    return /[\p{L}\p{N}]/u.test(safe) ? Array.from(safe).slice(0, length).join('') : 'anonymous'
  }
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  const stamp = local.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return ['web_sub-' + part(subject, 20), part(game, 18), stamp, crypto.randomUUID().replaceAll('-', '').slice(0, 10)].join('_')
}

export class Session {
  constructor(config) {
    this.config = config
    this.rows = []
    this.droppedSamples = 0
    this.storageError = false
    this.block = 0
    this.next = {episode: 0, probe: 0}
  }

  async start(equipment) {
    if (this.manifest) throw new Error('Create a new Session for each run')
    const {game_name, study_id, participant_label, build_version, metadata, marker_config} = this.config
    if (!game_name || (marker_config && marker_config.game_name !== game_name))
      throw new Error('Check game_name and marker_config')
    this.rules = markerRules(marker_config, equipment?.pulses || equipment?.record)
    const date = new Date()
    this.id = sessionName(participant_label, game_name, date)
    const info = {...snapshot(metadata || {}), sdk: 'psyweb', sdk_version: '0.1.0', clock_id: clock}
    if (marker_config) info.event_catalog = {id: marker_config.catalog_id, version: marker_config.catalog_version}
    this.manifest = {schema_version: '0.2.0', session_id: this.id, game_name,
      study_id: study_id || game_name, participant_label: participant_label || 'anonymous',
      build_version: build_version || 'dev', platform: 'Web', metadata: info,
      time_origin_usec: now(), wall_time_iso: date.toISOString(), recording: {complete: false}}
    this.active = true
    if (this.config.persist && typeof window !== 'undefined') this.journal = journal(this)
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
          if (!this.active) throw new Error(this.bridge.error)
        }
        await this.bridge.open(equipment, info.event_catalog)
        if (record) await delay(3500)
        if (!this.active) throw new Error(this.bridge.error)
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
      const types = ['keydown', 'keyup', 'pointerdown', 'pointerup', 'pointercancel']
      if (this.config.capture_pointer_motion) types.push('pointermove')
      for (const type of types) {
        listen(window, type, e => {
          if (e.target?.isContentEditable || e.target?.closest?.('input, textarea, select')) return
          if (type === 'pointercancel') return this.log('input', 'input_reset', {device:'pointer:0'})
          this.log('input', 'input_raw', e.code ?
            {type, code: e.code, repeat: e.repeat} : {type, button: e.button, x: e.clientX, y: e.clientY})
        })
      }
    }
    if (this.config.capture_gamepads && navigator.getGamepads) {
      const previous = new Map()
      const poll = () => {
        this.padFrame = requestAnimationFrame(poll)
        if (document.hidden || !document.hasFocus()) return
        const connected = new Set()
        for (const pad of navigator.getGamepads()) {
          if (!pad?.connected) continue
          const device = 'gamepad:' + pad.index
          connected.add(device)
          const values = previous.get(device) ?? {}
          const sample = (key, value) => {
            if (value !== values[key]) this.recordInput(device, key, value)
            values[key] = value
          }
          pad.axes.forEach((value, i) => sample('axis' + i, value))
          pad.buttons.forEach((button, i) => sample('button' + i, button.value))
          previous.set(device, values)
        }
        for (const device of previous.keys()) {
          if (connected.has(device)) continue
          this.log('input', 'input_reset', {device})
          previous.delete(device)
        }
      }
      listen(window, 'blur', () => previous.clear())
      listen(document, 'visibilitychange', () => previous.clear())
      poll()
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
    this.journal?.append()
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

  recordInput(device, control, value) {
    return this.log('input', 'input_raw', {device, control, value})
  }

  recordStep(tick, actions, state) {
    const t = now()
    const sample = snapshot(state)
    this.log('input', 'input_step', {tick, actions}, t)
    this.log('frame', 'frame_sample', {...sample, tick}, t)
  }

  warn(message) {
    if (this.warning === message) return
    this.warning = message
    this.config.onWarning?.(message)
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
        if (++this.droppedSamples === 1) {
          this.warn('Frame sample dropped')
          console.warn('Frame sample dropped', error)
        }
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
    await this.saved
    if (this.manifest.transport?.status === 'interrupted')
      throw new Error(this.manifest.transport.reason || 'interrupted')
  }

  finishTask() {
    this.listeners?.abort()
    if (this.padFrame != null) cancelAnimationFrame(this.padFrame)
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
    const complete = this.droppedSamples === 0 && !['shutdown', 'interrupted', 'open_failed', 'aborted', 'cancelled'].includes(reason)
    this.manifest.recording = {status: 'closed', end_reason: reason, complete, accepted_events: this.rows.length,
      written_events: this.rows.length, dropped_events: 0, dropped_samples: this.droppedSamples, write_error: 0}
    this.saved = this.journal?.close()
  }

  files() {
    if (this.active || !this.manifest) throw new Error('End the session before export')
    const files = {
      [this.id + '_raw_events.jsonl']: lines(this.rows),
      [this.id + '_session_manifest.json']: JSON.stringify(this.manifest, null, 2)
    }
    if (this.config.marker_config && this.config.export_catalog)
      files['marker_config.json'] = JSON.stringify(this.config.marker_config, null, 2)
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

export class StudyTools {
  #equipment
  #busy = false

  constructor(config) {
    this.config = config
    this.label = ''
    this.history = []
    this.persist = config.persist !== false && typeof window !== 'undefined'
  }

  static commonRules() {
    return ['round_start', 'pause', 'resume'].map((id, i) =>
      ({id, match: {event_type: 'gameplay', event_tag: id}, code: 10 + i}))
  }

  static async resolveCatalog(defaults, overrides = {}) {
    const catalog = structuredClone(defaults)
    if (!catalog?.game_name || !Array.isArray(catalog.rules)) throw new Error('Invalid marker catalog')
    const ids = new Set()
    const used = new Set()
    let changed = false
    for (const rule of catalog.rules) {
      if (ids.has(rule.id)) throw new Error('Duplicate marker ID')
      ids.add(rule.id)
      if (Object.hasOwn(overrides, rule.id) && rule.code !== overrides[rule.id]) {
        changed = true
        rule.code = overrides[rule.id]
      }
      if (used.has(rule.code)) throw new Error('Duplicate marker code')
      used.add(rule.code)
    }
    if (Object.keys(overrides).some(id => !ids.has(id))) throw new Error('Unknown marker ID')
    markerRules(catalog, true)
    if (changed) {
      const bytes = new TextEncoder().encode(JSON.stringify([...used]))
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      catalog.catalog_version += '+' + [...hash.slice(0, 5)].map(n => n.toString(16).padStart(2, '0')).join('')
    }
    return catalog
  }

  async check({driver = 'none', record = false, token = '', port = 18761, signal}, code) {
    if (this.session) throw new Error('End the current session first')
    if (code !== undefined && (driver === 'none' || !Number.isInteger(code) || code < 1 || code > 255))
      throw new Error('Select a marker output and a test code from 1 to 255')
    if (!record && driver === 'none') return 'Behavior only'
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('Enter a valid PsyBridge port')
    const bridge = new Bridge('test_web_' + crypto.randomUUID(), () => {})
    const settings = {driver, record, port, token: token.trim()}
    if (code === undefined) {
      const reply = await bridge.check(settings, signal)
      if (reply.check !== 'ready') throw new Error(reply.check || 'Update PsyBridge to check devices')
      return [driver === 'mock' ? 'Mock · no hardware' : driver === 'lsl' ? 'LSL · receiver required at Play' :
        driver !== 'none' ? driver.toUpperCase() : '', record ? (token ? 'OBS ready' : 'OBS ready · game window found') : ''].filter(Boolean).join(' · ')
    }
    await bridge.open({...settings, record: false})
    bridge.marker({event_id: 'test', event_tag: 'test_marker', timestamp_usec: now()}, code)
    await bridge.close()
    const result = bridge.audit.find(p => p.type === 'marker.result')?.body.status
    if (result === 'simulated') return 'Mock · simulated code ' + code + '. No hardware output.'
    if (result !== 'driver_returned') throw new Error('Test unconfirmed')
    return 'Sent ' + code + ' · verify receipt on the recorder'
  }

  async apply(options = {}) {
    if (this.session || this.#busy) throw new Error('Study Tools is busy')
    this.#busy = true
    try {
      const participant = (options.participant_label || '').trim()
      const enabled = options.enabled ?? !!participant
      const {driver = 'none', record = false, port = 18761, token = ''} = options
      const equipment = enabled && (record || driver !== 'none')
        ? {driver, record, port, token: token.trim(), pulses: true} : undefined
      const catalog = enabled && this.config.marker_config
        ? await StudyTools.resolveCatalog(this.config.marker_config, options.overrides) : undefined
      if (catalog && catalog.game_name !== this.config.game_name) throw new Error('Catalog belongs to another game')
      if (equipment) await this.check({...equipment, signal: options.signal})
      options.signal?.throwIfAborted()
      this.#equipment = equipment
      this.settings = {enabled, participant_label: participant, marker_config: catalog, study_blocks: !!options.study_blocks}
      this.label = !enabled ? '' : !equipment ? 'BEHAVIOR ONLY' :
        ['LOG', record && 'VIDEO', driver !== 'none' && driver.toUpperCase()].filter(Boolean).join(' + ')
      return this.label
    } finally {
      this.#busy = false
    }
  }

  async play() {
    if (this.session || this.#busy) throw new Error('Study Tools is busy')
    if (!this.settings?.enabled) return
    const {participant_label, marker_config, study_blocks} = this.settings
    const session = new Session({...this.config, persist: this.persist, export_catalog: true, participant_label, marker_config,
      metadata: {...this.config.metadata, study_blocks},
      onInterrupt: reason => {
        this.#archive(session)
        this.config.onInterrupt?.(reason)
      }})
    this.session = session
    this.#busy = true
    try {
      return await session.start(this.#equipment)
    } catch (error) {
      this.session = undefined
      throw error
    } finally {
      this.#busy = false
    }
  }

  observe(tag, payload = {}) {
    const s = this.session
    if (!s || s.closing || this.#busy) return
    if (this.settings.study_blocks) {
      if (tag === 'pause') s.endBlock(true)
      if (tag === 'round_start' || tag === 'resume') s.beginBlock()
    }
    return s.bridge ? s.logWithMarker('gameplay', tag, payload) : s.log('gameplay', tag, payload)
  }

  async savedRuns() {
    if (!this.persist) return []
    const runs = await listRuns(this.config.game_name)
    return runs.filter(run => run.id !== this.session?.id && !this.history.some(s => s.id === run.id))
      .sort((a, b) => b.manifest.wall_time_iso.localeCompare(a.manifest.wall_time_iso))
  }

  async restore(run) {
    const session = new Session({export_catalog: true, marker_config: run.catalog})
    session.id = run.id
    session.manifest = run.manifest
    const chunks = await readRun(run.id)
    session.rows = chunks.flatMap(chunk => chunk.rows)
    if (!session.rows.length) throw Error('No saved data for this session')
    const stats = run.manifest.recording
    if (stats.complete && (stats.written_events !== session.rows.length ||
        stats.accepted_events !== session.rows.length ||
        session.rows.some((row, i) => row.event_id !== 'EV_' + String(i + 1).padStart(8, '0')))) {
      stats.complete = false
      stats.end_reason = 'storage_incomplete'
    }
    if (run.device) session.bridge = {audit: chunks.flatMap(chunk => chunk.audit || []),
      pairs: chunks.flatMap(chunk => chunk.pairs || []), report: {obs: run.video}}
    return session
  }

  async forget(id) {
    if (this.persist) await removeRun(id)
    this.history = this.history.filter(s => s.id !== id)
  }

  #archive(session) {
    if (session !== this.session) return
    this.session = undefined
    this.history.unshift(session)
    // Retain one immediate replay and every run that lacks a durable copy.
    if (session.journal) session.saved?.then(() => {
      session.persisted = !session.storageError
      this.history = this.history.filter((s, i) => !i || !s.persisted)
    })
  }

  async stop(reason = 'completed') {
    const s = this.session
    if (!s || s.closing) return
    if (this.#busy) {
      s.bridge?.fail('cancelled')
      return
    }
    try {
      await s.end(reason)
    } finally {
      if (!s.active) this.#archive(s)
    }
    return s
  }
}
