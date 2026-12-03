---
'@firebase/crashlytics': patch
---

Implemented `SpanProcessor` directly in `OnErrorSpanProcessor` instead of extending `BatchSpanProcessor`, removing redundant span queueing and flush timers.
