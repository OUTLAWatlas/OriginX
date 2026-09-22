import type { Dataset } from "./api";

// ponytail: split-based parsing, no quoted-comma support -- fine for the
// clean numeric tabular data this system targets (UCI-style datasets).
// Swap for a real CSV parser if a contributor ever needs quoted fields.
export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  const headers = lines[0].split(",").map((h) => h.trim());
  const rows = lines.slice(1).map((line) => line.split(",").map((c) => c.trim()));
  return { headers, rows };
}

export function csvToDataset(text: string, targetColumn?: string): Dataset {
  const { headers, rows } = parseCsv(text);
  const targetIdx = targetColumn ? headers.indexOf(targetColumn) : headers.length - 1;
  if (targetIdx === -1) {
    throw new Error(`Column "${targetColumn}" not found in CSV header`);
  }

  const X: number[][] = [];
  const y: number[] = [];
  for (const row of rows) {
    const features = row.filter((_, i) => i !== targetIdx).map(Number);
    if (features.some(Number.isNaN)) {
      throw new Error("Non-numeric feature value found -- only numeric columns are supported");
    }
    X.push(features);
    y.push(Number(row[targetIdx]));
  }
  return { X, y };
}
