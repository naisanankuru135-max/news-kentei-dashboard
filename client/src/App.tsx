import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { QuizSection } from "./Quiz";

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Mock = Dashboard["mocks"][number];

const EXAM_AT = new Date("2026-11-15T15:00:00+09:00");

function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function daysUntilExam(now: Date): number {
  // Calendar-day difference in Asia/Tokyo, so the count flips at JST midnight.
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const todayStr = fmt.format(now); // YYYY-MM-DD in JST
  const [y = 2026, m = 11, d = 6] = todayStr.split("-").map(Number);
  const todayUtc = Date.UTC(y, m - 1, d);
  const examUtc = Date.UTC(2026, 10, 15);
  return Math.round((examUtc - todayUtc) / 86_400_000);
}

function formatTakenDate(iso: string): string {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = ["日", "月", "火", "水", "木", "金", "土"][dt.getDay()] ?? "";
  return `${m}月${d}日（${wd}）`;
}

function todayIso(): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(new Date());
}

const serif = { fontFamily: "var(--font-serif-jp)" } as const;

function ProgressBar({ ratio }: { ratio: number }) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-[var(--border)]"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full bg-[var(--accent)] transition-[width] duration-300"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function MockForm({
  initial,
  onSubmit,
  onCancel,
  submitting,
}: {
  initial?: Mock;
  onSubmit: (v: {
    label: string;
    takenDate: string;
    score: number;
    maxScore: number;
    note: string;
  }) => void;
  onCancel?: () => void;
  submitting: boolean;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [takenDate, setTakenDate] = useState(initial?.takenDate ?? todayIso());
  const [score, setScore] = useState(
    initial ? String(initial.score) : "",
  );
  const [maxScore, setMaxScore] = useState(
    initial ? String(initial.maxScore) : "45",
  );
  const [note, setNote] = useState(initial?.note ?? "");

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const s = Number(score);
    const mx = Number(maxScore);
    if (!label.trim() || !takenDate || Number.isNaN(s) || Number.isNaN(mx))
      return;
    onSubmit({ label: label.trim(), takenDate, score: s, maxScore: mx, note });
  }

  const inputCls =
    "min-h-[44px] w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)]";

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div>
        <label htmlFor={initial ? `label-${initial.id}` : "label-new"} className="mb-1 block text-sm text-[var(--dim)]">
          模試の名前
        </label>
        <input
          id={initial ? `label-${initial.id}` : "label-new"}
          className={inputCls}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="例：模試1回目"
          required
        />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-1">
          <label htmlFor={initial ? `date-${initial.id}` : "date-new"} className="mb-1 block text-sm text-[var(--dim)]">
            受けた日
          </label>
          <input
            id={initial ? `date-${initial.id}` : "date-new"}
            type="date"
            className={inputCls}
            value={takenDate}
            onChange={(e) => setTakenDate(e.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor={initial ? `score-${initial.id}` : "score-new"} className="mb-1 block text-sm text-[var(--dim)]">
            得点
          </label>
          <input
            id={initial ? `score-${initial.id}` : "score-new"}
            type="number"
            inputMode="numeric"
            min={0}
            className={inputCls}
            value={score}
            onChange={(e) => setScore(e.target.value)}
            placeholder="32"
            required
          />
        </div>
        <div>
          <label htmlFor={initial ? `max-${initial.id}` : "max-new"} className="mb-1 block text-sm text-[var(--dim)]">
            満点
          </label>
          <input
            id={initial ? `max-${initial.id}` : "max-new"}
            type="number"
            inputMode="numeric"
            min={1}
            className={inputCls}
            value={maxScore}
            onChange={(e) => setMaxScore(e.target.value)}
            required
          />
        </div>
      </div>
      <div>
        <label htmlFor={initial ? `note-${initial.id}` : "note-new"} className="mb-1 block text-sm text-[var(--dim)]">
          メモ（任意）
        </label>
        <input
          id={initial ? `note-${initial.id}` : "note-new"}
          className={inputCls}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="例：経済で落とした"
        />
      </div>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting}
          className="min-h-[44px] flex-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white disabled:opacity-50"
        >
          {initial ? "保存する" : "記録する"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] rounded-[var(--radius)] border border-[var(--border)] px-4 text-[var(--text)]"
          >
            キャンセル
          </button>
        )}
      </div>
    </form>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const now = useNow();
  const days = daysUntilExam(now);
  const pastExam = now.getTime() > EXAM_AT.getTime();

  const dash = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
  });

  const setData = (data: Dashboard) =>
    queryClient.setQueryData(["dashboard"], data);

  const addMock = useMutation({
    mutationFn: (v: {
      label: string;
      takenDate: string;
      score: number;
      maxScore: number;
      note: string;
    }) => api.addMockScore({ ...v, note: v.note || undefined }),
    onSuccess: setData,
  });
  const updateMock = useMutation({
    mutationFn: (v: {
      id: number;
      label: string;
      takenDate: string;
      score: number;
      maxScore: number;
      note: string;
    }) => api.updateMockScore(v),
    onSuccess: setData,
  });
  const deleteMock = useMutation({
    mutationFn: (id: number) => api.deleteMockScore({ id }),
    onSuccess: setData,
  });

  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const progress = dash.data?.progress;
  const mocks = dash.data?.mocks ?? [];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        {/* ── Countdown ─────────────────────────────── */}
        <section className="border-b-2 border-[var(--text)] pb-5 pt-6">
          <p className="text-sm tracking-widest text-[var(--dim)]">
            ニュース検定 1級 ・ 本番まで
          </p>
          {pastExam ? (
            <p style={serif} className="mt-2 text-5xl font-bold leading-tight">
              本番は終了しました
            </p>
          ) : days === 0 ? (
            <p style={serif} className="mt-2 text-5xl font-bold leading-tight">
              今日が本番です
            </p>
          ) : (
            <p style={serif} className="mt-1 leading-none">
              <span className="align-baseline text-3xl font-bold">あと</span>{" "}
              <span className="align-baseline text-[96px] font-extrabold leading-none text-[var(--accent)]">
                {days}
              </span>{" "}
              <span className="align-baseline text-3xl font-bold">日</span>
            </p>
          )}
          <p className="mt-3 text-base">
            2026年11月15日（日）15:00–15:50
            <span className="text-[var(--dim)]">
              （開場14:30／説明10分・解答40分）
            </span>
          </p>
          <p className="mt-1 text-base">
            神奈川産業振興センター 13階 第1＋2会議室
            <span className="text-[var(--dim)]">
              （横浜市中区尾上町5-80 ・ 関内駅）
            </span>
          </p>
          <ul className="mt-4 flex flex-wrap gap-2 text-sm">
            {[
              "受検票（印刷）",
              "HB・Bの鉛筆と消しゴム",
              "腕時計（スマートウォッチ不可）",
              "写真付き身分証",
            ].map((item) => (
              <li
                key={item}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
              >
                {item}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-[var(--dim)]">
            公式テキスト・公式問題集（準2級・2級／1級）は全章完了済み。前日11月14日の朝に印刷と荷物の最終確認を。
          </p>
        </section>

        {/* ── Quiz (built-in, local) ────────────────── */}
        <QuizSection />

        {/* ── Progress ──────────────────────────────── */}
        <section className="border-b border-[var(--border)] py-5">
          <h2 style={serif} className="mb-4 text-xl font-bold">
            進み具合
          </h2>
          {dash.isPending && (
            <p className="text-[var(--dim)]">読み込んでいます…</p>
          )}
          {dash.error && (
            <div>
              <p className="text-[var(--accent)]">
                記録を読み込めませんでした。
              </p>
              <button
                type="button"
                onClick={() => dash.refetch()}
                className="mt-2 min-h-[44px] rounded-[var(--radius)] border border-[var(--border)] px-4"
              >
                もう一度読み込む
              </button>
            </div>
          )}
          {progress && (
            <div className="space-y-6">
              <div>
                <div className="mb-2 flex items-baseline justify-between">
                  <h3 className="font-semibold">クイズ全問チャレンジ</h3>
                  <p className="text-sm tabular-nums text-[var(--dim)]">
                    {progress.quizSolved} / {progress.quizTotal} 問 ・ 残り{" "}
                    {Math.max(0, progress.quizTotal - progress.quizSolved)} 問
                  </p>
                </div>
                <ProgressBar
                  ratio={
                    progress.quizTotal > 0
                      ? progress.quizSolved / progress.quizTotal
                      : 0
                  }
                />
                <p className="mt-2 text-sm text-[var(--dim)]">
                  上のクイズで解いた問題がそのまま数えられます（クイズ欄の「解答済み」と同じ集計です）。
                </p>
              </div>

              <div>
                <div className="mb-2 flex items-baseline justify-between">
                  <h3 className="font-semibold">間違い復習</h3>
                  <p className="text-sm tabular-nums text-[var(--dim)]">
                    対象 {progress.reviewWrong} 問 ・ 正解 {progress.quizCorrect}{" "}
                    / 解答済み {progress.quizSolved} 問
                  </p>
                </div>
                <ProgressBar
                  ratio={
                    progress.quizSolved > 0
                      ? progress.quizCorrect / progress.quizSolved
                      : 0
                  }
                />
                <p className="mt-2 text-sm text-[var(--dim)]">
                  {progress.reviewWrong > 0
                    ? `いま間違えたままの問題 ${progress.reviewWrong} 問が復習対象です（クイズ欄の「間違い復習」で出題される問題数と一致します）。復習で正解すると対象から外れます。`
                    : "いま間違えたままの問題はありません。新しい問題を間違えると、ここに復習対象として数えられます。"}
                </p>
              </div>
            </div>
          )}
        </section>

        {/* ── Mock scores ───────────────────────────── */}
        <section className="py-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 style={serif} className="text-xl font-bold">
              模試の記録
            </h2>
            {!showAddForm && (
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="min-h-[44px] rounded-[var(--radius)] bg-[var(--accent)] px-4 font-semibold text-white"
              >
                模試を記録
              </button>
            )}
          </div>

          {showAddForm && (
            <div className="mb-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <MockForm
                submitting={addMock.isPending}
                onCancel={() => setShowAddForm(false)}
                onSubmit={(v) =>
                  addMock.mutate(v, {
                    onSuccess: () => setShowAddForm(false),
                  })
                }
              />
            </div>
          )}

          {dash.isPending && <p className="text-[var(--dim)]">読み込んでいます…</p>}
          {dash.isSuccess && mocks.length === 0 && !showAddForm && (
            <p className="text-[var(--dim)]">
              まだ記録がありません。模試は11月8日・11日・13日に予定されています。終わったらここに点数を残しましょう。
            </p>
          )}
          <ul className="divide-y divide-[var(--border)]">
            {mocks.map((m) => (
              <li key={m.id} className="py-3">
                {editingId === m.id ? (
                  <MockForm
                    initial={m}
                    submitting={updateMock.isPending}
                    onCancel={() => setEditingId(null)}
                    onSubmit={(v) =>
                      updateMock.mutate(
                        { id: m.id, ...v },
                        { onSuccess: () => setEditingId(null) },
                      )
                    }
                  />
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">
                        {m.label}
                        <span className="ml-2 text-sm font-normal text-[var(--dim)]">
                          {formatTakenDate(m.takenDate)}
                        </span>
                      </p>
                      {m.note && (
                        <p className="mt-0.5 text-sm text-[var(--dim)]">
                          {m.note}
                        </p>
                      )}
                    </div>
                    <div className="text-right">
                      <p style={serif} className="text-2xl font-bold tabular-nums">
                        {m.score}
                        <span className="text-base font-medium text-[var(--dim)]">
                          {" "}
                          / {m.maxScore}点
                        </span>
                      </p>
                      <p className="text-sm tabular-nums text-[var(--dim)]">
                        {m.maxScore > 0
                          ? `${Math.round((m.score / m.maxScore) * 100)}%`
                          : ""}
                      </p>
                    </div>
                  </div>
                )}
                {editingId !== m.id &&
                  (confirmDeleteId === m.id ? (
                    <div className="mt-2 flex items-center gap-2 text-sm">
                      <span>この記録を消しますか？</span>
                      <button
                        type="button"
                        aria-label={`${m.label}の記録を削除する`}
                        disabled={deleteMock.isPending}
                        onClick={() =>
                          deleteMock.mutate(m.id, {
                            onSuccess: () => setConfirmDeleteId(null),
                          })
                        }
                        className="min-h-[40px] rounded-[var(--radius)] bg-[var(--accent)] px-3 font-semibold text-white disabled:opacity-50"
                      >
                        消す
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[40px] rounded-[var(--radius)] border border-[var(--border)] px-3"
                      >
                        やめる
                      </button>
                    </div>
                  ) : (
                    <div className="mt-1 flex gap-3 text-sm">
                      <button
                        type="button"
                        aria-label={`${m.label}を編集`}
                        onClick={() => setEditingId(m.id)}
                        className="min-h-[36px] text-[var(--dim)] underline"
                      >
                        編集
                      </button>
                      <button
                        type="button"
                        aria-label={`${m.label}を削除`}
                        onClick={() => setConfirmDeleteId(m.id)}
                        className="min-h-[36px] text-[var(--dim)] underline"
                      >
                        削除
                      </button>
                    </div>
                  ))}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
