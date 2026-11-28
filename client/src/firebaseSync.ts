// Firebase sync for the built-in quiz — BFF edition.
//
// The artifact client runs in a sandboxed null-origin iframe, so the
// browser blocks direct calls to identitytoolkit.googleapis.com and
// Firestore. All Firebase traffic therefore goes through the artifact's
// server actions (api.firebaseLogin / firebaseGetProgress /
// firebaseSaveAnswer …), which call Firebase from the server with the
// user's own id token. The session (idToken / refreshToken / uid /
// email) is kept in localStorage so a page reload stays signed in;
// the id token is refreshed through the server when it expires.

import { api } from "./api";

export interface CloudAnswerRecord {
  quizId: string;
  category: string;
  userAnswers: string[];
  correctAnswers: string[];
  isFullyCorrect: boolean;
  score: number; // 0 to 1
  answeredAt: string; // ISO string
}

export interface CloudMockRecord {
  id: string;
  completedAt: string;
  date: string;
  score: number;
  total: number;
  accuracy: number;
}

/** The original site's in-progress session (its ResumeSession shape). */
export interface CloudSession {
  mode: string;
  category: string | null;
  quizIds: string[];
  currentIndex: number;
  answers: Record<string, string[]>;
  timestamp: string;
  mockDeadline: number | null;
  mockDurationSeconds: number | null;
}

export interface CloudData {
  statusById: Record<string, "correct" | "wrong">;
  answeredCount: number;
  correctCount: number;
  activeSession: CloudSession | null;
  sessionUpdatedAt: string | null;
  mockHistory: CloudMockRecord[];
  streakCurrent: number | null;
}

export interface FirebaseSession {
  uid: string;
  email: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
}

const SESSION_KEY = "fb-session-v1";

export function loadSession(): FirebaseSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as FirebaseSession;
    if (!s.uid || !s.idToken || !s.refreshToken) return null;
    return s;
  } catch {
    return null;
  }
}

function storeSession(s: FirebaseSession | null): void {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage unavailable in this frame; the session lives in memory
    // for the current Quiz component instance only.
  }
}

let memorySession: FirebaseSession | null = null;

export function currentSession(): FirebaseSession | null {
  if (memorySession) return memorySession;
  memorySession = loadSession();
  return memorySession;
}

function setSession(s: FirebaseSession | null): void {
  memorySession = s;
  storeSession(s);
}

function sessionFromAuth(r: {
  idToken: string | null;
  refreshToken: string | null;
  uid: string | null;
  email: string | null;
  expiresIn: number | null;
}, fallbackEmail: string): FirebaseSession {
  if (!r.idToken || !r.refreshToken || !r.uid)
    throw new Error("ログイン応答が不正でした。もう一度お試しください。");
  return {
    uid: r.uid,
    email: r.email ?? fallbackEmail,
    idToken: r.idToken,
    refreshToken: r.refreshToken,
    expiresAt: Date.now() + (r.expiresIn ?? 3600) * 1000,
  };
}

/** Returns a session whose id token is fresh, refreshing via the server if needed. */
export async function ensureFreshSession(): Promise<FirebaseSession | null> {
  const s = currentSession();
  if (!s) return null;
  if (s.expiresAt - Date.now() > 5 * 60_000) return s;
  const r = await api.firebaseRefresh({ refreshToken: s.refreshToken });
  if (!r.ok || !r.idToken || !r.refreshToken) return s; // server calls also refresh on 401
  const next: FirebaseSession = {
    ...s,
    uid: r.uid ?? s.uid,
    idToken: r.idToken,
    refreshToken: r.refreshToken,
    expiresAt: Date.now() + (r.expiresIn ?? 3600) * 1000,
  };
  setSession(next);
  return next;
}

function applyTokenRotation(r: {
  idToken: string | null;
  refreshToken: string | null;
}): void {
  const s = currentSession();
  if (!s) return;
  if (r.idToken) {
    setSession({
      ...s,
      idToken: r.idToken,
      refreshToken: r.refreshToken ?? s.refreshToken,
      expiresAt: Date.now() + 3600 * 1000,
    });
  }
}

export type AuthReadiness =
  | "ready"
  | "provider-disabled"
  | "unreachable"
  | "unknown";

export async function checkEmailPasswordReadiness(): Promise<AuthReadiness> {
  try {
    const r = await api.firebaseCheckReadiness({});
    return r.status;
  } catch {
    return "unreachable";
  }
}

export async function loginWithEmail(
  email: string,
  password: string,
): Promise<FirebaseSession> {
  const r = await api.firebaseLogin({ email: email.trim(), password });
  if (!r.ok)
    throw new Error(r.errorMessage ?? "ログインに失敗しました。");
  const s = sessionFromAuth(r, email.trim());
  setSession(s);
  return s;
}

export async function signupWithEmail(
  email: string,
  password: string,
): Promise<FirebaseSession> {
  const r = await api.firebaseSignUp({ email: email.trim(), password });
  if (!r.ok)
    throw new Error(r.errorMessage ?? "登録に失敗しました。");
  const s = sessionFromAuth(r, email.trim());
  setSession(s);
  return s;
}

