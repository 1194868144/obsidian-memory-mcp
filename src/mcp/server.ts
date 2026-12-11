import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { MemoryService } from '../core/memory-service.js';
import { MEMORY_TYPES } from '../types.js';

function okJson(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errText(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: msg }],
  };
}

export function createMemoryMcpServer(vaultRoot: string): McpServer {
  const service = new MemoryService(vaultRoot);
  const server = new McpServer({
    name: 'obsidian-memory-mcp',
    version: '0.1.0',
  });

  server.registerTool(
    'boot',
    {
      title: 'Boot Long-Term Memory (L0)',
      description:
        'Reads L0 memory navigation (Index.md + Profile.md) capped within token budget. Call once when starting work involving user preferences or existing projects.',
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return okJson(service.boot());
      } catch (err) {
        return errText(err);
      }
    },
  );

  server.registerTool(
    'search',
    {
      title: 'Search Long-Term Memory',
      description:
        'Searches AI-Memory using Chinese-segmented FTS5, aliases, tags, recency decay, and hit frequency. Excludes Archive/ and superseded entries by default.',
      inputSchema: {
        query: z.string().min(1).describe('Search keywords or natural phrase'),
        scope: z
          .string()
          .optional()
          .describe('Optional scope filter boost, e.g. global or project/my-app'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe('Maximum results to return (default 6)'),
        includePending: z
          .boolean()
          .optional()
          .describe('Include unconfirmed Inbox items (default false)'),
        includeArchive: z
          .boolean()
          .optional()
          .describe('Include cold Archive items (default false)'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return okJson(service.search(args));
      } catch (err) {
        return errText(err);
      }
    },
  );

  server.registerTool(
    'propose',
    {
      title: 'Propose Memory to Inbox',
      description:
        'Saves an unconfirmed or inferred memory draft into AI-Memory/Inbox/ with a 14-day TTL.',
      inputSchema: {
        title: z.string().min(1),
        content: z.string().min(1),
        type: z.enum(MEMORY_TYPES),
        scope: z.string().optional(),
        source: z.string().optional(),
        aliases: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        ttlDays: z.number().int().min(1).max(180).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        return okJson(service.propose(args));
      } catch (err) {
        return errText(err);
      }
    },
  );

  server.registerTool(
    'upsert',
    {
      title: 'Deduplicating Upsert Memory',
      description:
        'Checks Top-3 similar active memories before writing. Updates existing project/rule in place or reinforces duplicates instead of creating bloat.',
      inputSchema: {
        id: z.string().optional().describe('Existing memory ID if known'),
        title: z.string().min(1),
        content: z.string().min(1),
        type: z.enum(MEMORY_TYPES),
        scope: z.string().optional(),
        source: z.string().optional(),
        aliases: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        mode: z.enum(['merge', 'replace']).optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (args) => {
      try {
        return okJson(service.upsert(args));
      } catch (err) {
        return errText(err);
      }
    },
  );

  server.registerTool(
    'supersede',
    {
      title: 'Supersede Outdated Memory',
      description:
        'Creates a new replacement memory and atomically marks the old memory superseded so it drops out of default search.',
      inputSchema: {
        oldId: z.string().min(1),
        newTitle: z.string().optional(),
        newContent: z.string().min(1),
        reason: z.string().min(1),
        source: z.string().optional(),
        aliases: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        return okJson(service.supersede(args));
      } catch (err) {
        return errText(err);
      }
    },
  );

  server.registerTool(
    'compact',
    {
      title: 'Compact and Archive Stale Memory',
      description:
        'Anti-bloat maintenance: moves expired Inbox items, superseded records, and stale single-hit episodes into AI-Memory/Archive/.',
      inputSchema: {
        dryRun: z
          .boolean()
          .optional()
          .describe('Preview candidates without moving files (default true)'),
        staleEpisodeDays: z.number().int().min(7).max(730).optional(),
        supersededGraceDays: z.number().int().min(0).max(90).optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (args) => {
      try {
        return okJson(service.compact(args));
      } catch (err) {
        return errText(err);
      }
    },
  );

  return server;
}

export async function runStdioMcpServer(vaultRoot: string): Promise<void> {
  const server = createMemoryMcpServer(vaultRoot);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
