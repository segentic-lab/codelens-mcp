# codelens-mcp — Project Guide & Production-Readiness Brief

## What This Is

MCP server (stdio) giving AI agents **deterministic structural code overview**
via tree-sitter (WASM grammars, no native build). Three read-only tools:
`overview` (imports/exports/classes/functions of a file), `comments` (all
comments + TODO/FIXME-class markers), `functions` (reconstructed signatures
with types). Languages: TypeScript, JavaScript, Python.

- Stack: TypeScript, `@modelcontextprotocol/sdk` (McpServer + zod), `web-tree-sitter`
- `src/index.ts` — server wiring + the 3 tool registrations (46 lines)
- `src/parser.ts` — all parsing logic (725 lines)
- `test/tools.test.ts` — vitest (currently only 3 tests) + `test/fixtures/`

```bash
npm install
npm run build   # tsc -> dist/
npm test        # vitest run
node dist/index.js   # stdio MCP server
```

## Your Mission

Make this server **production-ready and published**, to the same standard as
its sibling project **`/home/seba/PROJECTS/periscope-mcp`** — read that repo's
CLAUDE.md, AGENTS.md, and workflows as the reference implementation; it went
through this exact journey (20 dogfooding issues → zero-friction runs,
Glama quality A, MCP Registry publishing on tag, 104 tests).

**ORDER MATTERS: analyze first.** Before changing anything, do your own full
audit: read both source files end-to-end, run the tests, and *drive the server
live over stdio* (spawn `node dist/index.js`, speak JSON-RPC — periscope's
session history proved reading alone misses what live calls catch). Form your
own findings list, reconcile it with the verified bugs below, then fix.

## Verified Bugs & Gaps (live-tested 2026-07-06, drive-by stdio session)

These were confirmed by actually calling the tools — treat as reproducible:

