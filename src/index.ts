import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { overview, comments, functions } from './parser.js';

const server = new McpServer({
  name: 'code-lens',
  version: '0.1.0',
});

server.tool(
  'overview',
  'Structural overview of a source file: imports, exports, classes, top-level functions with 1-based line numbers. No bodies.',
  { path: z.string().describe('Path to the source file (relative to cwd or absolute)') },
  async ({ path: filePath }) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(await overview(filePath), null, 2) }],
  }),
);

server.tool(
  'comments',
  'Extract all comments with line numbers, kind (line/block/doc), and marker detection (TODO/FIXME/BUG/HACK/NOTE/XXX).',
  { path: z.string().describe('Path to the source file (relative to cwd or absolute)') },
  async ({ path: filePath }) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(await comments(filePath), null, 2) }],
  }),
);

server.tool(
  'functions',
  'Extract all functions with signatures, params, types, and metadata. Bodies stripped.',
  { path: z.string().describe('Path to the source file (relative to cwd or absolute)') },
  async ({ path: filePath }) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(await functions(filePath), null, 2) }],
  }),
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
