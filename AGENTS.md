# AGENTS.md

## Repo overview & building
- This monorepo uses Yarn Classic (`yarn`, matching `packageManager`/`engines` in root `package.json`, not `npm`) with Lerna workspaces (`packages/*`, `integration/*`, `repo-scripts/*`). Projects under `e2e/` are standalone with their own lockfiles.
- Modular SDK packages live in `packages/<pkg>` and are re-exported by the umbrella `packages/firebase` package.
  - `*-compat` packages wrap the modular SDK for v8 compatibility and are maintenance-only: bug fixes are fine, but do not add new features to `*-compat` packages or `packages/firebase/compat/index.d.ts`.
  - The umbrella `firebase` package pins all `@firebase/*` packages to matching versions, so changes to an internal interface shared between `@firebase/*` packages (such as `*-interop-types`) can update the provider and all in-repo consumers together without fallback code for mismatched versions.
  - Packages target multiple environments via `package.json` `exports` (`browser`, `node`, `react-native`, `default`) and separate `index.ts` / `index.node.ts` entry points; do not assume browser globals (`window`, `document`, `indexedDB`) exist unconditionally in shared code.
- Workspace packages import `@firebase/*` dependencies from built `dist/` outputs rather than TypeScript source. Before running tests on a fresh checkout or after changing a dependency, build only what you need with `yarn build:deps` inside `packages/<pkg>` (or `yarn lerna run build --scope @firebase/<pkg> --include-dependencies` from root) instead of a full `yarn build`.
- Checked-in `package.json` `typings` fields point to untrimmed internal `.d.ts` files; `yarn release:prepare` rewrites them in place to trimmed `*-public.d.ts` files and adds compat overloads. Do not commit `release:prepare`'s `package.json` edits, and note that public-typings or `exports` path bugs may only show up after `yarn build && yarn release:prepare`.

## Testing instructions
- Before testing, create a `config/project.json` file. Copy `config/ci.config.json` if another project config is not specified by the user.
- This is a web SDK and is most commonly used in a browser environment, so if you are running unit tests, you must run browser unit tests, not just Node tests, even if the Node tests seem like they would be faster. Run them with Vitest via `yarn test:browser` (or `yarn vitest run --project=browser <file>`) inside `packages/<pkg>`; check the package's `package.json` for `test:browser:unit` or emulator scripts where applicable, and set `BROWSERS` to a comma-separated list of `chromium`, `firefox`, and/or `webkit` (for example `BROWSERS=firefox,webkit`) to target specific browsers.
- Vitest only transpiles TypeScript and does not type-check or lint. Run `yarn lint` (in the package or at root) and type-check (`yarn tsc --noEmit` in the package, or `yarn type-check` at root) before finishing.
- Vitest pitfalls in this repo:
  - In browser mode, `vi.mock('<module>', { spy: true })` works for local `src/` modules, but intermittently fails (`Cannot spy on export ... Module namespace is not configurable in ESM`) on cross-package `dist/` dependencies (`@firebase/*`, npm packages). Use a partial factory mock (`vi.mock(..., async importOriginal => { ... })`) wrapping only the spied exports with `vi.fn(actual.fn)` instead.
  - Do not change `export const enum` to `export enum` (within the same package) or named imports to `import * as` in `src/` just to appease Vitest mocking; both hurt tree-shaking and bundle size.
  - Keep `require('.../config/project.json')` in test helpers instead of converting it to a static ESM `import`; `config/project.json` is gitignored and absent on clean checkouts, so a static `import` breaks `tsc`/`tsec`.
  - Inline projects in `config/vitest.base.mjs` do not inherit root `test.*` options; use `applyProjectDefaults(...)` from `config/vitest.base.mjs` to override `testTimeout`, `hookTimeout`, `retry`, or `fileParallelism`.

