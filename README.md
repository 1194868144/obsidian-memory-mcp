# obsidian-memory-mcp

让 **Obsidian** 成为 AI Agent 的本地长期记忆库。

> [!IMPORTANT]
> **当前适配状态说明**：本项目目前**仅针对 DeepSeek Harness（`dshharness`）完成实际适配与联调验证**。虽然服务端暴露的是标准 `stdio` MCP 接口，但 Antigravity、`tianshu-harness`、Claude Code、Cursor 等其他工具**尚未进行专属适配与实测**，接入时请留意兼容性。

纯 TypeScript 实现，**0 外部向量服务、0 本地模型下载、0 C++ 原生编译依赖**：基于 Node.js 24 内置 `node:sqlite`（WAL + FTS5）与 `Intl.Segmenter('zh-CN')` 中文分词，内置 L0/L1/L2 冷热分层、写前查重、TTL 自动淘汰与 Git 隔离快照，解决“越记越臃肿”与“改乱原有笔记库”的问题。

---

## 核心特性

- **聚焦 `dshharness` 实测可用（面向标准 `stdio` MCP 扩展）**：当前已实测通过 **DeepSeek Harness (`dshharness`)** 接入调用；由于底层使用标准 `stdio` MCP 协议与纯 Markdown 存储，后续可平滑扩展至其他支持 MCP 的客户端。所有记录以标准 Markdown + YAML Frontmatter 保存在你的 Obsidian Vault `AI-Memory/` 下，人类随时可看可改。
- **开箱即用（0 模型 / 0 原生编译）**：利用 Node 24 原生 `node:sqlite` 和内置 `Intl.Segmenter`（搭配中文二元切分与别名 `aliases`），无需安装 Python、Ollama 或 `node-gyp`。
- **防臃肿代谢机制**：
  - **L0 硬预算**：`boot` 仅返回 `Index.md`（≤ 30 行）与 `Profile.md`（≤ 50 行），总上限 `1500 tokens`。
  - **写前查重合并（`upsert`）**：写入前自动检索 Top-3 相似有效记忆，相同则强化命中数（`hits + 1`），项目状态原地覆盖更新，避免碎片文件爆炸。
  - **推测隔离（`propose`）**：未确认的 AI 推测写入 `Inbox/`，默认附带 `14` 天 TTL。
  - **原子替代（`supersede`）**：推翻旧决策时生成新条目并把旧条目标记为 `superseded`，默认检索自动屏蔽旧记录。
  - **冷热归档（`compact`）**：清理过期 `Inbox/` 与长期未使用的单次经历，沉降到 `Archive/`（默认不进检索，需要时仍可查）。
- **权限隔离与 Git 兜底**：严格拒绝任何对 `AI-Memory/` 之外目录的写入；每次写入通过 `git commit --only` 仅提交 `AI-Memory/` 变更，绝不误提交 Vault 里其他未完成编辑的文件。

---

## 环境要求

- **Node.js >= 24.0.0**（使用内置 `node:sqlite` 与 `Intl.Segmenter`）
- **Git**（推荐安装，用于自动提交记忆快照；未安装时仍可正常读写，仅跳过提交）

---

## 快速开始

### 1. 克隆并构建

```bash
git clone https://github.com/1194868144/obsidian-memory-mcp.git
cd obsidian-memory-mcp
npm install
npm run build
```

> Windows PowerShell 若禁止执行 `npm.ps1`，请改用 `npm.cmd install` 与 `npm.cmd run build`。

### 2. 初始化你的 Obsidian Vault

将 `/abs/path/to/YourObsidianVault` 替换为你的实际 Obsidian 笔记库根目录（不会覆盖已有笔记）：

```bash
node --no-warnings dist/src/cli.js init --vault "/abs/path/to/YourObsidianVault"
```

初始化后会在 Vault 中创建如下结构：

```text
YourObsidianVault/
├── (你原有的所有笔记目录)        # 完全只读隔离，MCP 不会改动
├── AI-Memory/
│   ├── Index.md                 # L0 · 活跃项目指针（上限 30 行）
│   ├── Profile.md               # L0 · 长期稳定偏好（上限 50 行）
│   ├── Projects/                # L1 · 项目状态与重要决策
│   ├── Playbooks/               # L1 · 提纯后的通用方法与规则
│   ├── Episodes/                # L1 · 阶段性经历摘要
│   ├── Inbox/                   # 待确认暂存区（默认 14 天 TTL）
│   └── Archive/                 # L2 · 冷归档（默认不参与常规检索）
├── .memory-index/               # SQLite WAL + FTS5 缓存（可随时删掉重建）
└── .gitignore                   # 自动补充忽略 .memory-index/
```

---

## 接入客户端

| 客户端 | 适配与验证状态 | 说明 |
| --- | --- | --- |
| **DeepSeek Harness (`dshharness`)** | **已适配并实测通过** | 已验证 Desktop `0.2.2+` 内置 `mcp-manager` 接入与 `mcp__mem__*` 工具调用 |
| **其他标准 MCP 客户端**（Antigravity、`tianshu-harness`、Claude Code、Cursor 等） | **未适配 / 未实测** | 理论上支持标准 `stdio` MCP，但尚未完成专属 Hook、命名与兼容测试 |

