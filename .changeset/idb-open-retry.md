---
'@firebase/installations': patch
'@firebase/app-check': patch
---

Fixed an issue where a failed attempt to open IndexedDB was cached for the lifetime of the page, so every later Installations and App Check storage call failed too. The open is now retried on the next call.
