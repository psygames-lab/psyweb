import {zip} from './zip.js'

function download(name, blob) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// Optional native controls. The game owns the menu, theme and Play button.
export function mountStudyTools(root, study, onDone) {
  root.innerHTML = `<fieldset>
    <legend>Study</legend>
    <label>Sub ID <input name="subject" maxlength="64" autocomplete="off"></label>
    <label><input type="checkbox" name="enabled"> Gameplay log</label>
    <label><input type="checkbox" name="record"> Video via OBS</label>
    <label>Marker output <select name="driver">
      <option value="none">None</option><option value="mock">Mock · no hardware</option>
      <option value="lsl">LSL</option><option value="loop">Serial loopback</option>
      <option value="serial">Serial</option></select></label>
    <label><input type="checkbox" name="blocks"> Start a new block after each pause</label>
    <div data-bridge hidden>
      <p data-video>Use a separate browser window. OBS captures the whole window and browser audio. Switching tabs interrupts recording.</p>
      <p>Device sessions use a flash and a tone at Play and Stop.</p>
      <button type="button" name="launch" hidden>Open PsyBridge Desktop</button>
      <details><summary>Advanced</summary>
        <label><input type="checkbox" name="external"> Use external PsyBridge</label>
        <div data-external hidden>
          <label>Bridge access key <input name="token" type="password" autocomplete="off"></label>
          <label>Local port <input name="port" type="number" value="18761"></label>
          <p>External mode uses the current OBS scene.</p>
        </div>
      </details>
      <button type="button" name="check">Check devices</button>
      <button type="button" name="offline">Behavior only</button>
    </div>
    <details><summary>Event markers</summary>
      <p>Sync pulses · 241 Start · 242 End · 243 Check</p>
      <div data-rules></div><button type="button" name="reset">Restore defaults</button>
      <div data-test><label>Test code <input name="code" type="number" value="243"></label>
      <button type="button" name="send">Send test marker</button></div>
    </details>
    <details><summary>Sessions</summary><p data-storage></p><div data-history></div></details>
    <p role="status" aria-live="polite"></p><button type="button" name="done">Done</button>
  </fieldset>
  <button type="button" name="cancelCheck" hidden>Cancel connection</button>`
  const find = selector => root.querySelector(selector)
  const {subject, enabled, record, driver, blocks, external, launch, cancelCheck, token, port, code, send, reset, check, offline, done} =
    Object.fromEntries([...root.querySelectorAll('[name]')].map(el => [el.name, el]))
  const guidance = {
    cancelled: 'Connection cancelled. Check devices or choose Behavior only.',
    window_missing: 'Keep the game visible in its own Chrome, Edge or Firefox window and recheck.',
    obs_audio: 'Mute microphone and desktop audio in OBS. The game window supplies audio.',
    site_denied: 'Site access was declined or expired. Check PsyBridge Desktop and retry.',
    busy: 'Another game is using PsyBridge.',
    pairing_failed: 'Check the access key from the running PsyBridge.',
    disconnected: 'Start PsyBridge and check the port and allowed website origin.',
    timeout: 'PsyBridge timed out. Check the service and retry.',
    driver_mismatch: 'Choose the marker output configured in PsyBridge.',
    driver_unavailable: 'Install the selected driver in PsyBridge or switch to Behavior only.',
    serial_missing: 'Check the serial port configured in PsyBridge.',
    obs_disabled: 'Restart PsyBridge with --obs to use video.',
    obs_dependency_missing: 'Install psybridge[obs] in the Bridge environment.',
    obs_unreachable: 'Start OBS and enable its WebSocket server.',
    obs_unavailable: 'Check the OBS WebSocket port and password.',
    obs_busy: 'OBS is busy. Finish active outputs and exit Studio Mode before recording.'
  }
  const status = text => { find('[role=status]').textContent = text }
  const rules = study.config.marker_config?.rules || []
  const fields = rules.map(rule => {
    const label = document.createElement('label')
    const field = document.createElement('input')
    field.type = 'number'
    field.value = rule.code
    label.append(rule.id + ' ', field)
    find('[data-rules]').append(label)
    return [rule.id, field]
  })
  reset.hidden = !rules.length
  reset.onclick = () => fields.forEach(([, field], i) => { field.value = rules[i].code })
  const controls = [...root.querySelectorAll('input, select')]
  const snapshot = () => controls.map(e => e.type === 'checkbox' ? e.checked : e.value)
  let applied = snapshot(), scheduled, checking
  function restore() {
    checking?.abort(new Error('cancelled'))
    controls.forEach((e, i) => { e[e.type === 'checkbox' ? 'checked' : 'value'] = applied[i] })
    refresh()
  }
  root.closest('dialog')?.addEventListener('cancel', restore)
  find('[data-storage]').textContent = study.persist
    ? 'Runs stay in this browser until removed or site data is cleared. Export before leaving a shared computer. Video stays in PsyBridge.'
    : 'Export before leaving this page.'
  function refresh() {
    clearTimeout(scheduled)
    launch.hidden = true
    find('[data-video]').hidden = !record.checked || external.checked
    find('[data-external]').hidden = !external.checked
    if (!enabled.checked) {
      driver.value = 'none'
      record.checked = false
    }
    record.disabled = driver.disabled = blocks.disabled = !enabled.checked
    find('[data-bridge]').hidden = driver.value === 'none' && !record.checked
    find('[data-test]').hidden = driver.value === 'none'
    status(!enabled.checked ? 'Play without recording.' : find('[data-bridge]').hidden ?
      'Behavior only. No Bridge required.' : 'Check devices before playing.')
  }
  subject.oninput = () => { enabled.checked = !!subject.value.trim(); refresh() }
  enabled.onchange = token.oninput = port.oninput = refresh
  driver.onchange = record.onchange = external.onchange = () => {
    refresh()
    if (!external.checked && !find('[data-bridge]').hidden)
      scheduled = setTimeout(() => run('check'), 250)
  }
  offline.onclick = () => { record.checked = false; driver.value = 'none'; refresh() }
  const options = () => ({participant_label: subject.value, enabled: enabled.checked, record: record.checked,
    driver: driver.value, study_blocks: blocks.checked, token: external.checked ? token.value : '', port: external.checked ? port.valueAsNumber : 18761,
    overrides: Object.fromEntries(fields.map(([id, field]) => [id, field.valueAsNumber]))})
  async function run(action) {
    clearTimeout(scheduled)
    launch.hidden = true
    find('fieldset').disabled = true
    const desktop = !external.checked && !find('[data-bridge]').hidden
    const pending = checking = new AbortController()
    const signal = pending.signal
    cancelCheck.hidden = !desktop || action === 'send'
    cancelCheck.onclick = () => pending.abort(new Error('cancelled'))
    const settings = {...options(), signal}
    status(action === 'send' ? 'Sending isolated test…' : desktop ?
      'Connecting… Approve this site in PsyBridge Desktop if prompted.' : 'Checking settings…')
    try {
      if (!desktop && !find('[data-bridge]').hidden && !token.value.trim())
        throw new Error('Enter the access key for the external service.')
      if (action === 'launch') {
        location.href = 'psybridge://start'
        for (let attempt = 0; attempt < 6; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 650))
          signal.throwIfAborted()
          try {
            status(await study.check(settings))
            return
          } catch (error) {
            if (error.message !== 'disconnected') throw error
          }
        }
        throw new Error('disconnected')
      }
      if (action === 'apply') {
        const label = await study.apply(settings)
        status(label ? 'Configured · ' + label : 'Play without recording.')
        applied = snapshot()
        onDone(label)
      } else status(await study.check(settings, action === 'send' ? code.valueAsNumber : undefined))
    } catch (error) {
      if (desktop && ['disconnected', 'pairing_failed'].includes(error.message)) {
        launch.hidden = false
        status('Start PsyBridge Desktop and check again. For the command line service, use Advanced.')
      } else status(guidance[error.message] || error.message)
    } finally {
      checking = undefined
      cancelCheck.hidden = true
      find('fieldset').disabled = false
    }
  }
  launch.onclick = () => run('launch')
  check.onclick = () => run('check')
  send.onclick = () => run('send')
  done.onclick = () => run('apply')
  refresh()
  let generation = 0
  return function showHistory() {
    restore()
    const current = ++generation
    const history = find('[data-history]')
    history.replaceChildren()
    for (const session of study.history) addRun(session)
    study.savedRuns().then(saved => {
      if (generation !== current) return
      for (const run of saved) addRun(run)
      if (!history.children.length) history.textContent = 'No recordings yet.'
    }).catch(() => { find('[data-storage]').textContent = 'Local storage unavailable. Export before leaving.' })

    function addRun(run) {
      const entry = document.createElement('details')
      const summary = document.createElement('summary')
      const {participant_label, wall_time_iso, metadata, recording, transport} = run.manifest
      const complete = recording.complete && recording.status === 'closed' && (!transport || transport.status === 'closed')
      const obs = run.video || run.bridge?.report?.obs
      const video = metadata.equipment?.record ? obs?.status || 'unconfirmed' : 'off'
      summary.textContent = [participant_label, new Date(wall_time_iso).toLocaleString(),
        metadata.equipment?.driver || 'behavior only', complete ? 'Log complete' : 'Incomplete',
        'Video ' + video, run.storageError ? 'Export now · local save failed' : ''].filter(Boolean).join(' · ')
      entry.append(summary)
      const button = (label, action, title = '') => {
        const el = document.createElement('button')
        el.type = 'button'
        el.textContent = label
        el.title = title
        el.onclick = async () => {
          try { await action() } catch (error) { status(error.message) }
        }
        entry.append(el)
      }
      entry.ontoggle = async () => {
        entry.replaceChildren(summary)
        if (!entry.open) return
        if (video === 'archived') {
          const note = document.createElement('p')
          note.textContent = 'Video saved by PsyBridge · ' + run.id + '/' + obs.video
          entry.append(note)
        }
        try {
          const session = run.files ? run : await study.restore(run)
          if (!entry.open) return
          if (complete && !session.manifest.recording.complete)
            summary.textContent = summary.textContent.replace(' · Log complete · ', ' · Incomplete · ')
          button('Export ZIP', () => download(run.id + '.zip', zip(session.files())))
          if (study.config.onReplay && session.rows.some(row => row.event_tag === 'frame_sample'))
            button('Replay session', () => study.config.onReplay(session))
          for (const [suffix, label] of Object.entries({
            '_raw_events.jsonl': 'Event log', '_session_manifest.json': 'Session manifest',
            'marker_config.json': 'Marker mapping', 'marker_requests.jsonl': 'Marker requests',
            'clock_pairs.jsonl': 'Clock pairs'
          })) {
            if (suffix === 'marker_config.json' && !session.config.marker_config) continue
            if (suffix.endsWith('.jsonl') && !suffix.startsWith('_') && !session.bridge) continue
            const name = suffix.startsWith('_') ? run.id + suffix : suffix
            button(label, () => download(name, new Blob([session.files()[name]])), name)
          }
          if (study.persist) button('Remove local copy', async () => {
            if (!confirm('Remove this run from this browser? Export first. Downloaded files and Bridge recordings stay on disk.')) return
            await study.forget(run.id)
            entry.remove()
            study.config.onRemove?.()
            status('Local copy removed.')
          })
        } catch (error) { status(error.message) }
      }
      history.append(entry)
    }
  }
}
