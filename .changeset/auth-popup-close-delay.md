---
'@firebase/auth': patch
---

Significantly reduced the delay before `signInWithPopup()`, `linkWithPopup()`, and `reauthenticateWithPopup()` reject with `auth/popup-closed-by-user` after a user closes the popup window (#8061).
