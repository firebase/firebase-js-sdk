---
'@firebase/firestore': patch
---

Fixed an internal error when unsubscribing a `source: 'cache'` listener with multi-tab persistence after the tab lost its primary lease, or after another tab stopped listening to the same query.
