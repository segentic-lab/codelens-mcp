# codelens-mcp — Project Guide

## What This Is

MCP server (stdio) giving AI agents **deterministic structural code maps**
via tree-sitter (WASM grammars, no native build). Seven read-only tools:

- `map` — per-file structural overview of a directory tree (the orientation tool)
- `overview` — one file's imports/exports/classes/top-level functions
- `functions` — every addressable function incl. nested, with signatures, `parent` scope, kinds
- `function_body` — verbatim source of one function by (dotted) name; ambiguity errors, never guesses
- `comments` — comments + UPPERCASE marker detection (`markersOnly` for the debt list)
- `find` — symbol definition lookup across a directory
- `info` — version, sandbox root, languages, caps

Languages: TypeScript (`.ts/.tsx/.mts/.cts` — `.tsx` uses the dedicated tsx
grammar), JavaScript (`.js/.jsx/.mjs/.cjs`), Python (`.py`).

- Stack: TypeScript, `@modelcontextprotocol/sdk` (McpServer + zod), `web-tree-sitter`
- `src/index.ts` — server wiring, tool registration, batching + error convention
- `src/parser.ts` — all parsing/extraction logic
- `test/tools.test.ts` — unit tests over `test/fixtures/`
- `test/e2e/stdio.test.ts` — spawns the real built server, speaks JSON-RPC

```bash
npm install
npm test        # tsc build (pretest) + full suite
node dist/index.js   # stdio server; its cwd is the path sandbox root
```

## Non-Negotiable Invariants

These were hard-won (see CHANGELOG 0.2.0); breaking any of them is a bug even
if tests pass:

1. **Never silent data loss.** A parse result must carry `hasErrors` +
   `parseErrors` when tree-sitter recovered from syntax errors. A grammar/node
   type we don't handle must fail visibly, not vanish. (`.tsx` once lost whole
   components this way.)
2. **Caps + truncated flags everywhere, no exceptions.** Every list in every
   response is capped (`LIMITS` in parser.ts) and every cap is reported with
   the true total. A context-saving tool with unbounded output is self-refuting.
3. **The lens contract.** codelens output is a navigation map — descriptions
   and AGENTS.md must keep saying so: *lens to locate, Read to modify*. Never
   frame tool output as evidence code is correct.
4. **Errors name the cause AND the fix** (`{error, path, hint}`, `isError`
   set). Path-escape errors name the sandbox root. Batch calls report an
   honest `{requested, succeeded, failed}` summary.
5. **Docs == behavior.** Every README/description claim must be true and
   tested. When you change behavior, update the tool description, README,
   AGENTS.md, and CHANGELOG in the same commit.
6. **Path sandbox stays.** Only files under the server's working directory are
   readable; symlinks that escape are rejected; `map`/`find` skip symlinks
   entirely. web-tree-sitter gotcha: node objects are recreated per access —
   compare `node.id`, never `===`.

## Workflow

- Single version source: `package.json` (reported in the MCP handshake and by
  `info`). Bump every release, tag `v<version>`, CHANGELOG entry
  (Keep-a-Changelog). GitHub release triggers `.github/workflows/publish-mcp.yml`
  (MCP Registry, version synced from the tag).
- CI (`.github/workflows/ci.yml`): build + full suite on Node 18/20/22. Tests
  before release, always: parser edge cases live in `test/fixtures/`
  (broken.ts = syntax errors, component.tsx = JSX, nested.py, tricky.ts =
  class-field arrows/getters/unicode/namespaces).
- To verify a change is real: run `npm test`, then drive the built server live
  over stdio (spawn `node dist/index.js`, speak JSON-RPC) — live calls catch
  what reading misses.

## Working With This User (Sebastijan)

- He dogfoods by pointing **another AI agent** at the server against real
  projects; that agent files GitHub issues with raw request/response evidence.
  Treat every such report as a live repro. **Keep AGENTS.md current with every
  behavioral change** — it feeds the test agent's system prompt.
- Fast mover: ship small, verified increments; commit messages explain *why*.
- Ask before anything outward-facing (GitHub repo changes, publishing,
  renaming) — approval for one step doesn't cover the next.
- He values quantified, TRUE claims and honest limitation notes over marketing.
- Git commits: co-author trailer per his global convention; never commit
  secrets; `.claude/settings.local.json` stays untracked.

## Sibling Reference

`/home/seba/PROJECTS/periscope-mcp` is the reference implementation for
process (CI, registry publishing, AGENTS.md style, issue-driven dogfooding).
