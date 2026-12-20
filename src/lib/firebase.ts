import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, type User } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Normalize 127.0.0.1 to localhost so Firebase Auth authorized domains match locally
if (typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
  const standaloneUrl = new URL(window.location.href);
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
}

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

const app = initializeApp({
  projectId: firebaseConfig.projectId || 'trip-circle-261220',
  appId: firebaseConfig.appId || 'placeholder-app-id',
  apiKey: firebaseConfig.apiKey || 'placeholder-api-key',
  authDomain: firebaseConfig.authDomain || 'trip-circle-261220.firebaseapp.com',
  storageBucket: firebaseConfig.storageBucket || undefined,
  messagingSenderId: firebaseConfig.messagingSenderId || undefined,
});

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId || 'trip-circle-db');
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo:
        u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isAuthPopupFallbackError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  return (
    code === 'auth/popup-blocked' ||
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/unauthorized-domain'
  );
}

export function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function ensureSignedIn(): Promise<User> {
  if (!isFirebaseConfigured) {
    throw new Error('雲端帳號服務尚未完成設定（請參閱 README 設定指南）。');
  }
  if (auth.currentUser) return auth.currentUser;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function getAuthHeader(): Promise<Record<string, string>> {
  const user = auth.currentUser ?? (await ensureSignedIn());
  const token = await user.getIdToken();
  return { Authorization: `Bearer ${token}` };
}
