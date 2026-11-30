# @jfdevelops/docs

## 0.3.0

### Minor Changes

- 9b96dce: Add library-owned, versioned documentation type contexts, compiler validation for setup modules and partial examples, and manifest metadata and loader APIs for rendering hosts.

## 0.2.0

### Minor Changes

- 42b3475: Accept `npm`, `pnpm`, `yarn`, and `bun` code fences and check install versions in them. Install commands in `sh` or `bash` fences are now rejected with `install-fence`; write one fence per package manager instead.

## 0.1.0

### Minor Changes

- 36cd21b: Initial release with the `jfdevelops-docs generate` and `jfdevelops-docs check` commands, configured through the `docs` addon in `jfdevelops.json`.
