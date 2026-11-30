---
name: memory-atlas
description: 打开交互式 Memory Atlas 记忆星图（3D 玻璃神经脑图 / 2D 知识图谱 / 认知仪表盘），或执行长期记忆写入、混合检索、同步本地资产与导出 Obsidian Vault。Use when the user invokes /memory-atlas or asks to visualize, search, sync, or manage persistent memories.
---

# Memory Atlas 记忆星图 (`/memory-atlas`)

按用户意图调用对应 MCP 工具：

1. **打开可视化面板（默认行为，如无额外参数或说“打开记忆星图”）**：
   - 调用 `open_memory_atlas`（按需传 `view: "3d" | "2d" | "analytics"`、`focusEntity`、`query`），在 Antigravity 侧边栏打开交互式记忆星图。
   - 同时提醒用户也可以直接从**左侧全局导航栏「记忆星图」**或**右侧边栏 `+` 菜单**随时一键打开。
2. **同步本地资产（如 `/memory-atlas sync`）**：
   - 调用 `memory_sync_workspace`，将最新插件、全局规则、`brain/` 文档与工作区交接摘要增量映射进图谱，再打开或汇报同步结果。
3. **检索或记录（如 `/memory-atlas 记住 ...` / `/memory-atlas 查 ...`）**：
   - 分别调用 `memory_remember`（带实体类型、项目与关系）或 `memory_recall`，并可选附带 `open_memory_atlas` 聚焦展示。
4. **导出（如 `/memory-atlas 导出 obsidian`）**：
   - 调用 `memory_export`（`format: "obsidian_vault"` 或 `"jsonl"`）。
