---
'@firebase/app-check': patch
---

Fixed App Check issues affecting token refresh and initialization: stopped proactive refreshers no longer restart when an in-flight refresh settles, failed reCAPTCHA executions that return a token without firing a callback are no longer sent to the exchange endpoint, reCAPTCHA loader script failures now reject and can retry on later token requests, Firebase services initialized before `initializeAppCheck()` now receive token updates, internal Firebase SDK listeners (Firestore, Realtime Database, Data Connect) now only receive real token updates rather than error placeholders or unchanged cached tokens, and debug-mode token exchanges now notify listeners.
