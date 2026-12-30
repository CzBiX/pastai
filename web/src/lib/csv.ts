const DELIMITERS = [",", ";", "\t", "|"];

/** The delimiter that the first line with text has most of, outside of quotes. */
export function detectDelimiter(text: string): string {
  const counts = new Map(DELIMITERS.map(delimiter => [delimiter, 0]));
  let quoted = false;
  let begun = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (char === "\n" || char === "\r") {
      if (begun) break;
      continue;
    } else if (counts.has(char)) counts.set(char, counts.get(char)! + 1);
    begun = true;
  }
  return DELIMITERS.reduce((best, next) => (counts.get(next)! > counts.get(best)! ? next : best));
}

/**
 * The records of delimiter-separated text, without empty lines. Quoted fields are those of RFC 4180;
 * a quote that is never closed is an ordinary character, so that it does not swallow the rest.
 */
export function parseCsv(source: string, delimiter?: string): string[][] {
  const text = source.startsWith("\uFEFF") ? source.slice(1) : source;
  const separator = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < text.length) {
    const start = at;
    let field = "";
    if (text[at] === '"') {
      const end = closingQuote(text, at);
      if (end > 0) {
        field = text.slice(at + 1, end).replaceAll('""', '"');
        at = end + 1;
      }
    }
    const rest = at;
    while (at < text.length && text[at] !== separator && text[at] !== "\n" && text[at] !== "\r") at++;
    field += text.slice(rest, at);
    const isEmptyLine = row.length === 0 && at === start && text[at] !== separator;
    if (!isEmptyLine) row.push(field);
    if (text[at] === separator) {
      at++;
      // The text ends with a separator, after which there is one more field.
      if (at === text.length) row.push("");
      continue;
    }
    at += text.startsWith("\r\n", at) ? 2 : 1;
    if (!isEmptyLine) rows.push(row);
    row = [];
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

/** Where the quoted field that starts at `open` ends, or -1. */
function closingQuote(text: string, open: number): number {
  let at = text.indexOf('"', open + 1);
  while (at >= 0 && text[at + 1] === '"') at = text.indexOf('"', at + 2);
  return at;
}
