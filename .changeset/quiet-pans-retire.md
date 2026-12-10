---
'@firebase/firestore': patch
'firebase': patch
---

Fixed an issue where a request could stay pending forever, with an uncaught `SyntaxError`, when the server response body was empty or not valid JSON.
