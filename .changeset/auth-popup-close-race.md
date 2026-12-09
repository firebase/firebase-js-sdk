---
'@firebase/auth': patch
---

Fixed an issue where popup sign-in, linking, and reauthentication could falsely reject with `auth/popup-closed-by-user` and throw an unhandled `INTERNAL ASSERTION FAILED: Pending promise was never set` error when the credential exchange took longer than the post-close grace period (#10407). Auth now stops the popup-cancellation poll as soon as the matching auth event arrives, ignores post-settlement `resolve()`/`reject()` calls, and lowers the post-close grace period back to 2 seconds so genuine popup cancellations reject promptly (#8061).
