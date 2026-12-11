import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  MEMORY_CONFIDENCES,
  MEMORY_STATUSES,
  MEMORY_TYPES,
  type MemoryConfidence,
  type MemoryFrontmatter,
  type MemoryRecord,
  type MemoryStatus,
  type MemoryType,
} from '../types.js';

export const MEMORY_DIR = 'AI-Memory';
export const INDEX_CACHE_DIR = '.memory-index';

export const L0_BUDGET_TOKENS = 1500;
export const INDEX_MAX_LINES = 30;
export const PROFILE_MAX_LINES = 50;

export const MEMORY_SUBDIRS = [
  'Projects',
  'Playbooks',
  'Episodes',
  'Inbox',
  'Archive',
] as const;

const AUTO_PROJECTS_START = '<!-- AUTO-PROJECTS:START -->';
const AUTO_PROJECTS_END = '<!-- AUTO-PROJECTS:END -->';

const DEFAULT_INDEX_CONTENT = `# AI-Memory 导航入口（L0）

> 规则：本文件保持简短导航，仅保留活跃项目指针（上限 ${INDEX_MAX_LINES} 行）。

## 个人画像
- [[Profile]] — 已确认的长期偏好与工作限制

${AUTO_PROJECTS_START}
## 活跃项目
- 暂无活跃项目（可通过 \`upsert\` 或 \`propose\` 写入）
${AUTO_PROJECTS_END}
`;

const DEFAULT_PROFILE_CONTENT = `# 个人偏好与长期约束（L0）

> 规则：仅记录跨项目稳定有效的偏好（上限 ${PROFILE_MAX_LINES} 行），禁止写入单次项目临时选型。

- 语言偏好：中文交流，代码与标识符保持英文
`;

/**
 * Estimates token count conservatively for mixed Chinese/English Markdown text.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f)
    ) {
      cjk += 1;
    }
  }
  const other = text.length - cjk;
  return Math.ceil(cjk * 0.75 + other / 4);
}

/**
 * Truncates text to fit within a token budget and line cap without splitting mid-line.
 */
export function fitWithinBudget(
  text: string,
  maxTokens: number,
  maxLines: number,
): { text: string; truncated: boolean } {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let truncated = false;

  for (const line of lines) {
    if (kept.length >= maxLines) {
      truncated = true;
      break;
    }
    const candidate = [...kept, line].join('\n');
    if (estimateTokens(candidate) > maxTokens && kept.length > 0) {
      truncated = true;
      break;
    }
    kept.push(line);
  }

  return { text: kept.join('\n'), truncated };
}

/**
 * Resolves a path inside `<vaultRoot>/AI-Memory` and rejects any escape attempt.
 */
