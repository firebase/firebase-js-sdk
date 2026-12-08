---
'@firebase/auth': patch
'@firebase/auth-compat': patch
---

Fixed an issue where a signed-out user could be signed back in on the next page load if IndexedDB was busy when the page started (#10691). Auth now syncs sign-in state across tabs with `BroadcastChannel` instead of polling IndexedDB every 800 ms, so background tabs no longer hold IndexedDB locks that block other tabs (#10540). While IndexedDB stays blocked, `signOut()` now rejects with `auth/internal-error` instead of appearing to succeed.
