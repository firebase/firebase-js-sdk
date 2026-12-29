---
'@firebase/firestore': patch
---

Fixed an issue where the client restarted the listen stream in a tight loop, without backoff, when a watch snapshot could not be persisted to IndexedDB while reads still succeeded (for example, when the storage quota was exceeded) (#10762).
