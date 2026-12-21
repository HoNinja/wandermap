/* Firebase client bootstrap (modular SDK, CDN build). */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, collection, doc, getDoc, getDocs,
  setDoc, addDoc, updateDoc, deleteDoc, writeBatch,
  onSnapshot, Timestamp
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const hasFirebaseConfig = Boolean(
  firebaseConfig &&
  typeof firebaseConfig.apiKey === 'string' &&
  firebaseConfig.apiKey.length > 10 &&
  !firebaseConfig.apiKey.startsWith('YOUR_') &&
  typeof firebaseConfig.projectId === 'string' &&
  firebaseConfig.projectId.length > 2 &&
  !firebaseConfig.projectId.startsWith('YOUR_') &&
  typeof firebaseConfig.appId === 'string' &&
  firebaseConfig.appId.length > 5 &&
  !firebaseConfig.appId.startsWith('YOUR_')
);

let app = null;
let auth = null;
let db = null;
if (hasFirebaseConfig) {
  app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

export const firebaseConfigured = hasFirebaseConfig;
export { app, auth, db };
export const fb = {
  GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut,
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc,
  deleteDoc, writeBatch, onSnapshot, Timestamp
};
