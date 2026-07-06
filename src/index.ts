#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  overview, comments, functions, mapDirectory, findSymbol, functionBody,
  isErrorResult, LIMITS, SUPPORTED_EXTENSIONS, EXT_TO_LANG,
} from './parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Single version source: package.json.
const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'),
) as { name: string; version: string };

const server = new McpServer({
  name: 'codelens',
  version: pkg.version,
});

// The one shared framing rule (also stated in AGENTS.md): codelens output is
// a navigation map. It tells you WHERE code is, never whether it is correct.
const LENS_CONTRACT =
  'codelens is a navigation map: use it to LOCATE code, then Read the actual source before judging or modifying it. A signature is not the body.';

const PATH_CONTRACT =
  `File path. Relative paths resolve against the server's working directory; absolute paths are allowed only inside it (anything outside is rejected — call info to see the root). Supported: ${SUPPORTED_EXTENSIONS.join(' ')}`;

const pathParam = z.union([
  z.string(),
  z.array(z.string()).min(1).max(LIMITS.maxBatchPaths),
]).describe(`${PATH_CONTRACT}. Accepts a single path or an array of up to ${LIMITS.maxBatchPaths} paths; an array returns {results, summary} with per-file entries.`);

type ToolFn = (p: string) => Promise<unknown>;

