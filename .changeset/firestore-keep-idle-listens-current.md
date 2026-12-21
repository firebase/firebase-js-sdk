---
'@firebase/firestore': patch
---

Fixed an issue where frequent watch updates without document changes could leave Firestore using an old resume token when a different browser tab took over a query (#10410).
