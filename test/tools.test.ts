import { describe, test, expect, beforeAll } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  overview,
  comments,
  functions,
  ensureInit,
  validatePath,
  type OverviewResult,
  type CommentsResult,
  type FunctionsResult,
  type ErrorResult,
} from '../src/parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(__dirname, 'fixtures');

beforeAll(async () => {
  await ensureInit();
});

// ---- Table-driven test cases ----

interface TestCase {
  desc: string;
  tool: 'overview' | 'comments' | 'functions';
  file: string;
  check: (result: OverviewResult | CommentsResult | FunctionsResult | ErrorResult) => void;
}

const toolFn = {
  overview: (f: string) => overview(f, FIXTURES),
  comments: (f: string) => comments(f, FIXTURES),
  functions: (f: string) => functions(f, FIXTURES),
} as const;

const cases: TestCase[] = [
  // ---- overview ----
  {
    desc: 'TS overview: language, imports, exports, classes, functions',
    tool: 'overview',
    file: 'sample.ts',
    check(r) {
      const o = r as OverviewResult;
      expect(o.language).toBe('typescript');
      expect(o.totalLines).toBeGreaterThan(10);
      expect(o.imports).toEqual(
        expect.arrayContaining([
          expect.stringContaining('EventEmitter'),
          expect.stringContaining('path'),
        ]),
      );
      expect(o.exports).toEqual(expect.arrayContaining(['Application', 'processData', 'helperFunction']));
      expect(o.classes).toEqual([
        expect.objectContaining({ name: 'Application', methods: expect.arrayContaining(['constructor', 'start', 'stop']) }),
      ]);
      expect(o.functions.find(f => f.name === 'helperFunction')).toMatchObject({ exported: true });
      expect(o.functions.find(f => f.name === 'processData')).toMatchObject({ exported: true });
    },
  },
  {
    desc: 'JS overview: classes and functions',
    tool: 'overview',
    file: 'sample.js',
    check(r) {
      const o = r as OverviewResult;
      expect(o.language).toBe('javascript');
      expect(o.classes).toEqual([expect.objectContaining({ name: 'FileProcessor' })]);
      expect(o.functions.map(f => f.name)).toEqual(expect.arrayContaining(['readConfig', 'transform']));
    },
  },
  {
    desc: 'Python overview: imports, classes, functions',
    tool: 'overview',
    file: 'sample.py',
    check(r) {
      const o = r as OverviewResult;
      expect(o.language).toBe('python');
      expect(o.imports.length).toBeGreaterThanOrEqual(3);
      expect(o.classes).toEqual([
        expect.objectContaining({
          name: 'DataProcessor',
          methods: expect.arrayContaining(['__init__', 'process', 'validate']),
        }),
      ]);
      expect(o.functions.map(f => f.name)).toEqual(expect.arrayContaining(['load_config', 'fetch_data']));
    },
  },

  // ---- comments ----
  {
    desc: 'TS comments: line, doc, markers',
    tool: 'comments',
    file: 'sample.ts',
    check(r) {
      const c = r as CommentsResult;
      expect(c.comments.length).toBeGreaterThanOrEqual(2);
      const todo = c.comments.find(x => x.marker === 'TODO');
      expect(todo).toBeDefined();
      expect(todo!.kind).toBe('line');
      const doc = c.comments.find(x => x.kind === 'doc');
      expect(doc).toBeDefined();
      const hack = c.comments.find(x => x.marker === 'HACK');
      expect(hack).toBeDefined();
    },
  },
  {
    desc: 'JS comments: line, block, markers',
    tool: 'comments',
    file: 'sample.js',
    check(r) {
      const c = r as CommentsResult;
      const note = c.comments.find(x => x.marker === 'NOTE');
      expect(note).toBeDefined();
      expect(note!.kind).toBe('line');
      const bug = c.comments.find(x => x.marker === 'BUG');
      expect(bug).toBeDefined();
      expect(bug!.kind).toBe('block');
      const fixme = c.comments.find(x => x.marker === 'FIXME');
      expect(fixme).toBeDefined();
    },
  },
  {
    desc: 'Python comments: line markers + docstrings',
    tool: 'comments',
    file: 'sample.py',
    check(r) {
      const c = r as CommentsResult;
      const todo = c.comments.find(x => x.marker === 'TODO');
      expect(todo).toBeDefined();
      expect(todo!.kind).toBe('line');
      const xxx = c.comments.find(x => x.marker === 'XXX');
      expect(xxx).toBeDefined();
      const docs = c.comments.filter(x => x.kind === 'doc');
      expect(docs.length).toBeGreaterThanOrEqual(1);
    },
  },

  // ---- functions ----
  {
    desc: 'TS functions: function, method, arrow with types',
    tool: 'functions',
    file: 'sample.ts',
    check(r) {
      const f = r as FunctionsResult;
      const helper = f.functions.find(x => x.name === 'helperFunction');
      expect(helper).toBeDefined();
      expect(helper!.kind).toBe('function');
      expect(helper!.params).toEqual([
        { name: 'a', type: 'string' },
        { name: 'b', type: 'number' },
      ]);
      expect(helper!.returnType).toBe('boolean');
      expect(helper!.signature).toBe('helperFunction(a: string, b: number): boolean');

      const arrow = f.functions.find(x => x.name === 'processData');
      expect(arrow).toBeDefined();
      expect(arrow!.kind).toBe('arrow');
      expect(arrow!.async).toBe(true);
      expect(arrow!.exported).toBe(true);

      const start = f.functions.find(x => x.name === 'start');
      expect(start).toBeDefined();
      expect(start!.kind).toBe('method');
      expect(start!.async).toBe(true);
    },
  },
  {
    desc: 'JS functions: plain + arrow',
    tool: 'functions',
    file: 'sample.js',
    check(r) {
      const f = r as FunctionsResult;
      const readCfg = f.functions.find(x => x.name === 'readConfig');
      expect(readCfg).toBeDefined();
      expect(readCfg!.kind).toBe('function');
      expect(readCfg!.params).toEqual([{ name: 'configPath', type: null }]);

      const transform = f.functions.find(x => x.name === 'transform');
      expect(transform).toBeDefined();
      expect(transform!.kind).toBe('arrow');

      const process = f.functions.find(x => x.name === 'process');
      expect(process).toBeDefined();
      expect(process!.kind).toBe('method');
    },
  },
  {
    desc: 'Python functions: sync, async, method with types',
    tool: 'functions',
    file: 'sample.py',
    check(r) {
      const f = r as FunctionsResult;
      const loadCfg = f.functions.find(x => x.name === 'load_config');
      expect(loadCfg).toBeDefined();
      expect(loadCfg!.kind).toBe('function');
      expect(loadCfg!.returnType).toBe('dict');

      const fetch = f.functions.find(x => x.name === 'fetch_data');
      expect(fetch).toBeDefined();
      expect(fetch!.async).toBe(true);
      expect(fetch!.returnType).toBe('List[dict]');

      const init = f.functions.find(x => x.name === '__init__');
      expect(init).toBeDefined();
      expect(init!.kind).toBe('method');

      const validate = f.functions.find(x => x.name === 'validate');
      expect(validate).toBeDefined();
      expect(validate!.kind).toBe('method');
    },
  },

  // ---- error paths ----
  {
    desc: 'error: nonexistent file returns error object',
    tool: 'overview',
    file: 'does_not_exist.ts',
    check(r) {
      const e = r as ErrorResult;
      expect(e).toHaveProperty('error');
      expect(e.error).toContain('not found');
      expect(e.path).toContain('does_not_exist.ts');
    },
  },
  {
    desc: 'error: unsupported extension returns error object',
    tool: 'functions',
    file: 'sample.py',
    check(r) {
      // This should succeed for .py; test a truly unsupported ext separately
      expect(r).not.toHaveProperty('error');
    },
  },
  {
    desc: 'error: path traversal escape is blocked',
    tool: 'overview',
    file: '../../../package.json',
    check(r) {
      const e = r as ErrorResult;
      expect(e).toHaveProperty('error');
      expect(e.error).toMatch(/escapes?/i);
    },
  },

  // ---- line number correctness ----
  {
    desc: 'TS overview: line numbers are 1-based',
    tool: 'overview',
    file: 'sample.ts',
    check(r) {
      const o = r as OverviewResult;
      for (const cls of o.classes) {
        expect(cls.line).toBeGreaterThanOrEqual(1);
        expect(cls.endLine).toBeGreaterThanOrEqual(cls.line);
      }
      for (const fn of o.functions) {
        expect(fn.line).toBeGreaterThanOrEqual(1);
        expect(fn.endLine).toBeGreaterThanOrEqual(fn.line);
      }
    },
  },
];

