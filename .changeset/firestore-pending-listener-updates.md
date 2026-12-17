---
'@firebase/firestore': patch
---

Fixed an issue with multi-tab persistence where reading a document could cause an existing listener in a secondary tab to miss a remote update.
