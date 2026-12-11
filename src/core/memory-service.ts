import fs from 'node:fs';
import path from 'node:path';
import { MemoryIndex } from '../index/sqlite-fts.js';
import type {
  BootPayload,
  CompactReport,
  GitCommitOutcome,
  MemoryFrontmatter,
  MemoryRecord,
  MemoryType,
  SearchHit,
} from '../types.js';
import { commitMemoryChanges } from '../vault/git.js';
import {
  INDEX_MAX_LINES,
  L0_BUDGET_TOKENS,
  MEMORY_DIR,
  PROFILE_MAX_LINES,
  ensureVaultLayout,
  estimateTokens,
  fitWithinBudget,
  refreshIndexNavigation,
  resolveMemoryPath,
  scanMemoryFiles,
  serializeMemoryMarkdown,
  slugify,
  subdirForType,
  todayIso,
} from '../vault/layout.js';

export interface ProposeInput {
  title: string;
  content: string;
  type: MemoryType;
  scope?: string;
  source?: string;
  aliases?: string[];
  tags?: string[];
  ttlDays?: number;
}

export interface UpsertInput {
  id?: string;
  title: string;
  content: string;
  type: MemoryType;
  scope?: string;
  source?: string;
  aliases?: string[];
  tags?: string[];
  mode?: 'merge' | 'replace';
}

export interface SupersedeInput {
  oldId: string;
  newTitle?: string;
  newContent: string;
  reason: string;
  source?: string;
  aliases?: string[];
  tags?: string[];
}

export interface UpsertResult {
  action: 'created' | 'merged' | 'replaced' | 'reinforced';
  id: string;
  relPath: string;
  similarMatches: SearchHit[];
  git: GitCommitOutcome;
}

export class MemoryService {
  readonly vaultRoot: string;

  constructor(vaultRoot: string) {
    this.vaultRoot = path.resolve(vaultRoot);
    ensureVaultLayout(this.vaultRoot);
  }

  private withIndex<T>(fn: (index: MemoryIndex, records: MemoryRecord[]) => T): T {
    ensureVaultLayout(this.vaultRoot);
    const records = scanMemoryFiles(this.vaultRoot);
    const index = new MemoryIndex(this.vaultRoot);
    try {
      index.syncRecords(records);
      return fn(index, records);
    } finally {
      index.close();
    }
  }

  private syncAndRefreshNav(): number {
    const records = scanMemoryFiles(this.vaultRoot);
    refreshIndexNavigation(this.vaultRoot, records);
    const updatedRecords = scanMemoryFiles(this.vaultRoot);
    const index = new MemoryIndex(this.vaultRoot);
    try {
      index.syncRecords(updatedRecords);
    } finally {
      index.close();
    }
    return updatedRecords.length;
  }

