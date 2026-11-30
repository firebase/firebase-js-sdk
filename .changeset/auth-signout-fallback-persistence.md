---
'@firebase/auth': patch
---

Keep users signed out (and preserve account switches) across reloads when Auth fell back from `indexedDBLocalPersistence` to `browserLocalPersistence` at startup because IndexedDB writes timed out (#10691).
