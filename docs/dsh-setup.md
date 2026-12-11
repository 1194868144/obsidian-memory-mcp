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

## 4. 告别手写 `mcp__mem__*`：配置自动触发与 `/mem` 快捷指令

`mcp__mem__boot` 等长名称是给模型识别的，日常使用建议按下面两步免手敲配置：

1. **自动触发（推荐，日常 0 输入）**：将 [templates/dsh-AGENTS.md](../templates/dsh-AGENTS.md) 的内容追加到你的全局 `~/.dsh/AGENTS.md`（Windows：`%USERPROFILE%\.dsh\AGENTS.md`）。之后直接说自然语言（如“继续上次项目”、“记住我偏好 TypeScript”），模型会自动调用对应记忆工具。
2. **快捷口令 `/mem`**：将 [templates/dsh-skills-mem/SKILL.md](../templates/dsh-skills-mem/SKILL.md) 复制到 `~/.dsh/skills/mem/SKILL.md`（Windows：`%USERPROFILE%\.dsh\skills\mem\SKILL.md`）。DSH 会自动注册 `/mem` 斜杠命令，支持：
   - `/mem`：查看 L0 记忆状态与活跃项目
   - `/mem 查 <关键词>`：检索记忆
   - `/mem 记住 <内容>`：去重写入长期记忆
   - `/mem 纠错 <旧结论 -> 新结论>`：替代失效记忆
   - `/mem 清理`：预览并归档过期 `Inbox/` 与陈旧记录
