---
'@firebase/auth': patch
---

Fixed an issue where `signInWithPopup()`, `linkWithPopup()`, and `reauthenticateWithPopup()` could reject with `auth/popup-closed-by-user` and log an unhandled `INTERNAL ASSERTION FAILED: Pending promise was never set` error, even though sign-in succeeded, when sign-in took more than 8 seconds to finish after the popup closed (#10407). When a user closes the popup, `auth/popup-closed-by-user` is now reported about 6 seconds sooner (#8061).
