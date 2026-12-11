---
'@firebase/auth': patch
---

Fixed an issue where Auth stopped refreshing ID tokens in the background after a temporary server error (HTTP `429` or `5xx`, `auth/too-many-requests`, `auth/quota-exceeded`, or `auth/try-again-later`). Auth now retries these errors with exponential backoff, and background refresh can start again after a permanent error instead of staying off for the rest of the session.
