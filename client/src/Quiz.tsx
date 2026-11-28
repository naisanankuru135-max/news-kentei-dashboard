import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiRequest, type ApiResponse } from "./api";
import {
checkEmailPasswordReadiness,
currentSession,
fetchCloudProgress,
getSyncStatus,
loginWithEmail,
logoutFromFirebase,
recordCloudAnswer,
resetPassword,
retryPendingSync,
saveCloudSession,
signupWithEmail,
subscribeSyncStatus,
type AuthReadiness,
type CloudData,
type CloudSession,
type FirebaseSession,
type SyncStatusInfo,
} from "./firebaseSync";

type QuizHome = ApiResponse<typeof api, "getQuizHome">;
type Question = ApiResponse<typeof api, "getQuizQuestions">["questions"][number];

const QUIZ_URL = "https://naisanankuru135-max.github.io/quiz-master-app/";

const serif = { fontFamily: "var(--font-serif-jp)" } as const;

type Mode = "unattempted" | "review" | "random";
type Phase = "setup" | "playing" | "done";
type StatusMap = Record<string, "correct" | "wrong">;

const MODE_LABELS: { key: Mode; label: string; hint: string }[] = [
  { key: "unattempted", label: "未踏問題", hint: "まだ解いていない問題から出題" },
  { key: "review", label: "間違い復習", hint: "間違えた問題だけ出題" },
  { key: "random", label: "ランダム", hint: "全問からランダムに出題" },
];

const COUNTS = [10, 20, 45];

// Labels for the session modes stored in Firestore's activeSession
// (the original site's QuizMode values, plus "random" — see
// cloudModeFor), used when offering to resume an unfinished session.
const CLOUD_MODE_LABELS: Record<string, string> = {
  daily30: "今日の30問",
  unattempted: "未踏問題",
  mockTest: "実力テスト",
  reviewWeak: "苦手克服",
  category: "カテゴリ別",
  random: "ランダム",
  spacedRepetition: "忘却曲線復習",
  dailyHistory: "日別履歴の再演習",
  dictionarySearch: "辞書からの演習",
  bookmark: "ブックマーク演習",
};

// Maps a session started in this dashboard (mode + field filter) onto
// the original site's QuizMode vocabulary for activeSession. This is
// safe because the site resumes purely from quizIds / currentIndex /
// answers, and only mockTest and daily30 receive special handling
// there (timer / daily-completion bookkeeping) — none of the labels
// below trigger it. 未踏問題 → unattempted and 間違い復習 →
// reviewWeak are the site's own equivalents; a category-filtered
// random draw is exactly the site's category mode; an all-field
// random draw has no site equivalent, so it is stored as "random",
// which the site treats with its default branches (its resume banner
// shows the raw mode string, and resuming works off quizIds).
function cloudModeFor(m: Mode, f: string): string {
  if (m === "unattempted") return "unattempted";
  if (m === "review") return "reviewWeak";
  return f === "all" ? "random" : "category";
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j] as T;
    a[j] = tmp as T;
  }
  return a;
}

