---
'@firebase/firestore': patch
---

Fixed a crash when unsubscribing a cache-only listener after another tab took over as primary or stopped listening to the same query.
