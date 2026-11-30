import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { checkTypeContext, checkTypeContexts, loadTypeContext, typeContextPath } from './type-context.js';

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'docs-context-'));
  roots.push(root);
  const directory = path.join(root, 'docs/maintainers/type-contexts/react/v1');
  const pages = path.join(root, 'docs/framework/react/v1');
  mkdirSync(path.join(directory, 'pages'), { recursive: true });
  mkdirSync(pages, { recursive: true });
  writeFileSync(path.join(directory, 'context.json'), JSON.stringify({ schemaVersion: 1, package: '@example/lib', tsconfig: 'tsconfig.json' }));
  writeFileSync(path.join(directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'es2023', types: [] }, include: ['**/*.ts', '**/*.tsx'] }));
  writeFileSync(path.join(directory, 'pages/index.context.ts'), 'export const count: number = 1;');
  writeFileSync(path.join(directory, 'pages/index.context.json'), JSON.stringify({ fragments: [{ startsWith: 'count:', before: 'const value: { count: number } = {', after: '};' }] }));
  writeFileSync(path.join(pages, 'index.md'), '> ```ts\n> count: count\n> ```\n');

  return { root, directory, pages, filename: path.join(directory, 'context.json') };
}

afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

test('checks library modules and nested Markdown fragments with real compiler types', () => {
  const context = fixture();
  expect(checkTypeContext(context.root, context.filename, context.pages)).toEqual([]);
  writeFileSync(path.join(context.pages, 'index.md'), '> ```ts\n> count: "wrong"\n> ```\n');
  expect(checkTypeContext(context.root, context.filename, context.pages).some((issue) => issue.message.includes('TS2322'))).toBe(true);
});

test('rejects stale selectors, missing pages, and excluded setup modules', () => {
  const context = fixture();
  writeFileSync(path.join(context.pages, 'index.md'), '```ts\nother: 1\n```');
  writeFileSync(path.join(context.directory, 'pages/missing.context.ts'), 'export const value = 1;');
  writeFileSync(path.join(context.directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: { types: [] }, files: ['pages/index.context.ts'] }));
  const codes = checkTypeContext(context.root, context.filename, context.pages).map((issue) => issue.code);
  expect(codes).toContain('type-context-selector');
  expect(codes).toContain('type-context-page');
  expect(codes).toContain('type-context-excluded');
});

test('rejects context paths outside the repository', () => {
  const context = fixture();
  writeFileSync(context.filename, JSON.stringify({ schemaVersion: 1, package: '@example/lib', tsconfig: path.join(context.directory, 'tsconfig.json'), moduleRoot: context.root }));
  expect(() => loadTypeContext(context.root, context.filename)).toThrow('modules must stay');
});

test('requires strict checking and exposes the repository-relative manifest path', () => {
  const context = fixture();
  expect(typeContextPath(context.root, 'react', 'v1')).toBe('docs/maintainers/type-contexts/react/v1/context.json');
  expect(typeContextPath(context.root, 'react', 'v2')).toBeUndefined();
  writeFileSync(path.join(context.directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noCheck: true, types: [] }, include: ['**/*.ts'] }));
  expect(checkTypeContexts(context.root).some((issue) => issue.code === 'type-context-strict')).toBe(true);
});

test('checks migration fragments using their explicitly selected historical project', () => {
  const context = fixture();
  const previous = path.join(context.directory, '../v0');
  mkdirSync(previous);
  writeFileSync(path.join(previous, 'context.json'), JSON.stringify({ schemaVersion: 1, package: '@example/lib', tsconfig: 'tsconfig.json' }));
  writeFileSync(path.join(previous, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [], target: 'es2023' }, files: ['previous.ts'] }));
  writeFileSync(path.join(previous, 'previous.ts'), 'export {};');
  writeFileSync(path.join(previous, 'api.ts'), 'export function accepts(value: string) {}');
  writeFileSync(path.join(context.directory, 'api.ts'), 'export function accepts(value: number) {}');
  writeFileSync(path.join(context.directory, 'pages/index.context.json'), JSON.stringify({ fragments: [{ startsWith: '"old"', before: "import { accepts } from './api';\naccepts(", after: ');', version: 'v0' }] }));
  writeFileSync(path.join(context.pages, 'index.md'), '**Before (v0)**\n\n```ts\n"old"\n```');
  expect(checkTypeContext(context.root, context.filename, context.pages)).toEqual([]);
});

