---
'@firebase/storage': patch
---

Fixed `deleteObject()` rejecting with `storage/object-not-found` when an automatic retry gets a 404 because an earlier attempt already deleted the object.