describe('code-lens tools', () => {
  test.each(cases)('$tool($file): $desc', async ({ tool, file, check }) => {
    const filePath = path.join(FIXTURES, file);
    const result = await toolFn[tool](filePath);
    check(result);
  });
});

// Additional standalone error test for truly unsupported extension
describe('unsupported extension', () => {
  test('returns error for .txt file', async () => {
    const txtFile = path.join(FIXTURES, 'dummy.txt');
    // Write a temp file
    const fs = await import('node:fs');
    fs.writeFileSync(txtFile, 'hello world');
    try {
      const result = await overview(txtFile, FIXTURES);
      expect(result).toHaveProperty('error');
      expect((result as ErrorResult).error).toContain('Unsupported');
    } finally {
      fs.unlinkSync(txtFile);
    }
  });
});

describe('symlink path-traversal bypass', () => {
  test('rejects symlink pointing outside cwd', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-'));
    const outside = path.join(os.tmpdir(), 'codelens-outside-target');
    fs.writeFileSync(outside, 'secret');
    const link = path.join(tmpCwd, 'escape.ts');
    fs.symlinkSync(outside, link);
    try {
      expect(() => validatePath('escape.ts', tmpCwd)).toThrow(/escapes?.*symlink/i);
    } finally {
      fs.unlinkSync(link);
      fs.unlinkSync(outside);
      fs.rmdirSync(tmpCwd);
    }
  });
});
