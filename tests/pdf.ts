import { inflateSync } from 'node:zlib';

/**
 * Minimal PDF inspection for tests: page count and the text drawn with standard fonts
 * (pdfkit writes hex strings inside Flate-compressed content streams).
 */
export function inspectPdf(buf: Buffer): { pages: number; text: string; info: string } {
  const raw = buf.toString('latin1');
  const pages = (raw.match(/\/Type \/Page\b/g) ?? []).length;
  let text = '';
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    let content: string;
    try { content = inflateSync(buf.subarray(start, end)).toString('latin1'); } catch { continue; }
    for (const tj of content.match(/\[(.*?)\]\s*TJ/g) ?? []) {
      let line = '';
      for (const h of tj.match(/<([0-9a-fA-F]*)>/g) ?? []) line += Buffer.from(h.slice(1, -1), 'hex').toString('latin1');
      text += `${line}\n`;
    }
  }
  const info = raw.slice(raw.lastIndexOf('/Producer') - 400, raw.lastIndexOf('/Producer') + 200);
  return { pages, text, info };
}
