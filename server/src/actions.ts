import {
defineAction,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import {
CATEGORY_ORDER,
IDS_BY_CATEGORY,
QUESTIONS_BY_ID,
TOTAL_QUESTIONS,
type QuizQuestionData,
} from "./quizData";

// Progress is DERIVED from the per-question quiz record (quiz_answers),
// never hand-entered: the dashboard's progress section and the quiz
// section read the same record, so their numbers cannot drift apart
// (the old hand-stepped counters — seeded at "200 of 800" — did drift:
// the real bank has 881 questions and its own per-question record).
const progressShape = z.object({
  quizSolved: z.number(),
  quizTotal: z.number(),
  quizCorrect: z.number(),
  reviewWrong: z.number(),
});

const mockShape = z.object({
  id: z.number(),
  label: z.string(),
  takenDate: z.string(),
  score: z.number(),
  maxScore: z.number(),
  note: z.string().nullable(),
});

const dashboardResponse = z.object({
  progress: progressShape,
  mocks: z.array(mockShape),
});

type Dashboard = z.infer<typeof dashboardResponse>;

const quizQuestionShape = z.object({
  id: z.string(),
  category: z.string(),
  sourceSection: z.string(),
  question: z.string(),
  options: z.array(z.object({ key: z.string(), text: z.string() })),
  correctAnswers: z.array(z.string()),
  explanations: z.object({
    overall: z.string(),
    details: z.object({
      A: z.string(),
      B: z.string(),
      C: z.string(),
      D: z.string(),
    }),
  }),
});

const quizHomeResponse = z.object({
  totalQuestions: z.number(),
  categories: z.array(
    z.object({
      name: z.string(),
      total: z.number(),
      attempted: z.number(),
      correct: z.number(),
    }),
  ),
  idsByCategory: z.record(z.string(), z.array(z.string())),
  statusById: z.record(z.string(), z.enum(["correct", "wrong"])),
});

type QuizHome = z.infer<typeof quizHomeResponse>;

async function loadQuizHome(ctx: Ctx): Promise<QuizHome> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.quizAnswers);
  const statusById: Record<string, "correct" | "wrong"> = {};
  for (const r of rows) statusById[r.questionId] = r.status;
  const categories = CATEGORY_ORDER.map((name) => {
    const ids = IDS_BY_CATEGORY[name] ?? [];
    let attempted = 0;
    let correct = 0;
    for (const id of ids) {
      const s = statusById[id];
      if (s) {
        attempted += 1;
        if (s === "correct") correct += 1;
      }
    }
    return { name, total: ids.length, attempted, correct };
  });
  return {
    totalQuestions: TOTAL_QUESTIONS,
    categories,
    idsByCategory: IDS_BY_CATEGORY,
    statusById,
  };
}