test('rejects missing relative example imports, including lazy imports in nested fences', () => {
  const context = fixture();
  writeFileSync(path.join(context.directory, 'pages/index.context.json'), JSON.stringify({ fragments: [] }));
  writeFileSync(path.join(context.pages, 'index.md'), '> ```ts\n> const load = () => import("./missing");\n> ```\n\n```ts\nexport const inline = 1;\n```\n\n```ts\nimport { inline } from "./inline";\n```');
  const errors = checkTypeContext(context.root, context.filename, context.pages).filter((issue) => issue.code === 'type-context-module');
  expect(errors).toHaveLength(1);
  expect(errors[0]?.message).toContain('./missing');
  writeFileSync(path.join(context.directory, 'missing.ts'), 'export const value = 1;');
  expect(checkTypeContext(context.root, context.filename, context.pages)).toEqual([]);
});


test.each(['', '## Historical example\n\n', '**Before (v0)**\n\n'])('resolves historical block imports with explicit version selection after %j', (prose) => {
  const context = fixture();
  const previous = path.join(context.directory, '../v0');
  mkdirSync(previous);
  writeFileSync(path.join(previous, 'context.json'), JSON.stringify({ schemaVersion: 1, package: '@example/lib', tsconfig: 'tsconfig.json' }));
  writeFileSync(path.join(previous, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [], target: 'es2023' }, include: ['*.ts'] }));
  writeFileSync(path.join(previous, 'old-api.ts'), 'export function accepts(value: string) {}');
  writeFileSync(path.join(context.directory, 'pages/index.context.json'), JSON.stringify({ fragments: [{ startsWith: 'import { accepts }', before: '', after: '', version: 'v0' }] }));
  writeFileSync(path.join(context.pages, 'index.md'), prose + '```ts\nimport { accepts } from "./old-api";\naccepts("old");\n```');
  expect(checkTypeContext(context.root, context.filename, context.pages)).toEqual([]);
  writeFileSync(path.join(previous, 'old-api.ts'), 'export function accepts(value: number) {}');
  expect(checkTypeContext(context.root, context.filename, context.pages).some((issue) => issue.message.includes('TS2345'))).toBe(true);
});


test('keeps the default current wrapper off labeled historical blocks', () => {
  const context = fixture();
  const previous = path.join(context.directory, '../v0');
  mkdirSync(previous);
  writeFileSync(path.join(previous, 'context.json'), JSON.stringify({ schemaVersion: 1, package: '@example/lib', tsconfig: 'tsconfig.json' }));
  writeFileSync(path.join(previous, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [], target: 'es2023' }, include: ['**/*.ts'] }));
  writeFileSync(path.join(previous, 'api.ts'), 'export function accepts(value: string) {}');
  writeFileSync(path.join(context.directory, 'api.ts'), 'export function accepts(value: number) {}');
  writeFileSync(path.join(context.directory, 'pages/index.context.json'), JSON.stringify({ fragments: [
    { startsWith: 'import { accepts }', before: '', after: '' },
    { startsWith: 'import { accepts }', before: '', after: '', version: 'v0' },
  ] }));
  writeFileSync(path.join(context.pages, 'index.md'), '**Before (v0)**\n\n```ts\nimport { accepts } from "./api";\naccepts("old");\n```\n\n**After (v1)**\n\n```ts\nimport { accepts } from "./api";\naccepts(1);\n```');
  expect(checkTypeContext(context.root, context.filename, context.pages)).toEqual([]);
});

test.each([false, true])('isolates historical page setup (historical setup present: %j)', (hasSetup) => {
  const context = fixture();
  const previous = path.join(context.directory, '../v0');
  mkdirSync(path.join(previous, 'pages'), { recursive: true });
  writeFileSync(path.join(previous, 'context.json'), JSON.stringify({ schemaVersion: 1, package: '@example/lib', tsconfig: 'tsconfig.json' }));
  const options = { strict: true, types: [], target: 'es2023', module: 'esnext', moduleResolution: 'bundler', paths: { '@api': ['./api.ts'] } };
  for (const directory of [previous, context.directory]) {
    writeFileSync(path.join(directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: options, include: ['**/*.ts'] }));
  }
  writeFileSync(path.join(context.directory, 'api.ts'), 'export const currentOnly = 1;');
  writeFileSync(path.join(context.directory, 'pages/index.context.ts'), 'import { currentOnly } from "@api"; export const count = currentOnly;');
  writeFileSync(path.join(previous, 'api.ts'), 'export function accepts(value: string) {}');
  if (hasSetup) {
    writeFileSync(path.join(previous, 'pages/index.context.ts'), 'export const count = "historical";');
  }
  writeFileSync(path.join(context.directory, 'pages/index.context.json'), JSON.stringify({ fragments: [{ startsWith: 'accepts(', before: 'import { accepts } from "@api";' + (hasSetup ? '' : 'const count = "local";'), after: '', version: 'v0' }] }));
  writeFileSync(path.join(context.pages, 'index.md'), '```ts\naccepts(count);\n```');
  expect(checkTypeContext(context.root, context.filename, context.pages)).toEqual([]);
});
