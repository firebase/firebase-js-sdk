---
'@firebase/firestore': patch
---

Reduced the bundle size of apps that use Firestore: the code that evaluates pipelines locally, and its `re2js` dependency, are now left out of bundles that don't use it ([#10424](https://github.com/firebase/firebase-js-sdk/issues/10424)).