// ── Firebase BFF ────────────────────────────────────────────────────
// The client runs in a sandboxed null-origin iframe, so direct calls
// from the browser to identitytoolkit.googleapis.com / Firestore are
// blocked. All Firebase traffic therefore goes through these server
// actions (Bun can reach the endpoints). The Firebase web config below
// is the same public client config used by the user's quiz site
// (project quiz-master-naisanankuru); these are public identifiers,
// not secrets — access is governed by the user's own idToken and the
// Firestore owner-only rules.
const FB_API_KEY = "AIzaSyCN1yYQqOccWWAbSfSzbUlcS3LJUQhbzFY";
const FB_PROJECT_ID = "quiz-master-naisanankuru";
const IDENTITY_BASE = "https://identitytoolkit.googleapis.com/v1";
const FIRESTORE_DOC_URL = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT_ID}/databases/(default)/documents/quiz_users`;

const fbAuthResponse = z.object({
  ok: z.boolean(),
  idToken: z.string().nullable(),
  refreshToken: z.string().nullable(),
  uid: z.string().nullable(),
  email: z.string().nullable(),
  expiresIn: z.number().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
type FbAuthResult = z.infer<typeof fbAuthResponse>;

const fbSimpleResponse = z.object({
  ok: z.boolean(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
type FbSimpleResult = z.infer<typeof fbSimpleResponse>;

// The original quiz site's in-progress session, saved inside the same
// Firestore progress document as progress.activeSession (ResumeSession
// in the site's src/types/quiz.ts) and mirrored with
// progress.sessionUpdatedAt. Present when the user left a quiz
// unfinished on the original site; the dashboard can resume it.
const resumeSessionShape = z.object({
  mode: z.string(),
  category: z.string().nullable(),
  quizIds: z.array(z.string()),
  currentIndex: z.number(),
  answers: z.record(z.string(), z.array(z.string())),
  timestamp: z.string(),
  mockDeadline: z.number().nullable(),
  mockDurationSeconds: z.number().nullable(),
});
type ResumeSessionT = z.infer<typeof resumeSessionShape>;

const cloudSummaryShape = z.object({
  statusById: z.record(z.string(), z.enum(["correct", "wrong"])),
  answeredCount: z.number(),
  correctCount: z.number(),
  activeSession: resumeSessionShape.nullable(),
  sessionUpdatedAt: z.string().nullable(),
  mockHistory: z.array(
    z.object({
      id: z.string(),
      completedAt: z.string(),
      date: z.string(),
      score: z.number(),
      total: z.number(),
      accuracy: z.number(),
    }),
  ),
  streakCurrent: z.number().nullable(),
});
type CloudSummary = z.infer<typeof cloudSummaryShape>;

const fbProgressResponse = z.object({
  ok: z.boolean(),
  cloud: cloudSummaryShape.nullable(),
  idToken: z.string().nullable(),
  refreshToken: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
type FbProgressResult = z.infer<typeof fbProgressResponse>;

const fbRecordShape = z.object({
  quizId: z.string().min(1),
  category: z.string(),
  userAnswers: z.array(z.string()),
  correctAnswers: z.array(z.string()),
  isFullyCorrect: z.boolean(),
  score: z.number(),
  answeredAt: z.string(),
});

function fbAuthFail(code: string, message: string): FbAuthResult {
  return {
    ok: false,
    idToken: null,
    refreshToken: null,
    uid: null,
    email: null,
    expiresIn: null,
    errorCode: code,
    errorMessage: message,
  };
}

function mapIdentityError(raw: string, flow: "login" | "signup" | "reset"): string {
  const providerMsg =
    "Firebase側で「メール/パスワード」が有効になっていないため処理できません。Firebaseコンソール（プロジェクト quiz-master-naisanankuru）→ Authentication → Sign-in method で「メール/パスワード」を有効にしてください。";
  switch (raw) {
    case "PASSWORD_LOGIN_DISABLED":
    case "OPERATION_NOT_ALLOWED":
      return providerMsg;
    case "INVALID_EMAIL":
      return "メールアドレスの形式が正しくありません。";
    case "USER_DISABLED":
      return "このアカウントは無効化されています。Firebaseコンソールで確認してください。";
    case "EMAIL_NOT_FOUND":
      return flow === "reset"
        ? "このメールアドレスのアカウントが見つかりません。元のサイトで使っているGoogleアカウントのメールアドレスを入力してください。"
        : "このメールアドレスのアカウントが見つかりません。既存のGoogleアカウントと同じメールで使う場合は「パスワードを設定／再設定する」から設定メールを送ってください。";
    case "INVALID_PASSWORD":
    case "INVALID_LOGIN_CREDENTIALS":
      return "メールアドレスまたはパスワードが違います。パスワードをまだ設定していない場合は「パスワードを設定／再設定する」を使ってください。";
    case "EMAIL_EXISTS":
      return "このメールアドレスはすでに使われています。既存のGoogleアカウントと同じメールの場合は、ログイン画面の「パスワードを設定／再設定する」からパスワードを設定すると、同じアカウント（同じ進行状況）でログインできます。";
    case "WEAK_PASSWORD : Password should be at least 6 characters":
    case "WEAK_PASSWORD":
      return "パスワードが弱すぎます。6文字以上で、推測されにくいものを設定してください。";
    case "TOO_MANY_ATTEMPTS_TRY_LATER":
      return "試行が多すぎます。しばらく時間をおいてからもう一度お試しください。";
    default:
      return `処理に失敗しました（${raw}）。時間をおいてもう一度お試しください。`;
  }
}

async function identityCall(
  path: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; data: Record<string, unknown>; rawError: string }> {
  const res = await fetch(`${IDENTITY_BASE}/${path}?key=${FB_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  let rawError = "";
  const err = data.error as { message?: unknown } | undefined;
  if (err && typeof err.message === "string") rawError = err.message;
  return { ok: res.ok, data, rawError };
}

