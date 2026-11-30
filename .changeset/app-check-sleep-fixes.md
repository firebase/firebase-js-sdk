---
'@firebase/app-check': patch
---

Fixed four App Check issues affecting token refresh and initialization: stopped proactive refreshers no longer restart when an in-flight refresh settles, failed reCAPTCHA executions that return a token without firing a callback are no longer sent to the exchange endpoint, reCAPTCHA script load failures now reject and can retry on later token requests, and Firebase services initialized before `initializeAppCheck()` now receive token updates.
