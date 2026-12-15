<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/psygames-lab/.github/main/profile/assets/marks/dark/psyweb.png">
    <img align="absmiddle" src="https://raw.githubusercontent.com/psygames-lab/.github/main/profile/assets/marks/psyweb.png?v=2" width="56" height="56" alt="">
  </picture>
  PsyWeb
</h1>

[English](README.md) · [官网](https://psygames-lab.github.io/) · [PsyGames Lab](https://github.com/psygames-lab/.github/blob/main/profile/README.zh-CN.md) · [系统架构](https://github.com/psygames-lab/.github/blob/main/profile/README.zh-CN.md#系统架构) · [设备通信时序](https://github.com/psygames-lab/psybridge/blob/main/README.zh-CN.md#服务架构)

![三种渲染方式通过 PsyWeb 记录行为、回放状态和输入，并可选连接 PsyBridge](docs/architecture.png)

游戏可以用 TypeScript 和 Vite，选择 Canvas 2D、Phaser 或 Three.js 渲染。固定步长更新游戏状态，将输入和状态交给 PsyWeb 记录。纯行为数据可以在浏览器端导出，打标或录像才需要 PsyBridge。

原生 ES 模块，无打包依赖。从仓库根目录运行 `python -m http.server 8000 --bind 127.0.0.1`，用 Chrome 打开 [示例](http://127.0.0.1:8000/example/)。默认「Behavior only」（纯行为）模式。依次选择 Start、Hit、Miss、Hit、End。结束后选择「Save to folder」保存到目录，或逐文件下载到同一局的文件夹。行为数据暂存在页面内存，离开前务必保存。在当前页面再次开始时，前几局的文件仍可从下方折叠栏下载。刷新页面会清空这些链接。

## 最短接入

```js
import {Session} from './src/index.js'

const s = new Session({game_name: 'target'})
await s.start()
s.beginBlock()
s.log('gameplay', 'response', {hit: true})
await s.end()
const files = s.files() // 文件名到 UTF-8 文本
```

从按钮调用 `await s.saveTo(await window.showDirectoryPicker())` 可将文件写入所选目录下的会话子目录。无目录授权 API 时用 `s.files()` 逐个提供下载。每局新建 Session。

## 状态与输入回放

游戏提供 `captureState()` 和 `applyState(state)`。只记录状态可以用原有采样器。用 `recordInput` 记录输入，或在游戏中按需启用 `capture_input` 和 `capture_gamepads`。手柄按浏览器动画帧轮询，可能漏掉很短的按键。若还需要输入模拟，按 [PsySpec](https://github.com/psygames-lab/psyspec/blob/main/REPLAY.md) 保存初始条件和版本，每个固定步用 `recordStep` 同时写入有序输入和步后状态，替代原采样器。模拟需要隔离的重置和更新回调。逐步核对失败时保留原始状态回放。见[接入示例](README.md#state-and-input-replay)。

## Study Tools

行为日志可以独立运行。开启录像或选择打标后会尝试连接 PsyBridge Desktop。在桌面端核对网址后点 **Trust site**，可随时通过 **Revoke** 撤销。录制请用单独的浏览器窗口，切换标签会中断录制。视频保存在桌面端。Study Tools 默认每秒或每 120 条事件将数据分批写到当前浏览器的 IndexedDB，刷新后回到相同网址和端口，从 Sessions 恢复记录、导出 ZIP 或移除本地副本。意外关闭可能丢失最后一批，未正常结束的记录会显示为不完整。请仅使用化名编号，它会出现在文件名中。共享电脑上请先导出并核验，再清理本地副本。手动连接命令行服务时才需要在 **Advanced** 输入密钥。

## 设备实验

先启动 [PsyBridge](https://github.com/psygames-lab/psybridge/blob/main/README.zh-CN.md)。示例中选择相同的驱动，桌面版留空密钥，命令行版粘贴配对码，点击开始。录制或脉冲模式会播放提示音并显示色块，须由用户手势启动。自定义任务可使用下例，`token` 从本机操作员输入取得。

```js
const marker_config = {game_name:'target', catalog_id:'target.pilot', catalog_version:'1.0.0',
  rules:[{id:'hit', code:17, match:{event_type:'gameplay', event_tag:'response', 'payload.hit':true}}]}
const s = new Session({game_name:'target', marker_config, onInterrupt: reason => console.error(reason)})
await s.start({driver:'mock', token, pulses:true})
s.logWithMarker('gameplay', 'response', {hit:true})
await s.end()
```

- 设备选项有 `port`（18761）、`driver`、`record` 和 `pulses`。配对失败会拒绝启动。收到 onInterrupt 时暂停自己的任务，用 `files()` 保存局部数据。分别检查行为完整性与 `manifest.transport`。
- `log` 只记事件。`logWithMarker` 匹配研究码。没有 Bridge 时只写模拟行。载荷使用小型 JSON 对象。第四参数可传相对 performance.timeOrigin 的非递减整数微秒。
- `beginBlock()`、`endBlock(true)` 表示分段和休息。`startScope('episode', 'round')`、`startScope('probe', 'target')` 以 `endScope(kind)` 结束。输入采集默认关闭，在 Session 配置中设置 `capture_input: true` 启用。窗口失焦和可见性默认记录。通过 `sampleFrames(() => ({x, y}), 3)` 每三帧采样一次。
- 采样回调应返回可序列化的 JSON 对象。抛出异常或返回 NaN 等无效数值时，SDK 会跳过该样本并继续采样。结束后检查 `s.manifest.recording`，有丢样时 `complete` 为 false，`dropped_samples` 为丢样数。
- 自己注册的定时器与事件监听器应在 `s.end()` 前停止。自调用 `end()` 起，后续任务事件会抛出 `Session is not active`。等 `await s.end()` 完成后再导出。
- 高频长时会话请评估浏览器内存和后台调度。开发测试运行 `node --test`（Node 22+）。跨 SDK 验证见 [PsySpec](https://github.com/psygames-lab/psyspec/blob/main/README.zh-CN.md)。