async function refreshIdToken(
  refreshToken: string,
): Promise<{ idToken: string; refreshToken: string; uid: string } | null> {
  try {
    const res = await fetch(
      `https://securetoken.googleapis.com/v1/token?key=${FB_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }).toString(),
      },
    );
    if (!res.ok) return null;
    const d = (await res.json()) as Record<string, unknown>;
    if (typeof d.id_token !== "string") return null;
    return {
      idToken: d.id_token,
      refreshToken: typeof d.refresh_token === "string" ? d.refresh_token : refreshToken,
      uid: typeof d.user_id === "string" ? d.user_id : "",
    };
  } catch {
    return null;
  }
}

// Firestore REST value <-> plain JS conversion.
type FsValue = Record<string, unknown>;
function fsToJs(v: FsValue): unknown {
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) {
    const av = v.arrayValue as { values?: FsValue[] };
    return (av.values ?? []).map(fsToJs);
  }
  if ("mapValue" in v) {
    const mv = v.mapValue as { fields?: Record<string, FsValue> };
    return fsFieldsToJs(mv.fields ?? {});
  }
  return null;
}
function fsFieldsToJs(fields: Record<string, FsValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = fsToJs(v);
  return out;
}
function jsToFs(v: unknown): FsValue {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") {
    return Number.isInteger(v)
      ? { integerValue: String(v) }
      : { doubleValue: v };
  }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(jsToFs) } };
  if (typeof v === "object") {
    const fields: Record<string, FsValue> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>))
      fields[k] = jsToFs(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

interface CloudAnswerRecordT {
  quizId: string;
  category: string;
  userAnswers: string[];
  correctAnswers: string[];
  isFullyCorrect: boolean;
  score: number;
  answeredAt: string;
}
interface CloudProgressT {
  history: Record<string, CloudAnswerRecordT>;
  [key: string]: unknown;
}

function defaultCloudProgress(): CloudProgressT {
  return {
    history: {},
    bookmarks: [],
    streak: { current: 0, lastActiveDate: "" },
    dailyGoal: 30,
    activityHistory: [],
    activeSession: null,
    notificationTime: "20:00",
    notificationEnabled: false,
    spacedRepetition: {},
    dailyLogs: {},
    mockHistory: [],
    shuffleOptions: true,
    unlockedAchievements: [],
  };
}

function toResumeSession(raw: unknown): ResumeSessionT | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const quizIds = Array.isArray(s.quizIds)
    ? s.quizIds.filter((x): x is string => typeof x === "string")
    : [];
  if (quizIds.length === 0) return null;
  const answers: Record<string, string[]> = {};
  if (s.answers && typeof s.answers === "object") {
    for (const [k, v] of Object.entries(s.answers as Record<string, unknown>)) {
      if (Array.isArray(v))
        answers[k] = v.filter((x): x is string => typeof x === "string");
    }
  }
  return {
    mode: typeof s.mode === "string" ? s.mode : "unattempted",
    category: typeof s.category === "string" ? s.category : null,
    quizIds,
    currentIndex:
      typeof s.currentIndex === "number"
        ? Math.max(0, Math.floor(s.currentIndex))
        : 0,
    answers,
    timestamp: typeof s.timestamp === "string" ? s.timestamp : "",
    mockDeadline: typeof s.mockDeadline === "number" ? s.mockDeadline : null,
    mockDurationSeconds:
      typeof s.mockDurationSeconds === "number" ? s.mockDurationSeconds : null,
  };
}

function toCloudSummary(progress: CloudProgressT): CloudSummary {
  const statusById: Record<string, "correct" | "wrong"> = {};
  let correctCount = 0;
  const history = (progress.history ?? {}) as Record<string, CloudAnswerRecordT>;
  for (const [id, rec] of Object.entries(history)) {
    const ok = Boolean(rec && rec.isFullyCorrect);
    statusById[id] = ok ? "correct" : "wrong";
    if (ok) correctCount += 1;
  }
  const mh = Array.isArray(progress.mockHistory)
    ? (progress.mockHistory as Record<string, unknown>[])
    : [];
  const streak = progress.streak as { current?: unknown } | undefined;
  return {
    statusById,
    answeredCount: Object.keys(statusById).length,
    correctCount,
    activeSession: toResumeSession(progress.activeSession),
    sessionUpdatedAt:
      typeof progress.sessionUpdatedAt === "string"
        ? progress.sessionUpdatedAt
        : null,
    mockHistory: mh.map((m) => ({
      id: String(m.id ?? ""),
      completedAt: String(m.completedAt ?? ""),
      date: String(m.date ?? ""),
      score: Number(m.score ?? 0),
      total: Number(m.total ?? 0),
      accuracy: Number(m.accuracy ?? 0),
    })),
    streakCurrent: typeof streak?.current === "number" ? streak.current : null,
  };
}

function jstDateStr(offsetDays = 0): string {
  const dt = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

// Server→Google fetches occasionally stall or drop (keep-alive
// cutoffs, socket resets): a bare fetch then throws, and the whole
// save used to fail as a generic "network" error with the underlying
// cause swallowed. Retry THROWN exceptions (HTTP error responses are
// returned, not retried) with a short backoff — up to 2 retries —
// and cap every attempt with a timeout so a stalled connection
// cannot hang for ~90s.
const FETCH_TIMEOUT_MS = 15_000;

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (e) {
      lastError = e;
      if (attempt < maxRetries)
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    }
  }
  throw lastError;
}

/** Keeps the underlying exception visible in user-facing error text. */
function errDetail(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

async function firestoreGetDoc(
  idToken: string,
  uid: string,
): Promise<{ status: number; progress: CloudProgressT | null }> {
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_URL}/${encodeURIComponent(uid)}`,
    { headers: { Authorization: `Bearer ${idToken}` } },
  );
  if (res.status === 404) return { status: 404, progress: null };
  if (!res.ok) return { status: res.status, progress: null };
  const doc = (await res.json()) as { fields?: Record<string, FsValue> };
  const all = fsFieldsToJs(doc.fields ?? {});
  const progress = all.progress as CloudProgressT | undefined;
  return { status: 200, progress: progress ?? null };
}

async function firestorePutProgress(
  idToken: string,
  uid: string,
  progress: CloudProgressT,
): Promise<boolean> {
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_URL}/${encodeURIComponent(uid)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          progress: jsToFs(JSON.parse(JSON.stringify(progress))),
          updatedAt: { timestampValue: new Date().toISOString() },
        },
      }),
    },
  );
  return res.ok;
}

/**
 * Partial write for session sync: PATCHes only progress.activeSession,
 * progress.sessionUpdatedAt and the top-level updatedAt via an update
 * mask, instead of rewriting the whole progress document (the full
 * answer history, 100KB+) on every session step — that payload, sent
 * back-to-back with the answer save, was heavy enough to trigger the
 * socket drops behind the "network" session-save failures.
 */
async function firestorePutSessionFields(
  idToken: string,
  uid: string,
  activeSession: unknown,
  sessionUpdatedAt: string,
): Promise<boolean> {
  const mask = [
    "progress.activeSession",
    "progress.sessionUpdatedAt",
    "updatedAt",
  ]
    .map((p) => `updateMask.fieldPaths=${encodeURIComponent(p)}`)
    .join("&");
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_URL}/${encodeURIComponent(uid)}?${mask}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          progress: {
            mapValue: {
              fields: {
                activeSession: jsToFs(
                  activeSession === undefined || activeSession === null
                    ? null
                    : (JSON.parse(JSON.stringify(activeSession)) as unknown),
                ),
                sessionUpdatedAt: { stringValue: sessionUpdatedAt },
              },
            },
          },
          updatedAt: { timestampValue: new Date().toISOString() },
        },
      }),
    },
  );
  return res.ok;
}

