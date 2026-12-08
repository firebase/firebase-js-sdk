---
'@firebase/firestore': patch
---

Fixed an issue where Firestore restarted its streams when App Check failed to get a token, which could permanently stop `onSnapshot` listeners in apps that enforce App Check.