### 1. DeepSeek Harness (`dshharness`)（当前唯一已验证端）

适用于 DeepSeek Harness Desktop（`0.2.2+` 内置 `mcp-manager`），编辑 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`（或 `~/.dsh/profiles/desktop/cordis.patch.yml`）：

```yaml
- id: mcp-manager
  config:
    servers:
      mem:
        transport: stdio
        command: node
        args:
          - '--no-warnings'
          - 'D:/tools/obsidian-memory-mcp/dist/src/cli.js'
          - 'mcp'
        env:
          OBSIDIAN_VAULT: 'D:/Obsidian/MyVault'
        enabled: true
```

详细说明与旧版配置见 [docs/dsh-setup.md](./docs/dsh-setup.md)。

### 2. 其他标准 `stdio` MCP 客户端（实验性参考，尚未实测）

如果你希望在其他支持标准 `stdio` MCP 的客户端中自行试用，可参考如下通用配置（实际工具前缀、规则触发和 Hook 需自行调试，暂不保证开箱兼容）：

```json
{
  "mcpServers": {
    "mem": {
      "command": "node",
      "args": [
        "--no-warnings",
        "/abs/path/to/obsidian-memory-mcp/dist/src/cli.js",
        "mcp"
      ],
      "env": {
        "OBSIDIAN_VAULT": "/abs/path/to/YourObsidianVault"
      }
    }
  }
}
```

### 3. 免手敲长命令：配置自动触发与 `/mem` 快捷指令（推荐）

`mcp__mem__boot` 等工具名无需每次手动输入，建议在 `dshharness` 中搭配仓库自带的两份模板：

- **日常自动触发（0 输入）**：把 [templates/dsh-AGENTS.md](./templates/dsh-AGENTS.md) 追加到 `~/.dsh/AGENTS.md`（Windows 为 `%USERPROFILE%\.dsh\AGENTS.md`）。之后直接说“继续上次项目”“记住这个偏好”，模型会自动调用对应工具。
- **短命令 `/mem`**：把 [templates/dsh-skills-mem/SKILL.md](./templates/dsh-skills-mem/SKILL.md) 复制到 `~/.dsh/skills/mem/SKILL.md`，即可在对话框用 `/mem`、`/mem 查 ...`、`/mem 记住 ...`、`/mem 纠错 ...`、`/mem 清理` 替代手敲工具名。

---

## 暴露的 6 个 MCP 工具

| 工具名 | 作用 | 主要参数 |
| --- | --- | --- |
| `boot` | 读取 L0 导航与偏好摘要（≤ 1500 tokens） | 无 |
| `search` | 中文 FTS5 + 别名 + 时间衰减 + 命中率综合检索 | `query`, `scope?`, `limit?`, `includePending?`, `includeArchive?` |
| `propose` | 将待确认项或 AI 推测写入 `Inbox/`（默认 14 天 TTL） | `title`, `content`, `type`, `scope?`, `aliases?`, `tags?`, `ttlDays?` |
| `upsert` | 写前查 Top-3 相似记录去重，合并或原地更新 | `title`, `content`, `type`, `id?`, `scope?`, `aliases?`, `tags?`, `mode?` |
| `supersede` | 写入新决策并原子把旧条目标记为 `superseded` | `oldId`, `newContent`, `reason`, `newTitle?`, `source?` |
| `compact` | 清理超期 `Inbox/` 与陈旧单次经历到 `Archive/` | `dryRun?`（默认 `true` 仅预览）, `staleEpisodeDays?`, `supersededGraceDays?` |

---

## 记忆卡片 YAML 格式规范

每条保存在 `AI-Memory/`（除 `Index.md` / `Profile.md` 外）的 Markdown 笔记遵循统一 Frontmatter，你可以直接在 Obsidian 里用 Properties / Bases 查看或手动调整：

```yaml
---
id: mem-20261211-sqlite
title: 单机项目数据库选型
type: decision            # preference | project | episode | playbook | decision
scope: project/local-tool # global 或具体项目
status: active            # active | pending | superseded | archived
confidence: confirmed     # confirmed | inferred
ttl_days: null            # Inbox 临时项默认 14 天
created: 2026-12-11
last_used: 2026-12-11
hits: 3
supersedes: null
superseded_by: null
aliases:
  - 轻量化落盘方案
tags:
  - sqlite
source: "[[2026-12-11 对话]]"
---
```

---

## CLI 维护与本地测试

```bash
# 预览哪些过期 Inbox 或长期未用经历将被归档（不改文件）
node --no-warnings dist/src/cli.js compact --vault "/abs/path/to/YourObsidianVault"

# 正式执行瘦身归档并提交 Git 快照
node --no-warnings dist/src/cli.js compact --vault "/abs/path/to/YourObsidianVault" --apply

# 运行类型检查与全套测试（基于临时目录，不触碰真实 Vault）
npm run typecheck
npm test
```

---

## License

[MIT](./LICENSE)
