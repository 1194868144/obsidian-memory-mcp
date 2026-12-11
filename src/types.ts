export const MEMORY_TYPES = [
  'preference',
  'project',
  'episode',
  'playbook',
  'decision',
] as const;

export type MemoryType = (typeof MEMORY_TYPES)[number];

export const MEMORY_STATUSES = [
  'active',
  'pending',
  'superseded',
  'archived',
] as const;

export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const MEMORY_CONFIDENCES = ['confirmed', 'inferred'] as const;

export type MemoryConfidence = (typeof MEMORY_CONFIDENCES)[number];

export interface MemoryFrontmatter {
  id: string;
  title: string;
  type: MemoryType;
  scope: string;
  status: MemoryStatus;
  confidence: MemoryConfidence;
  ttl_days: number | null;
  created: string;
  last_used: string;
  hits: number;
  supersedes: string | null;
  superseded_by: string | null;
  aliases: string[];
  tags: string[];
  source: string;
}

export interface MemoryRecord {
  frontmatter: MemoryFrontmatter;
  body: string;
  relPath: string;
  mtimeMs: number;
  links: string[];
}

export interface SearchHit {
  id: string;
  title: string;
  relPath: string;
  type: MemoryType;
  scope: string;
  status: MemoryStatus;
  confidence: MemoryConfidence;
  last_used: string;
  hits: number;
  score: number;
  snippet: string;
  source: string;
  aliases: string[];
  links: string[];
}

export interface BootPayload {
  vaultRoot: string;
  estimatedTokens: number;
  budgetTokens: number;
  truncated: boolean;
  indexContent: string;
  profileContent: string;
  stats: {
    activeCount: number;
    pendingCount: number;
    archivedCount: number;
  };
}

export interface GitCommitOutcome {
  committed: boolean;
  hash?: string;
  warning?: string;
}

export interface CompactReport {
  dryRun: boolean;
  expiredInbox: string[];
  archivedStale: string[];
  archivedSuperseded: string[];
  reindexedCount: number;
  git: GitCommitOutcome;
}
