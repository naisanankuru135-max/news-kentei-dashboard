// Firebase web config for the user's own quiz project
// (quiz-master-naisanankuru), copied from the public config in the
// user's quiz site repository (src/config/firebaseConfig.ts).
// These are public client identifiers for a web app, not secrets;
// access is controlled by Firestore security rules (owner-only).
//
// NOTE: the client no longer talks to Firebase directly (the sandboxed
// iframe blocks it). The operative copy of these values lives in the
// server BFF in server/src/actions.ts; this file is kept as the
// provenance record of where the config came from.

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCN1yYQqOccWWAbSfSzbUlcS3LJUQhbzFY",
  authDomain: "quiz-master-naisanankuru.firebaseapp.com",
  projectId: "quiz-master-naisanankuru",
  storageBucket: "quiz-master-naisanankuru.firebasestorage.app",
  messagingSenderId: "579035193394",
  appId: "1:579035193394:web:806ad0580ce5262ae89c2b",
} as const;