export async function resetPassword(email: string): Promise<void> {
  const r = await api.firebaseSendPasswordReset({ email: email.trim() });
  if (!r.ok)
    throw new Error(
      r.errorMessage ?? "パスワード設定メールの送信に失敗しました。",
    );
}

export function logoutFromFirebase(): void {
  pendingSession = null;
  pendingAnswers = [];
  pendingSince = null;
  pendingAttempts = 0;
  if (sessionRetryTimer) {
    clearTimeout(sessionRetryTimer);
    sessionRetryTimer = null;
  }
  setSyncStatus({ state: "idle", pendingSince: null, lastError: null });
  setSession(null);
}

export async function fetchCloudProgress(): Promise<CloudData> {
  const s = await ensureFreshSession();
  if (!s) throw new Error("ログインしていません。");
  const r = await api.firebaseGetProgress({
    idToken: s.idToken,
    refreshToken: s.refreshToken,
    uid: s.uid,
  });
  if (!r.ok || !r.cloud) {
    if (r.errorCode === "unauthenticated") setSession(null);
    throw new Error(
      r.errorMessage ?? "Firebaseから進行状況を読み込めませんでした。",
    );
  }
  applyTokenRotation(r);
  if (!hasPendingSync()) {
    setSyncStatus({ state: "synced", lastSyncedAt: Date.now(), lastError: null });
  }
  return r.cloud;
}

let writeChain: Promise<unknown> = Promise.resolve();

async function doSaveAnswer(
  record: CloudAnswerRecord,
  onData: (data: CloudData) => void,
): Promise<void> {
  const s = await ensureFreshSession();
  if (!s) throw new Error("ログインしていません。");
  const r = await api.firebaseSaveAnswer({
    idToken: s.idToken,
    refreshToken: s.refreshToken,
    uid: s.uid,
    record,
  });
  if (!r.ok || !r.cloud) {
    if (r.errorCode === "unauthenticated") setSession(null);
    throw new Error(r.errorMessage ?? "Firebaseへの保存に失敗しました。");
  }
  applyTokenRotation(r);
  onData(r.cloud);
}

export function recordCloudAnswer(
  record: CloudAnswerRecord,
  onData: (data: CloudData) => void,
): Promise<void> {
  const run = writeChain.then(async () => {
    try {
      await doSaveAnswer(record, onData);
      if (!hasPendingSync()) {
        setSyncStatus({ state: "synced", lastSyncedAt: Date.now(), lastError: null });
      }
      // A successful write is also the retry opportunity for any
      // buffered session / answer state from an earlier failure.
      await flushPendingSync();
    } catch (e) {
      if (!currentSession()) {
        setSyncStatus({ state: "error", lastError: e instanceof Error ? e.message : "保存に失敗しました。" });
        throw e;
      }
      // Buffer the answer instead of losing it: it is resent on the
      // next cloud write and on the retry timer, and the sync status
      // shows "pending" (then "error" if it keeps failing) instead
      // of a fixed banner.
      if (!pendingAnswers.some((p) => p.record.quizId === record.quizId && p.record.answeredAt === record.answeredAt)) {
        pendingAnswers = [...pendingAnswers, { record, onData }];
      }
      markPending(e);
      // Resolve rather than reject: the local record is kept and
      // the buffered copy will be delivered in the background.
      // Callers that still want a visible note can read the sync
      // status; Quiz.tsx no longer throws a red banner for this.
    }
  });
  writeChain = run.catch(() => {});
  return run.then(() => undefined);
}

/** Manual retry for the sync-status line's "再送する" control. */
export function retryPendingSync(): void {
  if (!hasPendingSync()) return;
  const run = writeChain.then(() => flushPendingSync());
  writeChain = run.catch(() => {});
}

async function doSaveSession(
  session: CloudSession | null,
  onData: (data: CloudData) => void,
): Promise<void> {
  const s = await ensureFreshSession();
  if (!s) throw new Error("ログインしていません。");
  const r = await api.firebaseSaveSession({
    idToken: s.idToken,
    refreshToken: s.refreshToken,
    uid: s.uid,
    session,
  });
  if (!r.ok || !r.cloud) {
    if (r.errorCode === "unauthenticated") setSession(null);
    throw new Error(r.errorMessage ?? "Firebaseへのセッション保存に失敗しました。");
  }
  applyTokenRotation(r);
  onData(r.cloud);
}

// ── Sync status (small, observable) ─────────────────────────────
// Silent retry alone made failures invisible ("not reflected in
// Firebase?" could not be checked from the screen). The sync state
// is therefore kept as a tiny observable value the quiz UI renders
// as a small line — 同期済み / 同期待ち（再送中） /
// 同期できていません — never as a fixed red banner.
export type SyncState = "idle" | "synced" | "pending" | "error";
export interface SyncStatusInfo {
  state: SyncState;
  /** How many unsent items are buffered (answers + at most 1 session). */
  pendingCount: number;
  pendingSince: number | null;
  lastSyncedAt: number | null;
  lastError: string | null;
}

