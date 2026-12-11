# 接入 DeepSeek Harness (`dshharness`) 指南

## 1. 初始化你的 Obsidian Vault

先初始化记忆目录（不会改动你已有的笔记文件）：

```bash
node --no-warnings "/abs/path/to/obsidian-memory-mcp/dist/src/cli.js" init --vault "/abs/path/to/YourObsidianVault"
```

执行后会在 Vault 下生成 `AI-Memory/`，并在 `.gitignore` 中自动加入 `.memory-index/`。

---

## 2. 在 `cordis.patch.yml` 中注册 MCP 服务

配置文件通常位于：
- Windows Desktop：`%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`
- macOS / Linux：`~/.dsh/profiles/desktop/cordis.patch.yml`（或全局 `~/.dsh/cordis.patch.yml`）

### 方式 A：DeepSeek Harness Desktop（`0.2.2+`，推荐）

新版 DSH Desktop 已内置 `@deepseek-ai/dsh-mcp-manager`（`id: mcp-manager`），无需额外安装插件包。直接在 `cordis.patch.yml` 末尾追加：

```yaml
- id: mcp-manager
  config:
    servers:
      mem:
        transport: stdio
        command: node
        args:
          - '--no-warnings'
          - '/abs/path/to/obsidian-memory-mcp/dist/src/cli.js'
          - 'mcp'
        env:
          OBSIDIAN_VAULT: '/abs/path/to/YourObsidianVault'
        enabled: true
```

> Windows 路径请写成正斜杠（如 `'D:/tools/obsidian-memory-mcp/dist/src/cli.js'`）。

### 方式 B：独立安装 `@deepseek-ai/dsh-mcp-client` 的旧版 / CLI 环境

若你的 profile 未内置 `mcp-manager`，可在对应 profile 目录安装 `@deepseek-ai/dsh-mcp-client` 后在 `cordis.patch.yml` 插入：

```yaml
- insert:
    - id: mcp-obsidian-memory
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: mem
        transport: stdio
        command: node
        args:
          - '--no-warnings'
          - '/abs/path/to/obsidian-memory-mcp/dist/src/cli.js'
          - 'mcp'
        env:
          OBSIDIAN_VAULT: '/abs/path/to/YourObsidianVault'
```

修改保存后，重启 DeepSeek Harness Desktop（若关闭了 HMR）即可生效。

---

## 3. 验证调用

重启后，直接在 DSH 对话框发送：

> 请调用 `mcp__mem__boot` 检查记忆库状态。

正常接入后模型会看到 6 个工具：`mcp__mem__boot`、`mcp__mem__search`、`mcp__mem__propose`、`mcp__mem__upsert`、`mcp__mem__supersede`、`mcp__mem__compact`。

---

## 4. 建议加入的提示词规则

将以下 4 条规则加入你的全局指令或项目 `AGENTS.md`：

```markdown
- 涉及个人偏好或既有项目背景时，先调用 `mcp__mem__boot` 与 `mcp__mem__search`。
- 回答个人事实或历史决策时，附上返回结果中的 `relPath` 与 `last_used` 日期。
- 发现新项目状态或已确认偏好时，调用 `mcp__mem__upsert` 合并写入；模型推测写入 `mcp__mem__propose`。
- 明确推翻旧决策时，调用 `mcp__mem__supersede` 标记旧条目失效，不直接修改 Vault 其他目录。
```
