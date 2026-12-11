import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { GitCommitOutcome } from '../types.js';
import { INDEX_CACHE_DIR, MEMORY_DIR } from './layout.js';

function runGit(vaultRoot: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: vaultRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function ensureGitIgnore(vaultRoot: string): void {
  const ignorePath = path.join(vaultRoot, '.gitignore');
  const requiredEntries = [`${INDEX_CACHE_DIR}/`, '.DS_Store'];
  let existing = fs.existsSync(ignorePath) ? fs.readFileSync(ignorePath, 'utf8') : '';
  const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));

  const additions = requiredEntries.filter((entry) => !lines.has(entry));
  if (additions.length === 0) return;

  const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
  existing += `${prefix}${additions.join('\n')}\n`;
  fs.writeFileSync(ignorePath, existing, 'utf8');
}

function ensureRepoIdentity(vaultRoot: string): void {
  try {
    runGit(vaultRoot, ['config', 'user.name']);
  } catch {
    runGit(vaultRoot, ['config', '--local', 'user.name', 'Obsidian Memory MCP']);
  }
  try {
    runGit(vaultRoot, ['config', 'user.email']);
  } catch {
    runGit(vaultRoot, ['config', '--local', 'user.email', 'memory-mcp@local']);
  }
}

export function ensureGitRepo(vaultRoot: string): boolean {
  try {
    runGit(vaultRoot, ['--version']);
  } catch {
    return false;
  }

  ensureGitIgnore(vaultRoot);
  if (!fs.existsSync(path.join(vaultRoot, '.git'))) {
    runGit(vaultRoot, ['init']);
  }
  ensureRepoIdentity(vaultRoot);
  return true;
}

/**
 * Stages AI-Memory/ and .gitignore and commits if there are pending changes.
 */
export function commitMemoryChanges(
  vaultRoot: string,
  message: string,
): GitCommitOutcome {
  try {
    if (!ensureGitRepo(vaultRoot)) {
      return { committed: false, warning: 'git not available in PATH' };
    }

    runGit(vaultRoot, ['add', '-A', '--', MEMORY_DIR, '.gitignore']);
    const status = runGit(vaultRoot, ['status', '--porcelain', '--', MEMORY_DIR, '.gitignore']);
    if (!status) {
      return { committed: false };
    }

    const commitTargets: string[] = [];
    if (runGit(vaultRoot, ['status', '--porcelain', '--', MEMORY_DIR])) {
      commitTargets.push(MEMORY_DIR);
    }
    if (runGit(vaultRoot, ['status', '--porcelain', '--', '.gitignore'])) {
      commitTargets.push('.gitignore');
    }
    if (commitTargets.length === 0) {
      return { committed: false };
    }

    runGit(vaultRoot, ['commit', '--only', '-m', message, '--', ...commitTargets]);
    const hash = runGit(vaultRoot, ['rev-parse', '--short', 'HEAD']);
    return { committed: true, hash };
  } catch (err) {
    return {
      committed: false,
      warning: err instanceof Error ? err.message : String(err),
    };
  }
}
