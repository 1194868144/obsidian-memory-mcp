import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { MemoryRecord, MemoryType, SearchHit } from '../types.js';
import { INDEX_CACHE_DIR } from '../vault/layout.js';

const zhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const CJK_RUN_RE = /[\u4e00-\u9fff\u3400-\u4dbf]{2,}/g;

/**
 * Tokenizes Chinese + English text using Node's built-in Intl.Segmenter plus 2-char CJK bigrams
 * so SQLite FTS5 unicode61 recalls compound words and short Chinese phrases accurately.
 */
export function tokenizeForFts(input: string): string {
  const tokens: string[] = [];
  const lower = input.toLowerCase();

  for (const seg of zhSegmenter.segment(lower)) {
    if (!seg.isWordLike) continue;
    const word = seg.segment.trim();
    if (!word) continue;
    tokens.push(word);

    // Add 2-char CJK overlapping bigrams for compound words (e.g. 数据库选型 -> 数据 据库 库选 选型).
    if (/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(word) && word.length >= 3) {
      for (let i = 0; i <= word.length - 2; i += 1) {
        tokens.push(word.slice(i, i + 2));
      }
    }
  }

  return tokens.join(' ');
}

function buildFtsQuery(rawQuery: string): string | null {
  const lower = rawQuery.trim().toLowerCase();
  if (!lower) return null;

  const terms = new Set<string>();
  for (const seg of zhSegmenter.segment(lower)) {
    if (!seg.isWordLike) continue;
    const word = seg.segment.trim().replace(/"/g, '');
    if (!word) continue;
    terms.add(word);
    if (/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(word) && word.length >= 3) {
      for (let i = 0; i <= word.length - 2; i += 1) {
        terms.add(word.slice(i, i + 2));
      }
    }
  }

  // Fallback for raw CJK runs if segmenter skipped short fragments
  for (const match of lower.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    for (let i = 0; i <= run.length - 2; i += 1) {
      terms.add(run.slice(i, i + 2));
    }
  }

  if (terms.size === 0) return null;
  return [...terms].map((t) => `"${t}"`).join(' OR ');
}

function daysSince(isoDate: string): number {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return 0;
  return Math.max(0, (Date.now() - parsed) / 86_400_000);
}

function recencyDecay(type: MemoryType, lastUsed: string): number {
  const age = daysSince(lastUsed);
  switch (type) {
    case 'preference':
      return 1.0;
    case 'playbook':
    case 'decision':
    case 'project':
      return Math.exp(-age / 365);
    case 'episode':
      return Math.exp(-age / 90);
  }
}

function makeSnippet(body: string, maxChars = 220): string {
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars)}...`;
}

interface StoredRow {
  id: string;
  rel_path: string;
  title: string;
  type: MemoryType;
  scope: string;
  status: SearchHit['status'];
  confidence: SearchHit['confidence'];
  last_used: string;
  hits: number;
  aliases_json: string;
  links_json: string;
  tags_json: string;
  source: string;
  body: string;
  rank: number;
}

export class MemoryIndex {
  private readonly db: DatabaseSync;

  constructor(vaultRoot: string) {
    const dbPath = path.resolve(vaultRoot, INDEX_CACHE_DIR, 'memory.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        rel_path TEXT NOT NULL,
        title TEXT NOT NULL,
        type TEXT NOT NULL,
        scope TEXT NOT NULL,
        status TEXT NOT NULL,
        confidence TEXT NOT NULL,
        ttl_days INTEGER,
        created TEXT NOT NULL,
        last_used TEXT NOT NULL,
        hits INTEGER NOT NULL,
        supersedes TEXT,
        superseded_by TEXT,
        aliases_json TEXT NOT NULL,
        links_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source TEXT NOT NULL,
        body TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        in_archive INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        id UNINDEXED,
        title_tokens,
        aliases_tokens,
        tags_tokens,
        body_tokens,
        tokenize = 'unicode61'
      );
    `);
  }

  /**
   * Incrementally synchronizes on-disk AI-Memory records into SQLite + FTS5.
   * Deleted files are removed so deleted memories never reappear in search.
   */
  syncRecords(records: MemoryRecord[]): number {
    const existingRows = this.db
      .prepare('SELECT id, mtime_ms, rel_path FROM memories')
      .all() as Array<{ id: string; mtime_ms: number; rel_path: string }>;
    const existingMap = new Map(existingRows.map((r) => [r.id, r]));
    const seenIds = new Set<string>();

    const upsertMeta = this.db.prepare(`
      INSERT INTO memories (
        id, rel_path, title, type, scope, status, confidence, ttl_days,
        created, last_used, hits, supersedes, superseded_by,
        aliases_json, links_json, tags_json, source, body, mtime_ms, in_archive
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        rel_path = excluded.rel_path,
        title = excluded.title,
        type = excluded.type,
        scope = excluded.scope,
        status = excluded.status,
        confidence = excluded.confidence,
        ttl_days = excluded.ttl_days,
        created = excluded.created,
        last_used = excluded.last_used,
        hits = excluded.hits,
        supersedes = excluded.supersedes,
        superseded_by = excluded.superseded_by,
        aliases_json = excluded.aliases_json,
        links_json = excluded.links_json,
        tags_json = excluded.tags_json,
        source = excluded.source,
        body = excluded.body,
        mtime_ms = excluded.mtime_ms,
        in_archive = excluded.in_archive
    `);

    const deleteFtsById = this.db.prepare('DELETE FROM memories_fts WHERE id = ?');
    const insertFts = this.db.prepare(
      'INSERT INTO memories_fts (id, title_tokens, aliases_tokens, tags_tokens, body_tokens) VALUES (?, ?, ?, ?, ?)',
    );
    const deleteMetaById = this.db.prepare('DELETE FROM memories WHERE id = ?');

    let changed = 0;
    this.db.exec('BEGIN');
    try {
      for (const rec of records) {
        const fm = rec.frontmatter;
        seenIds.add(fm.id);
        const prev = existingMap.get(fm.id);
        const inArchive = rec.relPath.startsWith('AI-Memory/Archive/') ? 1 : 0;

        if (prev && prev.mtime_ms === rec.mtimeMs && prev.rel_path === rec.relPath) {
          continue;
        }

        upsertMeta.run(
          fm.id,
          rec.relPath,
          fm.title,
          fm.type,
          fm.scope,
          fm.status,
          fm.confidence,
          fm.ttl_days,
          fm.created,
          fm.last_used,
          fm.hits,
          fm.supersedes,
          fm.superseded_by,
          JSON.stringify(fm.aliases),
          JSON.stringify(rec.links),
          JSON.stringify(fm.tags),
          fm.source,
          rec.body,
          rec.mtimeMs,
          inArchive,
        );

        deleteFtsById.run(fm.id);
        insertFts.run(
          fm.id,
          tokenizeForFts(fm.title),
          tokenizeForFts(fm.aliases.join(' ')),
          tokenizeForFts(fm.tags.join(' ')),
          tokenizeForFts(rec.body),
        );
        changed += 1;
      }

      for (const oldId of existingMap.keys()) {
        if (!seenIds.has(oldId)) {
          deleteFtsById.run(oldId);
          deleteMetaById.run(oldId);
          changed += 1;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return changed;
  }

  /**
   * Searches FTS5 with BM25 weighting across title/aliases/tags/body, combined with
   * scope matching, recency decay, and hit frequency boost.
   */
  search(options: {
    query: string;
    scope?: string;
    limit?: number;
    includePending?: boolean;
    includeArchive?: boolean;
  }): SearchHit[] {
    const ftsQuery = buildFtsQuery(options.query);
    if (!ftsQuery) return [];

    const limit = Math.max(1, Math.min(20, options.limit ?? 6));
    const allowedStatuses = ['active'];
    if (options.includePending) allowedStatuses.push('pending');
    if (options.includeArchive) allowedStatuses.push('archived');

    const statusPlaceholders = allowedStatuses.map(() => '?').join(', ');
    const archiveClause = options.includeArchive ? '' : 'AND m.in_archive = 0';

    const sql = `
      SELECT
        m.id, m.rel_path, m.title, m.type, m.scope, m.status, m.confidence,
        m.last_used, m.hits, m.aliases_json, m.links_json, m.tags_json,
        m.source, m.body,
        bm25(memories_fts, 4.0, 3.0, 2.0, 1.0) AS rank
      FROM memories_fts
      JOIN memories m ON m.id = memories_fts.id
      WHERE memories_fts MATCH ?
        AND m.status IN (${statusPlaceholders})
        ${archiveClause}
      ORDER BY rank ASC
      LIMIT ?
    `;

    const candidateLimit = Math.max(limit * 4, 24);
    const rows = this.db
      .prepare(sql)
      .all(ftsQuery, ...allowedStatuses, candidateLimit) as unknown as StoredRow[];

    const qLower = options.query.toLowerCase();

    const scored = rows.map((row) => {
      const aliases = JSON.parse(row.aliases_json) as string[];
      const links = JSON.parse(row.links_json) as string[];
      const tags = JSON.parse(row.tags_json) as string[];

      // bm25() in SQLite returns negative numbers where more negative = better match.
      const baseTextScore = 1 / (1 + Math.exp(row.rank * 0.35));
      const scopeBoost = options.scope && row.scope === options.scope ? 1.25 : 1.0;
      const aliasHit = aliases.some((a) => qLower.includes(a.toLowerCase()) || a.toLowerCase().includes(qLower))
        ? 1.2
        : 1.0;
      const tagHit = tags.some((t) => qLower.includes(t.toLowerCase())) ? 1.1 : 1.0;
      const decay = recencyDecay(row.type, row.last_used);
      const hitBoost = 1 + Math.log1p(Math.max(0, row.hits)) * 0.15;
      const pendingPenalty = row.status === 'pending' ? 0.7 : 1.0;

      const finalScore = Number(
        (baseTextScore * scopeBoost * aliasHit * tagHit * decay * hitBoost * pendingPenalty).toFixed(4),
      );

      return {
        id: row.id,
        title: row.title,
        relPath: row.rel_path,
        type: row.type,
        scope: row.scope,
        status: row.status,
        confidence: row.confidence,
        last_used: row.last_used,
        hits: row.hits,
        score: finalScore,
        snippet: makeSnippet(row.body),
        source: row.source,
        aliases,
        links,
      };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }

  close(): void {
    this.db.close();
  }
}
