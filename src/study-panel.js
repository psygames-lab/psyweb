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
      <p>Start PsyBridge for this site. Device sessions use a flash and a tone at Play and Stop.</p>
      <label>Bridge access key <input name="token" type="password" autocomplete="off"></label>
      <label>Local port <input name="port" type="number" value="18761"></label>
      <button type="button" name="check">Check devices</button>
      <button type="button" name="offline">Behavior only</button>
    </div>
    <details><summary>Event markers</summary>
      <p>Sync pulses · 241 Start · 242 End · 243 Check</p>
      <div data-rules></div><button type="button" name="reset">Restore defaults</button>
      <div data-test><label>Test code <input name="code" type="number" value="243"></label>
      <button type="button" name="send">Send test marker</button></div>
    </details>
    <details><summary>Sessions</summary><div data-history></div></details>
    <p role="status"></p><button type="button" name="done">Done</button>
  </fieldset>`
  const find = selector => root.querySelector(selector)
  const {subject, enabled, record, driver, blocks, token, port, code, send, reset, check, offline, done} =
    Object.fromEntries([...root.querySelectorAll('[name]')].map(el => [el.name, el]))
  const guidance = {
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
    obs_busy: 'OBS is already recording. Stop that recording before starting another.'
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
  function refresh() {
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
  enabled.onchange = driver.onchange = record.onchange = token.oninput = port.oninput = refresh
  offline.onclick = () => { record.checked = false; driver.value = 'none'; refresh() }
  const options = () => ({participant_label: subject.value, enabled: enabled.checked, record: record.checked,
    driver: driver.value, study_blocks: blocks.checked, token: token.value, port: port.valueAsNumber,
    overrides: Object.fromEntries(fields.map(([id, field]) => [id, field.valueAsNumber]))})
  async function run(action) {
    find('fieldset').disabled = true
    status(action === 'send' ? 'Sending isolated test…' : 'Checking settings…')
    try {
      if (action === 'apply') onDone(await study.apply(options()))
      else status(await study.check(options(), action === 'send' ? code.valueAsNumber : undefined))
    } catch (error) {
      status(guidance[error.message] || error.message)
    } finally {
      find('fieldset').disabled = false
    }
  }
  check.onclick = () => run('check')
  send.onclick = () => run('send')
  done.onclick = () => run('apply')
  refresh()
  return function showHistory() {
    const history = find('[data-history]')
    history.textContent = study.history.length ? 'Export before leaving this page.' : 'No recordings yet.'
    for (const session of study.history) {
      const entry = document.createElement('details')
      const summary = document.createElement('summary')
      const {participant_label, wall_time_iso, metadata, recording, transport} = session.manifest
      const complete = recording.complete && (!transport || transport.status === 'closed')
      const video = metadata.equipment?.record ? session.bridge.report?.obs?.status || 'unconfirmed' : 'off'
      summary.textContent = [participant_label, new Date(wall_time_iso).toLocaleString(),
        metadata.equipment?.driver || 'behavior only', complete ? 'Log complete' : 'Incomplete', 'Video ' + video].join(' · ')
      entry.append(summary)
      entry.ontoggle = () => {
        entry.replaceChildren(summary)
        if (!entry.open) return
        for (const [name, data] of Object.entries(session.files())) {
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = name
          button.onclick = () => {
            const link = document.createElement('a')
            link.href = URL.createObjectURL(new Blob([data]))
            link.download = name
            link.click()
            setTimeout(() => URL.revokeObjectURL(link.href), 1000)
          }
          entry.append(button)
        }
      }
      history.append(entry)
    }
  }
}
