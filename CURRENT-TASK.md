# CURRENT-TASK.md — ニュース検定ダッシュボード：現在の作業状況（v3）

この文書は、このzipを受け取った人（別のAIを含む）が、前提知識なしで
現状と問題を把握できるようにするためのものです。
プロジェクトの設計経緯の詳細は同梱の `DATA-PLAN.md` を参照してください。

作成時点：2026-11-07 03:15（JST）。このzip（v3）は同日時点の
最新ソース一式です。前回版（v2、2026-11-07 未明）からの差分は
第3節の5〜8と第4節（今回の新規問題）です。

---

## 1. プロジェクト概要

- Museのスペース（Webアーティファクト、fullstack）で動く
  「ニュース検定ダッシュボード」。
- 目的は、ニュース検定1級（2026-11-15受験）の学習管理と、
  アシスタント（Muse）と進捗を共有すること。
- 構成：画面（React + TypeScript、`client/`）＋サーバーアクション
  （Bun、`server/src/actions.ts`）＋スペースDB（SQLite / drizzle、
  スキーマは `server/src/schema.ts`、マイグレーションは `drizzle/`）。
- クイズはユーザーのGitHubリポジトリ `quiz-master-app` から取り込んだ
  全881問のネイティブ実装。内訳は政治152・経済206・暮らし128・
  社会環境243・国際152。問題データは `server/src/data/*.json`。
- 元のクイズサイト（GitHub Pages版
  `https://naisanankuru135-max.github.io/quiz-master-app/`）と進捗を
  共有するため、Firebaseプロジェクト `quiz-master-naisanankuru` の
  Firestoreドキュメント `quiz_users/{uid}` を読み書きする。
  進捗本体はそのドキュメントの `progress` フィールド
  （`history`、`dailyLogs`、`activityHistory`、`streak`、
  `activeSession`、`sessionUpdatedAt`、`mockHistory` など）。

## 2. 環境制約（確定済み）

- 画面はサンドボックスiframe（origin: null）で動作し、画面から
  `identitytoolkit.googleapis.com` / Firestore への直接通信は
  ブロックされる。Firebaseのポップアップ認証も不可。
- そのためFirebase通信はすべてサーバーアクション経由のBFF構成
  （Identity Toolkit / Firestore REST APIをユーザーの idToken で
  サーバーから呼ぶ）。認証はメール/パスワード方式
  （Firebaseコンソール側でプロバイダ有効化済み）。
- クライアントはFirebase SDKを使わない。ログインセッション
  （uid / email / idToken / refreshToken / expiresAt）は
  `client/src/firebaseSync.ts` が localStorage に保持し、
  期限が近づくとサーバー経由でリフレッシュする。

## 3. 実装済みの現状（この版まで）

1. **Firebase連携のBFF化**：`firebaseLogin` / `firebaseSignUp` /
   `firebaseSendPasswordReset` / `firebaseRefresh` /
   `firebaseCheckReadiness` / `firebaseGetProgress` /
   `firebaseSaveAnswer` / `firebaseSaveSession` を
   `server/src/actions.ts` に実装。クライアントのFirebase SDKは廃止し、
   セッションはlocalStorage保持に変更。
2. **進捗表示の統一**：進み具合欄の手入力カウンタを廃止し、問題別記録
   （スペースDBの `quiz_answers`）から自動計算に統一。
   実績値（2026-11-07 03:14時点、スペース側で確認）：
   解答済み263問・正解175問・間違い復習対象88問／全881問。
   復習で正解すると対象は自動で減る。
3. **セッション再開の双方向化**：元サイトはセッション状態を
   Firestoreの `progress.activeSession`（mode / quizIds /
   currentIndex / answers / timestamp、任意で mockDeadline /
   mockDurationSeconds）に保存する。ダッシュボードで開始した
   セッションも開始時点から同じ形式で保存し、回答・前進・中断・
   完了のたびに書き戻す。モードは元サイト体系に読み替え
   （未踏問題→`unattempted`、間違い復習→`reviewWeak`、
   分野別→`category`（categoryに分野名）、全分野ランダム→`random`）。
   ※例外：ダッシュボードで新規に始めたセッションの「途中状態」は
   元サイト側 `activeSession` への書き込みと対応づけが完了している
   一方、スペース側ミラー（次項）とは対象範囲が異なる。詳細は
   `DATA-PLAN.md`。
