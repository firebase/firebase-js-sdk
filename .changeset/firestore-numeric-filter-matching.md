---
'@firebase/firestore': patch
---

Fixed local query matching for `in`, `not-in`, `array-contains`, and `array-contains-any` filters to treat integers and doubles as equal, and stopped `NaN` from matching range filters. ([#10594](https://github.com/firebase/firebase-js-sdk/issues/10594))
