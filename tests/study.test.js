import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {StudyTools} from '../src/index.js'

const fixture = new URL('../../psyspec/examples/study_tools.json', import.meta.url)
const spec = existsSync(fixture) && JSON.parse(readFileSync(fixture))
const catalog = {catalog_id: 'sample.test', catalog_version: '1.0.0', game_name: 'sample',
  rules: StudyTools.commonRules()}
const create = () => new StudyTools({game_name: 'sample', marker_config: catalog})

test('ordinary play, opt-in, behavior only and clearing Sub ID', async () => {
  const tools = create()
  assert.equal(await tools.play(), undefined)
  assert.equal(await tools.apply({participant_label: ' A '}), 'BEHAVIOR ONLY')
  assert.equal(tools.session, undefined)
  const session = await tools.play()
  await assert.rejects(tools.play(), /busy/)
  await assert.rejects(tools.apply({}), /busy/)
  tools.observe('round_start')
  await tools.stop()
  await tools.stop()
  assert.equal(session.manifest.participant_label, 'A')
  assert.deepEqual(session.rows.map(r => r.event_tag), ['session_start', 'round_start', 'session_end'])
  assert.equal(tools.history.length, 1)
  assert.equal(await tools.apply({participant_label: ' ', driver: 'mock', record: true}), '')
  assert.equal(await tools.play(), undefined)
})

test('explicit catalog, stable overrides, conflicts and access checks', async () => {
  if (spec) assert.deepEqual(StudyTools.commonRules(), spec.common_rules)
  const tools = create()
  const legacy = structuredClone(catalog)
  legacy.rules = [{id: 'manual', code: 12, match: {event_type: 'gameplay', event_tag: 'response'}}]
  assert.deepEqual(await StudyTools.resolveCatalog(legacy), legacy)
  for (const code of spec.invalid_round_codes || [0, 11, 241, 242, 243, 256, 1.5])
    await assert.rejects(StudyTools.resolveCatalog(catalog, {round_start: code}))
  await assert.rejects(StudyTools.resolveCatalog(catalog, {unknown: 2}))
  const collision = structuredClone(catalog)
  collision.rules[1].match = collision.rules[0].match
  await assert.rejects(StudyTools.resolveCatalog(collision), /Ambiguous/)
  await tools.apply({participant_label: 'a', overrides: {round_start: 1}})
  await assert.rejects(tools.apply({participant_label: 'a', record: true, port: 0}), /valid PsyBridge port/)
  await tools.play()
  const run = await tools.stop()
  const saved = JSON.parse(run.files()['marker_config.json'])
  assert.equal(saved.rules[0].code, 1)
  assert.equal(catalog.rules[0].code, 10)
  assert.equal(saved.catalog_version, run.manifest.metadata.event_catalog.version)
  assert.notEqual(saved.catalog_version, catalog.catalog_version)
})

test('PsySpec block ordering', {skip: !spec}, async () => {
  for (const scenario of spec.scenarios) {
    const tools = create()
    await tools.apply({participant_label: 'A', study_blocks: scenario.split})
    await tools.play()
    for (const rule of spec.common_rules) tools.observe(rule.id)
    const run = await tools.stop()
    assert.deepEqual(run.rows.slice(1, -1).map(row => row.event_tag), scenario.tags)
  }
})

test('session names include a safe pseudonym and local time without merging consecutive runs', async () => {
  const tools = create()
  await tools.apply({participant_label: 'S01 / 组'})
  const first = await tools.play()
  await tools.stop('shutdown')
  assert.match(first.id, /^web_sub-S01-组_sample_\d{8}-\d{6}_[0-9a-f]{10}$/)
  assert.equal(first.manifest.recording.complete, false)
  assert.equal(first.manifest.participant_label, 'S01 / 组')
  const next = await tools.play()
  assert.notEqual(next.id, first.id)
  await tools.stop()
})

test('a disconnect during close cannot return a successful stop', async () => {
  const tools = create()
  await tools.apply({participant_label:'A'})
  const session = await tools.play()
  session.bridge = {summary: () => ({status:'interrupted',reason:'disconnected'})}
  session.bridge.close = async () => session.finish('interrupted')
  await assert.rejects(tools.stop(), /disconnected/)
  assert.equal(tools.history.length, 1)
  assert.equal(session.manifest.recording.complete, false)
})
