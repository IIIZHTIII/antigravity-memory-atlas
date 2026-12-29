# Memory Atlas · 记忆星图

> [English README](README.en.md) · 面向 **Google Antigravity** 的零依赖免编译原生插件（含完整 TypeScript / React 开源源码）

面向 Google Antigravity 的本地 SQLite 持久化长期记忆系统与 **3D 玻璃神经脑图 / 2D 知识图谱 / 认知仪表盘**。支持中英混合检索（FTS5 + 本地向量）、会话自动唤起、决策演化链（`SUPERSEDES`）、碎片合并与 Obsidian Vault 导出。

## 核心特性

- **三视图交互面板**：内置 Three.js **3D 神经星图**、D3 **2D 力导向知识图谱** 与 **认知统计仪表盘**，支持节点双向编辑与关系可视化。
- **零依赖本地混合检索**：基于 Node.js 原生 `node:sqlite`（FTS5 全文检索 + 本地向量相似度），开箱即用无需外部 API。
- **可选精排门控引擎**：默认走纯本地零依赖模式；也支持在 UI 内配置兼容 OpenAI/Jina 格式的 Rerank 服务（如本地 BGE-Reranker 或云端 API，可选通过环境变量 `MEMORY_ATLAS_RERANKER_LAUNCHER` 指定自定义拉起脚本）。
- **跨会话自动召回与防噪**：内置 `SessionStart` / `PreInvocation` 钩子，带停用词过滤、会话冷却与按项目隔离，支持 `supersedes` 决策取代与 `memory_consolidate` 碎片合并。
- **工作区同步与 Obsidian 导出**：一键将本地规则、技能与交接摘要增量映射为知识节点，并可完整导出为 Obsidian Vault 或 JSONL。

## 环境要求

- **Google Antigravity** 桌面客户端（2.0+）
- **Node.js ≥ 22.5**（推荐 Node 24 LTS；内置 `node:sqlite`，无需任何 C++ 编译依赖）

## 快速安装（免编译）

### 方式一：一行命令自动安装（最推荐）

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/IIIZHTIII/memory-atlas/main/scripts/install.ps1 | iex
```

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/IIIZHTIII/memory-atlas/main/scripts/install.sh | bash
```

### 方式二：下载 Release 成品压缩包

1. 前往本仓库 [Releases](https://github.com/IIIZHTIII/memory-atlas/releases/latest) 下载 `memory-atlas-plugin.zip` 并解压。
2. Windows 直接双击 **`一键安装_Windows.bat`**；macOS / Linux 运行 `bash ./install.sh`。
3. 也可手动将解压出的 `memory-atlas` 目录复制到 `~/.gemini/config/plugins/memory-atlas`。

### 方式三：Git 克隆直装（本仓库根目录已内置零依赖成品）

```bash
git clone https://github.com/IIIZHTIII/memory-atlas.git ~/.gemini/config/plugins/memory-atlas
```

安装完成后，打开或重启 Antigravity，在左侧 **Plugins / Customizations** 确认已启用，即可从**右侧边栏 `+` 号**、**左侧导航栏**或输入 `/memory-atlas` 随时唤起。

## 从源码构建（开发者）

```bash
git clone https://github.com/IIIZHTIII/memory-atlas.git
cd memory-atlas
npm install
npm run typecheck
npm run build      # 自动重新编译并同步 ui/app.html 与 server/index.mjs / hooks/memory_hook.mjs
npm run verify     # 在临时目录运行独立 MCP 冒烟测试
npm run deploy     # 部署精简运行文件到 ~/.gemini/config/plugins/memory-atlas
```

## 隐私与本地数据

- 所有统计与状态均保存在本地 `~/.gemini/antigravity/plugin_data/`，**不上传任何外部服务器**。
- 记忆数据库 `memory.db` 与可选门控配置仅保存在本地 `~/.gemini/antigravity/plugin_data/`，绝不上传第三方。

## 同系列 Antigravity 极简插件

- **[Context Ring 上下文圆环](https://github.com/IIIZHTIII/context-ring)**：实时上下文水位圆环 + 0-Token 过线自动提醒钩子
- **[Usage Pulse 用量日历](https://github.com/IIIZHTIII/usage-pulse)**：GitHub 风格月度 Token 用量热力图与模型分布统计

## 更新日志

### v1.1.0 (2026-12-29)
- **交接摘要落盘自动同源同步（`PostToolUse`）**：新增 `PostToolUse` 钩子自动识别 `*_精简交接摘要.md`，原地刷新同源原子节点、语义去重合并并归档旧项。
- **回合结束闭环守门（`Stop`）**：新增带防死循环与冷却控制的 `Stop` 钩子，在明确拍板或关键避坑收尾时提醒沉淀并维护 `SUPERSEDES` 演化链。
- **3D / 2D 图谱稳定性加固**：修复 `Brain3DView.tsx` 与 `Graph2DView.tsx` 在非有限坐标与缺失 `importance` 下的边界异常，优化孤立节点布局。
- **规则与存储同步优化**：更新 `rules/AGENTS.md`、`server/db.ts`、`server/sync.ts`、`server/gate.ts` 与 `hooks/memory_hook.ts`。

## License

[MIT](LICENSE) © 2026 IIIZHTIII
