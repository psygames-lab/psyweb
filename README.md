<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/psygames-lab/.github/main/profile/assets/marks/dark/psyweb.png">
    <img align="absmiddle" src="https://raw.githubusercontent.com/psygames-lab/.github/main/profile/assets/marks/psyweb.png?v=2" width="56" height="56" alt="">
  </picture>
  PsyWeb
</h1>

[简体中文](README.zh-CN.md) · [Website](https://psygames-lab.github.io/) · [PsyGames Lab](https://github.com/psygames-lab) · [Architecture](https://github.com/psygames-lab/.github/blob/main/profile/README.md#architecture) · [Device session diagram](https://github.com/psygames-lab/psybridge#how-a-session-works)

Capture browser events with a native JavaScript module. No bundler or Godot installation is required.

For game integration, follow the [Study Tools design guide](https://github.com/psygames-lab/psyspec/blob/main/STUDY_TOOLS.md). It covers menu behavior, session boundaries, browser pairing and shared marker semantics. The [Study Tools example](example/study.html) uses the optional browser panel and controller.

## Web game architecture

![Canvas 2D, Phaser and Three.js connect to PsyWeb for recording, state and input replay, and optional PsyBridge outputs.](docs/architecture.png)

Games can use TypeScript and Vite with any of these renderers. Keep the simulation on a fixed time step, pass input and state to PsyWeb, and render the same state during replay. A browser session can export research data locally. Only device markers and OBS require a running PsyBridge.

## Try the demo

From this repository run `python -m http.server 8000 --bind 127.0.0.1`. Open the [local demo](http://127.0.0.1:8000/example/) in Chrome. Leave **Behavior only** selected and click **Start → Hit → Miss → Hit → End**.

Choose **Save to folder** or download all files for the run into one directory. Sessions stay in memory. Previous runs remain available in the expandable download list until you reload or close the page.

## Study Tools

Open [Target with Study Tools](http://127.0.0.1:8000/example/study.html) on the same server. Play once without capture. Enter a Sub ID in Study Tools, enable pause splitting, select Done and use Play → Pause → Resume → Stop. Open **Study Tools → Sessions** to export the SDK files as one ZIP, download individual files or remove a local copy. OBS video and Bridge receipts stay in the Bridge folder. Only use a pseudonymous Sub ID. See [session filenames](https://github.com/psygames-lab/psyspec#session-filenames). Update PsyBridge before using LSL.

Study Tools checkpoints new runs in IndexedDB every second or 120 events. Reopen the same game in the same browser profile and origin (including port). An interrupted tab can lose the last uncommitted batch. Recovered partial runs remain incomplete. Export and verify before removing a run on a shared computer. Site data may be cleared or evicted, and private browsing may discard it. If storage fails, export the in-memory copy immediately. Set `persist: false` on StudyTools for memory-only capture. Direct Session users opt in with `persist: true`. Access keys and setup fields are excluded from storage.

```js
import {StudyTools, mountStudyTools} from './src/index.js'

const study = new StudyTools({
  game_name: 'target',
  marker_config: {game_name: 'target', catalog_id: 'target.example',
    catalog_version: '1.0.0', rules: StudyTools.commonRules()},
  onInterrupt: reason => console.error('Session interrupted', reason)
})
const showHistory = mountStudyTools(panel, study, label => {
  menuButton.textContent = label ? 'Study Tools · ' + label : 'Study Tools'
  panel.hidden = true
})
```

Supply the panel element and menu button from the game. Call `showHistory()` each time the panel opens. The game owns the styles and menu. For custom controls, call `await study.apply({participant_label, study_blocks, overrides})`. Overrides map rule IDs to integer codes. For automatic device checks pass `driver` or `record`. Open PsyBridge Desktop on Windows, then approve the exact browser origin once. A packaged Desktop with browser launch enabled can also be opened from the panel. Only supply `port` and `token` for an external service under **Advanced**. Use a dedicated Chrome, Edge or Firefox window for Desktop video. OBS captures the browser frame and may include audio from other tabs. Changing tabs interrupts the recording. Applying checks devices without starting capture. Use `study.check(options, code)` for an explicit isolated test.

Call `await study.play()` from the Play gesture. It returns a Session when enabled and leaves ordinary play unrecorded. Report each real transition once with `study.observe('round_start')`, `study.observe('pause')` and `study.observe('resume')`. Use `study.observe(tag, payload)` for other game events. Await `study.stop()` at the end or use it to cancel preparation. Handle interruptions and allow export of incomplete runs. The active session also supports input and state capture. Run `node --test` with a sibling PsySpec checkout to include the shared examples.

## Record a session

Create a new `Session` for each run.

```js
import {Session} from './src/index.js'

const s = new Session({game_name: 'target'})
await s.start()
s.beginBlock()
s.log('gameplay', 'response', {hit: true})
await s.end()
const files = s.files() // Maps filenames to UTF-8 text.
```

In a button handler, use `await s.saveTo(await window.showDirectoryPicker())` to write a session subfolder. Use `s.files()` to offer individual downloads when directory access is unavailable.

## State and input replay

Use `s.sampleFrames(() => game.captureState())` for state recording. Use `s.recordInput('keyboard:0', 'KeyD', 1)` for a gameplay control and zero for release. Optional session settings include `capture_input` for keys and pointer buttons, `capture_pointer_motion` for movement with pointer capture and `capture_gamepads` for polling connected controllers on animation frames. Polling can miss short taps. Limit capture to gameplay.

To support simulation, set `build_version` and [metadata.replay](https://github.com/psygames-lab/psyspec/blob/main/REPLAY.md). Replace the frame sampler with `s.recordStep(tick, actions, game.captureState())` after each fixed game update, starting at tick 1. Include empty batches. The game defines the ordered actions it consumed.

```js
import {Replay, mountReplay} from './src/index.js'

function showReplay(container, manifestText, rawText, game) {
  const replay = Replay.fromJSONL(manifestText, rawText)
  replay.applyState = state => game.applyState(state)
  replay.seek(0)
  const unmount = mountReplay(container, replay)
  return {replay, unmount}
}
```

The optional widget shows a compact 78-key keyboard with inverted-T arrows, mouse or gamepad for each recorded device and advances the clock. To keep the layout stable when drawing manually, pass `replay.devices` as the third argument to `drawInputs`. Call `unmount()` on close. A custom UI can use `drawInputs(canvas, replay.controls)`, `play()`, `pause()`, `speed`, `advance(seconds)`, `seek(usec)`, `seekRow(index)` and `step(±1)`. On `change`, `state` is null before the first sample. Set `interpolateFields` to selected continuous top-level fields only.

For simulation use `replay.simulate(reset, update)`. Reset an isolated game with `reset(profile, build)` and return its initial state or null for incompatibility. Return a state from `update(actions, deltaSeconds, tick)`. These callbacks must have no external effects. The SDK verifies all samples before displaying the result. Catch errors to show the reason and continue recorded playback. Use `replay.useRecorded()` to switch back.

Run `node --test` with PsySpec checked out at `../psyspec`.

## Send markers

Start [PsyBridge](https://github.com/psygames-lab/psybridge) and select its driver in the demo. Leave the token blank for Desktop. For a command line service, use its temporary key. Start a session with pulses or recording from a user gesture so the browser can play the tone.

```js
import {Session} from './src/index.js'

const marker_config = {
  game_name: 'target', catalog_id: 'target.pilot', catalog_version: '1.0.0',
  rules: [{id: 'hit', code: 17, match: {
    event_type: 'gameplay', event_tag: 'response', 'payload.hit': true
  }}]
}
const s = new Session({game_name: 'target', marker_config, onInterrupt: reason => console.error(reason)})
await s.start({driver: 'mock', token, pulses: true})
s.logWithMarker('gameplay', 'response', {hit: true})
await s.end()
```

- Device options include `port` (default 18761), `driver`, `record` and `pulses`. Pairing failure rejects startup. On interruption, stop the task and save the partial files. Check `s.manifest.recording` and `s.manifest.transport` separately.
- `log` records a behavioral event. `logWithMarker` also applies your rules. Without Bridge a match produces a local mock record. Pass small JSON objects as payloads. An optional fourth argument supplies a nondecreasing integer timestamp in microseconds relative to `performance.timeOrigin`.
- Use `beginBlock()` and `endBlock(true)` for blocks and breaks. Pair `startScope('episode', 'round')` or `startScope('probe', 'target')` with `endScope(kind)`.
- Focus and visibility changes are recorded by default. Set `capture_input: true` in the session configuration to capture keys and pointer actions.
- `s.sampleFrames(() => ({x, y}), 3)` samples every third animation frame. A callback that throws, omits its return value or yields invalid numbers such as `NaN` drops that sample. Sampling continues. Check `recording.complete` and `recording.dropped_samples` at the end.
- Stop your own timers and listeners before `s.end()`. New task events during shutdown raise `Session is not active`. Wait for `await s.end()` before exporting.

For long sessions, measure memory use and check how background tabs affect sampling. Run `node --test` with Node 22+ for local tests, or [compare both SDKs](https://github.com/psygames-lab/psyspec#verify-both-sdks).
