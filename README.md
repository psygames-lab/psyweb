# PsyWeb

面向 JavaScript 和 TypeScript 游戏的行为采集 SDK。当前是设计阶段的仓库入口，尚未提供可安装的包。

第一轮验证以一个短任务为对象，记录会话、命中与未命中事件，导出和 PsyGodot 相同的事件流与清单。随后接入可选的本机 PsyBridge，验证重复事件码、页面失焦、重载和断线。

协议以 PsySpec 的 [架构设计](../psyspec/ARCHITECTURE.md) 为准。游戏与示例放在独立的 Web 游戏库中。
