// Neon's HTTP answers describe every column they return (about 125 bytes each), so a row of 36
// columns costs several times its data, and that counts against the plan's data transfer. The reads
// of every switch check-in return each row as one JSON column instead:
// `select row_to_json(r) as row from (select …) r`.

type Row = Record<string, unknown>;

/** The rows of such a query. Timestamps are ISO text in them, not Date. */
export function jsonRows(rows: Row[]): Row[] {
  return rows.map(({ row }) => (typeof row === "string" ? JSON.parse(row) : row) as Row);
}