/** GET progress with one transparent token refresh on 401. */
async function getProgressWithRefresh(
  idToken: string,
  refreshToken: string | undefined,
  uid: string,
): Promise<{
  progress: CloudProgressT | null;
  exists: boolean;
  idToken: string | null;
  refreshToken: string | null;
  errorCode: string | null;
}> {
  const first = await firestoreGetDoc(idToken, uid);
  if (first.status === 200)
    return { progress: first.progress, exists: true, idToken: null, refreshToken: null, errorCode: null };
  if (first.status === 404)
    return { progress: null, exists: false, idToken: null, refreshToken: null, errorCode: null };
  if (first.status === 401 || first.status === 403) {
    if (refreshToken) {
      const refreshed = await refreshIdToken(refreshToken);
      if (refreshed) {
        const second = await firestoreGetDoc(refreshed.idToken, uid);
        if (second.status === 200 || second.status === 404)
          return {
            progress: second.progress,
            exists: second.status === 200,
            idToken: refreshed.idToken,
            refreshToken: refreshed.refreshToken,
            errorCode: null,
          };
      }
    }
    return { progress: null, exists: false, idToken: null, refreshToken: null, errorCode: "unauthenticated" };
  }
  return { progress: null, exists: false, idToken: null, refreshToken: null, errorCode: `firestore-${first.status}` };
}

// ── Current-session mirror ──────────────────────────────────────────
// The in-progress quiz session is also mirrored into the space's own
// DB (single row) on every change, so the assistant can read the
// user's current state through getCurrentSession: which session is
// running, the questions in their shuffled play order, where they
// are, what they have confirmed inside the session, and which options
// they have selected on the current question but not yet submitted.
// The Firestore writes (answer history + activeSession) are unchanged;
// this is an additional mirror, not a replacement.
const currentSessionInputShape = z.object({
  mode: z.string().min(1).max(60),
  category: z.string().max(100).nullable().optional(),
  quizIds: z.array(z.string().min(1)).min(1).max(300),
  currentIndex: z.number().int().min(0).max(10000),
  answers: z.record(z.string(), z.array(z.string())),
  pendingSelection: z.array(z.string()).max(10),
  pendingQuestionId: z.string().nullable().optional(),
  startedAt: z.string().max(100),
});
type CurrentSessionInput = z.infer<typeof currentSessionInputShape>;

const saveCurrentSessionResponse = z.object({ ok: z.literal(true) });
type SaveCurrentSessionResult = z.infer<typeof saveCurrentSessionResponse>;

const currentSessionResponse = z.object({
  session: z
    .object({
      mode: z.string(),
      category: z.string().nullable(),
      quizIds: z.array(z.string()),
      currentIndex: z.number(),
      currentQuestionId: z.string().nullable(),
      answers: z.record(z.string(), z.array(z.string())),
      pendingSelection: z.array(z.string()),
      pendingQuestionId: z.string().nullable(),
      startedAt: z.string(),
      updatedAt: z.string(),
      answeredCount: z.number(),
      correctCount: z.number(),
      currentQuestion: quizQuestionShape.nullable(),
    })
    .nullable(),
});
type CurrentSessionResult = z.infer<typeof currentSessionResponse>;

function parseStringArray(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function parseAnswers(raw: string): Record<string, string[]> {
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (Array.isArray(val))
        out[k] = val.filter((x): x is string => typeof x === "string");
    }
    return out;
  } catch {
    return {};
  }
}

function sameAnswerSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

async function loadCurrentSession(ctx: Ctx): Promise<CurrentSessionResult> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.currentSession)
    .where(eq(schema.currentSession.id, 1))
    .limit(1);
  const row = rows[0];
  if (!row) return { session: null };
  const quizIds = parseStringArray(row.quizIds);
  const answers = parseAnswers(row.answers);
  const currentQuestionId =
    row.currentQuestionId ?? quizIds[row.currentIndex] ?? null;
  const currentQ = currentQuestionId
    ? (QUESTIONS_BY_ID.get(currentQuestionId) ?? null)
    : null;
  let correctCount = 0;
  for (const [qid, sel] of Object.entries(answers)) {
    const q = QUESTIONS_BY_ID.get(qid);
    if (q && sameAnswerSet(sel, q.correctAnswers)) correctCount += 1;
  }
  return {
    session: {
      mode: row.mode,
      category: row.category,
      quizIds,
      currentIndex: row.currentIndex,
      currentQuestionId,
      answers,
      pendingSelection: parseStringArray(row.pendingSelection),
      pendingQuestionId: row.pendingQuestionId,
      startedAt: row.startedAt,
      updatedAt: row.updatedAt.toISOString(),
      answeredCount: Object.keys(answers).length,
      correctCount,
      currentQuestion: currentQ,
    },
  };
}

async function loadDashboard(ctx: Ctx): Promise<Dashboard> {
  const db = ctx.db<typeof schema>();
  const mocks = await db
    .select()
    .from(schema.mockScores)
    .orderBy(desc(schema.mockScores.takenDate), desc(schema.mockScores.id));
  // Progress is derived from the per-question record — the same record
  // the quiz section displays — so the two sections always agree.
  const answerRows = await db.select().from(schema.quizAnswers);
  let quizCorrect = 0;
  let reviewWrong = 0;
  for (const r of answerRows) {
    if (r.status === "correct") quizCorrect += 1;
    else reviewWrong += 1;
  }
  return {
    progress: {
      quizSolved: answerRows.length,
      quizTotal: TOTAL_QUESTIONS,
      quizCorrect,
      reviewWrong,
    },
    mocks: mocks.map((m) => ({
      id: m.id,
      label: m.label,
      takenDate: m.takenDate,
      score: m.score,
      maxScore: m.maxScore,
      note: m.note,
    })),
  };
}

