---
'firebase': patch
'@firebase/ai': patch
---

Fixed an issue where a streaming request that failed after it started could cause an unhandled promise rejection if the caller only read `stream` and never awaited `response`.
