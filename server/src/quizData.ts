// Quiz question bank, imported from the user's own quiz site repository
// (github.com/naisanankuru135-max/quiz-master-app, src/data/quizzes/*.json)
// and bundled with the server so the quiz runs locally in this artifact —
// no iframe, no Google/Firebase sign-in. See DATA-PLAN.md for provenance.
//
// The JSON files keep only the fields the local quiz renders: id, category,
// sourceSection, question, options, correctAnswers, explanations.

import politicsRaw from "./data/politics.json";
import economicsRaw from "./data/economics.json";
import internationalRaw from "./data/international.json";
import livelihoodRaw from "./data/livelihood.json";
import socialRaw from "./data/social.json";

export interface QuizQuestionData {
  id: string;
  category: string;
  sourceSection: string;
  question: string;
  options: { key: string; text: string }[];
  correctAnswers: string[];
  explanations: {
    overall: string;
    details: { A: string; B: string; C: string; D: string };
  };
}

// Exam field order used across the dashboard.
export const CATEGORY_ORDER = ["政治", "経済", "暮らし", "社会環境", "国際"];

const ALL: QuizQuestionData[] = [
  ...(politicsRaw as QuizQuestionData[]),
  ...(economicsRaw as QuizQuestionData[]),
  ...(internationalRaw as QuizQuestionData[]),
  ...(livelihoodRaw as QuizQuestionData[]),
  ...(socialRaw as QuizQuestionData[]),
];

export const QUESTIONS_BY_ID = new Map<string, QuizQuestionData>(
  ALL.map((q) => [q.id, q]),
);

export const TOTAL_QUESTIONS = ALL.length;

export const IDS_BY_CATEGORY: Record<string, string[]> = (() => {
  const map: Record<string, string[]> = {};
  for (const name of CATEGORY_ORDER) map[name] = [];
  for (const q of ALL) {
    const list = map[q.category] ?? (map[q.category] = []);
    list.push(q.id);
  }
  return map;
})();