export function resolveMemoryPath(vaultRoot: string, relToMemory: string): string {
  const memoryRoot = path.resolve(vaultRoot, MEMORY_DIR);
  const resolved = path.resolve(memoryRoot, relToMemory);
  const rel = path.relative(memoryRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Refused path outside ${MEMORY_DIR}/: "${relToMemory}". Knowledge notes outside ${MEMORY_DIR}/ are read-only.`,
    );
  }
  return resolved;
}

/**
 * Ensures the AI-Memory directory skeleton and L0 starter files exist without overwriting user files.
 */
export function ensureVaultLayout(vaultRoot: string): void {
  const memoryRoot = path.resolve(vaultRoot, MEMORY_DIR);
  fs.mkdirSync(memoryRoot, { recursive: true });

  for (const sub of MEMORY_SUBDIRS) {
    fs.mkdirSync(path.join(memoryRoot, sub), { recursive: true });
  }

  fs.mkdirSync(path.resolve(vaultRoot, INDEX_CACHE_DIR), { recursive: true });

  const indexPath = path.join(memoryRoot, 'Index.md');
  if (!fs.existsSync(indexPath)) {
    fs.writeFileSync(indexPath, DEFAULT_INDEX_CONTENT, 'utf8');
  }

  const profilePath = path.join(memoryRoot, 'Profile.md');
  if (!fs.existsSync(profilePath)) {
    fs.writeFileSync(profilePath, DEFAULT_PROFILE_CONTENT, 'utf8');
  }
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function slugify(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 48) || 'item';
}

export function subdirForType(
  type: MemoryType,
  status: MemoryStatus,
): (typeof MEMORY_SUBDIRS)[number] {
  if (status === 'archived') return 'Archive';
  if (status === 'pending') return 'Inbox';
  switch (type) {
    case 'project':
    case 'decision':
      return 'Projects';
    case 'playbook':
      return 'Playbooks';
    case 'episode':
      return 'Episodes';
    case 'preference':
      return 'Inbox';
  }
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function extractWikilinks(body: string): string[] {
  const links = new Set<string>();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
  for (const match of body.matchAll(re)) {
    if (match[1]?.trim()) links.add(match[1].trim());
  }
  return [...links];
}

function extractInlineTags(body: string): string[] {
  const tags = new Set<string>();
  const re = /(?:^|\s)#([\p{L}\p{N}_/-]+)/gu;
  for (const match of body.matchAll(re)) {
    if (match[1]?.trim()) tags.add(match[1].trim());
  }
  return [...tags];
}

function coerceEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  return fallback;
}

/**
 * Parses a Markdown memory file inside AI-Memory/. Skips L0 Index.md / Profile.md unless frontmatter id exists.
 */
export function parseMemoryMarkdown(
  raw: string,
  relPath: string,
  mtimeMs: number,
): MemoryRecord | null {
  const parsed = matter(raw);
  const data = (parsed.data ?? {}) as Record<string, unknown>;
  const normalizedRel = relPath.replace(/\\/g, '/');

  // L0 navigation files without structured id are handled directly via boot().
  if (
    (normalizedRel === 'AI-Memory/Index.md' || normalizedRel === 'AI-Memory/Profile.md') &&
    typeof data.id !== 'string'
  ) {
    return null;
  }

  const baseName = path.basename(normalizedRel, '.md');
  const today = todayIso();

  const inferredStatus: MemoryStatus = normalizedRel.startsWith('AI-Memory/Archive/')
    ? 'archived'
    : normalizedRel.startsWith('AI-Memory/Inbox/')
      ? 'pending'
      : 'active';

  const type = coerceEnum<MemoryType>(data.type, MEMORY_TYPES, 'episode');
  const status = coerceEnum<MemoryStatus>(data.status, MEMORY_STATUSES, inferredStatus);
  const confidence = coerceEnum<MemoryConfidence>(
    data.confidence,
    MEMORY_CONFIDENCES,
    status === 'pending' ? 'inferred' : 'confirmed',
  );

  const inlineTags = extractInlineTags(parsed.content);
  const fmTags = asStringArray(data.tags);
  const mergedTags = [...new Set([...fmTags, ...inlineTags])];

  const frontmatter: MemoryFrontmatter = {
    id: typeof data.id === 'string' && data.id.trim() ? data.id.trim() : baseName,
    title:
      typeof data.title === 'string' && data.title.trim() ? data.title.trim() : baseName,
    type,
    scope: typeof data.scope === 'string' && data.scope.trim() ? data.scope.trim() : 'global',
    status,
    confidence,
    ttl_days: typeof data.ttl_days === 'number' ? data.ttl_days : null,
    created: typeof data.created === 'string' && data.created.trim() ? data.created.trim() : today,
    last_used:
      typeof data.last_used === 'string' && data.last_used.trim()
        ? data.last_used.trim()
        : today,
    hits: typeof data.hits === 'number' && Number.isFinite(data.hits) ? data.hits : 0,
    supersedes: typeof data.supersedes === 'string' ? data.supersedes : null,
    superseded_by: typeof data.superseded_by === 'string' ? data.superseded_by : null,
    aliases: asStringArray(data.aliases),
    tags: mergedTags,
    source: typeof data.source === 'string' ? data.source : 'manual',
  };

  return {
    frontmatter,
    body: parsed.content.trim(),
    relPath: normalizedRel,
    mtimeMs,
    links: extractWikilinks(parsed.content),
  };
}

export function serializeMemoryMarkdown(
  frontmatter: MemoryFrontmatter,
  body: string,
): string {
  const cleanData: Record<string, unknown> = {
    id: frontmatter.id,
    title: frontmatter.title,
    type: frontmatter.type,
    scope: frontmatter.scope,
    status: frontmatter.status,
    confidence: frontmatter.confidence,
    ttl_days: frontmatter.ttl_days,
    created: frontmatter.created,
    last_used: frontmatter.last_used,
    hits: frontmatter.hits,
    supersedes: frontmatter.supersedes,
    superseded_by: frontmatter.superseded_by,
    aliases: frontmatter.aliases,
    tags: frontmatter.tags,
    source: frontmatter.source,
  };
  return matter.stringify(`${body.trim()}\n`, cleanData);
}

/**
 * Recursively collects all Markdown memory records under `<vaultRoot>/AI-Memory`.
 */
export function scanMemoryFiles(vaultRoot: string): MemoryRecord[] {
  const memoryRoot = path.resolve(vaultRoot, MEMORY_DIR);
  if (!fs.existsSync(memoryRoot)) return [];

  const records: MemoryRecord[] = [];
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const stat = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const rel = path.relative(vaultRoot, fullPath).replace(/\\/g, '/');
      const parsed = parseMemoryMarkdown(raw, rel, stat.mtimeMs);
      if (parsed) records.push(parsed);
    }
  };

  walk(memoryRoot);
  return records;
}

/**
 * Updates only the auto-managed active projects block inside Index.md, respecting L0 line limits.
 */
export function refreshIndexNavigation(
  vaultRoot: string,
  records: MemoryRecord[],
): void {
  const indexPath = path.resolve(vaultRoot, MEMORY_DIR, 'Index.md');
  if (!fs.existsSync(indexPath)) return;

  const current = fs.readFileSync(indexPath, 'utf8');
  const startIdx = current.indexOf(AUTO_PROJECTS_START);
  const endIdx = current.indexOf(AUTO_PROJECTS_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return;

  const activeProjects = records
    .filter(
      (r) =>
        r.frontmatter.status === 'active' &&
        (r.frontmatter.type === 'project' || r.frontmatter.type === 'decision'),
    )
    .sort((a, b) => b.frontmatter.last_used.localeCompare(a.frontmatter.last_used))
    .slice(0, 12);

  const lines =
    activeProjects.length > 0
      ? activeProjects.map(
          (r) =>
            `- [[${r.relPath.replace(/^AI-Memory\//, '').replace(/\.md$/, '')}|${r.frontmatter.title}]] (${r.frontmatter.scope}, ${r.frontmatter.last_used})`,
        )
      : ['- 暂无活跃项目（可通过 `upsert` 或 `propose` 写入）'];

  const replacement = `${AUTO_PROJECTS_START}\n## 活跃项目\n${lines.join('\n')}\n${AUTO_PROJECTS_END}`;
  const updated =
    current.slice(0, startIdx) + replacement + current.slice(endIdx + AUTO_PROJECTS_END.length);

  if (updated !== current) {
    fs.writeFileSync(indexPath, updated, 'utf8');
  }
}