## Preparing code for PRs
- Run `yarn format` after any changes to `*.ts` or `*.js` files, to do a formatting and license pass.
  - `yarn format` only diffs tracked files against local `main`, so stage new `.ts`/`.js` files first or run `yarn format --path <dir>` (and make sure local `main` isn't stale). Place new `import` statements below the `@license` header comment.
- Run `yarn docgen:all` after any changes that affect the public API or that change the text of comments that are the source of public documentation.
  - In doc comments, don't separate paragraphs with a blank line: api-documenter drops the break, running the sentences together with no space. Prefer one paragraph, or use `<br/>` if a break is really needed.
  - Avoid Jinja template delimiters (`{{`, `{%`, `{#`) in doc comments (for example, write `{ {...} }` instead of `{{...}}` in JSX examples); `yarn docgen:all` fails if generated markdown contains them.
  - Changes to `@internal` exports do not affect `docs-devsite/` (so they don't need `yarn docgen:all`), but they still update `common/api-review/*.api.md` when you build the package; commit those updated `.api.md` files (CI fails if they are stale).
  - Do not hand-edit generated files under `docs-devsite/` or `common/api-review/`.
- Add a changeset in `.changeset/` for any user-facing change.
  - Only list packages that need to be published to npm and/or have a release note; no changeset is needed for test-only, doc-comment-only, or CI-only changes.
  - For `patch` changes, list only the affected `@firebase/*` package(s). Do not add a `'firebase'` entry; the changesets tool automatically bumps the umbrella package by a patch for any dependency bump.
  - For `minor` or `major` changes to any package listed in `packages/firebase/package.json` dependencies, you must also add a `'firebase'` entry with at least the same bump level (CI blocks the PR otherwise).
  - Changeset filenames must use only letters and hyphens (`[a-zA-Z-]+\.md`); `scripts/ci/check_changeset.ts` skips filenames containing digits or underscores.

## Commit messages and PR titles
- PRs are squash-merged into `main`, and the squash commit's subject is the PR title. So the PR title must be a Conventional Commits header: `type: description` or `type(package): description`, with a `!` before the colon for breaking changes (e.g. `feat(ai)!: ...`). Write the first line of the first commit on the branch in the same format: GitHub pre-fills the PR title from it when the PR is opened with a single commit (with more commits it falls back to the branch name).
- `type` must be one of the types already used in this repo, listed here from highest to lowest priority: `feat` (new feature or API export in a user-facing package), `fix` (bug fix or any other change to a user-facing package that does not affect its API, such as a refactor; there is no `refactor` type), `ci` (CI or release workflows), `build` (rollup, `package.json` exports, dependency bumps), `chore` (other maintenance), `test` (tests only), `docs` (docs only). If several apply, use the highest-priority one and consider splitting the PR. Do not introduce new types.
- `package` is the short name of the package being changed (e.g. `firestore`, `auth`, `ai`, `data-connect`); separate several with commas (`app-check,app`); when there is no applicable package, use a short name for the area being changed (e.g. `ci`, `deps`, `e2e`), or omit it.
- `description` should read like a good PR title.

## Bugs found by code inspection (issues and PRs)
If you are filing an issue or PR for a bug found by reading or analyzing the code (rather than hitting it in a real application), include a **Real-world impact** section describing the problem in **plain language** (as an end user or app developer would experience it, without relying on internal function, variable, or file names):
- **How a real user runs into it:** Give a concrete scenario in everyday terms (e.g., *"With this bug, no users can log in with Google Auth on Safari"* or *"If a user has the app open in two tabs and signs out in one, the other tab keeps showing them as signed in"*).
- **How likely or common it is:** Explain what has to happen in normal app usage to trigger this, and whether that situation is common or rare/theoretical. Do not invent percentages or frequencies; only state how common it is if you can justify it from how the code is triggered. If you aren't sure whether public APIs can actually reach the bug, say so plainly.
- **Verification:** State whether a test reproduces the failure through a public API path, rather than only by calling or mocking internal helpers.
