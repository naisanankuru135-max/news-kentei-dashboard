import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-row progress state (id is always 1).
export const state = sqliteTable("state", {
  id: integer("id").primaryKey(),
  quizSolved: integer("quiz_solved").notNull().default(200),
  quizTotal: integer("quiz_total").notNull().default(800),
  reviewDone: integer("review_done").notNull().default(0),
  reviewTotal: integer("review_total"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const mockScores = sqliteTable("mock_scores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull(),
  takenDate: text("taken_date").notNull(), // YYYY-MM-DD, user-entered calendar date
  score: integer("score").notNull(),
  maxScore: integer("max_score").notNull().default(45),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Single-row mirror of the in-progress quiz session (id is always 1),
// so the user's current state can be read from the space's own data:
// the question ids in their shuffled play order, the current position,
// the answers confirmed inside this session, and the not-yet-submitted
// selection on the current question. quizIds / answers /
// pendingSelection are JSON text. Mirrors the Firestore activeSession;
// cleared when the session finishes or is discarded.
export const currentSession = sqliteTable("current_session", {
  id: integer("id").primaryKey(),
  mode: text("mode").notNull(),
  category: text("category"),
  quizIds: text("quiz_ids").notNull(),
  currentIndex: integer("current_index").notNull().default(0),
  currentQuestionId: text("current_question_id"),
  answers: text("answers").notNull().default("{}"),
  pendingSelection: text("pending_selection").notNull().default("[]"),
  pendingQuestionId: text("pending_question_id"),
  startedAt: text("started_at").notNull(), // ISO string, set by the client at session start
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Per-question results for the built-in local quiz. One row per question the
// user has answered at least once; status is the latest result.
export const quizAnswers = sqliteTable("quiz_answers", {
  questionId: text("question_id").primaryKey(),
  category: text("category").notNull(),
  status: text("status", { enum: ["correct", "wrong"] }).notNull(),
  attempts: integer("attempts").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
