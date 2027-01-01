---
'@firebase/firestore': patch
---

Fixed `QuerySnapshot.toJSON()` serializing a subcollection query as a query on a top-level collection with the same collection id. The bundled query parent now includes the document path above the collection.
