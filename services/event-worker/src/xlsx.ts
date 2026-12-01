import { Readable } from 'node:stream';
import yazl from 'yazl';

/**
 * Minimal streaming XLSX writer (ADR 0015): an Office Open XML workbook is a zip of XML parts, so
 * rows are streamed straight into the sheet part without holding the workbook in memory.
 * Strings are inline (no shared-strings table), numbers and booleans are typed, timestamps are
 * ISO 8601 text (no date styles), which every spreadsheet program reads.
 */
export const XLSX_MAX_ROWS = 1_048_575; // Excel's limit minus the header row

const xmlEsc = (s: string) =>
  s.replace(/[^\x09\x0a\x0d\x20-퟿-�]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function cell(v: unknown): string {
  if (v === null || v === undefined || v === '') return '<c/>';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c t="b"><v>${v ? 1 : 0}</v></c>`;
  const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `<c t="inlineStr"><is><t xml:space="preserve">${xmlEsc(s.length > 32767 ? s.slice(0, 32767) : s)}</t></is></c>`;
}

export interface XlsxSheet { name: string; header: string[]; rows: AsyncIterable<unknown[][]> | Iterable<unknown[][]> }

/** Returns a readable stream of the .xlsx file and a promise with the number of data rows per sheet. */
export function xlsxStream(sheets: XlsxSheet[]): { stream: Readable; done: Promise<{ rows: number[]; truncated: boolean[] }> } {
  const zip = new yazl.ZipFile();
  const rows: number[] = [];
  const truncated: boolean[] = [];
  const sheetXml = (s: XlsxSheet, i: number) => Readable.from((async function* () {
    rows[i] = 0;
    truncated[i] = false;
    yield '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>';
    yield `<row>${s.header.map(cell).join('')}</row>`;
    for await (const batch of s.rows) {
      let out = '';
      for (const r of batch) {
        if (rows[i] >= XLSX_MAX_ROWS) { truncated[i] = true; break; }
        out += `<row>${r.map(cell).join('')}</row>`;
        rows[i]++;
      }
      yield out;
      if (truncated[i]) break;
    }
    yield '</sheetData></worksheet>';
  })());

  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`), '[Content_Types].xml');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`), '_rels/.rels');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`), 'xl/workbook.xml');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`), 'xl/_rels/workbook.xml.rels');
  zip.addBuffer(Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs></styleSheet>`), 'xl/styles.xml');
  sheets.forEach((s, i) => zip.addReadStream(sheetXml(s, i), `xl/worksheets/sheet${i + 1}.xml`));
  zip.end();
  const stream = zip.outputStream as unknown as Readable;
  const done = new Promise<{ rows: number[]; truncated: boolean[] }>((resolve, reject) => {
    stream.on('end', () => resolve({ rows, truncated }));
    stream.on('error', reject);
  });
  return { stream, done };
}
