import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fromMarkdown } from 'mdast-util-from-markdown';

export type ContextFragment = { startsWith: string; before: string; after: string; version?: string };
export type TypeContext = { schemaVersion: 1; directory: string; tsconfig: string; moduleRoot: string; package: string };
export type ContextIssue = { code: string; file: string; message: string };

function inside(root: string, candidate: string) {
  const relative = path.relative(realpathSync(root), realpathSync(candidate));

  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A version's context is library-owned, outside the public navigation tree. */
export function typeContextPath(root: string, framework: string, version: string) {
  const relative = `docs/maintainers/type-contexts/${framework}/${version}/context.json`;

  return existsSync(path.join(root, relative)) ? relative : undefined;
}

export function loadTypeContext(root: string, filename: string): TypeContext {
  const full = path.resolve(root, filename);

  if (!inside(root, full)) {
    throw new Error('Type context must stay inside the library repository.');
  }

  const value: unknown = JSON.parse(readFileSync(full, 'utf8'));

  if (!object(value) || value['schemaVersion'] !== 1 || typeof value['tsconfig'] !== 'string' || typeof value['package'] !== 'string' || value['package'].length === 0 || (value['moduleRoot'] !== undefined && typeof value['moduleRoot'] !== 'string') || Object.keys(value).some((key) => !['schemaVersion', 'tsconfig', 'package', 'moduleRoot'].includes(key))) {
    throw new Error('Expected schemaVersion: 1, package, tsconfig, and optional moduleRoot.');
  }

  const directory = path.dirname(full);
  const tsconfig = path.resolve(directory, value['tsconfig']);
  const moduleRoot = path.resolve(directory, typeof value['moduleRoot'] === 'string' ? value['moduleRoot'] : '.');

  if (!inside(root, tsconfig) || !inside(directory, moduleRoot)) {
    throw new Error('Compiler configuration must stay in the repository; modules must stay in the context directory.');
  }

  return { schemaVersion: 1, directory, tsconfig, moduleRoot, package: value['package'] };
}

/** Hosts use the same project options and source files as the library checker. */
export function readTypeContextProject(context: TypeContext) {
  const config = ts.readConfigFile(context.tsconfig, ts.sys.readFile);

  if (config.error) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  }

  return ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(context.tsconfig), { noEmit: true }, context.tsconfig);
}

export function loadPageTypeContext(context: TypeContext, page: string) {
  if (page.split(/[\\/]/).some((segment) => segment === '..') || path.isAbsolute(page)) {
    throw new Error('Page context must stay inside its version.');
  }

  const base = path.join(context.directory, 'pages', page.replace(/\.mdx?$/, ''));
  const setup = ['.tsx', '.ts'].map((extension) => `${base}.context${extension}`).find(existsSync);
  const fragmentsFile = `${base}.context.json`;
  const fragments: ContextFragment[] = [];

  for (const file of [setup, existsSync(fragmentsFile) ? fragmentsFile : undefined]) {
    if (file && !inside(context.directory, file)) {
      throw new Error('Page context must stay inside its version directory.');
    }
  }

  if (existsSync(fragmentsFile)) {
    const value: unknown = JSON.parse(readFileSync(fragmentsFile, 'utf8'));

    if (!object(value) || !Array.isArray(value['fragments']) || Object.keys(value).some((key) => key !== 'fragments')) {
      throw new Error(`${fragmentsFile}: expected a fragments array.`);
    }

    for (const fragment of value['fragments']) {
      if (!object(fragment) || typeof fragment['startsWith'] !== 'string' || fragment['startsWith'].trim() === '' || typeof fragment['before'] !== 'string' || typeof fragment['after'] !== 'string' || (fragment['version'] !== undefined && (typeof fragment['version'] !== 'string' || !/^v\d+$/.test(fragment['version']))) || Object.keys(fragment).some((key) => !['startsWith', 'before', 'after', 'version'].includes(key))) {
        throw new Error(`${fragmentsFile}: fragments require startsWith, before, and after strings.`);
      }

      fragments.push({ startsWith: fragment['startsWith'], before: fragment['before'], after: fragment['after'], ...(typeof fragment['version'] === 'string' ? { version: fragment['version'] } : {}) });
    }
  }

  return { setup, fragments };
}

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
}

type ScriptBlock = { value: string; filename: string; line: number; version: string | undefined };