interface ToolResponse {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

function respond(payload: unknown, isError = false): ToolResponse {
  const res: ToolResponse = {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
  if (isError) res.isError = true;
  return res;
}

/**
 * Error convention for the per-file tools (overview/functions/comments):
 * - single path, failure  -> isError: true, body {error, path, hint?}
 * - batch: per-file entries succeed/fail independently; isError only when
 *   EVERY file failed. summary always reports the counts honestly.
 * map/find set isError only for call-level failures (bad directory, empty
 * name); per-file problems are reported inline (files[].error / skipped[]).
 */
async function runOnPaths(pathOrPaths: string | string[], fn: ToolFn): Promise<ToolResponse> {
  if (typeof pathOrPaths === 'string') {
    const result = await fn(pathOrPaths);
    return respond(result, isErrorResult(result));
  }
  const results = await Promise.all(pathOrPaths.map(p => fn(p)));
  const failed = results.filter(r => isErrorResult(r)).length;
  return respond(
    {
      results,
      summary: { requested: results.length, succeeded: results.length - failed, failed },
    },
    failed === results.length,
  );
}

server.tool(
  'overview',
  'Structural map of source files: imports, exports, classes (with method names, including class-field arrow methods), and top-level functions — each with 1-based line/endLine so you can jump straight to a Read. ' +
  'Returns JSON {path, language, totalLines, hasErrors, imports[], exports[], classes[{name,line,endLine,methods[]}], functions[{name,line,endLine,exported}]}. ' +
  'hasErrors:true means the file has syntax errors and items may be missing (parseErrors lists the offending line ranges). ' +
  `Nested functions are NOT listed here (use the functions tool). Lists cap at ${LIMITS.maxListEntries} entries; when capped, truncated.<list> holds the true total. ` +
  'Languages: TypeScript (.ts/.tsx/.mts/.cts), JavaScript (.js/.jsx/.mjs/.cjs), Python (.py). Python exports come from __all__. ' +
  'Use this FIRST to orient in an unfamiliar file. ' + LENS_CONTRACT,
  { path: pathParam },
  async ({ path: p }) => runOnPaths(p, f => overview(f)),
);

server.tool(
  'functions',
  'Every addressable function in a file — nested functions, class methods, getters/setters, class-field arrows, namespace members, object-literal methods/properties, default-export functions — with reconstructed signatures. ' +
  'NOT listed: anonymous callbacks passed as arguments (they have no name to navigate to), TS overload signature declarations (only implementations), Python lambdas. ' +
  'Returns JSON {path, language, hasErrors, functions[{name, signature, params[{name,type}], returnType, line, endLine, async, exported, kind, parent}]}. ' +
  "kind is function|method|arrow|getter|setter; parent is the enclosing scope, dotted for nesting (e.g. 'Widget.render'), null at top level; default exports are named 'default'. " +
  `hasErrors:true = syntax errors, items may be missing. Caps at ${LIMITS.maxListEntries} entries (truncated.functions = true total). ` +
  'Languages: TS/TSX/JS/JSX/Python. Use it to pick the right line range to Read, or to survey an API surface. ' + LENS_CONTRACT,
  { path: pathParam },
  async ({ path: p }) => runOnPaths(p, f => functions(f)),
);

server.tool(
  'comments',
  'All comments in a file with 1-based line ranges, kind (line | block | doc — doc covers /** */ and Python docstrings in real docstring position), and marker detection. ' +
  'Returns JSON {path, language, hasErrors, comments[{line, endLine, text, kind, marker}]}. ' +
  'marker is TODO|FIXME|FIX|BUG|HACK|NOTE|XXX when the comment contains that UPPERCASE word (case-sensitive to avoid prose false-positives), else null. ' +
  `Set markersOnly:true to get only marked comments (the debt list). Comment text clips at ${LIMITS.maxCommentChars} chars (textTruncated:true); list caps at ${LIMITS.maxListEntries}. ` +
  'Languages: TS/TSX/JS/JSX/Python. Use for surveying docs/debt without reading whole files. ' + LENS_CONTRACT,
  {
    path: pathParam,
    markersOnly: z.boolean().optional().describe('Return only comments carrying a TODO/FIXME/FIX/BUG/HACK/NOTE/XXX marker (default false).'),
  },
  async ({ path: p, markersOnly }) => runOnPaths(p, f => comments(f, undefined, markersOnly ?? false)),
);

server.tool(
  'map',
  'Per-file structural overview of a whole directory tree in one call — the orientation tool for an unfamiliar codebase. ' +
  'Walks the directory recursively (skipping node_modules, dist, build, venv, __pycache__, hidden dirs and other build/dependency dirs), parses every supported file, and returns ' +
  'JSON {path, files[{path, language, totalLines, classes[], functions[], hasErrors?, error?}], totalSupportedFiles, filesParsed, truncated}. ' +
  `Caps: ${LIMITS.maxMapFiles} files per call (truncated:true when more exist — map subdirectories individually to go deeper), ${LIMITS.maxMapNamesPerFile} names per list per file. ` +
  'Unparseable files appear with an inline error instead of vanishing. ' +
  'Languages: TS/TSX/JS/JSX/Python; other files are not counted. Use before overview/functions to decide which files matter. ' + LENS_CONTRACT,
  {
    path: z.string().describe(`Directory to map, relative to the server's working directory (or absolute inside it). Use "." for the whole workspace.`),
  },
  async ({ path: p }) => {
    const result = await mapDirectory(p);
    return respond(result, isErrorResult(result));
  },
);

server.tool(
  'find',
  'Locate a function, method, or class by name across a directory — "where is X defined?" without grepping. ' +
  'Returns JSON {query, path, matches[{file, name, kind, line, signature, parent}], filesScanned, totalSupportedFiles, truncated, skipped?}. ' +
  'kind is function|method|arrow|getter|setter|class. Matching is case-insensitive substring by default; pass exact:true for exact-name match. ' +
  'Files that could not be searched (oversized/unreadable) are listed in skipped with the reason — never silently ignored. ' +
  `Caps: scans up to ${LIMITS.maxFindFiles} files, returns up to ${LIMITS.maxFindMatches} matches — truncated:true means there may be more (narrow the path or use exact:true). ` +
  'Finds DEFINITIONS only (not call sites — use grep for those). Languages: TS/TSX/JS/JSX/Python. ' + LENS_CONTRACT,
  {
    name: z.string().describe('Symbol name to find (function/method/class). Substring match unless exact:true.'),
    path: z.string().optional().describe('Directory (or single file) to search, relative to the server working directory. Default: "." (whole workspace).'),
    exact: z.boolean().optional().describe('Exact, case-sensitive name match instead of case-insensitive substring (default false).'),
  },
  async ({ name, path: p, exact }) => {
    const result = await findSymbol(name, p ?? '.', undefined, exact ?? false);
    return respond(result, isErrorResult(result));
  },
);

server.tool(
  'function_body',
  'Verbatim source of ONE function — the focused read. Instead of Reading a whole file to inspect one function, get exactly that function\'s source (including its signature and decorators). ' +
  'Returns JSON {path, name, parent, kind, signature, line, endLine, async, exported, hasErrors, body}. ' +
  "name matches the bare name or the dotted qualified form from functions/find output (e.g. 'Widget.render'); if the name is ambiguous, the call FAILS listing the candidates with their lines — pass the qualified name or line to pick one, it never guesses. " +
  `body is real source, capped at ${LIMITS.maxBodyChars} chars (truncated.bodyChars = true length — Read line..endLine for the rest). ` +
  'The body IS the territory for this one function, so you may reason about its internals — but not about its callers/callees, and re-Read before editing (files change). Languages: TS/TSX/JS/JSX/Python.',
  {
    path: z.string().describe(PATH_CONTRACT),
    name: z.string().describe("Function/method name. Bare ('render') or dotted-qualified ('Widget.render') as reported by functions/find. Default exports are named 'default'."),
    line: z.number().optional().describe('Disambiguator: the line number of the wanted definition (from functions/find output), when the same name has several definitions.'),
  },
  async ({ path: p, name, line }) => {
    const result = await functionBody(p, name, undefined, line);
    return respond(result, isErrorResult(result));
  },
);

server.tool(
  'info',
  'Server self-description: version, working directory (the path sandbox root — every path you pass must be inside it), supported languages/extensions, tool list, and all output caps. ' +
  'Returns JSON {name, version, workingDirectory, languages, tools[], limits, contract}. Read-only, no parameters. ' +
  'Call this first if a path is rejected or you need to know what the server can see.',
  {},
  async () => {
    const languages: Record<string, string[]> = {};
    for (const [ext, lang] of Object.entries(EXT_TO_LANG)) {
      (languages[lang] ??= []).push(ext);
    }
    return respond({
      name: 'codelens-mcp',
      version: pkg.version,
      workingDirectory: process.cwd(),
      languages,
      tools: ['overview', 'functions', 'comments', 'function_body', 'map', 'find', 'info'],
      limits: LIMITS,
      contract: LENS_CONTRACT,
    });
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
