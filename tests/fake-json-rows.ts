// For the tests' stand-ins of the SQL client: a query that asks for each row as one JSON column
// (lib/json-rows.ts) is answered as the plain query inside it, with the rows wrapped the same way.

const WRAPPED = /^\s*select row_to_json\(r\) as row from \(([\s\S]*)\) r\s*$/;

export function answerJsonRows(text: string, answer: (text: string) => Record<string, unknown>[]): Record<string, unknown>[] {
  const inner = WRAPPED.exec(text)?.[1].trim();
  if (inner === undefined) return answer(text);
  return answer(inner).map((row) => ({ row: JSON.parse(JSON.stringify(row)) }));
}