4. **現在状態のスペース側ミラー**：進行中セッションの状態
   （シャッフルされた出題順の quizIds・現在位置 currentIndex・
   セッション内で確定済みの answers・現在の問題で選択中だが
   未確定の `pendingSelection` / `pendingQuestionId`・モード/分野・
   開始/更新時刻）を、スペースDBの `current_session` テーブル
   （単一行、マイグレーション `drizzle/0004_add_current_session_table.sql`）
   にも保存。読み取り専用アクション `getCurrentSession` を追加。
   セッション終了・破棄でこの記録はクリアされる。
   Firebase側の同期は従来どおり併走。
5. **保存エラー対策（v2以降、前回の外部解析に基づく実装）**：
   - サーバー側：`firestorePutProgress` / `firestoreGetDoc` の fetch に
     15秒タイムアウト（`AbortSignal.timeout(15000)`）＋例外時に
     短いバックオフを挟んで最大2回リトライを追加。
   - `catch (e)` 節で `(e as Error).message` を `errorMessage` に含め、
     エラー内容を潰さないようにした（従来は汎用文言に丸めていた）。
   - `firebaseSaveSession` は `updateMask.fieldPaths` に
     `progress.activeSession` / `progress.sessionUpdatedAt` /
     `updatedAt` を指定し、セッション関連フィールドのみ部分更新
     （PATCH）する。既存ドキュメントがない初回、および部分更新が
     失敗した場合は従来の全量書き込みにフォールバックする。
   - クライアント側：保存失敗時の固定の赤帯警告を廃止し、
     未送信バッファ保持＋次回送信時／20秒タイマーでの自動再送
     （サイレントリトライ）に変更。
6. **選択肢のトグル化（v2以降）**：確定前なら、選択済みの選択肢を
   もう一度押すと解除して未選択に戻せる（単一選択・複数選択とも）。
   解除は `pendingSelection` のミラー保存にも反映される。
   確定後は変更不可のまま。
7. **回答保存の未送信キュー化と同期状態表示（v2以降）**：
   - 従来、回答保存（`firebaseSaveAnswer`）は再送バッファの対象外で、
     一時的な通信失敗をするとその回答のFirebase分がそのまま
     失われる穴があった。回答も未送信キュー＋自動再送の対象にした。
   - 実装（`client/src/firebaseSync.ts`）：未送信分はモジュール内の
     変数 `pendingAnswers`（回答の配列、問題ごとに保持）と
     `pendingSession`（セッションは最新1件のみ、古いものは
     新しい書き込みで上書きされる）に保持される。
     **localStorage等への永続化はされていない**（ページ再読み込みで
     消える）。再送は `flushPendingSync()` が担い、回答を先に
     先頭から順に送り、最後にセッションを送る。途中で1件失敗すると
     その場で打ち切り（`markPending` して return）、残りは送られない。
     未送信件数の表示は `pendingAnswers.length +
     （pendingSession があれば 1）`。
   - ログイン欄の下に小さな同期状態表示を追加：同期済み／
     同期待ち（再送中）・未送信N件／同期できていません・
     未送信N件が残っています＋「再送する」ボタン
     （`retryPendingSync()` を呼ぶ）。失敗が3回続くと状態が
     `error` になる（`pendingAttempts >= 3`）。
     なお同期状態オブジェクトは `lastError`（実際のエラーメッセージ）
     を保持しているが、**現在のUIは `lastError` を画面に表示して
     いない**ため、ユーザーは実際のエラー内容を画面から確認できない。
8. **検証済み（検証用アカウントでE2E）**：`firebaseSaveAnswer`
   （全量・新規）→部分更新でのセッション保存→2問目の回答→
   セッション前進→セッションクリア、の各ステップ後に独立して
   Firestoreを読み直し、件数が実際に増えること、部分更新が
   履歴を消していないことを確認済み。部分更新が黙って失敗して
   いることはなかった。

## 4. 今回の新規問題（解析依頼）

