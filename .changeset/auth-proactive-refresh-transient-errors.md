---
'@firebase/auth': patch
---

Fixed an issue where proactive ID token refresh permanently stopped on transient server errors (HTTP `429`/`5xx`, `auth/too-many-requests`, and `auth/quota-exceeded`) instead of retrying with exponential backoff, and properly reset `ProactiveRefresh` state on permanent errors and mid-flight stop/restart races so token refresh can cleanly restart.
