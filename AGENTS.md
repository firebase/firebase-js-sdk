# AGENTS.md

## Testing instructions
- Before testing, create a `config/project.json` file. Copy `config/ci.config.json` if another project config is not specified by the user.
- This is a web SDK and is most commonly used in a browser environment, so if you are running unit tests, you must run browser unit tests, not just Node tests, even if the Node tests seem like they would be faster.

## Preparing code for PRs
- Run `yarn format` after any changes to `*.ts` or `*.js` files, to do a formatting and license pass.
- Run `yarn docgen:all` after any changes that affect the public API or that change the text of comments that are the source of public documentation.
  - In doc comments, don't separate paragraphs with a blank line: api-documenter drops the break, running the sentences together with no space. Prefer one paragraph, or use `<br/>` if a break is really needed.
- Add a changeset in `.changeset/` for any user-facing change.
  - For `patch` changes, list only the affected `@firebase/*` package(s). Do not add a `'firebase'` entry; the changesets tool automatically bumps the umbrella package by a patch for any dependency bump.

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
