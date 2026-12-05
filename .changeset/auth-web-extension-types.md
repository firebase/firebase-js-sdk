---
'@firebase/auth': patch
---

Fix `@firebase/auth/web-extension` (and `firebase/auth/web-extension`) TypeScript type definitions and runtime exports: fix `"types:"` typos in `package.json` `exports`, re-export `./index.shared` from `index.web-extension.ts` so public types and enum maps (`FactorId`, `ProviderId`, `SignInMethod`, `OperationType`, `ActionCodeOperation`) are exported, and emit the web-extension `.d.ts` rollup under `dist/web-extension-cjs/` for CommonJS compatibility under `moduleResolution: node16`/`nodenext`.
