---
name: mem
description: Obsidian 长期记忆快捷助手（/mem）：免手写 mcp__mem__* 工具名，直接读取概况、检索回忆、写入去重、纠错替代或清理过期记忆。
whenToUse: 当用户输入 /mem，或明确要求查看、检索、记住、纠正、清理 Obsidian 长期记忆时使用。
---

# Obsidian 长期记忆快捷指令（`/mem`）

不要要求用户记住或输入 `mcp__mem__*` 工具全称。根据用户 `/mem` 后跟随的意图直接映射到对应工具：

| 用户意图示例 | 调用工具与动作 |
| --- | --- |
| `/mem`（无参数）或 `/mem 状态` | 调用 `mcp__mem__boot`，简要汇报当前 L0 预算占用、活跃/待确认/归档数量与活跃项目列表 |
| `/mem 查 <关键词>` 或 `/mem <问题>` | 调用 `mcp__mem__search`（先查活跃记忆；若用户明确问历史旧记录再开启 `includeArchive: true`），附上 `relPath` 与 `last_used` |
| `/mem 记住 <内容>` | 根据性质选择 `type`（`preference` / `project` / `decision` / `playbook` / `episode`），调用 `mcp__mem__upsert` 查重合并写入；若不确定是否长期有效，改用 `mcp__mem__propose` |
| `/mem 纠错 <旧结论 -> 新结论>` | 先用 `mcp__mem__search` 找到 `oldId`，再调用 `mcp__mem__supersede` 原子替代旧记录 |
| `/mem 清理` 或 `/mem 压缩` | 先调用 `mcp__mem__compact({ dryRun: true })` 展示待归档清单，用户确认后再传 `dryRun: false` 执行 |

回复时保持简洁，给出实际修改或命中的记忆文件 `relPath` 即可。
