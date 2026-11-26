import type { ReportItem, ReportMeta } from './html.js';
import { fmtDhaka } from './html.js';

const RULE = '='.repeat(72);
const THIN = '-'.repeat(72);

const tri = (v: number | null, yes: string, no: string) => (v === null ? '?' : v ? yes : no);

function block(item: ReportItem, index: number): string {
  const r = item.row;
  const lines: string[] = [];

  const head = item.matched ? `[${index}] Score ${r.score}` : `[${index}] FILTERED OUT`;
  lines.push(`${head}  ·  ${r.group_name}`);

  lines.push(`Author: ${r.author ?? 'Unknown author'}`);
  lines.push(
    r.posted_at
      ? `Posted: ${fmtDhaka(r.posted_at)}`
      : `Posted: date unknown (first seen ${fmtDhaka(r.first_seen_at)})`,
  );

  const facts = [
    `Rent: ${r.price !== null ? '৳' + r.price.toLocaleString('en-US') : '?'}`,
    `Rooms: ${r.bedrooms !== null ? r.bedrooms : '?'}`,
    `Area: ${r.areas ? r.areas.replace(/,/g, ', ') : '?'}`,
    `Bath: ${tri(r.attached_bath, 'attached', 'common')}`,
    `Balcony: ${tri(r.balcony, 'yes', 'no')}`,
  ];
  if (r.tenant_type) facts.push(`For: ${r.tenant_type.replace(/,/g, ', ')}`);
  if (r.image_count > 0) facts.push(`Photos: ${r.image_count}`);
  lines.push(facts.join(' | '));

  // The post link, on its own line so it is easy to find and copy.
  lines.push(`Link: ${r.permalink ?? '(no link found)'}`);
  if (!item.matched) lines.push(`Filtered out: ${r.drop_reason ?? 'did not match'}`);
  if (item.alsoIn.length) lines.push(`Also posted in: ${item.alsoIn.join(', ')}`);

  lines.push('');
  lines.push(r.text.trim());
  lines.push('');
  lines.push(THIN);
  return lines.join('\n');
}

export function renderText(items: ReportItem[], meta: ReportMeta): string {
  const matches = items.filter((i) => i.matched);
  const filtered = items.filter((i) => !i.matched);

  const out: string[] = [];
  out.push('TO-LET REPORT');
  out.push(`Generated: ${fmtDhaka(meta.generatedAt.getTime())}`);
  out.push(`Window: ${meta.windowLabel}`);
  if (meta.run) {
    out.push(
      `Last scrape: ${fmtDhaka(meta.run.started_at)} · seen ${meta.run.posts_seen} · new ${meta.run.posts_new} · matched ${meta.run.posts_matched}`,
    );
  }
  out.push(`Posts: ${items.length} total — ${matches.length} match, ${filtered.length} filtered out`);
  if (meta.errors.length) out.push(`Errors: ${meta.errors.join(' | ')}`);
  out.push('');

  out.push(RULE);
  out.push(`MATCHES (${matches.length})`);
  out.push(RULE);
  out.push('');
  if (matches.length) {
    matches.forEach((item, i) => out.push(block(item, i + 1)));
  } else {
    out.push('No matching posts in this window.');
    out.push('');
  }

  out.push('');
  out.push(RULE);
  out.push(`FILTERED OUT (${filtered.length})`);
  out.push(RULE);
  out.push('');
  if (filtered.length) {
    filtered.forEach((item, i) => out.push(block(item, i + 1)));
  } else {
    out.push('Nothing was filtered out in this window.');
    out.push('');
  }

  return out.join('\n') + '\n';
}
