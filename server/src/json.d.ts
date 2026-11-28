// Ambient declaration for the bundled quiz-question JSON files under
// src/data/. Declaring the module shape here (instead of resolveJsonModule)
// keeps typechecking fast: the compiler never builds literal types for the
// 881 question objects. Bun inlines the JSON at bundle time.
declare module "*.json" {
  const value: unknown;
  export default value;
}
