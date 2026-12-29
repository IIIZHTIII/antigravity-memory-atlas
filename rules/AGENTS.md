# Memory Atlas 记忆星图使用规范

1. **高信噪比沉淀与演化链（只记长期有价值的内容，强制去重）**：
   - 当对话中出现明确的**架构拍板、长期偏好、已验证的踩坑与避坑方案、关键科研思路/实验结论或跨会话里程碑**时，主动调用 `memory_remember` 将其结构化沉淀（默认开启 `mergeSimilar: true` 自动语义去重，并写明准确的 `entityType`、`project`、`importance` 与关联 `relations`）。
   - **新决策取代旧决策时必须传 `supersedes`**：若新方案否决或升级了旧结论，在 `memory_remember` 中传入 `supersedes: ["旧节点名称"]`，自动归档旧记忆并建立 `SUPERSEDES` 演化边，避免新旧记忆冲突。
   - **禁止灌水与未定稿乱记**：不要写入一次性临时调试输出、闲聊或尚未拍板的中间讨论设想；定期可用 `memory_consolidate` 巡检合并碎片。
2. **先召回再行动**：
   - 当用户提及历史项目、既往约定或“之前踩过的坑”且 Hook 尚未自动注入时，优先调用 `memory_recall` 做混合语义与图谱检索。
3. **可视化展示与增量同步**：
   - 当用户要求查看、整理或管理记忆图谱时，调用 `open_memory_atlas`（支持 `view: "3d" | "2d" | "analytics"`、`focusEntity`、`query`）在侧边栏直接打开交互式记忆星图。
   - `*_精简交接摘要.md` 落盘时已由 `PostToolUse` 钩子自动完成同源去重同步；完成新插件部署或批量整理规则文档后，可调用 `memory_sync_workspace` 刷新全量图谱。
