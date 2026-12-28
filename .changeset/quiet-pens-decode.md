---
'@firebase/util': patch
---

Fix `isSignInWithEmailLink()` and `parseActionCodeURL()` throwing `URIError` when the URL has a malformed percent escape, such as `?promo=50%off`.
