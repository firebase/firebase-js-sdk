---
'@firebase/auth': patch
---

Use `BroadcastChannel` (with `pageshow`/`visibilitychange` catch-up and automatic fallback to polling) instead of an 800 ms background polling timer in `indexedDBLocalPersistence` to prevent suspended background tabs from holding IndexedDB locks (#10540), keep `indexedDBLocalPersistence` as the single source of truth when an existing session's startup write probe times out (#10691), and preserve `currentUser` and proactive refresh if persistence fails during `signOut()` or auth state updates.
