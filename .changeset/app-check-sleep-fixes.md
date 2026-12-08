---
'@firebase/app-check': patch
---

Fixed App Check issues affecting token refresh, reCAPTCHA script loading, and listener notifications:

- Stopped proactive refreshers no longer restart when an in-flight refresh settles.
- Failed reCAPTCHA executions that do not report a successful attestation now log a console warning and are rejected locally instead of being sent to the exchange endpoint, reducing failed exchange requests and invalid reCAPTCHA assessments.
- reCAPTCHA script load failures (including the second-stage client script or a stalled initialization) now reject and retry on later token requests.
- Firebase services initialized before `initializeAppCheck()` now receive token updates.
- Internal Firebase SDK listeners (Firestore, Realtime Database, Data Connect) now only receive new valid tokens rather than error placeholders or unchanged cached tokens.
- Debug-mode token exchanges now notify listeners.