export const Actions = {
  getDashboard: defineAction({
    description:
      "Returns the exam countdown progress state and all logged mock-exam scores.",
    request: z.object({}),
    response: dashboardResponse,
    async handler(ctx): Promise<Dashboard> {
      return loadDashboard(ctx);
    },
  }),

  addMockScore: defineAction({
    description: "Logs one mock-exam result with its date, label, and score.",
    request: z.object({
      label: z.string().min(1).max(60),
      takenDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      score: z.number().int().min(0).max(1000),
      maxScore: z.number().int().min(1).max(1000),
      note: z.string().max(200).optional(),
    }),
    response: dashboardResponse,
    async handler(ctx, args): Promise<Dashboard> {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.mockScores).values({
        label: args.label,
        takenDate: args.takenDate,
        score: args.score,
        maxScore: args.maxScore,
        note: args.note?.trim() ? args.note.trim() : null,
      });
      ctx.invalidateQueries();
      return loadDashboard(ctx);
    },
  }),

  updateMockScore: defineAction({
    description: "Edits one previously logged mock-exam result.",
    request: z.object({
      id: z.number().int().positive(),
      label: z.string().min(1).max(60),
      takenDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      score: z.number().int().min(0).max(1000),
      maxScore: z.number().int().min(1).max(1000),
      note: z.string().max(200).nullable().optional(),
    }),
    response: dashboardResponse,
    async handler(ctx, args): Promise<Dashboard> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.mockScores)
        .set({
          label: args.label,
          takenDate: args.takenDate,
          score: args.score,
          maxScore: args.maxScore,
          note: args.note?.trim() ? args.note.trim() : null,
        })
        .where(eq(schema.mockScores.id, args.id));
      ctx.invalidateQueries();
      return loadDashboard(ctx);
    },
  }),

  deleteMockScore: defineAction({
    description: "Deletes one logged mock-exam result by id.",
    request: z.object({ id: z.number().int().positive() }),
    response: dashboardResponse,
    async handler(ctx, args): Promise<Dashboard> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.mockScores)
        .where(eq(schema.mockScores.id, args.id));
      ctx.invalidateQueries();
      return loadDashboard(ctx);
    },
  }),

  getQuizHome: defineAction({
    description:
      "Returns the built-in quiz bank summary: per-field question counts, the user's per-question correct/wrong status, and question ids by field.",
    request: z.object({}),
    response: quizHomeResponse,
    async handler(ctx): Promise<QuizHome> {
      return loadQuizHome(ctx);
    },
  }),

  getQuizQuestions: defineAction({
    description:
      "Returns full question data (text, options, correct answers, explanations) for the given question ids, in the order requested.",
    request: z.object({
      ids: z.array(z.string().min(1)).min(1).max(100),
    }),
    response: z.object({ questions: z.array(quizQuestionShape) }),
    async handler(ctx, args): Promise<{ questions: QuizQuestionData[] }> {
      const questions: QuizQuestionData[] = [];
      for (const id of args.ids) {
        const q = QUESTIONS_BY_ID.get(id);
        if (q) questions.push(q);
      }
      return { questions };
    },
  }),

  recordQuizAnswer: defineAction({
    description:
      "Records the user's latest result for one built-in quiz question (correct or wrong) and returns the updated quiz summary.",
    request: z.object({
      questionId: z.string().min(1),
      correct: z.boolean(),
    }),
    response: quizHomeResponse,
    async handler(ctx, args): Promise<QuizHome> {
      const q = QUESTIONS_BY_ID.get(args.questionId);
      if (!q) throw new Error(`unknown question id: ${args.questionId}`);
      const db = ctx.db<typeof schema>();
      const status = args.correct ? ("correct" as const) : ("wrong" as const);
      const existing = await db
        .select()
        .from(schema.quizAnswers)
        .where(eq(schema.quizAnswers.questionId, args.questionId))
        .limit(1);
      if (existing.length === 0) {
        await db.insert(schema.quizAnswers).values({
          questionId: args.questionId,
          category: q.category,
          status,
          attempts: 1,
        });
      } else {
        const prev = existing[0];
        await db
          .update(schema.quizAnswers)
          .set({
            status,
            attempts: (prev?.attempts ?? 1) + 1,
            updatedAt: new Date(),
          })
          .where(eq(schema.quizAnswers.questionId, args.questionId));
      }
      ctx.invalidateQueries();
      return loadQuizHome(ctx);
    },
  }),

  importQuizStatus: defineAction({
    description:
      "Mirrors per-question correct/wrong status synced from the user's Firebase quiz progress into the local quiz record (status only; answer counts already stored locally are kept).",
    request: z.object({
      entries: z
        .array(
          z.object({
            questionId: z.string().min(1),
            status: z.enum(["correct", "wrong"]),
          }),
        )
        .min(1)
        .max(1000),
    }),
    response: quizHomeResponse,
    async handler(ctx, args): Promise<QuizHome> {
      const db = ctx.db<typeof schema>();
      for (const entry of args.entries) {
        const q = QUESTIONS_BY_ID.get(entry.questionId);
        if (!q) continue;
        const existing = await db
          .select()
          .from(schema.quizAnswers)
          .where(eq(schema.quizAnswers.questionId, entry.questionId))
          .limit(1);
        if (existing.length === 0) {
          await db.insert(schema.quizAnswers).values({
            questionId: entry.questionId,
            category: q.category,
            status: entry.status,
            attempts: 1,
          });
        } else if (existing[0] && existing[0].status !== entry.status) {
          await db
            .update(schema.quizAnswers)
            .set({ status: entry.status, updatedAt: new Date() })
            .where(eq(schema.quizAnswers.questionId, entry.questionId));
        }
      }
      ctx.invalidateQueries();
      return loadQuizHome(ctx);
    },
  }),

  saveCurrentSession: defineAction({
    description:
      "Mirrors the in-progress quiz session's current state into the space's own record (question order, current position, confirmed in-session answers, and the not-yet-submitted selection), or clears it when session is null (finished or discarded). Called by the quiz UI on every state change, whether signed in to Firebase or not.",
    request: z.object({ session: currentSessionInputShape.nullable() }),
    response: saveCurrentSessionResponse,
    async handler(ctx, args): Promise<SaveCurrentSessionResult> {
      const db = ctx.db<typeof schema>();
      if (args.session === null) {
        await db
          .delete(schema.currentSession)
          .where(eq(schema.currentSession.id, 1));
      } else {
        const s: CurrentSessionInput = args.session;
        const values = {
          id: 1,
          mode: s.mode,
          category: s.category ?? null,
          quizIds: JSON.stringify(s.quizIds),
          currentIndex: s.currentIndex,
          currentQuestionId: s.quizIds[s.currentIndex] ?? null,
          answers: JSON.stringify(s.answers),
          pendingSelection: JSON.stringify(s.pendingSelection),
          pendingQuestionId: s.pendingQuestionId ?? null,
          startedAt: s.startedAt,
          updatedAt: new Date(),
        };
        const existing = await db
          .select()
          .from(schema.currentSession)
          .where(eq(schema.currentSession.id, 1))
          .limit(1);
        if (existing.length === 0) {
          await db.insert(schema.currentSession).values(values);
        } else {
          const { id: _id, ...rest } = values;
          await db
            .update(schema.currentSession)
            .set(rest)
            .where(eq(schema.currentSession.id, 1));
        }
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  getCurrentSession: defineAction({
    description:
      "Read-only: returns the user's in-progress quiz session as mirrored in the space's own record — mode and field, the question ids in their shuffled play order, the current index and question (with full text and options), the answers confirmed inside the session, the options currently selected but not yet submitted on the pending question, and start/update times. session is null when no session is in progress.",
    request: z.object({}),
    response: currentSessionResponse,
    async handler(ctx): Promise<CurrentSessionResult> {
      return loadCurrentSession(ctx);
    },
  }),

  firebaseLogin: defineAction({
    description:
      "Signs the user into their Firebase quiz account (email + password) from the server, because the sandboxed client cannot reach Firebase Auth directly. Returns the session tokens.",
    request: z.object({
      email: z.string().min(3).max(200),
      password: z.string().min(1).max(200),
    }),
    response: fbAuthResponse,
    async handler(_ctx, args): Promise<FbAuthResult> {
      try {
        const r = await identityCall("accounts:signInWithPassword", {
          email: args.email.trim(),
          password: args.password,
          returnSecureToken: true,
        });
        if (!r.ok)
          return fbAuthFail(r.rawError || "unknown", mapIdentityError(r.rawError, "login"));
        return {
          ok: true,
          idToken: String(r.data.idToken ?? ""),
          refreshToken: String(r.data.refreshToken ?? ""),
          uid: String(r.data.localId ?? ""),
          email: String(r.data.email ?? args.email.trim()),
          expiresIn: Number(r.data.expiresIn ?? 3600),
          errorCode: null,
          errorMessage: null,
        };
      } catch (e) {
        return fbAuthFail(
          "network",
          `Firebaseに接続できませんでした。（${errDetail(e)}）`,
        );
      }
    },
  }),

  firebaseSignUp: defineAction({
    description:
      "Creates a new Firebase quiz account (email + password) from the server and returns the session tokens.",
    request: z.object({
      email: z.string().min(3).max(200),
      password: z.string().min(6).max(200),
    }),
    response: fbAuthResponse,
    async handler(_ctx, args): Promise<FbAuthResult> {
      try {
        const r = await identityCall("accounts:signUp", {
          email: args.email.trim(),
          password: args.password,
          returnSecureToken: true,
        });
        if (!r.ok)
          return fbAuthFail(r.rawError || "unknown", mapIdentityError(r.rawError, "signup"));
        return {
          ok: true,
          idToken: String(r.data.idToken ?? ""),
          refreshToken: String(r.data.refreshToken ?? ""),
          uid: String(r.data.localId ?? ""),
          email: String(r.data.email ?? args.email.trim()),
          expiresIn: Number(r.data.expiresIn ?? 3600),
          errorCode: null,
          errorMessage: null,
        };
      } catch (e) {
        return fbAuthFail(
          "network",
          `Firebaseに接続できませんでした。（${errDetail(e)}）`,
        );
      }
    },
  }),

  firebaseSendPasswordReset: defineAction({
    description:
      "Sends a Firebase password-reset / password-setup email from the server for the given address.",
    request: z.object({ email: z.string().min(3).max(200) }),
    response: fbSimpleResponse,
    async handler(_ctx, args): Promise<FbSimpleResult> {
      try {
        const r = await identityCall("accounts:sendOobCode", {
          email: args.email.trim(),
          requestType: "PASSWORD_RESET",
        });
        if (!r.ok)
          return {
            ok: false,
            errorCode: r.rawError || "unknown",
            errorMessage: mapIdentityError(r.rawError, "reset"),
          };
        return { ok: true, errorCode: null, errorMessage: null };
      } catch (e) {
        return {
          ok: false,
          errorCode: "network",
          errorMessage: `Firebaseに接続できませんでした。（${errDetail(e)}）`,
        };
      }
    },
  }),

  firebaseRefresh: defineAction({
    description:
      "Exchanges a Firebase refresh token for a fresh id token from the server.",
    request: z.object({ refreshToken: z.string().min(1) }),
    response: fbAuthResponse,
    async handler(_ctx, args): Promise<FbAuthResult> {
      const refreshed = await refreshIdToken(args.refreshToken);
      if (!refreshed)
        return fbAuthFail(
          "invalid-refresh-token",
          "ログインの有効期限が切れました。もう一度ログインしてください。",
        );
      return {
        ok: true,
        idToken: refreshed.idToken,
        refreshToken: refreshed.refreshToken,
        uid: refreshed.uid || null,
        email: null,
        expiresIn: 3600,
        errorCode: null,
        errorMessage: null,
      };
    },
  }),

  firebaseCheckReadiness: defineAction({
    description:
      "Probes the Firebase project's email/password sign-in from the server and reports ready, provider-disabled, or unreachable.",
    request: z.object({}),
    response: z.object({
      status: z.enum(["ready", "provider-disabled", "unreachable", "unknown"]),
    }),
    async handler(): Promise<{ status: "ready" | "provider-disabled" | "unreachable" | "unknown" }> {
      try {
        const r = await identityCall("accounts:signInWithPassword", {
          email: "readiness-probe@probe.example.com",
          password: "readiness-probe-password",
          returnSecureToken: true,
        });
        if (r.ok) return { status: "ready" };
        if (r.rawError === "PASSWORD_LOGIN_DISABLED" || r.rawError === "OPERATION_NOT_ALLOWED")
          return { status: "provider-disabled" };
        if (r.rawError) return { status: "ready" };
        return { status: "unknown" };
      } catch {
        return { status: "unreachable" };
      }
    },
  }),

  firebaseGetProgress: defineAction({
    description:
      "Reads the signed-in user's quiz progress document (quiz_users/{uid}) from Firestore via the server, using the user's own id token, and returns a per-question status summary.",
    request: z.object({
      idToken: z.string().min(1),
      refreshToken: z.string().min(1).optional(),
      uid: z.string().min(1),
    }),
    response: fbProgressResponse,
    async handler(_ctx, args): Promise<FbProgressResult> {
      try {
        const r = await getProgressWithRefresh(args.idToken, args.refreshToken, args.uid);
        if (r.errorCode === "unauthenticated")
          return {
            ok: false,
            cloud: null,
            idToken: null,
            refreshToken: null,
            errorCode: "unauthenticated",
            errorMessage: "ログインの有効期限が切れました。もう一度ログインしてください。",
          };
        if (r.errorCode)
          return {
            ok: false,
            cloud: null,
            idToken: null,
            refreshToken: null,
            errorCode: r.errorCode,
            errorMessage: "Firebaseから進行状況を読み込めませんでした。時間をおいてもう一度お試しください。",
          };
        const progress = r.exists && r.progress ? r.progress : defaultCloudProgress();
        return {
          ok: true,
          cloud: toCloudSummary(progress),
          idToken: r.idToken,
          refreshToken: r.refreshToken,
          errorCode: null,
          errorMessage: null,
        };
      } catch (e) {
        return {
          ok: false,
          cloud: null,
          idToken: null,
          refreshToken: null,
          errorCode: "network",
          errorMessage: `Firebaseから進行状況を読み込めませんでした。（${errDetail(e)}）`,
        };
      }
    },
  }),

  firebaseSaveAnswer: defineAction({
    description:
      "Records one answered quiz question into the signed-in user's Firestore progress document (quiz_users/{uid}) via the server, in the same shape the original quiz site writes, and returns the updated summary.",
    request: z.object({
      idToken: z.string().min(1),
      refreshToken: z.string().min(1).optional(),
      uid: z.string().min(1),
      record: fbRecordShape,
    }),
    response: fbProgressResponse,
    async handler(_ctx, args): Promise<FbProgressResult> {
      try {
        const got = await getProgressWithRefresh(args.idToken, args.refreshToken, args.uid);
        if (got.errorCode)
          return {
            ok: false,
            cloud: null,
            idToken: null,
            refreshToken: null,
            errorCode: got.errorCode,
            errorMessage:
              got.errorCode === "unauthenticated"
                ? "ログインの有効期限が切れました。もう一度ログインしてください。"
                : "Firebaseへの保存に失敗しました。",
          };
        let token = got.idToken ?? args.idToken;
        let newRefresh = got.refreshToken;
        const base: CloudProgressT =
          got.exists && got.progress
            ? (JSON.parse(JSON.stringify(got.progress)) as CloudProgressT)
            : defaultCloudProgress();
        if (!base.history) base.history = {};
        const record = args.record;
        base.history[record.quizId] = record;

        const today = jstDateStr();
        const logs = { ...((base.dailyLogs as Record<string, unknown[]>) ?? {}) };
        const dayLogs = [...(logs[today] ?? [])] as Record<string, unknown>[];
        dayLogs.push({
          quizId: record.quizId,
          category: record.category,
          isFullyCorrect: record.isFullyCorrect,
          answeredAt: record.answeredAt,
        });
        logs[today] = dayLogs;
        base.dailyLogs = logs;

        const activity = [
          ...((base.activityHistory as { date: string; count: number; correctCount: number }[]) ?? []),
        ];
        const todayEntry = {
          date: today,
          count: dayLogs.length,
          correctCount: dayLogs.filter((l) => l.isFullyCorrect).length,
        };
        const ai = activity.findIndex((a) => a.date === today);
        if (ai >= 0) activity[ai] = todayEntry;
        else activity.push(todayEntry);
        base.activityHistory = activity;

        const prevStreak = (base.streak as { current: number; lastActiveDate: string }) ?? {
          current: 0,
          lastActiveDate: "",
        };
        const streak = { ...prevStreak };
        if (streak.lastActiveDate !== today) {
          streak.current =
            streak.lastActiveDate === jstDateStr(-1) ? streak.current + 1 : 1;
          streak.lastActiveDate = today;
        }
        base.streak = streak;

        let saved = await firestorePutProgress(token, args.uid, base);
        if (!saved && args.refreshToken) {
          const refreshed = await refreshIdToken(args.refreshToken);
          if (refreshed) {
            token = refreshed.idToken;
            newRefresh = refreshed.refreshToken;
            saved = await firestorePutProgress(token, args.uid, base);
          }
        }
        if (!saved)
          return {
            ok: false,
            cloud: null,
            idToken: got.idToken,
            refreshToken: newRefresh,
            errorCode: "write-failed",
            errorMessage: "Firebaseへの保存に失敗しました。",
          };
        return {
          ok: true,
          cloud: toCloudSummary(base),
          idToken: got.idToken,
          refreshToken: newRefresh,
          errorCode: null,
          errorMessage: null,
        };
      } catch (e) {
        return {
          ok: false,
          cloud: null,
          idToken: null,
          refreshToken: null,
          errorCode: "network",
          errorMessage: `Firebaseへの保存に失敗しました。（${errDetail(e)}）`,
        };
      }
    },
  }),

  firebaseSaveSession: defineAction({
    description:
      "Writes the in-progress quiz session (progress.activeSession, the original site's ResumeSession shape) into the signed-in user's Firestore progress document via the server — used to create a session started in the dashboard, to advance any synced session as it is answered, or to clear it (session: null) when it finishes or is discarded. Returns the updated summary.",
    request: z.object({
      idToken: z.string().min(1),
      refreshToken: z.string().min(1).optional(),
      uid: z.string().min(1),
      session: z
        .object({
          mode: z.string().min(1).max(60),
          category: z.string().max(100).nullable().optional(),
          quizIds: z.array(z.string().min(1)).min(1).max(300),
          currentIndex: z.number().int().min(0).max(10000),
          answers: z.record(z.string(), z.array(z.string())),
          timestamp: z.string().max(100),
          mockDeadline: z.number().nullable().optional(),
          mockDurationSeconds: z.number().nullable().optional(),
        })
        .nullable(),
    }),
    response: fbProgressResponse,
    async handler(_ctx, args): Promise<FbProgressResult> {
      try {
        const got = await getProgressWithRefresh(args.idToken, args.refreshToken, args.uid);
        if (got.errorCode)
          return {
            ok: false,
            cloud: null,
            idToken: null,
            refreshToken: null,
            errorCode: got.errorCode,
            errorMessage:
              got.errorCode === "unauthenticated"
                ? "ログインの有効期限が切れました。もう一度ログインしてください。"
                : "Firebaseへのセッション保存に失敗しました。",
          };
        let token = got.idToken ?? args.idToken;
        let newRefresh = got.refreshToken;
        const base: CloudProgressT =
          got.exists && got.progress
            ? (JSON.parse(JSON.stringify(got.progress)) as CloudProgressT)
            : defaultCloudProgress();
        if (args.session === null) {
          base.activeSession = null;
        } else {
          const s: Record<string, unknown> = {
            mode: args.session.mode,
            quizIds: args.session.quizIds,
            currentIndex: args.session.currentIndex,
            answers: args.session.answers,
            timestamp: args.session.timestamp,
          };
          if (args.session.category) s.category = args.session.category;
          if (args.session.mockDeadline != null)
            s.mockDeadline = args.session.mockDeadline;
          if (args.session.mockDurationSeconds != null)
            s.mockDurationSeconds = args.session.mockDurationSeconds;
          base.activeSession = s;
        }
        base.sessionUpdatedAt = new Date().toISOString();

        // Session sync writes only the session fields (masked PATCH)
        // when the document already exists, instead of rewriting the
        // whole progress document on every step. A first write (no
        // document yet — the defaults must be stored too) and any
        // masked-write failure fall back to the full-document write.
        const attemptWrite = async (tok: string): Promise<boolean> => {
          if (got.exists) {
            const partial = await firestorePutSessionFields(
              tok,
              args.uid,
              base.activeSession,
              String(base.sessionUpdatedAt ?? ""),
            );
            if (partial) return true;
          }
          return firestorePutProgress(tok, args.uid, base);
        };
        let saved = await attemptWrite(token);
        if (!saved && args.refreshToken) {
          const refreshed = await refreshIdToken(args.refreshToken);
          if (refreshed) {
            token = refreshed.idToken;
            newRefresh = refreshed.refreshToken;
            saved = await attemptWrite(token);
          }
        }
        if (!saved)
          return {
            ok: false,
            cloud: null,
            idToken: got.idToken,
            refreshToken: newRefresh,
            errorCode: "write-failed",
            errorMessage: "Firebaseへのセッション保存に失敗しました。",
          };
        return {
          ok: true,
          cloud: toCloudSummary(base),
          idToken: got.idToken,
          refreshToken: newRefresh,
          errorCode: null,
          errorMessage: null,
        };
      } catch (e) {
        return {
          ok: false,
          cloud: null,
          idToken: null,
          refreshToken: null,
          errorCode: "network",
          errorMessage: `Firebaseへのセッション保存に失敗しました。（${errDetail(e)}）`,
        };
      }
    },
  }),
} satisfies ActionsModule;
