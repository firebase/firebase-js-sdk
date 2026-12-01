---
'@firebase/ai': patch
---

Fixed an issue where App Check and Auth tokens were never attached to AI requests if `getAI()` was called before `initializeAppCheck()` or `getAuth()`. These tokens are now sent as soon as App Check or Auth is initialized, even if that happens after `getAI()` or `getGenerativeModel()`.
