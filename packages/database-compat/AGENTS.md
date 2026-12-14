# `@firebase/database-compat` Agent Notes

## Contract with `firebase-admin`

`firebase-admin` depends on `@firebase/database-compat` via a caret range (`^2.x`), so patch and minor releases of this package (and `@firebase/database`, which it pins) reach existing `firebase-admin` installs without a new `firebase-admin` release. Changes to any of the points below are breaking for `firebase-admin`.

1. **Module path and unbundled runtime chain:**
   - `firebase-admin` imports `@firebase/database-compat/standalone`, exposed through `exports["./standalone"]` (`node` and `default` conditions) and the `standalone/package.json` stub (for resolvers that ignore `exports`).
   - `dist/index.standalone.js` must require `@firebase/database/standalone` at runtime (via `@firebase/database`'s `exports["./standalone"]` and `standalone/package.json`) rather than bundling `@firebase/database` or `faye-websocket`, and must only require Node built-ins and packages listed in `dependencies` (never `peerDependencies`, and never `@firebase/database` at its package root).
   - `@firebase/database/standalone` is strictly an internal runtime-only subpath (no `types`/`typings` export; `firebase-admin` uses `@firebase/database-types` for public types). Its `dist/index.standalone.js` must only require Node built-ins and `@firebase/database`'s declared `dependencies` (never `@firebase/app` or other `peerDependencies`), and must wire up the Node WebSocket implementation (`faye-websocket`) without requiring `@firebase/app`.
   - Keeping `@firebase/app` out of the standalone runtime path prevents version mismatches when a user project installs both `firebase` and `firebase-admin`.

2. **Exports consumed by `firebase-admin`:**
   - `enableLogging` and `ServerValue` (re-exported as part of `firebase-admin/database`'s public API).
   - `Database` (used as a type; `firebase-admin` calls `db.INTERNAL.delete()`).
   - `initStandalone(app, url, version, nodeAdmin = true)` (loaded lazily via `require('@firebase/database-compat/standalone')` so importing `firebase-admin/app` does not load RTDB).
   - Separately, the compat namespace's `INTERNAL.initStandalone` (in `src/api/internal.ts`) is consumed by other standalone callers (such as the Firebase console via the CDN compat bundle) with `customAppCheckImpl` and must remain intact.

3. **Inputs `initStandalone` relies on from `app` and `version`:**
   - **Auth (`app.INTERNAL`):** passed as `customAuthImpl`. RTDB calls `getToken(forceRefresh)` (expecting `{ accessToken }`), `addAuthTokenListener`, and `removeAuthTokenListener`. Do not call `getUid()` on `customAuthImpl`; `firebase-admin`'s `app.INTERNAL` does not implement it.
   - **App fields:** `app.name` (repo cache key) and `app.options` (`databaseURL`, `projectId`, `appId`, `databaseAuthVariableOverride`).
   - **Version:** passed to `_setSDKVersion(version)` to build the WebSocket `User-Agent` header (`Firebase/<wire_protocol>/<version>/<platform>/AdminNode`) and stats key.
   - **App Check:** `firebase-admin` passes no `customAppCheckImpl`.

4. **`nodeAdmin` vs. `isNodeSdk()` behavior:**
   - `nodeAdmin = true` sets the `User-Agent` device to `AdminNode`, uses `Bearer owner` when talking to the RTDB emulator (instead of `getToken`), makes `connectDatabaseEmulator` with `mockUserToken` fatal, logs token-fetch failures as warnings, and uses `sdk.admin_node.*` for stats.
   - `isNodeSdk()` (true for all Node clients because `@firebase/util`'s Node entry sets `CONSTANTS.NODE_CLIENT`) controls WebSocket upgrade headers (`Authorization`, `X-Firebase-AppCheck`, `X-Firebase-GMPID`, `User-Agent`), `HTTPS_PROXY`/`HTTP_PROXY` handling, `databaseAuthVariableOverride` support, Node stats reporting, and disabling `BrowserPollConnection` / DOM lifecycle hooks.

5. **Shared environment variable and package metadata:**
   - `FIREBASE_DATABASE_EMULATOR_HOST` is shared with `firebase-admin` (see `packages/database/src/api/Database.ts`); keep its behavior in sync.
   - `engines.node` in admin-consumed packages (`@firebase/database-compat`, `@firebase/database`, `@firebase/database-types`, `@firebase/app-types`, `@firebase/util`, `@firebase/component`, `@firebase/logger`) affects `firebase-admin` installs directly (npm silently downgrades to older engine-compatible versions; Yarn 1 refuses to install). Coordinate `engines.node` changes with `firebase-admin`.

6. **WebSocket and proxy constraints:**
   - Do not remove `faye-websocket` or replace it with Node's built-in `WebSocket` without preserving automatic `HTTPS_PROXY` support (without requiring users to set `NODE_USE_ENV_PROXY=1`). See the comment in `packages/database/src/realtime/WebSocketConnection.ts`.

## Verification

- Executable contract checks live in `test/standalone.node.test.ts` (declared-deps require allowlist, sourcemap nothing-inlined checks for both `database-compat` and `database` standalone builds, and WebSocket upgrade header verification).
- After changing build configs, `package.json`, or standalone source in `@firebase/database` or `@firebase/database-compat`, rebuild both packages (`yarn lerna run build --scope @firebase/database-compat --include-dependencies`) before running `yarn test:node` (because `test/standalone.node.test.ts` loads the built `dist/index.standalone.js` files).