let syncInfo: SyncStatusInfo = {
  state: "idle",
  pendingCount: 0,
  pendingSince: null,
  lastSyncedAt: null,
  lastError: null,
};
const syncListeners = new Set<(info: SyncStatusInfo) => void>();

export function getSyncStatus(): SyncStatusInfo {
  return syncInfo;
}

export function subscribeSyncStatus(
  listener: (info: SyncStatusInfo) => void,
): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

function setSyncStatus(partial: Partial<SyncStatusInfo>): void {
  syncInfo = {
    ...syncInfo,
    ...partial,
    pendingCount:
      partial.pendingCount ??
      (pendingAnswers.length + (pendingSession ? 1 : 0)),
  };
  for (const l of syncListeners) l(syncInfo);
}

function hasPendingSync(): boolean {
  return pendingSession !== null || pendingAnswers.length > 0;
}

let pendingSince: number | null = null;
let pendingAttempts = 0;

function markPending(e: unknown): void {
  if (pendingSince === null) pendingSince = Date.now();
  pendingAttempts += 1;
  setSyncStatus({
    // After repeated failures the state reads as "error" so a
    // buffer that never lands is visible, while retries continue.
    state: pendingAttempts >= 3 ? "error" : "pending",
    pendingSince,
    lastError: e instanceof Error ? e.message : null,
  });
  scheduleSessionRetry();
}

function markSyncedIfClear(): void {
  if (hasPendingSync()) return;
  pendingSince = null;
  pendingAttempts = 0;
  setSyncStatus({
    state: "synced",
    pendingSince: null,
    lastSyncedAt: Date.now(),
    lastError: null,
  });
}

// ── Silent sync buffer (session + answers) ──────────────────────
// A save that fails (a transient drop between the server and
// Google, …) no longer surfaces as a fixed error banner: the
// unsent state is kept here and retried silently — on the next
// cloud write and on a timer — until it lands. For the session
// only the newest state is buffered (older ones are superseded);
// answers are queued per question so none are dropped.
let pendingSession: {
  session: CloudSession | null;
  onData: (data: CloudData) => void;
} | null = null;
let pendingAnswers: {
  record: CloudAnswerRecord;
  onData: (data: CloudData) => void;
}[] = [];
let sessionRetryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSessionRetry(): void {
  if (sessionRetryTimer) return;
  sessionRetryTimer = setTimeout(() => {
    sessionRetryTimer = null;
    if (!hasPendingSync()) return;
    const run = writeChain.then(() => flushPendingSync());
    writeChain = run.catch(() => {});
  }, 20_000);
}

async function flushPendingSync(): Promise<void> {
  if (!hasPendingSync()) return;
  if (!currentSession()) {
    // Signed out since the failure: nothing to sync against.
    pendingSession = null;
    pendingAnswers = [];
    pendingSince = null;
    pendingAttempts = 0;
    setSyncStatus({ state: "idle", pendingSince: null });
    return;
  }
  // Answers first (they are the history), then the session state.
  while (pendingAnswers.length > 0) {
    const head = pendingAnswers[0];
    if (!head) break;
    try {
      await doSaveAnswer(head.record, head.onData);
      pendingAnswers = pendingAnswers.filter((p) => p !== head);
      setSyncStatus({});
    } catch (e) {
      markPending(e);
      return;
    }
  }
  const pending = pendingSession;
  if (pending) {
    try {
      await doSaveSession(pending.session, pending.onData);
      if (pendingSession === pending) pendingSession = null;
    } catch (e) {
      markPending(e);
      return;
    }
  }
  markSyncedIfClear();
}

async function flushPendingSession(): Promise<void> {
  return flushPendingSync();
}

/**
 * Creates or advances (or, with null, clears) the in-progress session
 * stored in the user's Firestore progress, in the original site's
 * ResumeSession shape, so a session started or resumed here stays
 * resumable — and finished/discarded sessions disappear — on the
 * original site too. Serialized through the same write chain as
 * answer saves so the two never interleave.
 */
export function saveCloudSession(
  session: CloudSession | null,
  onData: (data: CloudData) => void,
): Promise<void> {
  const run = writeChain.then(async () => {
    try {
      await doSaveSession(session, onData);
      // A successful newer write supersedes any buffered older one.
      pendingSession = null;
      markSyncedIfClear();
      if (hasPendingSync()) await flushPendingSync();
    } catch (e) {
      if (!currentSession()) {
        setSyncStatus({ state: "error", lastError: e instanceof Error ? e.message : null });
        throw e; // signed out / login expired: nothing to buffer against
      }
      // Silent retry: keep the unsent state buffered instead of
      // failing the caller; it is resent on the next cloud write
      // and on the retry timer (see flushPendingSync). The sync
      // status line shows the buffered state in the meantime.
      pendingSession = { session, onData };
      markPending(e);
    }
  });
  writeChain = run.catch(() => {});
  return run.then(() => undefined);
}
