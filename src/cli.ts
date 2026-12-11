#!/usr/bin/env node
import path from 'node:path';
import { MemoryService } from './core/memory-service.js';
import { runStdioMcpServer } from './mcp/server.js';
import { ensureGitRepo } from './vault/git.js';

function parseArgs(argv: string[]): {
  command: string;
  vault?: string;
  apply: boolean;
} {
  const [command = 'mcp', ...rest] = argv;
  let vault = process.env.OBSIDIAN_VAULT;
  let apply = false;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--vault' && rest[i + 1]) {
      vault = rest[i + 1];
      i += 1;
    } else if (arg === '--apply') {
      apply = true;
    }
  }

  return { command, vault, apply };
}

function requireVault(vault?: string): string {
  if (!vault || !vault.trim()) {
    throw new Error(
      'Missing Obsidian Vault path. Pass --vault <path> or set OBSIDIAN_VAULT.',
    );
  }
  return path.resolve(vault);
}

async function main(): Promise<void> {
  const { command, vault, apply } = parseArgs(process.argv.slice(2));
  const vaultRoot = requireVault(vault);

  switch (command) {
    case 'mcp': {
      await runStdioMcpServer(vaultRoot);
      break;
    }
    case 'init': {
      const service = new MemoryService(vaultRoot);
      const gitReady = ensureGitRepo(service.vaultRoot);
      const boot = service.boot();
      console.log(
        JSON.stringify(
          { ok: true, vaultRoot: service.vaultRoot, gitReady, stats: boot.stats },
          null,
          2,
        ),
      );
      break;
    }
    case 'compact': {
      const service = new MemoryService(vaultRoot);
      const report = service.compact({ dryRun: !apply });
      console.log(JSON.stringify(report, null, 2));
      break;
    }
    default:
      throw new Error(
        `Unknown command "${command}". Supported: mcp, init, compact.`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
