---
'@firebase/database-compat': patch
'@firebase/database': patch
---

Fixed a build regression in `@firebase/database-compat/standalone` where `faye-websocket` was omitted from the standalone bundle, causing Admin SDK Realtime Database connections on Node 22+ to fall back to Node's global `WebSocket` (which ignores custom headers such as `Authorization` needed to bypass App Check) and to fail on Node versions without a global `WebSocket`.