### 症状

ユーザーの実アカウントで、ログイン欄下の同期状態表示が次のまま
解消しない。

> 同期できていません ・ 未送信 1件が残っています　［再送する］

「再送する」を押しても解消しない。未送信が**1件だけ恒常的に**
残る。

### 切り分け済みの事実

- スペース側の記録は正常に増えている。第3節2の実績値の通り、
  直近の回答もスペースDB（`quiz_answers`）には入っている。
  詰まっているのはブラウザ内（`firebaseSync.ts` の未送信キュー）に
  残る、Firebase送信用の1件のみ。
- セッションのスペース側ミラー（`getCurrentSession`）は現時点で
  セッションなし（null）。進行中セッションは存在しない。
- 未送信1件が「回答（`pendingAnswers` の1件）」なのか
  「セッション保存（`pendingSession`）」なのかは未特定。
  表示上の件数は両者の合計であり、画面からは区別できない。

### 過去の診断との関係

- 以前の問題（v2で報告）は `errorCode: "network"` の**断続的**失敗で、
  原因はサーバー→Google間の通信滞留時に fetch が例外を投げ、
  再試行されずに即失敗になること、および毎回の全履歴
  （123KB超）書き込みによる負荷だった。これへの対策は第3節5の
  通り実装済み。
- 今回は「1件が再送しても残る」ため性質が異なる。その1件の
  ペイロード固有の問題（データ形式等で恒常的にエラーになる）、
  再送経路自体の不具合、キューに残った旧形式アイテム等の可能性が
  残る。

### 解析の起点（未実施・引き継ぎ事項）

1. その1件が回答かセッション保存かの特定。手がかり：
   `flushPendingSync()` は回答を先に送り、1件失敗すると打ち切って
   セッションに進まないため、回答1件が詰まればセッション側の
   送信も止まる。逆に回答キューが空でセッションだけが残る場合も
   表示は同じ「未送信1件」になる。
2. サーバーが返す実際のエラーメッセージの確認。現行コードは
   サーバー側で例外内容を `errorMessage` に保持する設計であり、
   クライアント側も同期状態の `lastError` に保持しているが、
   UIに表示されていない。コンソール／状態オブジェクトの確認、
   あるいは `lastError` の表示追加が切り分けの第一歩になる。
3. その1件のペイロード（対象の quizId・answeredAt、または
   セッション内容）を、成功している他の送信と比較すること。

### 対応方針についてのユーザー指示

- 原因が確定しない段階での推測修正は入れていない（ユーザー指示）。
  このzipにも推測の修正は含まれておらず、現行コードそのまま。
- ユーザーはこのzipと本書面を別のAIへ渡して解析を依頼する予定。

## 5. 主要ファイル地図

- `client/src/Quiz.tsx` — クイズUI、セッション状態管理、
  Firebase書き戻しとスペースDBミラーの呼び出し、選択肢トグル、
  同期状態表示（ログイン欄下）。
- `client/src/firebaseSync.ts` — BFF呼び出しのラッパー。
  ログインセッション保持（localStorage）、書き込みの直列化
  （writeChain）、未送信キュー（`pendingAnswers` /
  `pendingSession`、`flushPendingSync`、`retryPendingSync`、
  20秒タイマーの自動再送）、同期状態（`SyncState` /
  `lastError`）の保持。**今回の問題の中心ファイル。**
- `client/src/App.tsx` — ダッシュボード本体（進捗表示は
  `quiz_answers` から自動計算）。
- `server/src/actions.ts` — 全サーバーアクション。Firebase BFF、
  Firestore REST変換（`fsToJs` / `jsToFs`）、
  `firestoreGetDoc` / `firestorePutProgress`（タイムアウト＋
  リトライ、セッション部分更新の updateMask を含む）/
  `getProgressWithRefresh`、`getCurrentSession` /
  `saveCurrentSession` を含む。
- `server/src/schema.ts`、`drizzle/*.sql` — スペースDB定義
  （マイグレーションは 0004 まで）。
- `server/src/data/*.json` — 全881問の問題データ（元リポジトリから取得）。
- `DATA-PLAN.md` — 設計経緯・データ出典の記録。
