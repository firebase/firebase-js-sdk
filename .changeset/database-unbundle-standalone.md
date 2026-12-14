---
'@firebase/database': patch
'@firebase/database-compat': patch
'@firebase/database-types': patch
'@firebase/app-types': patch
---

Unbundled `@firebase/database-compat/standalone` so it requires `@firebase/database/standalone` at runtime instead of inlining `@firebase/database`, `@firebase/app`, `idb`, and `faye-websocket`, allowing installed WebSocket dependency updates to take effect. Declared `@firebase/app` as an optional peer dependency of `@firebase/database` to fix module resolution under strict package managers such as pnpm (`hoist=false`) and Yarn Plug'n'Play (#10797, #3707), and declared missing type dependencies in `@firebase/database-compat`, `@firebase/database-types`, and `@firebase/app-types`.
