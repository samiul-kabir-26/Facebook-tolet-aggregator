import type { ReportItem } from './html.js';

const COLUMNS = [
  'status', 'reason', 'score', 'group', 'author', 'posted_at', 'price', 'bedrooms', 'areas', 'tenant_type',
  'attached_bath', 'balcony', 'also_posted_in', 'permalink', 'text',
] as const;

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const tri = (v: number | null) => (v === null ? '' : v ? 'yes' : 'no');

export function renderCsv(items: ReportItem[]): string {
  const lines = [COLUMNS.join(',')];
  for (const { row: r, alsoIn, matched } of items) {
    lines.push(
      [
        matched ? 'match' : 'filtered out',
        matched ? '' : r.drop_reason,
        matched ? r.score : '',
        r.group_name,
        r.author,
        r.posted_at ? new Date(r.posted_at).toISOString() : '',
        r.price,
        r.bedrooms,
        r.areas?.replace(/,/g, '; '),
        r.tenant_type?.replace(/,/g, '; '),
        tri(r.attached_bath),
        tri(r.balcony),
        alsoIn.join('; '),
        r.permalink,
        r.text,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
