<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/psygames-lab/.github/main/profile/assets/marks/dark/psyweb.png">
    <img align="absmiddle" src="https://raw.githubusercontent.com/psygames-lab/.github/main/profile/assets/marks/psyweb.png?v=2" width="56" height="56" alt="">
  </picture>
  PsyWeb
</h1>

[简体中文](README.zh-CN.md) · [Website](https://psygames-lab.github.io/) · [PsyGames Lab](https://github.com/psygames-lab) · [Architecture](https://github.com/psygames-lab/.github/blob/main/profile/README.md#architecture) · [Device session diagram](https://github.com/psygames-lab/psybridge#how-a-session-works)

Capture browser events with a native JavaScript module. No bundler or Godot installation is required.

## Try the demo

From this repository run `python -m http.server 8000 --bind 127.0.0.1`. Open the [local demo](http://127.0.0.1:8000/example/) in Chrome. Leave **Behavior only** selected and click **Start → Hit → Miss → Hit → End**.

Choose **Save to folder** or download all files for the run into one directory. Sessions stay in memory. Previous runs remain available in the expandable download list until you reload or close the page.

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

## Send markers

Start [PsyBridge](https://github.com/psygames-lab/psybridge) and select its driver in the demo. For your own task, read `token` from the operator's pairing input. Start a session with pulses or recording from a user gesture so the browser can play the tone.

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
