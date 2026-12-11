import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MemoryService } from '../src/core/memory-service.js';
import { resolveMemoryPath, serializeMemoryMarkdown } from '../src/vault/layout.js';

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obsidian-mem-test-'));
  fs.mkdirSync(path.join(dir, 'Resources'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'Resources', 'secret-note.md'),
    '# 原有知识笔记\n不能被 AI 越权改写。\n',
    'utf8',
  );
  return dir;
}

function cleanupDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

test('rejects writes outside AI-Memory directory', () => {
  const vault = createTempVault();
  try {
    assert.throws(
      () => resolveMemoryPath(vault, '../Resources/secret-note.md'),
      /Refused path outside AI-Memory/,
    );
    assert.throws(
      () => resolveMemoryPath(vault, 'C:/Windows/System32/evil.md'),
      /Refused path outside AI-Memory/,
    );
  } finally {
    cleanupDir(vault);
  }
});

test('boot enforces L0 line and token budgets', () => {
  const vault = createTempVault();
  try {
    const service = new MemoryService(vault);
    const profilePath = path.join(vault, 'AI-Memory', 'Profile.md');
    const bloatedLines = Array.from(
      { length: 120 },
      (_, i) => `- 偏好条目 ${i + 1}：保持严谨输出与完整来源引用。`,
    ).join('\n');
    fs.writeFileSync(profilePath, `# 个人画像\n${bloatedLines}\n`, 'utf8');

    const boot = service.boot();
    assert.equal(boot.truncated, true);
    assert.ok(boot.estimatedTokens <= boot.budgetTokens);
    assert.ok(boot.profileContent.split(/\r?\n/).length <= 50);
  } finally {
    cleanupDir(vault);
  }
});

test('supports Chinese FTS5 recall, aliases, deduplicating upsert, supersede, and git commits', () => {
  const vault = createTempVault();
  try {
    const service = new MemoryService(vault);

    const first = service.upsert({
      title: '单机项目数据库选型',
      content: '这个单机项目决定采用 SQLite，因为部署简单且零运维成本。',
      type: 'decision',
      scope: 'project/local-tool',
      aliases: ['轻量化落盘方案', '本地数据库'],
      tags: ['sqlite', 'architecture'],
      source: '[[2026-12-11 对话]]',
    });
    assert.equal(first.action, 'created');
    assert.equal(first.git.committed, true);

    // Search via Chinese compound + alias
    const hitsByAlias = service.search({
      query: '轻量化落盘方案',
      scope: 'project/local-tool',
    });
    assert.equal(hitsByAlias.length, 1);
    assert.equal(hitsByAlias[0].id, first.id);

    const hitsByCompound = service.search({
      query: '数据库选型',
    });
    assert.equal(hitsByCompound.length, 1);

    // Re-upserting identical fact reinforces existing record instead of bloating
    const reinforced = service.upsert({
      title: '单机项目数据库选型',
      content: '这个单机项目决定采用 SQLite，因为部署简单且零运维成本。',
      type: 'decision',
      scope: 'project/local-tool',
    });
    assert.equal(reinforced.action, 'reinforced');
    assert.equal(reinforced.id, first.id);

    // Supersede old decision
    const replaced = service.supersede({
      oldId: first.id,
      newTitle: '单机项目数据库选型升级',
      newContent: '改为 DuckDB，因为分析查询需求增加。',
      reason: '分析型聚合查询变多',
      source: '[[2026-12-12 复盘]]',
    });
    assert.notEqual(replaced.newId, first.id);

    // Default search returns only the new active record, not the superseded one
    const postSupersede = service.search({ query: '数据库选型' });
    assert.equal(postSupersede.some((h) => h.id === first.id), false);
    assert.equal(postSupersede.some((h) => h.id === replaced.newId), true);

    // Verify git tracked AI-Memory and ignored .memory-index
    const tracked = execFileSync('git', ['ls-files'], {
      cwd: vault,
      encoding: 'utf8',
    });
    assert.match(tracked, /AI-Memory\//);
    assert.doesNotMatch(tracked, /\.memory-index/);
  } finally {
    cleanupDir(vault);
  }
});

test('compact moves expired Inbox items into Archive and removes them from default search', () => {
  const vault = createTempVault();
  try {
    const service = new MemoryService(vault);
    const oldDate = '2026-01-01';
    const inboxPath = path.join(vault, 'AI-Memory', 'Inbox', 'inbox-old.md');
    fs.writeFileSync(
      inboxPath,
      serializeMemoryMarkdown(
        {
          id: 'inbox-old',
          title: '过期临时推测',
          type: 'episode',
          scope: 'global',
          status: 'pending',
          confidence: 'inferred',
          ttl_days: 14,
          created: oldDate,
          last_used: oldDate,
          hits: 0,
          supersedes: null,
          superseded_by: null,
          aliases: [],
          tags: [],
          source: 'dshharness',
        },
        '这是一条超期未确认的临时推测内容。',
      ),
      'utf8',
    );

    const preview = service.compact({ dryRun: true });
    assert.deepEqual(preview.expiredInbox, ['AI-Memory/Inbox/inbox-old.md']);
    assert.equal(fs.existsSync(inboxPath), true);

    const applied = service.compact({ dryRun: false });
    assert.deepEqual(applied.expiredInbox, ['AI-Memory/Inbox/inbox-old.md']);
    assert.equal(fs.existsSync(inboxPath), false);
    assert.equal(
      fs.existsSync(path.join(vault, 'AI-Memory', 'Archive', 'inbox-old.md')),
      true,
    );

    const defaultHits = service.search({
      query: '临时推测',
      includePending: true,
    });
    assert.equal(defaultHits.length, 0);

    const archiveHits = service.search({
      query: '临时推测',
      includeArchive: true,
    });
    assert.equal(archiveHits.length, 1);
  } finally {
    cleanupDir(vault);
  }
});

test('MCP stdio server end-to-end handshake and tool calls', async () => {
  const vault = createTempVault();
  const cliPath = path.resolve(process.cwd(), 'dist', 'src', 'cli.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--no-warnings', cliPath, 'mcp', '--vault', vault],
  });
  const client = new Client({ name: 'test-client', version: '0.1.0' });

  try {
    await client.connect(transport);
    const toolsList = await client.listTools();
    const names = toolsList.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'boot',
      'compact',
      'propose',
      'search',
      'supersede',
      'upsert',
    ]);

    const bootRes = await client.callTool({ name: 'boot', arguments: {} });
    const bootJson = JSON.parse(
      (bootRes.content as Array<{ type: string; text: string }>)[0].text,
    );
    assert.equal(bootJson.vaultRoot, vault);

    const upsertRes = await client.callTool({
      name: 'upsert',
      arguments: {
        title: 'DSH 接入规范',
        content: 'dshharness 使用 cordis.patch.yml 挂载 stdio MCP 服务。',
        type: 'playbook',
        scope: 'global',
      },
    });
    const upsertJson = JSON.parse(
      (upsertRes.content as Array<{ type: string; text: string }>)[0].text,
    );
    assert.equal(upsertJson.action, 'created');

    const searchRes = await client.callTool({
      name: 'search',
      arguments: { query: 'cordis.patch.yml' },
    });
    const searchJson = JSON.parse(
      (searchRes.content as Array<{ type: string; text: string }>)[0].text,
    );
    assert.equal(searchJson.length, 1);
    assert.equal(searchJson[0].title, 'DSH 接入规范');
  } finally {
    await client.close();
    cleanupDir(vault);
  }
});
