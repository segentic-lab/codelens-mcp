import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * End-to-end: spawn the REAL built server (dist/index.js) with the fixtures
 * directory as its working directory and speak JSON-RPC over stdio, exactly
 * like an MCP client. `npm test` builds first (pretest), so dist is fresh.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');

let srv: ChildProcess;
let nextId = 1;
const pending = new Map<number, (msg: any) => void>();

function rpc(method: string, params: unknown): Promise<any> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    const t = setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout: ${method}`)); }
    }, 15000);
    t.unref();
    srv.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function toolResult(resp: any): { isError: boolean; body: any } {
  expect(resp.error).toBeUndefined();
  const text = resp.result.content[0].text;
  return { isError: resp.result.isError === true, body: JSON.parse(text) };
}

beforeAll(async () => {
  srv = spawn('node', [path.join(ROOT, 'dist', 'index.js')], {
    cwd: FIXTURES,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  srv.stdout!.on('data', d => {
    buf += d.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)!(msg);
        pending.delete(msg.id);
      }
    }
  });

  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'e2e', version: '0.0.0' },
  });
  expect(init.result.serverInfo.name).toBe('codelens');
  srv.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
}, 30000);

afterAll(() => {
  srv?.kill();
});

describe('stdio e2e', () => {
  test('handshake reports package.json version', async () => {
    // re-initialize is not allowed; version was asserted in beforeAll via name,
    // assert version match against package.json here through info instead
    const resp = await rpc('tools/call', { name: 'info', arguments: {} });
    const { isError, body } = toolResult(resp);
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
    expect(isError).toBe(false);
    expect(body.version).toBe(pkg.version);
  });

  test('tools/list exposes all 7 tools with agent-grade descriptions', async () => {
    const resp = await rpc('tools/list', {});
    const tools = resp.result.tools;
    const names = tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['comments', 'find', 'function_body', 'functions', 'info', 'map', 'overview']);
    for (const t of tools) {
      expect(t.description.toLowerCase()).toContain('returns json');
    }
    for (const name of ['overview', 'functions', 'comments', 'map', 'find']) {
      const t = tools.find((x: any) => x.name === name);
      expect(t.description, `${name} must state the lens contract`).toContain('navigation map');
    }
  });

  test('info reports working directory, languages, limits', async () => {
    const resp = await rpc('tools/call', { name: 'info', arguments: {} });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.workingDirectory).toBe(FIXTURES);
    expect(body.languages.python).toContain('.py');
    expect(body.limits.maxBatchPaths).toBeGreaterThan(0);
  });

  test('overview single path works over the wire', async () => {
    const resp = await rpc('tools/call', { name: 'overview', arguments: { path: 'sample.ts' } });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.classes[0].name).toBe('Application');
  });

  test('batch: mixed success/failure -> per-file entries, isError false, honest summary', async () => {
    const resp = await rpc('tools/call', {
      name: 'overview',
      arguments: { path: ['sample.ts', 'missing.ts', 'sample.py'] },
    });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.summary).toEqual({ requested: 3, succeeded: 2, failed: 1 });
    expect(body.results[1].error).toContain('not found');
  });

  test('batch: all failed -> isError true', async () => {
    const resp = await rpc('tools/call', {
      name: 'functions',
      arguments: { path: ['nope.ts', 'also-nope.py'] },
    });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(true);
    expect(body.summary.failed).toBe(2);
  });

  test('single failure -> isError true with sandbox root in message', async () => {
    const resp = await rpc('tools/call', { name: 'overview', arguments: { path: '/etc/passwd' } });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(true);
    expect(body.error).toContain(FIXTURES);
  });

  test('map over the wire', async () => {
    const resp = await rpc('tools/call', { name: 'map', arguments: { path: '.' } });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.files.length).toBeGreaterThanOrEqual(6);
    expect(body.truncated).toBe(false);
  });

  test('find over the wire', async () => {
    const resp = await rpc('tools/call', { name: 'find', arguments: { name: 'DataProcessor' } });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.matches[0]).toMatchObject({ file: 'sample.py', kind: 'class' });
  });

  test('function_body over the wire', async () => {
    const resp = await rpc('tools/call', { name: 'function_body', arguments: { path: 'sample.py', name: 'load_config' } });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.body).toContain('def load_config');
    expect(body.signature).toContain('load_config');
  });

  test('comments markersOnly over the wire', async () => {
    const resp = await rpc('tools/call', { name: 'comments', arguments: { path: 'sample.js', markersOnly: true } });
    const { isError, body } = toolResult(resp);
    expect(isError).toBe(false);
    expect(body.comments.every((c: any) => c.marker !== null)).toBe(true);
  });
});