  private writeRecord(relToMemory: string, fm: MemoryFrontmatter, body: string): string {
    const absPath = resolveMemoryPath(this.vaultRoot, relToMemory);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, serializeMemoryMarkdown(fm, body), 'utf8');
    return `${MEMORY_DIR}/${relToMemory}`.replace(/\\/g, '/');
  }

  /**
   * L0 session entry: returns Index.md and Profile.md constrained by strict token & line budgets.
   */
  boot(): BootPayload {
    return this.withIndex((_index, records) => {
      refreshIndexNavigation(this.vaultRoot, records);

      const indexRaw = fs.readFileSync(
        resolveMemoryPath(this.vaultRoot, 'Index.md'),
        'utf8',
      );
      const profileRaw = fs.readFileSync(
        resolveMemoryPath(this.vaultRoot, 'Profile.md'),
        'utf8',
      );

      const indexBudget = Math.floor(L0_BUDGET_TOKENS * 0.45);
      const fittedIndex = fitWithinBudget(indexRaw, indexBudget, INDEX_MAX_LINES);
      const remainingTokens = Math.max(
        300,
        L0_BUDGET_TOKENS - estimateTokens(fittedIndex.text),
      );
      const fittedProfile = fitWithinBudget(
        profileRaw,
        remainingTokens,
        PROFILE_MAX_LINES,
      );

      const activeCount = records.filter((r) => r.frontmatter.status === 'active').length;
      const pendingCount = records.filter((r) => r.frontmatter.status === 'pending').length;
      const archivedCount = records.filter(
        (r) =>
          r.frontmatter.status === 'archived' ||
          r.frontmatter.status === 'superseded',
      ).length;

      return {
        vaultRoot: this.vaultRoot,
        estimatedTokens:
          estimateTokens(fittedIndex.text) + estimateTokens(fittedProfile.text),
        budgetTokens: L0_BUDGET_TOKENS,
        truncated: fittedIndex.truncated || fittedProfile.truncated,
        indexContent: fittedIndex.text,
        profileContent: fittedProfile.text,
        stats: { activeCount, pendingCount, archivedCount },
      };
    });
  }

  /**
   * Hybrid keyword/Chinese-segmented FTS5 + alias/link/recency/hits search.
   * Refreshes last_used and hits on top matched active records to fight forgetting.
   */
  search(options: {
    query: string;
    scope?: string;
    limit?: number;
    includePending?: boolean;
    includeArchive?: boolean;
  }): SearchHit[] {
    return this.withIndex((index, records) => {
      const hits = index.search(options);
      if (hits.length === 0) return hits;

      const byId = new Map(records.map((r) => [r.frontmatter.id, r]));
      const today = todayIso();
      let touched = false;

      // Reinforce top 3 active hits without polluting git on read unless needed
      for (const hit of hits.slice(0, 3)) {
        const rec = byId.get(hit.id);
        if (!rec || rec.frontmatter.status !== 'active') continue;
        const nextFm: MemoryFrontmatter = {
          ...rec.frontmatter,
          last_used: today,
          hits: rec.frontmatter.hits + 1,
        };
        const relToMemory = rec.relPath.replace(/^AI-Memory\//, '');
        this.writeRecord(relToMemory, nextFm, rec.body);
        hit.last_used = today;
        hit.hits = nextFm.hits;
        touched = true;
      }

      if (touched) {
        const refreshed = scanMemoryFiles(this.vaultRoot);
        index.syncRecords(refreshed);
      }

      return hits;
    });
  }

  /**
   * Proposes an unconfirmed or temporary memory into AI-Memory/Inbox/ with a TTL.
   */
  propose(input: ProposeInput): {
    id: string;
    relPath: string;
    ttlDays: number;
    git: GitCommitOutcome;
  } {
    ensureVaultLayout(this.vaultRoot);
    const today = todayIso();
    const id = `inbox-${today.replace(/-/g, '')}-${slugify(input.title)}`;
    const ttlDays = input.ttlDays ?? 14;
    const relToMemory = `Inbox/${id}.md`;

    const fm: MemoryFrontmatter = {
      id,
      title: input.title.trim(),
      type: input.type,
      scope: input.scope?.trim() || 'global',
      status: 'pending',
      confidence: 'inferred',
      ttl_days: ttlDays,
      created: today,
      last_used: today,
      hits: 0,
      supersedes: null,
      superseded_by: null,
      aliases: [...new Set((input.aliases ?? []).map((s) => s.trim()).filter(Boolean))],
      tags: [...new Set((input.tags ?? []).map((s) => s.trim()).filter(Boolean))],
      source: input.source?.trim() || 'dshharness',
    };

    const fullRel = this.writeRecord(relToMemory, fm, input.content);
    this.syncAndRefreshNav();
    const git = commitMemoryChanges(
      this.vaultRoot,
      `memory(propose): ${fm.id}`,
    );

    return { id, relPath: fullRel, ttlDays, git };
  }

  /**
   * Deduplicating write: searches Top-3 similar active records first.
   * Updates existing matching record in place (merge or replace) instead of creating duplicate files.
   */
  upsert(input: UpsertInput): UpsertResult {
    return this.withIndex((index, records) => {
      const today = todayIso();
      const scope = input.scope?.trim() || 'global';
      const byId = new Map(records.map((r) => [r.frontmatter.id, r]));

      const queryText = [input.title, ...(input.aliases ?? []), input.content.slice(0, 120)].join(' ');
      const similarMatches = index
        .search({ query: queryText, scope, limit: 3, includePending: false })
        .filter((h) => h.type === input.type);

      let target = input.id ? byId.get(input.id) : undefined;
      if (!target) {
        const titleLower = input.title.trim().toLowerCase();
        target = records.find(
          (r) =>
            r.frontmatter.status === 'active' &&
            r.frontmatter.type === input.type &&
            r.frontmatter.scope === scope &&
            r.frontmatter.title.trim().toLowerCase() === titleLower,
        );
      }
      if (!target && similarMatches.length > 0 && similarMatches[0].score >= 0.72) {
        target = byId.get(similarMatches[0].id);
      }

      if (target) {
        const mergedAliases = [
          ...new Set([...target.frontmatter.aliases, ...(input.aliases ?? [])]),
        ];
        const mergedTags = [
          ...new Set([...target.frontmatter.tags, ...(input.tags ?? [])]),
        ];

        const incomingTrimmed = input.content.trim();
        const isDuplicateBody =
          target.body === incomingTrimmed || target.body.includes(incomingTrimmed);

        const nextBody =
          isDuplicateBody
            ? target.body
            : input.mode === 'replace' || input.type === 'project'
              ? incomingTrimmed
              : `${target.body}\n\n### 更新 (${today})\n${incomingTrimmed}`;

        const action: UpsertResult['action'] = isDuplicateBody
          ? 'reinforced'
          : input.mode === 'replace' || input.type === 'project'
            ? 'replaced'
            : 'merged';

        const nextFm: MemoryFrontmatter = {
          ...target.frontmatter,
          title: input.title.trim() || target.frontmatter.title,
          scope,
          status: 'active',
          confidence: 'confirmed',
          last_used: today,
          hits: target.frontmatter.hits + 1,
          aliases: mergedAliases,
          tags: mergedTags,
          source: input.source?.trim() || target.frontmatter.source,
        };

        const relToMemory = target.relPath.replace(/^AI-Memory\//, '');
        const fullRel = this.writeRecord(relToMemory, nextFm, nextBody);
        this.syncAndRefreshNav();
        const git = commitMemoryChanges(
          this.vaultRoot,
          `memory(${action}): ${nextFm.id}`,
        );

        return {
          action,
          id: nextFm.id,
          relPath: fullRel,
          similarMatches,
          git,
        };
      }

      const newId =
        input.id?.trim() ||
        `mem-${today.replace(/-/g, '')}-${slugify(input.title)}`;
      const subdir = subdirForType(input.type, 'active');
      const finalSubdir = input.type === 'preference' ? 'Playbooks' : subdir;
      const relToMemory = `${finalSubdir}/${newId}.md`;

      const fm: MemoryFrontmatter = {
        id: newId,
        title: input.title.trim(),
        type: input.type,
        scope,
        status: 'active',
        confidence: 'confirmed',
        ttl_days: null,
        created: today,
        last_used: today,
        hits: 1,
        supersedes: null,
        superseded_by: null,
        aliases: [...new Set((input.aliases ?? []).map((s) => s.trim()).filter(Boolean))],
        tags: [...new Set((input.tags ?? []).map((s) => s.trim()).filter(Boolean))],
        source: input.source?.trim() || 'dshharness',
      };

      const fullRel = this.writeRecord(relToMemory, fm, input.content);
      this.syncAndRefreshNav();
      const git = commitMemoryChanges(this.vaultRoot, `memory(create): ${newId}`);

      return {
        action: 'created',
        id: newId,
        relPath: fullRel,
        similarMatches,
        git,
      };
    });
  }

  /**
   * Atomically writes a replacement memory and marks the old memory superseded (excluded from default search).
   */
  supersede(input: SupersedeInput): {
    oldId: string;
    newId: string;
    newRelPath: string;
    git: GitCommitOutcome;
  } {
    ensureVaultLayout(this.vaultRoot);
    const records = scanMemoryFiles(this.vaultRoot);
    const oldRec = records.find((r) => r.frontmatter.id === input.oldId);
    if (!oldRec) {
      throw new Error(`Memory id not found: "${input.oldId}"`);
    }

    const today = todayIso();
    const newTitle = input.newTitle?.trim() || oldRec.frontmatter.title;
    const newId = `mem-${today.replace(/-/g, '')}-${slugify(newTitle)}`;
    const subdir =
      oldRec.frontmatter.type === 'preference'
        ? 'Playbooks'
        : subdirForType(oldRec.frontmatter.type, 'active');
    const newRelToMemory = `${subdir}/${newId}.md`;

    const newFm: MemoryFrontmatter = {
      id: newId,
      title: newTitle,
      type: oldRec.frontmatter.type,
      scope: oldRec.frontmatter.scope,
      status: 'active',
      confidence: 'confirmed',
      ttl_days: null,
      created: today,
      last_used: today,
      hits: 1,
      supersedes: oldRec.frontmatter.id,
      superseded_by: null,
      aliases: [
        ...new Set([...oldRec.frontmatter.aliases, ...(input.aliases ?? [])]),
      ],
      tags: [...new Set([...oldRec.frontmatter.tags, ...(input.tags ?? [])])],
      source: input.source?.trim() || oldRec.frontmatter.source,
    };

    const newBody = `${input.newContent.trim()}\n\n> 替代说明：因「${input.reason.trim()}」替代 [[${oldRec.frontmatter.id}]]`;
    const newFullRel = this.writeRecord(newRelToMemory, newFm, newBody);

    const oldFm: MemoryFrontmatter = {
      ...oldRec.frontmatter,
      status: 'superseded',
      superseded_by: newId,
      last_used: today,
    };
    const oldBody = `${oldRec.body}\n\n> 已失效 (${today})：被 [[${newId}]] 替代（原因：${input.reason.trim()}）`;
    const oldRelToMemory = oldRec.relPath.replace(/^AI-Memory\//, '');
    this.writeRecord(oldRelToMemory, oldFm, oldBody);

    this.syncAndRefreshNav();
    const git = commitMemoryChanges(
      this.vaultRoot,
      `memory(supersede): ${oldRec.frontmatter.id} -> ${newId}`,
    );

    return {
      oldId: oldRec.frontmatter.id,
      newId,
      newRelPath: newFullRel,
      git,
    };
  }

  /**
   * Anti-bloat maintenance: moves expired Inbox items and stale/superseded records into Archive/
   * so default retrieval stays fast and clean.
   */
  compact(options?: {
    dryRun?: boolean;
    staleEpisodeDays?: number;
    supersededGraceDays?: number;
  }): CompactReport {
    ensureVaultLayout(this.vaultRoot);
    const dryRun = options?.dryRun ?? true;
    const staleEpisodeDays = options?.staleEpisodeDays ?? 90;
    const supersededGraceDays = options?.supersededGraceDays ?? 7;
    const nowMs = Date.now();

    const records = scanMemoryFiles(this.vaultRoot);
    const expiredInbox: string[] = [];
    const archivedStale: string[] = [];
    const archivedSuperseded: string[] = [];

    const moveToArchive = (rec: MemoryRecord, nextStatus: MemoryRecord['frontmatter']['status']): void => {
      if (dryRun) return;
      const srcAbs = resolveMemoryPath(
        this.vaultRoot,
        rec.relPath.replace(/^AI-Memory\//, ''),
      );
      const destRelToMemory = `Archive/${path.basename(rec.relPath)}`;
      const nextFm: MemoryFrontmatter = {
        ...rec.frontmatter,
        status: nextStatus,
      };
      this.writeRecord(destRelToMemory, nextFm, rec.body);
      if (fs.existsSync(srcAbs) && !rec.relPath.startsWith('AI-Memory/Archive/')) {
        fs.unlinkSync(srcAbs);
      }
    };

    for (const rec of records) {
      if (rec.relPath.startsWith('AI-Memory/Archive/')) continue;

      const lastUsedMs = Date.parse(rec.frontmatter.last_used || rec.frontmatter.created);
      const ageDays = Number.isNaN(lastUsedMs)
        ? 0
        : (nowMs - lastUsedMs) / 86_400_000;

      if (rec.frontmatter.status === 'pending') {
        const ttl = rec.frontmatter.ttl_days ?? 14;
        if (ageDays >= ttl) {
          expiredInbox.push(rec.relPath);
          moveToArchive(rec, 'archived');
        }
        continue;
      }

      if (rec.frontmatter.status === 'superseded' && ageDays >= supersededGraceDays) {
        archivedSuperseded.push(rec.relPath);
        moveToArchive(rec, 'superseded');
        continue;
      }

      if (
        rec.frontmatter.status === 'active' &&
        rec.frontmatter.type === 'episode' &&
        rec.frontmatter.hits <= 1 &&
        ageDays >= staleEpisodeDays
      ) {
        archivedStale.push(rec.relPath);
        moveToArchive(rec, 'archived');
      }
    }

    const reindexedCount = dryRun ? records.length : this.syncAndRefreshNav();
    const git = dryRun
      ? { committed: false }
      : commitMemoryChanges(
          this.vaultRoot,
          `memory(compact): archived ${expiredInbox.length + archivedStale.length + archivedSuperseded.length} items`,
        );

    return {
      dryRun,
      expiredInbox,
      archivedStale,
      archivedSuperseded,
      reindexedCount,
      git,
    };
  }
}