1. **Docs contradict behavior on paths (the #1 bug).** Schema + README say
   "relative to cwd **or absolute**", but an absolute path outside the
   server's cwd is rejected:
   `functions("/home/seba/PROJECTS/periscope-mcp/journal.py")` →
   `{"error": "Path escapes working directory: ..."}`.
   Worse, **the agent has no way to discover what the working directory is** —
   no tool exposes it and the error doesn't say. Fix both sides: the error
   must name the sandbox root ("working directory is /x — pass paths under
   it"), and the schema/README must describe the real contract. Decide
   deliberately whether the sandbox should stay (it's a good default for a
   file-reading tool — but document it truthfully).
2. **No batching.** One file per call → overviewing a 20-file module costs 20
   round-trips. Add `paths: string[]` (accept string or array) and/or a
   directory mode (per-file overviews, capped with an explicit `truncated`
   flag). This is the single highest-value agent-speed feature.
3. **Thin tool descriptions.** One-liners without: supported languages (agent
   calling on `.go` learns only by error), returns shape, limits, when-to-use.
   Periscope was scored **B** by Glama for exactly this and reached **A** after
   enriching every description with what-it-does / what-it-returns /
   when-to-use. Do the same for all 3 (and any tools you add).
4. **Error contract is implicit.** Errors return as normal content
   `{error, path}` — no `isError` on the MCP result, no `success` field.
   Pick one honest convention and apply it everywhere.
5. **No discoverability.** Nothing reports version, supported languages,
   sandbox root, or limits. A tiny `info`/`status` tool (read-only) solves the
   cwd problem from bug #1 at the same time. See periscope's
   `periscope_system(action="status")` for the pattern.
6. **No project hygiene.** Not a git repo (no history at all), 3 tests, no CI,
   no LICENSE, no CHANGELOG, no versioning discipline, `dist/` is a stale
   build artifact. Naming is inconsistent: package is `@ordo/code-lens-mcp`,
   README says "Ordo Code-Lens", folder is `codelens-mcp` — pick ONE name
   (recommend `codelens-mcp` under the `segentic-lab` GitHub org, matching
   periscope) and apply it everywhere. Flag the rename to the user before
   pushing anywhere.

## Expectations (the periscope standards — non-negotiable)

Inherited from `/home/seba/PROJECTS/periscope-mcp/CLAUDE.md` and hard-won there:

- **Honest responses.** A tool must never claim success for something that
  didn't happen; errors name the cause AND the fix ("Path escapes working
  directory /x — pass a path under it or ask the user to launch the server
  elsewhere"). Silent no-ops are the highest-severity bug class.
- **Everything you claim must be true and tested.** Every README statement,
  every schema description, every count — verified, not aspirational. When
  code and docs disagree, that's a bug even if the code is right.
- **Agent-first descriptions.** Each tool description states: what it does,
  what it returns (fields/shape), and when to use it / caveats. Parameters get
  real descriptions including defaults and limits.
- **Tests before release.** Unit tests for parsing edge cases (empty file,
  syntax errors, unicode, huge file, JSX/TSX quirks, Python decorators/async,
  nested functions) + a stdio round-trip test that drives the real server like
  a client (see periscope's `tests/e2e/` and the stdio driver pattern in its
  session history). CI runs everything on push.
- **Versioning discipline.** Single version source (`package.json` here),
  reported in the MCP handshake (SDK does this — keep it), bumped every
  release, tagged `v<version>`, CHANGELOG.md in Keep-a-Changelog format.
- **Lean code.** Sometimes less code is better and takes more time — think the
  design over before writing. Reuse over reimplementation. Cap every
  unbounded output and flag truncation explicitly.

## Production-Readiness Roadmap (suggested phases)

1. **Analyze** — full audit as above; write your findings as a checklist.
2. **Fix the truth bugs** — paths contract (#1), error convention (#4),
   description enrichment (#3). No new features until docs == behavior.
3. **Agent-speed** — batching (#2), `info`/status tool (#5).
4. **Harden** — test suite expansion (target: every tool × happy/edge/error;
   parser edge cases; stdio round-trip), then CI (GitHub Actions; see
   periscope's `.github/workflows/ci.yml`).
5. **Hygiene** — `git init`, sensible history, LICENSE (ask the user: periscope
   is AGPL-3.0 — likely they'd match, but it's their call), CHANGELOG, README
   rewrite (truthful, quantified claims only), resolve the naming question.
6. **Publish** (each step needs explicit user go-ahead — these are
   outward-facing):
   - GitHub repo under `segentic-lab` (public), topics + description
     (agent-first framing; see periscope's About for tone)
   - **MCP Registry**: `server.json` + the OIDC publish workflow — copy
     periscope's `.github/workflows/publish-mcp.yml` including the
     version-sync-from-tag step (it prevents the duplicate-version failure
     periscope hit)
   - **npm publish** is worth considering (it's a Node package — `npx` install
     path for users); decide with the user
   - **Glama**: add `glama.json` (`{"maintainers": ["segentic-lab"]}`), then
     the user claims the listing; note Glama auto-builds daily from `main`
     and LLM-scores tool descriptions (that's why #3 matters)
   - GitHub release per version; releases trigger the registry publish
7. **AGENTS.md** — a paste-ready agent guide like periscope's (they're
   literally consumed by the user's test agents): core model, per-tool tips,
   pitfalls (path sandbox!, language coverage), honest-reporting instructions.

## Working With This User (Sebastijan)

- He dogfoods by pointing **another AI agent** at the server against real
  projects; that agent files GitHub issues with raw request/response evidence.
  Treat every such report as a live repro. Keep AGENTS.md current with every
  behavioral change — it feeds the test agent's system prompt.
- Fast mover: ship small, verified increments; commit messages explain *why*;
  releases are cheap once the pipeline exists (periscope shipped 7 releases in
  3 days).
- Ask before anything outward-facing (creating the GitHub repo, publishing,
  renaming) — approval for one step doesn't cover the next.
- He values quantified, TRUE claims ("3 tools, 3 languages, N tests") and
  honest limitation notes over marketing.
- Git commits: co-author trailer per his global convention; never commit
  secrets; `data/`-style runtime artifacts stay untracked.

## Reference Map (periscope files worth reading before you start)

| Concern | Steal from |
|---|---|
| Tool description quality | `periscope-mcp/tool_schemas.py` (any enriched entry) |
| Status/self-description tool | `periscope-mcp/handlers/system.py` |
| Honest error style | `periscope-mcp/handlers/session_tools.py` (select_page), `handlers/agent_speed.py` |
| CI (unit + behavioral) | `periscope-mcp/.github/workflows/ci.yml` |
| Registry publish + tag sync | `periscope-mcp/.github/workflows/publish-mcp.yml`, `server.json` |
| Versioning/CHANGELOG | `periscope-mcp/_version.py`, `CHANGELOG.md` |
| Agent guide | `periscope-mcp/AGENTS.md` |
| Issue templates for the dogfooding loop | `periscope-mcp/.github/ISSUE_TEMPLATE/` |
