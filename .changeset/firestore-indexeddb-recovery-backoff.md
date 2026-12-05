---
'@firebase/firestore': patch
---

Fixed an issue where the listen stream reconnected in a tight loop when watch updates repeatedly failed to be persisted to IndexedDB (e.g. with a `QuotaExceededError`). The SDK now backs off before re-enabling the network after consecutive failures.
