/* eslint-disable @typescript-eslint/no-explicit-any */
import Papa from "papaparse";

export type ExportSheet = { name: string; rows: Record<string, unknown>[] };

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** CSV with a UTF-8 BOM so Excel shows Arabic correctly. */
export function exportCsv(rows: Record<string, unknown>[], fileName: string) {
  const csv = Papa.unparse(rows);
  download(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }), fileName);
}

const cell = (v: unknown) => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return { value: v, type: Number };
  if (typeof v === "boolean") return { value: v ? "yes" : "no", type: String };
  return { value: typeof v === "object" ? JSON.stringify(v) : String(v), type: String };
};

/** One .xlsx with a sheet per table; header row in bold. */
export async function exportXlsx(sheets: ExportSheet[], fileName: string) {
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  const nonEmpty = sheets.length ? sheets : [{ name: "Sheet1", rows: [] }];
  const data = nonEmpty.map((s) => {
    const cols = Array.from(new Set(s.rows.flatMap((r) => Object.keys(r))));
    return [
      cols.map((c) => ({ value: c, fontWeight: "bold" as const })),
      ...s.rows.map((r) => cols.map((c) => cell(r[c]))),
    ];
  });
  await (writeXlsxFile as any)(data, {
    sheets: nonEmpty.map((s) => s.name.slice(0, 31)),
    fileName,
  });
}
