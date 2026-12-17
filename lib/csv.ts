// --------------------------------------------------
// CSV
//
// RFC 4180 cells and rows. Text that a spreadsheet would
// run as a formula (=, +, -, @, tab, return) gets a
// leading apostrophe; numbers are left as numbers.
// --------------------------------------------------

export type CsvValue = string | number | null | undefined;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Header and rows, CRLF line endings, ending in one
export function toCsv(header: string[], rows: CsvValue[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