function scriptBlocks(source: string) {
  const blocks: ScriptBlock[] = [];
  let activeVersion: string | undefined;

  function visit(node: ReturnType<typeof fromMarkdown> | ReturnType<typeof fromMarkdown>['children'][number]) {
    if (node.type === 'heading') {
      activeVersion = undefined;
    } else if (node.type === 'paragraph') {
      const prose = source.slice(node.position?.start.offset, node.position?.end.offset);
      const version = /^\*\*(?:Before|After)\s*\(v?(\d+)/.exec(prose);

      if (version) {
        activeVersion = 'v' + version[1];
      }
    }

    if (node.type === 'code' && /^(?:ts|tsx|typescript|js|jsx|javascript)$/.test(node.lang ?? '')) {
      const before = source.slice(0, node.position?.start.offset);
      const prose = before.slice(Math.max(before.lastIndexOf('```'), 0));
      const names = [...prose.matchAll(/`([^`\n]+\.tsx?)`/g)];
      blocks.push({ value: node.value, filename: names.at(-1)?.[1] ?? 'index.tsx', line: node.position?.start.line ?? 1, version: activeVersion });
    }

    if ('children' in node) {
      node.children.forEach(visit);
    }
  }

  visit(fromMarkdown(source));

  return blocks;
}

function matchesFragment(block: ScriptBlock, fragment: ContextFragment, currentVersion: string) {
  return block.value.trimStart().startsWith(fragment.startsWith) && (!block.version || block.version === (fragment.version ?? currentVersion));
}

function fragmentContext(root: string, context: TypeContext, fragment: ContextFragment | undefined) {
  return fragment?.version ? loadTypeContext(root, path.join(context.directory, '..', fragment.version, 'context.json')) : context;
}

function checkExampleModules(root: string, context: TypeContext, pagesDirectory: string, options: ts.CompilerOptions) {
  const issues: ContextIssue[] = [];

  if (!existsSync(pagesDirectory)) {
    return [{ code: 'type-context-version', file: pagesDirectory, message: 'The documented version directory does not exist.' }];
  }

  for (const page of files(pagesDirectory).filter((file) => /\.mdx?$/.test(file))) {
    const source = readFileSync(page, 'utf8');
    const blocks = scriptBlocks(source);
    const { fragments } = loadPageTypeContext(context, path.relative(pagesDirectory, page));
    const parsed = blocks.map((block) => ts.createSourceFile(block.filename, block.value, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    const exports = parsed.map((file) => {
      const names = new Set<string>();

      function binding(name: ts.BindingName) {
        if (ts.isIdentifier(name)) {
          names.add(name.text);
        } else {
          for (const element of name.elements) {
            if (ts.isBindingElement(element)) {
              binding(element.name);
            }
          }
        }
      }

      for (const statement of file.statements) {
        if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
          continue;
        }

        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            binding(declaration.name);
          }
        } else if ('name' in statement && statement.name && ts.isIdentifier(statement.name)) {
          names.add(statement.name.text);
        }
      }

      return names;
    });

    for (const [index, file] of parsed.entries()) {
      const block = blocks[index];
      const fragment = block ? fragments.find((entry) => matchesFragment(block, entry, path.basename(context.directory))) : undefined;
      const target = fragmentContext(root, context, fragment);
      const targetOptions = target.tsconfig === context.tsconfig ? options : readTypeContextProject(target).options;

      function inspect(node: ts.Node) {
        const specifier = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ? node.moduleSpecifier : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;

        if (specifier && ts.isStringLiteral(specifier) && specifier.text.startsWith('.')) {
          const resolved = ts.resolveModuleName(specifier.text, path.join(target.moduleRoot, blocks[index]?.filename ?? 'index.tsx'), targetOptions, ts.sys).resolvedModule;
          const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
          const names = bindings && ts.isNamedImports(bindings) ? bindings.elements.map((element) => (element.propertyName ?? element.name).text) : [];
          const inline = !ts.isImportDeclaration(node) || node.importClause?.name ? [] : exports.filter((available) => names.length > 0 && names.every((name) => available.has(name)));

          if (!resolved && inline.length !== 1) {
            issues.push({ code: 'type-context-module', file: page, message: `Line ${blocks[index]?.line}: missing example module ${specifier.text}. Add its real source under moduleRoot.` });
          }
        }

        ts.forEachChild(node, inspect);
      }

      inspect(file);
    }
  }

  return issues;
}

/** Also available independently for repositories with an existing docs checker. */
export function checkTypeContexts(root: string) {
  const directory = path.join(root, 'docs/maintainers/type-contexts');

  if (!existsSync(directory)) {
    return [];
  }

  return files(directory).filter((file) => path.basename(file) === 'context.json').flatMap((file) => {
    const relative = path.relative(directory, path.dirname(file));

    if (!/^[a-z0-9-]+[\\/]v\d+$/.test(relative)) {
      return [{ code: 'type-context-location', file, message: 'Expected <framework>/v<major>/context.json.' }];
    }

    return checkTypeContext(root, file, path.join(root, 'docs/framework', relative));
  });
}

/** Checks actual source modules and explicit fragment wrappers against the library compiler project. */
export function checkTypeContext(root: string, filename: string, pagesDirectory: string): ContextIssue[] {
  const issues: ContextIssue[] = [];

  try {
    const context = loadTypeContext(root, filename);
    const project = readTypeContextProject(context);
    const virtual = new Map<string, string>();
    const historical = new Map<string, Map<string, string>>();
    const origins = new Map<string, string>();
    const contextFiles = files(context.directory);
    const sourceFiles = contextFiles.filter((file) => /\.[cm]?tsx?$/.test(file));
    const included = new Set(project.fileNames.map((file) => path.resolve(file)));
    issues.push(...checkExampleModules(root, context, pagesDirectory, project.options));

    if (project.options.strict !== true || project.options.noImplicitAny === false || project.options.strictNullChecks === false || project.options.noCheck === true) {
      issues.push({ code: 'type-context-strict', file: context.tsconfig, message: 'Type contexts require strict checking without noCheck or disabled noImplicitAny/strictNullChecks.' });
    }

    for (const file of sourceFiles) {
      if (!included.has(path.resolve(file))) {
        issues.push({ code: 'type-context-excluded', file, message: 'Context source is excluded from its tsconfig.' });
      }
    }

    for (const file of contextFiles.filter((file) => /\.context\.(?:json|tsx?)$/.test(file))) {
      const page = path.relative(path.join(context.directory, 'pages'), file).replace(/\.context\.(?:json|tsx?)$/, '');
      const markdown = ['.md', '.mdx'].map((extension) => path.join(pagesDirectory, `${page}${extension}`)).find(existsSync);

      if (!markdown) {
        issues.push({ code: 'type-context-page', file, message: `No docs page exists for ${page}. Generate API reference pages before checking their contexts.` });
        continue;
      }

      if (!file.endsWith('.json')) {
        continue;
      }

      const { fragments } = loadPageTypeContext(context, page);
      const source = readFileSync(markdown, 'utf8');
      const blocks = scriptBlocks(source);

      for (const [index, fragment] of fragments.entries()) {
        const matches = blocks.filter((block) => matchesFragment(block, fragment, path.basename(context.directory)));

        if (matches.length === 0) {
          issues.push({ code: 'type-context-selector', file, message: `No code block matches ${JSON.stringify(fragment.startsWith)}.` });
        }

        for (const [match, block] of matches.entries()) {
          const target = fragmentContext(root, context, fragment);
          const modules = target.tsconfig === context.tsconfig ? virtual : historical.get(target.tsconfig) ?? new Map<string, string>();

          if (target.tsconfig !== context.tsconfig) {
            historical.set(target.tsconfig, modules);
          }

          const name = path.join(target.moduleRoot, `__docs_fragment_${modules.size}_${index}_${match}.tsx`);
          const { setup } = loadPageTypeContext(target, page);
          const setupText = setup ? readFileSync(setup, 'utf8') : '';
          // Setup imports use stable project aliases, shared with the rendering host.
          modules.set(name.replace(/\\/g, '/'), `${setupText}\n${fragment.before}\n${block.value}\n${fragment.after}\nexport {};`);
          origins.set(name.replace(/\\/g, '/'), `${file} (fragment ${JSON.stringify(fragment.startsWith)})`);
        }
      }
    }

    for (const [tsconfig, modules] of [[context.tsconfig, virtual], ...historical] as Array<[string, Map<string, string>]>) {
      const activeProject = tsconfig === context.tsconfig ? project : readTypeContextProject({ ...context, tsconfig });
      const host = ts.createCompilerHost(activeProject.options);
      const readFile = host.readFile.bind(host);
      const fileExists = host.fileExists.bind(host);
      const getSourceFile = host.getSourceFile.bind(host);
      host.readFile = (file) => modules.get(file.replace(/\\/g, '/')) ?? readFile(file);
      host.fileExists = (file) => modules.has(file.replace(/\\/g, '/')) || fileExists(file);
      host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
        const content = modules.get(file.replace(/\\/g, '/'));

        return content === undefined ? getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile) : ts.createSourceFile(file, content, languageVersion, true);
      };
      const program = ts.createProgram([...activeProject.fileNames, ...modules.keys()], activeProject.options, host);
      const diagnostics = [...activeProject.errors.filter((diagnostic) => !(diagnostic.code === 18003 && modules.size > 0)), ...ts.getPreEmitDiagnostics(program)];

      for (const diagnostic of diagnostics) {
        const location = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
        const filename = diagnostic.file?.fileName ?? context.tsconfig;
        issues.push({ code: 'type-context-typescript', file: origins.get(filename.replace(/\\/g, '/')) ?? filename, message: `${location ? `${location.line + 1}:${location.character + 1}: ` : ''}TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}` });
      }
    }
  } catch (error) {
    issues.push({ code: 'type-context-config', file: filename, message: error instanceof Error ? error.message : String(error) });
  }

  return issues;
}
