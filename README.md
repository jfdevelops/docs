# @jfdevelops/docs

Generate and check versioned library docs. Pages are plain Markdown under `docs/framework/<framework>/v<major>/`. This package writes everything else: `docs/docs.json`, a `meta.json` in every directory, and a TypeDoc API reference for the current major.

## Set up

In a project managed by `@jfdevelops/cli`, add the docs addon:

```sh
npx jfdevelops add addon docs
```

That installs this package, records its options in `jfdevelops.json`, adds the `docs:generate` and `docs:check` scripts, ignores the generated files, and adds a docs workflow that runs only when the docs or the documented package change.

To use it without the CLI, install it and pass the options as flags:

```sh
pnpm add --save-dev @jfdevelops/docs
pnpm exec jfdevelops-docs generate --package packages/core --name "React Layout"
pnpm exec jfdevelops-docs check --package packages/core
```

## Commands

| Command | Does |
| --- | --- |
| `jfdevelops-docs generate` | Writes the API reference for the current major, `docs/docs.json` and every `meta.json`. `--skip-reference` writes navigation only. |
| `jfdevelops-docs check` | Validates frontmatter, layout, Markdown, links, anchors, install commands, page order and example fixtures. Exits 1 on any problem. |

`--root <dir>` runs against another directory. It defaults to the current one.

## Options

Options are read from the `docs` addon in `jfdevelops.json`. A flag with the same name overrides them.

```json
{
  "addons": [
    {
      "name": "docs",
      "options": { "package": "packages/core", "name": "React Layout" }
    }
  ]
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `package` | `.` | Directory of the documented package. Its `package.json` sets the current major, and its `CHANGELOG.md` sets the last release of each earlier major. |
| `name` | The package name, title-cased | Library name in `docs.json`. |
| `entry` | `<package>/src/index.ts` | Entry point for the API reference. |
| `tsconfig` | `<package>/tsconfig.json` | tsconfig for the API reference. |
| `examples` | none | Directory of type-checked fixtures that `example=<path>` fences must match. |

## Generated files

None of these are committed:

- `docs/docs.json`, the manifest a docs site reads (`schemaVersion: 2`)
- `meta.json` in each docs directory, with the page order from frontmatter `order`
- `docs/framework/<framework>/v<current>/reference/`, which carries its own `.gitignore`

## Docs layout

```text
docs/
  README.md                  the only file at the root
  framework/<framework>/
    v<major>/                one directory per documented major
      overview.md
      guides/*.md
      reference/             generated for the current major
      assets/*               images only
  maintainers/               never public
```

Version status comes from the package major: that major is `current`, earlier ones are `previous`, `v0` is `legacy`, and later ones are `next`. Install commands in earlier majors must pin exact versions, with the documented package at that major's last release.

Each install command is written once per package manager, in consecutive fences labeled `npm`, `pnpm`, `yarn` and `bun`:

````markdown
```npm
npm i @acme/widgets
```

```pnpm
pnpm add @acme/widgets
```

```yarn
yarn add @acme/widgets
```

```bun
bun add @acme/widgets
```
````

The check validates versions in all four, and rejects install commands in an `sh` or `bash` fence. A docs site can render the four fences as tabs.

Writing guidance lives in the `jf-docs` skill from `@jfdevelops/skills`.

## Library-owned code contexts

Keep the source modules and compiler setup needed by your examples in the library repository. The rendering application consumes this context; it should not invent replacement declarations for library APIs.

```text
docs/maintainers/type-contexts/react/v1/
  context.json
  tsconfig.json
  modules/registration.ts
  pages/guides/fields.context.tsx
  pages/guides/fields.context.json
```

`context.json` declares a versioned contract. Paths are relative to its directory; the compiler project must remain inside the repository, and the module root must remain inside this context directory.

```json
{
  "schemaVersion": 1,
  "package": "@acme/react-widgets",
  "tsconfig": "tsconfig.json",
  "moduleRoot": "modules"
}
```

Use a strict, no-emit compiler project that includes all modules and page setup files. Configure public package paths to real source or built declarations, including companion exports. If workspace packages use conflicting private aliases, build their declarations first. Map `@docs/examples/*` to `./modules/*` for imports in page setup; those aliases also work when a host injects setup into a virtual example. Keep relative imports between example modules.

Page setup follows the public page's relative path: `guides/fields.md` uses `pages/guides/fields.context.tsx` (or `.ts`). Export the actual example bindings needed by its snippets. A sibling `.context.json` supplies wrappers for deliberately partial examples:

```json
{
  "fragments": [
    {
      "startsWith": "onChange:",
      "before": "import { createWidget } from '@acme/react-widgets';\ncreateWidget({",
      "after": "});"
    }
  ]
}
```

Selectors match the trimmed beginning of a TypeScript or JavaScript code block, including blocks inside lists and blockquotes. Every selector must match. The checker compiles each matching block with its page setup and wrapper; include all necessary imports in the setup or wrapper. A migration wrapper can declare `"version": "v2"` to use the sibling v2 context and its pinned historical dependency instead of current types. No special prose label is required; optional bold `Before (v2)` or `After (v2)` paragraphs disambiguate matching blocks for different versions. A wrapper without `version` defaults to the current context and does not match a block explicitly labeled for another version. Relative imports and page setup in a selected fragment use that same sibling context; if it has no matching page setup, none is injected. Generated reference contexts require running generation before checking; fix their examples in source comments, never in generated Markdown.

`jfdevelops-docs check` automatically checks every context. Repositories with a separate content checker can run `jfdevelops-docs check-types`. These checks compile the context modules and explicitly wrapped fragments, and reject unresolved relative imports in all script fences. A named import can also resolve to one unambiguous exported example on the same page. They do not claim that every standalone or partial reference fence is a complete program. Keep rendering tests for actual hover output in the consuming application.

The generated manifest adds an optional `typeContext` path to each version. Hosts can use `loadTypeContext`, `readTypeContextProject`, and `loadPageTypeContext` from `@jfdevelops/docs` to resolve the same sources and compiler configuration. Preserve package and version selection, resolve example imports from `moduleRoot`, and hide injected setup and wrappers in the rendered output. Context files stay outside public navigation.

## Development

Requires Node.js 22.12.0 or newer and pnpm 10.28.1.

```sh
pnpm install --frozen-lockfile
pnpm check
```
