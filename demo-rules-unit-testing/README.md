# Demo: `@firebase/rules-unit-testing` Modular SDK v13 Verification

Throwaway demonstration app verifying PR #10482 (fixes #6077) against the Firebase Emulator Suite using the modular `firebase@^13.0.0` SDK.

## Prerequisites

From the repository root, install dependencies and build `@firebase/rules-unit-testing` along with its workspace dependencies (`@firebase/app`, `@firebase/firestore`, `@firebase/database`, `@firebase/storage`, `@firebase/util`):

```bash
yarn
yarn lerna run build --scope @firebase/rules-unit-testing --include-dependencies
```

## Run the Demo

```bash
cd demo-rules-unit-testing
yarn install --ignore-workspace-root-check
yarn test:emulators
```

## What This Demonstrates

- **Firestore (`firestore.rules`)**:
  - `setDoc()` with modular `serverTimestamp()`, `Timestamp.now()`, and `arrayUnion()` passes `request.resource.data.timestamp == request.time` without throwing `Unsupported field value: a custom ServerTimestampFieldValueImpl object`.
  - `updateDoc()` with modular `serverTimestamp()`.
  - `withSecurityRulesDisabled()` seeding with `serverTimestamp()`.
  - Authenticated, cross-user, and unauthenticated rules enforcement.
  - Guardrail throwing when custom `FirestoreSettings` are passed after initialization.
- **Realtime Database (`database.rules.json`)**:
  - Modular `ref`, `set`, `get` with per-user auth rules.
- **Cloud Storage (`storage.rules`)**:
  - Modular `ref`, `uploadString` with per-user auth rules.