function buildPool(
  idsByCategory: Record<string, string[]>,
  statusById: StatusMap,
  field: string,
  mode: Mode,
): string[] {
  const ids =
    field === "all"
      ? Object.values(idsByCategory).flat()
      : (idsByCategory[field] ?? []);
  if (mode === "unattempted")
    return ids.filter((id) => statusById[id] === undefined);
  if (mode === "review")
    return ids.filter((id) => statusById[id] === "wrong");
  return ids;
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function formatCloudDate(iso: string): string {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = ["日", "月", "火", "水", "木", "金", "土"][dt.getDay()] ?? "";
  return `${m}月${d}日（${wd}）`;
}

interface SessionResult {
  question: Question;
  selected: string[];
  correct: boolean;
}

export function QuizSection() {
  const queryClient = useQueryClient();
  const home = useQuery({
    queryKey: ["quizHome"],
    queryFn: () => api.getQuizHome({}),
  });

  // ── Firebase sign-in / cloud progress ──────────────────────────
  const [fbUser, setFbUser] = useState<FirebaseSession | null>(null);
  const [fbReady, setFbReady] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [fbError, setFbError] = useState<string | null>(null);
  const [fbNotice, setFbNotice] = useState<string | null>(null);
  const [cloud, setCloud] = useState<CloudData | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<"checking" | AuthReadiness>(
    "checking",
  );
  const [syncInfo, setSyncInfo] = useState<SyncStatusInfo>(() =>
    getSyncStatus(),
  );
  useEffect(() => subscribeSyncStatus(setSyncInfo), []);
  const readinessRun = useRef(0);

  async function refreshReadiness() {
    const run = ++readinessRun.current;
    setReadiness("checking");
    const r = await checkEmailPasswordReadiness();
    if (readinessRun.current === run) setReadiness(r);
  }

  // Live-check the Firebase project's email/password readiness while
  // signed out, so a disabled provider is named up front instead of
  // surfacing as a misleading "connection failed" error after a login
  // attempt.
  useEffect(() => {
    if (!fbReady || fbUser) return;
    void refreshReadiness();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fbReady, fbUser]);

  // Session is restored from local storage (kept by firebaseSync);
  // cloud progress is fetched through the server BFF.
  useEffect(() => {
    const s = currentSession();
    setFbUser(s);
    setFbReady(true);
    if (!s) setCloud(null);
  }, []);

  useEffect(() => {
    if (!fbUser) return;
    setCloudError(null);
    let cancelled = false;
    fetchCloudProgress()
      .then((data) => {
        if (!cancelled) setCloud(data);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setCloudError(
            err instanceof Error
              ? err.message
              : "Firebaseから進行状況を読み込めませんでした。",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [fbUser]);

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setFbError(null);
    setFbNotice(null);
    const email = authEmail.trim();
    if (!email) {
      setFbError("メールアドレスを入力してください。");
      return;
    }
    if (authPassword.length < 6) {
      setFbError("パスワードは6文字以上で入力してください。");
      return;
    }
    setLoginBusy(true);
    try {
      const session =
        authMode === "login"
          ? await loginWithEmail(email, authPassword)
          : await signupWithEmail(email, authPassword);
      setFbUser(session);
      setAuthPassword("");
    } catch (err) {
      setFbError(
        err instanceof Error
          ? err.message
          : authMode === "login"
            ? "ログインに失敗しました。"
            : "登録に失敗しました。",
      );
      void refreshReadiness();
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleResetPassword() {
    setFbError(null);
    setFbNotice(null);
    const email = authEmail.trim();
    if (!email) {
      setFbError(
        "先にメールアドレスを入力してください。そのアドレス宛にパスワード設定メールを送ります。",
      );
      return;
    }
    setResetBusy(true);
    try {
      await resetPassword(email);
      setFbNotice(
        `${email} 宛にパスワード設定メールを送りました。メール内のリンクからパスワードを設定すると、ここでそのパスワードでログインできます。元のサイトで使っているGoogleアカウントと同じメールアドレスなら、アカウント（uid）も進行状況もそのまま引き継がれます。`,
      );
    } catch (err) {
      setFbError(
        err instanceof Error
          ? err.message
          : "パスワード設定メールの送信に失敗しました。",
      );
      void refreshReadiness();
    } finally {
      setResetBusy(false);
    }
  }

  // ── Effective per-question status (Firebase wins when signed in) ──
  const homeData = home.data;
  const effectiveStatus: StatusMap = useMemo(() => {
    if (!homeData) return {};
    if (fbUser && cloud) return { ...homeData.statusById, ...cloud.statusById };
    return homeData.statusById;
  }, [homeData, fbUser, cloud]);

  const effectiveCategories = useMemo(() => {
    if (!homeData) return [];
    return homeData.categories.map((c) => {
      const ids = homeData.idsByCategory[c.name] ?? [];
      let attempted = 0;
      let correct = 0;
      for (const id of ids) {
        const s = effectiveStatus[id];
        if (s) {
          attempted += 1;
          if (s === "correct") correct += 1;
        }
      }
      return { name: c.name, total: c.total, attempted, correct };
    });
  }, [homeData, effectiveStatus]);

  // Mirror Firebase status into the artifact's own record so the
  // progress stays visible here even after signing out.
  const importStatus = useMutation({
    mutationFn: (entries: { questionId: string; status: "correct" | "wrong" }[]) =>
      api.importQuizStatus({ entries }),
    onSuccess: (data) => queryClient.setQueryData(["quizHome"], data),
  });
  const lastImportKey = useRef<string>("");
  useEffect(() => {
    if (!fbUser || !cloud || !homeData) return;
    const entries: { questionId: string; status: "correct" | "wrong" }[] = [];
    for (const [id, status] of Object.entries(cloud.statusById)) {
      if (homeData.statusById[id] !== status)
        entries.push({ questionId: id, status });
    }
    if (entries.length === 0) return;
    const key = entries
      .map((e) => `${e.questionId}:${e.status}`)
      .sort()
      .join(",");
    if (key === lastImportKey.current) return;
    lastImportKey.current = key;
    importStatus.mutate(entries);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fbUser, cloud, homeData]);

  // ── Quiz session ───────────────────────────────────────────────
  const [phase, setPhase] = useState<Phase>("setup");
  const [field, setField] = useState<string>("all");
  const [mode, setMode] = useState<Mode>("unattempted");
  const [count, setCount] = useState<number>(10);

  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [results, setResults] = useState<SessionResult[]>([]);

  // ── Session mirrored to Firestore's activeSession ──────────
  // Set both for sessions resumed from the cloud and for sessions
  // started here while signed in: while it is set, every answer /
  // advance / quit is written back to Firestore, so the session can
  // be picked up again either here or on the original site.
  const [activeCloudSession, setActiveCloudSession] =
    useState<CloudSession | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [discardBusy, setDiscardBusy] = useState(false);

  // ── Session mirrored into the space's own record ───────────
  // Same session state as the Firestore activeSession, plus the
  // not-yet-submitted selection on the current question, saved into
  // this dashboard's own DB on every change (start / resume / select /
  // answer / advance / quit) so the current state can be read back
  // from the space's data (getCurrentSession). Runs whether signed in
  // to Firebase or not; failures are silent because the quiz itself
  // and the Firebase sync do not depend on this mirror.
  const [sessionStartedAt, setSessionStartedAt] = useState<string | null>(
    null,
  );
  const localMirror = useMutation({
    mutationFn: (
      session: ApiRequest<typeof api, "saveCurrentSession">["session"],
    ) => api.saveCurrentSession({ session }),
  });
  const mirrorLocal = useRef(localMirror.mutate);
  mirrorLocal.current = localMirror.mutate;

  function pushLocalMirror(
    s: CloudSession,
    startedAt: string,
    idx: number,
    pending: string[],
    pendingQid: string | null,
  ) {
    mirrorLocal.current({
      mode: s.mode,
      category: s.category ?? null,
      quizIds: s.quizIds,
      currentIndex: idx,
      answers: s.answers,
      pendingSelection: pending,
      pendingQuestionId: pendingQid,
      startedAt,
    });
  }

  function clearLocalMirror() {
    mirrorLocal.current(null);
  }

  const resumeSession = useMutation({
    mutationFn: async (s: CloudSession) => {
      // getQuizQuestions accepts at most 100 ids per call.
      const all: Question[] = [];
      for (let i = 0; i < s.quizIds.length; i += 100) {
        const d = await api.getQuizQuestions({
          ids: s.quizIds.slice(i, i + 100),
        });
        all.push(...d.questions);
      }
      return all;
    },
    onSuccess: (qs, s) => {
      if (qs.length === 0) {
        setResumeError(
          "このセッションの問題を読み込めませんでした。問題データが更新された可能性があります。",
        );
        return;
      }
      setResumeError(null);
      const prior: SessionResult[] = [];
      for (const q of qs) {
        const ans = s.answers[q.id];
        if (ans)
          prior.push({
            question: q,
            selected: [...ans],
            correct: sameSet(ans, q.correctAnswers),
          });
      }
      const startIndex = Math.min(s.currentIndex, qs.length - 1);
      const currentQ = qs[startIndex];
      const currentAns = currentQ ? s.answers[currentQ.id] : undefined;
      setQuestions(qs);
      setResults(prior);
      setIndex(startIndex);
      setSelected(currentAns ? [...currentAns] : []);
      setRevealed(Boolean(currentAns));
      setActiveCloudSession(s);
      setSessionStartedAt(s.timestamp);
      // Mirror the resumed session into the space's own record too.
      // The current question counts as "pending" only while it is
      // unanswered and unrevealed; an already-answered current
      // question is part of the confirmed answers, not a pending
      // selection.
      pushLocalMirror(
        s,
        s.timestamp,
        startIndex,
        [],
        currentQ && !currentAns ? currentQ.id : null,
      );
      setPhase("playing");
    },
    onError: () =>
      setResumeError("セッションの問題を読み込めませんでした。もう一度お試しください。"),
  });

  function persistCloudSession(next: CloudSession | null) {
    if (!fbUser) return;
    // Session-save failures no longer raise a fixed error banner:
    // saveCloudSession buffers the unsent state and retries it
    // silently in the background (next write / timer), so a
    // transient drop self-heals. Only a dead login still rejects,
    // which the sign-in panel already reflects.
    void saveCloudSession(next, (data) => setCloud(data)).catch(() => {});
  }

  function handleDiscardCloudSession() {
    setDiscardBusy(true);
    clearLocalMirror();
    // Same silent-retry path as persistCloudSession: a transient
    // failure keeps the clear buffered and resends it automatically.
    saveCloudSession(null, (data) => setCloud(data))
      .catch(() => {})
      .finally(() => setDiscardBusy(false));
  }

  const startSession = useMutation({
    mutationFn: (v: { ids: string[]; mode: Mode; field: string }) =>
      api.getQuizQuestions({ ids: v.ids }),
    onSuccess: (data, v) => {
      setQuestions(data.questions);
      setIndex(0);
      setSelected([]);
      setRevealed(false);
      setResults([]);
      setPhase("playing");
      // Mirror the new session into Firestore's activeSession from
      // the start (like the original site does on session start), so
      // leaving mid-way — here or there — keeps it resumable on both.
      // Starting a session replaces any session previously left
      // unfinished in the cloud, same as the original site's
      // overwrite-on-start. While signed out this only tracks the
      // session locally; persistCloudSession is a no-op then, and
      // syncing begins with the next write after sign-in.
      if (data.questions.length > 0) {
        const session: CloudSession = {
          mode: cloudModeFor(v.mode, v.field),
          category: v.field === "all" ? null : v.field,
          quizIds: data.questions.map((q) => q.id),
          currentIndex: 0,
          answers: {},
          timestamp: new Date().toISOString(),
          mockDeadline: null,
          mockDurationSeconds: null,
        };
        setActiveCloudSession(session);
        persistCloudSession(session);
        // The same state also goes into the space's own record from
        // the start (this one runs even while signed out).
        setSessionStartedAt(session.timestamp);
        pushLocalMirror(
          session,
          session.timestamp,
          0,
          [],
          data.questions[0]?.id ?? null,
        );
      }
    },
  });

  const recordAnswer = useMutation({
    mutationFn: (v: { questionId: string; correct: boolean }) =>
      api.recordQuizAnswer(v),
    onSuccess: (data) =>
      queryClient.setQueryData(["quizHome"], data),
  });

  const pool = homeData
    ? buildPool(homeData.idsByCategory, effectiveStatus, field, mode)
    : [];
  const current = questions[index];
  const currentIsMulti = (current?.correctAnswers.length ?? 0) > 1;
  const sessionCorrect = results.filter((r) => r.correct).length;

  // Starting a session replaces the cloud's activeSession, so when an
  // unfinished session with answers is still stored there, ask first
  // (inline — this frame has no confirm dialog), like the original
  // site does before overwriting an in-progress session.
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  useEffect(() => {
    setConfirmOverwrite(false);
  }, [field, mode, count]);

  function handleStart() {
    if (!homeData || pool.length === 0) return;
    const existing = cloud?.activeSession;
    if (
      fbUser &&
      existing &&
      Object.keys(existing.answers).length > 0 &&
      !confirmOverwrite
    ) {
      setConfirmOverwrite(true);
      return;
    }
    setConfirmOverwrite(false);
    const picked = shuffle(pool).slice(0, Math.min(count, pool.length));
    startSession.mutate({ ids: picked, mode, field });
  }

  function toggleOption(key: string) {
    if (revealed || !current) return;
    const alreadySelected = selected.includes(key);
    const next = currentIsMulti
      ? alreadySelected
        ? selected.filter((k) => k !== key)
        : [...selected, key]
      : alreadySelected
        ? []
        : [key];
    setSelected(next);
    // The not-yet-submitted selection is mirrored on every change,
    // so the current in-progress choice is part of the saved state
    // even before the answer is confirmed.
    if (activeCloudSession && sessionStartedAt) {
      pushLocalMirror(
        activeCloudSession,
        sessionStartedAt,
        index,
        next,
        current.id,
      );
    }
  }

  function handleAnswer() {
    if (!current || selected.length === 0 || revealed) return;
    const correct = sameSet(selected, current.correctAnswers);
    setResults((prev) => [
      ...prev,
      { question: current, selected: [...selected], correct },
    ]);
    setRevealed(true);
    recordAnswer.mutate({ questionId: current.id, correct });
    if (fbUser) {
      const correctHits = selected.filter((a) =>
        current.correctAnswers.includes(a),
      ).length;
      const incorrectHits = selected.length - correctHits;
      const score = Math.max(
        0,
        Math.min(
          1,
          (correctHits - incorrectHits) / current.correctAnswers.length,
        ),
      );
      recordCloudAnswer(
        {
          quizId: current.id,
          category: current.category,
          userAnswers: [...selected],
          correctAnswers: [...current.correctAnswers],
          isFullyCorrect: correct,
          score,
          answeredAt: new Date().toISOString(),
        },
        (data) => setCloud(data),
      )
        .then(() => setSaveError(null))
        .catch(() =>
          setSaveError(
            "Firebaseへの保存に失敗しました。この端末の記録には残っています。",
          ),
        );
    }
    if (activeCloudSession) {
      const updated: CloudSession = {
        ...activeCloudSession,
        answers: {
          ...activeCloudSession.answers,
          [current.id]: [...selected],
        },
        currentIndex: index,
        timestamp: new Date().toISOString(),
      };
      setActiveCloudSession(updated);
      persistCloudSession(updated);
      if (sessionStartedAt) {
        // The selection is now a confirmed answer: it moves into
        // answers and the pending selection clears.
        pushLocalMirror(updated, sessionStartedAt, index, [], null);
      }
    }
  }

  function handleNext() {
    if (index + 1 >= questions.length) {
      setPhase("done");
      // A synced session that reaches the end is finished: clear it
      // from Firebase so neither side offers it for resume anymore.
      if (activeCloudSession) {
        setActiveCloudSession(null);
        persistCloudSession(null);
      }
      // Finished sessions also leave the space's own current-state
      // record (getCurrentSession returns "no session" again).
      clearLocalMirror();
      setSessionStartedAt(null);
    } else {
      setIndex(index + 1);
      setSelected([]);
      setRevealed(false);
      if (activeCloudSession) {
        const updated: CloudSession = {
          ...activeCloudSession,
          currentIndex: index + 1,
          timestamp: new Date().toISOString(),
        };
        setActiveCloudSession(updated);
        persistCloudSession(updated);
        if (sessionStartedAt) {
          pushLocalMirror(
            updated,
            sessionStartedAt,
            index + 1,
            [],
            questions[index + 1]?.id ?? null,
          );
        }
      }
    }
  }

  function backToSetup() {
    // Quitting mid-way through a synced session keeps it resumable:
    // save the current position back to Firebase (the original site's
    // quit behavior), so it can be picked up again here or there.
    // The space's own mirror is updated the same way — including any
    // selection made on the current question but not yet submitted —
    // while finishing (from the results screen) clears it instead.
    if (activeCloudSession) {
      const leaving: CloudSession = {
        ...activeCloudSession,
        currentIndex: index,
        timestamp: new Date().toISOString(),
      };
      persistCloudSession(leaving);
      if (phase === "done") {
        clearLocalMirror();
        setSessionStartedAt(null);
      } else if (sessionStartedAt) {
        pushLocalMirror(
          leaving,
          sessionStartedAt,
          index,
          revealed ? [] : selected,
          !revealed && current ? current.id : null,
        );
      }
      setActiveCloudSession(null);
    }
    setPhase("setup");
    setQuestions([]);
    setResults([]);
    setIndex(0);
    setSelected([]);
    setRevealed(false);
    void home.refetch();
  }

  return (
    <section className="border-b border-[var(--border)] py-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 style={serif} className="text-xl font-bold">
          クイズで演習
        </h2>
        <a
          href={QUIZ_URL}
          target="_blank"
          rel="noreferrer"
          className="text-sm text-[var(--dim)] underline"
        >
          元のクイズサイト ↗
        </a>
      </div>

      {/* ── Firebase account / sync status ─────────────────── */}
      <div className="mb-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        {!fbReady ? (
          <p className="text-sm text-[var(--dim)]">
            Firebaseのログイン状態を確認しています…
          </p>
        ) : fbUser ? (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">
                <span className="font-semibold">
                  {fbUser.email ?? "ログイン中"}
                </span>
                <span className="text-[var(--dim)]">
                  {" "}
                  でログイン中（Firebaseと同期）
                </span>
              </p>
              <button
                type="button"
                onClick={() => {
                  logoutFromFirebase();
                  setFbUser(null);
                  setCloud(null);
                }}
                className="min-h-[40px] rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm"
              >
                ログアウト
              </button>
            </div>
            <p className="mt-2 text-sm tabular-nums text-[var(--dim)]">
              {cloud
                ? `Firebase保存済み：解答 ${cloud.answeredCount}問 ・ 正解 ${cloud.correctCount}問${cloud.streakCurrent != null ? ` ・ 連続学習 ${cloud.streakCurrent}日` : ""}。ここでの回答も元のサイトと同じ場所に保存されます。`
                : "Firebaseから進行状況を読み込んでいます…"}
            </p>
            <p
              role="status"
              aria-label="Firebase同期状態"
              className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--dim)]"
            >
              <span
                aria-hidden="true"
                className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                  syncInfo.state === "synced"
                    ? "bg-emerald-600"
                    : syncInfo.state === "pending"
                      ? "bg-amber-500"
                      : syncInfo.state === "error"
                        ? "bg-[var(--accent)]"
                        : "bg-[var(--border)]"
                }`}
              />
              {syncInfo.state === "synced" && <span>同期済み</span>}
              {syncInfo.state === "pending" && (
                <span>
                  同期待ち（再送中）
                  {syncInfo.pendingCount > 0
                    ? ` ・ 未送信 ${syncInfo.pendingCount}件`
                    : ""}
                </span>
              )}
              {syncInfo.state === "error" && (
                <>
                  <span>
                    同期できていません
                    {syncInfo.pendingCount > 0
                      ? ` ・ 未送信 ${syncInfo.pendingCount}件が残っています`
                      : ""}
                  </span>
                  {syncInfo.pendingCount > 0 && (
                    <button
                      type="button"
                      onClick={() => retryPendingSync()}
                      className="min-h-[32px] rounded-[var(--radius)] border border-[var(--border)] px-2 text-xs underline"
                    >
                      再送する
                    </button>
                  )}
                </>
              )}
              {syncInfo.state === "idle" && <span>同期状態を確認中</span>}
              {syncInfo.state === "pending" && syncInfo.pendingCount > 0 && (
                <button
                  type="button"
                  onClick={() => retryPendingSync()}
                  className="min-h-[32px] rounded-[var(--radius)] border border-[var(--border)] px-2 text-xs underline"
                >
                  今すぐ再送
                </button>
              )}
            </p>
            {cloudError && (
              <p className="mt-2 text-sm text-[var(--accent)]">{cloudError}</p>
            )}
            {saveError && (
              <p className="mt-2 text-sm text-[var(--accent)]">{saveError}</p>
            )}
            {cloud && cloud.mockHistory.length > 0 && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                <h3 className="mb-1 text-sm font-semibold text-[var(--dim)]">
                  元のサイトの模試履歴（Firebase）
                </h3>
                <ul className="divide-y divide-[var(--border)]">
                  {cloud.mockHistory.slice(0, 5).map((m) => (
                    <li
                      key={m.id}
                      className="flex items-baseline justify-between py-1.5 text-sm"
                    >
                      <span>{formatCloudDate(m.date)}</span>
                      <span className="tabular-nums">
                        {m.score} / {m.total}点 ・ {Math.round(m.accuracy)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <div>
            <p className="text-sm leading-relaxed">
              メールアドレスとパスワードでログインすると、元のクイズサイトと同じ進行状況（解いた問題・正誤）がここにも反映され、ここでの回答もFirebaseに保存されます。ポップアップを使わない方式なので、この画面の中から直接ログインできます。
            </p>

            {readiness === "provider-disabled" ? (
              <div className="mt-3 rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--accent-soft)] p-3">
                <p className="text-sm font-semibold">
                  Firebase側の設定がまだ終わっていません
                </p>
                <p className="mt-1 text-sm leading-relaxed">
                  いまの状態では、メールアドレスとパスワードが正しくてもログインできません。原因は通信ではなく、Firebaseプロジェクト側で「メール/パスワード」ログインが有効になっていないことです。
                </p>
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed">
                  <li>
                    Firebaseコンソールでプロジェクト「quiz-master-naisanankuru」を開く
                  </li>
                  <li>Authentication → Sign-in method を開く</li>
                  <li>「メール/パスワード」を有効にして保存する</li>
                </ol>
                <p className="mt-2 text-sm leading-relaxed">
                  有効化できたら、下のボタンで状態を確認してください。その後はこの画面からログインできます。有効化までは、ログインなしでクイズを解けます（記録はこのダッシュボード内に残ります）。
                </p>
                <button
                  type="button"
                  onClick={() => void refreshReadiness()}
                  className="mt-2 min-h-[44px] rounded-[var(--radius)] border border-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent)]"
                >
                  有効化したので再確認する
                </button>
              </div>
            ) : readiness === "checking" ? (
              <p className="mt-3 text-sm text-[var(--dim)]">
                Firebase側のログイン設定を確認しています…
              </p>
            ) : readiness === "unreachable" ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <p className="text-sm text-[var(--dim)]">
                  Firebaseに接続できませんでした。通信環境を確認してください。
                </p>
                <button
                  type="button"
                  onClick={() => void refreshReadiness()}
                  className="min-h-[40px] rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm"
                >
                  再確認
                </button>
              </div>
            ) : null}

            <div
              className="mt-3 grid grid-cols-2 gap-2"
              role="group"
              aria-label="ログイン方法の切り替え"
            >
              <button
                type="button"
                aria-pressed={authMode === "login"}
                onClick={() => {
                  setAuthMode("login");
                  setFbError(null);
                  setFbNotice(null);
                }}
                className={`min-h-[44px] rounded-[var(--radius)] border px-3 text-sm ${
                  authMode === "login"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                    : "border-[var(--border)]"
                }`}
              >
                ログイン
              </button>
              <button
                type="button"
                aria-pressed={authMode === "signup"}
                onClick={() => {
                  setAuthMode("signup");
                  setFbError(null);
                  setFbNotice(null);
                }}
                className={`min-h-[44px] rounded-[var(--radius)] border px-3 text-sm ${
                  authMode === "signup"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                    : "border-[var(--border)]"
                }`}
              >
                新規登録
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="mt-3 space-y-3">
              <div>
                <label
                  htmlFor="fb-auth-email"
                  className="mb-1 block text-sm text-[var(--dim)]"
                >
                  メールアドレス
                </label>
                <input
                  id="fb-auth-email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="元のサイトで使っているメールアドレス"
                  className="min-h-[48px] w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
                  required
                />
              </div>
              <div>
                <label
                  htmlFor="fb-auth-password"
                  className="mb-1 block text-sm text-[var(--dim)]"
                >
                  パスワード（6文字以上）
                </label>
                <div className="flex gap-2">
                  <input
                    id="fb-auth-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={
                      authMode === "login"
                        ? "current-password"
                        : "new-password"
                    }
                    value={authPassword}
                    onChange={(e) => setAuthPassword(e.target.value)}
                    className="min-h-[48px] min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
                    required
                  />
                  <button
                    type="button"
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((v) => !v)}
                    className="min-h-[48px] shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm"
                  >
                    {showPassword ? "隠す" : "表示"}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={loginBusy}
                className="min-h-[48px] w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white disabled:opacity-50"
              >
                {loginBusy
                  ? authMode === "login"
                    ? "ログインしています…"
                    : "登録しています…"
                  : authMode === "login"
                    ? "メールでログイン"
                    : "この内容で登録する"}
              </button>
            </form>

            {authMode === "login" && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                <p className="text-sm leading-relaxed">
                  まだパスワードを設定していない場合（これまでGoogleログインだけ使っていた場合）は、上の欄に
                  <span className="font-semibold">
                    元のサイトで使っているGoogleアカウントと同じメールアドレス
                  </span>
                  を入力して、下のボタンを押してください。パスワード設定メールが届くので、リンク先でパスワードを作れば、同じアカウント・同じ進行状況のままログインできるようになります。パスワードを忘れたときも同じです。
                </p>
                <button
                  type="button"
                  onClick={handleResetPassword}
                  disabled={resetBusy}
                  className="mt-2 min-h-[48px] w-full rounded-[var(--radius)] border border-[var(--accent)] px-4 font-semibold text-[var(--accent)] disabled:opacity-50"
                >
                  {resetBusy
                    ? "送信しています…"
                    : "パスワードを設定／再設定する（メールを送る）"}
                </button>
              </div>
            )}

            {authMode === "signup" && (
              <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
                新規登録は新しいアカウントを作ります。元のサイトの進行状況を引き継ぎたい場合は新規登録ではなく、「ログイン」側で同じメールアドレス宛にパスワード設定メールを送ってください。
              </p>
            )}

            <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
              ログインしなくてもクイズは解けますが、その場合の記録はこのダッシュボード内にだけ残ります。
            </p>
            {fbNotice && (
              <p
                role="status"
                className="mt-2 text-sm leading-relaxed text-[var(--text)]"
              >
                {fbNotice}
              </p>
            )}
            {fbError && (
              <p className="mt-2 text-sm leading-relaxed text-[var(--accent)]">
                {fbError}
              </p>
            )}
          </div>
        )}
      </div>

      {home.isPending && <p className="text-[var(--dim)]">読み込んでいます…</p>}
      {home.error && (
        <div>
          <p className="text-[var(--accent)]">
            クイズを読み込めませんでした。
          </p>
          <button
            type="button"
            onClick={() => home.refetch()}
            className="mt-2 min-h-[44px] rounded-[var(--radius)] border border-[var(--border)] px-4"
          >
            もう一度読み込む
          </button>
        </div>
      )}

      {homeData && phase === "setup" && (
        <div className="space-y-5">
          {fbUser && cloud?.activeSession && (
            <div className="rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--accent-soft)] p-4">
              <h3 className="font-semibold">中断中のセッションがあります</h3>
              <p className="mt-1 text-sm leading-relaxed">
                解きかけのセッションです（ここで始めたものも、元のクイズサイトで始めたものも、どちらでも続きから再開できます）。
                {CLOUD_MODE_LABELS[cloud.activeSession.mode] ??
                  cloud.activeSession.mode}
                {cloud.activeSession.category
                  ? `（${cloud.activeSession.category}）`
                  : ""}
                ・ 全{cloud.activeSession.quizIds.length}問中{" "}
                {Object.keys(cloud.activeSession.answers).length}
                問解答済み ・ 次は
                {Math.min(
                  cloud.activeSession.currentIndex + 1,
                  cloud.activeSession.quizIds.length,
                )}
                問目から
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  disabled={resumeSession.isPending}
                  onClick={() => {
                    if (cloud.activeSession)
                      resumeSession.mutate(cloud.activeSession);
                  }}
                  className="min-h-[48px] flex-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white disabled:opacity-50"
                >
                  {resumeSession.isPending
                    ? "読み込んでいます…"
                    : "続きから再開する"}
                </button>
                <button
                  type="button"
                  disabled={discardBusy}
                  onClick={handleDiscardCloudSession}
                  className="min-h-[48px] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 text-sm disabled:opacity-50"
                >
                  破棄する
                </button>
              </div>
              {resumeError && (
                <p className="mt-2 text-sm text-[var(--accent)]">
                  {resumeError}
                </p>
              )}
            </div>
          )}
          <p className="text-sm tabular-nums text-[var(--dim)]">
            全{homeData.totalQuestions}問 ・ 解答済み{" "}
            {effectiveCategories.reduce((s, c) => s + c.attempted, 0)}問 ・
            正解 {effectiveCategories.reduce((s, c) => s + c.correct, 0)}問
            {fbUser && cloud ? "（Firebase同期を含む）" : ""}
          </p>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-[var(--dim)]">
              分野
            </h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={field === "all"}
                onClick={() => setField("all")}
                className={`min-h-[44px] rounded-[var(--radius)] border px-3 text-sm ${
                  field === "all"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                    : "border-[var(--border)]"
                }`}
              >
                全分野（{homeData.totalQuestions}）
              </button>
              {effectiveCategories.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  aria-pressed={field === c.name}
                  onClick={() => setField(c.name)}
                  className={`min-h-[44px] rounded-[var(--radius)] border px-3 text-sm ${
                    field === c.name
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                      : "border-[var(--border)]"
                  }`}
                >
                  {c.name}（{c.attempted}/{c.total}）
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-[var(--dim)]">
              出題のしかた
            </h3>
            <div className="flex flex-wrap gap-2">
              {MODE_LABELS.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={mode === m.key}
                  onClick={() => setMode(m.key)}
                  className={`min-h-[44px] rounded-[var(--radius)] border px-3 text-sm ${
                    mode === m.key
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                      : "border-[var(--border)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {MODE_LABELS.find((m) => m.key === mode)?.hint}
              {mode === "review" && pool.length === 0 && (
                <>（いまは間違えた問題がありません）</>
              )}
              {mode === "unattempted" && pool.length === 0 && (
                <>（未踏問題はもうありません）</>
              )}
            </p>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-[var(--dim)]">
              問題数
            </h3>
            <div className="flex gap-2">
              {COUNTS.map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={count === n}
                  onClick={() => setCount(n)}
                  className={`min-h-[44px] rounded-[var(--radius)] border px-4 text-sm ${
                    count === n
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                      : "border-[var(--border)]"
                  }`}
                >
                  {n}問
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={handleStart}
            disabled={pool.length === 0 || startSession.isPending}
            className="min-h-[48px] w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 text-base font-semibold text-white disabled:opacity-50"
          >
            {startSession.isPending
              ? "読み込んでいます…"
              : `${Math.min(count, pool.length)}問ではじめる`}
          </button>
          {confirmOverwrite && cloud?.activeSession && (
            <div className="rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--accent-soft)] p-4">
              <p className="text-sm leading-relaxed">
                中断中のセッション（
                {CLOUD_MODE_LABELS[cloud.activeSession.mode] ??
                  cloud.activeSession.mode}
                ・{Object.keys(cloud.activeSession.answers).length}
                問解答済み）が残っています。新しく始めると、そのセッションは破棄されます。
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={handleStart}
                  disabled={startSession.isPending}
                  className="min-h-[48px] flex-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white disabled:opacity-50"
                >
                  破棄して新しく始める
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmOverwrite(false)}
                  className="min-h-[48px] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 text-sm"
                >
                  やめる
                </button>
              </div>
            </div>
          )}
          {startSession.error && (
            <p className="text-sm text-[var(--accent)]">
              問題を読み込めませんでした。もう一度お試しください。
            </p>
          )}
        </div>
      )}

      {phase === "playing" && current && (
        <div>
          <div className="mb-2 flex items-baseline justify-between text-sm text-[var(--dim)]">
            <span className="tabular-nums">
              {index + 1} / {questions.length}問目 ・ 正解 {sessionCorrect}問
            </span>
            <span>
              {current.category} ・ {current.sourceSection}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--border)]">
            <div
              className="h-full bg-[var(--accent)] transition-[width] duration-300"
              style={{
                width: `${((index + (revealed ? 1 : 0)) / questions.length) * 100}%`,
              }}
            />
          </div>

          <p className="mt-4 whitespace-pre-wrap text-base leading-relaxed">
            {current.question}
          </p>
          {!revealed && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              {currentIsMulti
                ? "当てはまるものをすべて選んでください（複数選択）。選んだものをもう一度押すと外せます。"
                : "選んだものをもう一度押すと選択を外せます。"}
            </p>
          )}

          <div className="mt-4 space-y-2">
            {current.options.map((opt) => {
              const isSelected = selected.includes(opt.key);
              const isCorrect = current.correctAnswers.includes(opt.key);
              let cls =
                "border-[var(--border)] bg-[var(--surface)]";
              if (revealed && isCorrect)
                cls =
                  "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold";
              else if (revealed && isSelected && !isCorrect)
                cls = "border-[var(--accent)] opacity-70";
              else if (!revealed && isSelected)
                cls = "border-[var(--accent)] bg-[var(--accent-soft)]";
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={revealed}
                  onClick={() => toggleOption(opt.key)}
                  className={`flex min-h-[48px] w-full items-start gap-3 rounded-[var(--radius)] border px-3 py-3 text-left text-base ${cls}`}
                >
                  <span className="font-bold tabular-nums">{opt.key}</span>
                  <span className="flex-1">{opt.text}</span>
                  {revealed && isCorrect && (
                    <span className="font-bold text-[var(--accent)]">○</span>
                  )}
                  {revealed && isSelected && !isCorrect && (
                    <span className="font-bold">×</span>
                  )}
                </button>
              );
            })}
          </div>

          {!revealed ? (
            <button
              type="button"
              onClick={handleAnswer}
              disabled={selected.length === 0}
              className="mt-4 min-h-[48px] w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white disabled:opacity-50"
            >
              回答する
            </button>
          ) : (
            <div className="mt-4">
              <p
                style={serif}
                className="text-2xl font-bold"
                role="status"
              >
                {results[results.length - 1]?.correct ? (
                  <span className="text-[var(--accent)]">正解！</span>
                ) : (
                  "不正解"
                )}
              </p>
              <p className="mt-1 text-sm text-[var(--dim)]">
                正解：{current.correctAnswers.join("・")}
                {!results[results.length - 1]?.correct && (
                  <> ／ あなたの回答：{selected.join("・")}</>
                )}
              </p>
              {saveError && (
                <p className="mt-1 text-sm text-[var(--accent)]">{saveError}</p>
              )}
              <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <h3 className="mb-1 text-sm font-semibold">解説</h3>
                <p className="whitespace-pre-wrap text-sm leading-relaxed">
                  {current.explanations.overall}
                </p>
                <ul className="mt-3 space-y-2">
                  {current.options.map((opt) => (
                    <li key={opt.key} className="text-sm leading-relaxed">
                      <span className="font-bold">{opt.key}：</span>
                      {
                        current.explanations.details[
                          opt.key as "A" | "B" | "C" | "D"
                        ]
                      }
                    </li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={handleNext}
                className="mt-4 min-h-[48px] w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white"
              >
                {index + 1 >= questions.length
                  ? "結果を見る"
                  : "次の問題へ"}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={backToSetup}
            className="mt-3 min-h-[44px] w-full rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm"
          >
            途中でやめる
          </button>
        </div>
      )}

      {phase === "done" && (
        <div>
          <p style={serif} className="text-3xl font-bold tabular-nums">
            {sessionCorrect} / {results.length}問 正解
            <span className="ml-2 text-lg font-medium text-[var(--dim)]">
              {results.length > 0
                ? `${Math.round((sessionCorrect / results.length) * 100)}%`
                : ""}
            </span>
          </p>
          <ul className="mt-4 divide-y divide-[var(--border)]">
            {results.map((r, i) => (
              <li key={r.question.id} className="py-3">
                <p className="text-sm">
                  <span
                    className={
                      r.correct
                        ? "font-bold text-[var(--accent)]"
                        : "font-bold"
                    }
                  >
                    {r.correct ? "○ 正解" : "× 不正解"}
                  </span>
                  <span className="ml-2 text-[var(--dim)]">
                    {i + 1}問目 ・ {r.question.category} ・{" "}
                    {r.question.sourceSection}
                  </span>
                </p>
                <p className="mt-1 line-clamp-2 text-sm">
                  {r.question.question}
                </p>
                {!r.correct && (
                  <details className="mt-1">
                    <summary className="min-h-[36px] cursor-pointer text-sm text-[var(--dim)] underline">
                      解説を見る（正解：{r.question.correctAnswers.join("・")}
                      ）
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">
                      {r.question.explanations.overall}
                    </p>
                    <ul className="mt-2 space-y-1">
                      {r.question.options.map((opt) => (
                        <li
                          key={opt.key}
                          className="text-sm leading-relaxed"
                        >
                          <span className="font-bold">{opt.key}：</span>
                          {
                            r.question.explanations.details[
                              opt.key as "A" | "B" | "C" | "D"
                            ]
                          }
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={backToSetup}
            className="mt-4 min-h-[48px] w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white"
          >
            クイズを終える
          </button>
        </div>
      )}
    </section>
  );
}
