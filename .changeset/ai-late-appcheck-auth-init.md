---
'@firebase/ai': patch
---

Fixed an issue where App Check and Auth tokens were not attached to AI requests if `getAI()` was called before `initializeAppCheck()` or `getAuth()`. App Check and Auth instances are now resolved lazily per request.
