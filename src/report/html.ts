import type { GroupRunInfo, PostRow, RunRow } from '../db/repository.js';

export interface ReportItem {
  row: PostRow & { first_seen_at: number };
  alsoIn: string[];
  isNew: boolean;
  /** false = collected but filtered out by the criteria. */
  matched: boolean;
}

export interface ReportMeta {
  generatedAt: Date;
  run: RunRow | undefined;
  windowLabel: string;
  groups: GroupRunInfo[];
  errors: string[];
}

const TEXT_PREVIEW = 400;

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const dhakaFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dhaka',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
export const fmtDhaka = (ms: number) => dhakaFmt.format(new Date(ms));

function fact(label: string, value: string, cls = ''): string {
  return `<li class="${cls}"><span class="k">${esc(label)}</span> ${esc(value)}</li>`;
}

function triState(v: number | null, yes: string, no: string): string | null {
  return v === null ? null : v ? yes : no;
}

function card(item: ReportItem): string {
  const r = item.row;
  const areas = r.areas ? r.areas.split(',') : [];
  const facts: string[] = [];
  facts.push(fact('Rent', r.price !== null ? `৳${r.price.toLocaleString('en-US')}` : '?', r.price === null ? 'unk' : ''));
  facts.push(fact('Rooms', r.bedrooms !== null ? String(r.bedrooms) : '?', r.bedrooms === null ? 'unk' : ''));
  facts.push(fact('Area', areas.length ? areas.join(', ') : '?', areas.length ? '' : 'unk'));
  if (r.tenant_type) facts.push(fact('For', r.tenant_type.replace(/,/g, ', ')));
  const bath = triState(r.attached_bath, 'attached ✓', 'common ✗');
  facts.push(fact('Bath', bath ?? '?', bath === null ? 'unk' : r.attached_bath ? 'yes' : 'no'));
  const balcony = triState(r.balcony, 'yes ✓', 'no ✗');
  if (balcony) facts.push(fact('Balcony', balcony, r.balcony ? 'yes' : 'no'));
  if (r.image_count > 0) facts.push(fact('Photos', String(r.image_count)));

  const long = r.text.length > TEXT_PREVIEW;
  const text = long
    ? `<span class="short">${esc(r.text.slice(0, TEXT_PREVIEW))}…</span><span class="full" hidden>${esc(r.text)}</span>`
    : esc(r.text);
  const when = r.posted_at
    ? `<time datetime="${new Date(r.posted_at).toISOString()}" data-ts="${r.posted_at}">${esc(fmtDhaka(r.posted_at))}</time>`
    : `<span class="unk">date unknown (first seen ${esc(fmtDhaka(r.first_seen_at))})</span>`;

  const isBangla = /[\u0980-\u09FF]/.test(r.text);
  return `<article class="card${item.matched ? '' : ' filtered'}" data-m="${item.matched ? 1 : 0}" data-score="${item.matched ? r.score : -9999}" data-time="${r.posted_at ?? r.first_seen_at}" data-price="${r.price ?? ''}"
  data-group="${esc(r.group_name)}" data-areas="${esc(areas.join('|'))}" data-new="${item.isNew ? 1 : 0}">
  <header class="card-head">
    ${item.matched ? `<span class="score" title="Match score">${r.score}</span>` : '<span class="score off" title="Filtered out">—</span>'}
    ${item.isNew ? '<span class="badge">NEW</span>' : ''}
    <span class="group">${esc(r.group_name)}</span>
  </header>
  <p class="meta"><span class="author">${esc(r.author ?? 'Unknown author')}</span> · ${when} <span class="rel"></span></p>
  ${item.matched ? '' : `<p class="reason"><b>Filtered out:</b> ${esc(r.drop_reason ?? 'did not match')}</p>`}
  <ul class="facts">${facts.join('')}</ul>
  <p class="text"${isBangla ? ' lang="bn"' : ''}>${text}</p>
  ${long ? '<button type="button" class="more" aria-expanded="false">Show full post</button>' : ''}
  <footer class="card-foot">
    ${
      r.permalink
        ? `<a class="open" href="${esc(r.permalink)}" target="_blank" rel="noopener noreferrer">Open on Facebook ↗</a>`
        : '<span class="unk">No permalink found</span>'
    }
    ${item.alsoIn.length ? `<span class="also">Also posted in: ${esc(item.alsoIn.join(', '))}</span>` : ''}
  </footer>
</article>`;
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--fg:#16181d;--muted:#5b6170;--line:#dde1e8;--accent:#0b5cd5;--accent-fg:#fff;--good:#11733b;--bad:#b42318;--new:#b45309;--chip:#eef1f6}
@media (prefers-color-scheme:dark){:root{--bg:#111318;--card:#1a1d24;--fg:#e8eaef;--muted:#a3a9b7;--line:#2c313c;--accent:#6ea8ff;--accent-fg:#0b0d12;--good:#5fd38d;--bad:#ff8a80;--new:#fbbf24;--chip:#252a34}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI","Noto Sans Bengali","Hind Siliguri",sans-serif}
main{max-width:860px;margin:0 auto;padding:16px}
h1{font-size:1.4rem;margin:.2rem 0}
.summary{color:var(--muted);font-size:.9rem;margin:0 0 .5rem}
.summary b{color:var(--fg)}
details.groups{font-size:.9rem;margin-bottom:12px}
details.groups li.err{color:var(--bad)}
.controls{position:sticky;top:0;z-index:2;background:var(--bg);padding:8px 0 10px;display:grid;gap:8px;grid-template-columns:repeat(2,1fr);border-bottom:1px solid var(--line);margin-bottom:12px}
.controls label{display:flex;flex-direction:column;font-size:.78rem;color:var(--muted);gap:2px}
.controls .wide{grid-column:1/-1}
.controls .check{flex-direction:row;align-items:center;gap:6px;font-size:.9rem;color:var(--fg)}
select,input[type=search]{font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);width:100%}
input[type=checkbox]{width:18px;height:18px}
@media(min-width:720px){.controls{grid-template-columns:2fr 1fr 1fr 1fr auto}.controls .wide{grid-column:auto}}
#count{font-size:.85rem;color:var(--muted);margin:0 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:0 0 12px}
.card-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.score.off{background:var(--chip);color:var(--muted)}
.card.filtered{border-style:dashed}
.reason{margin:8px 0;padding:6px 10px;border-radius:8px;background:var(--chip);font-size:.9rem}
.reason b{color:var(--bad)}
.views{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 4px}
.views label{display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:5px 12px;cursor:pointer;background:var(--card);font-size:.9rem}
.views label:has(input:checked){border-color:var(--accent);color:var(--accent);font-weight:600}
.views input{accent-color:var(--accent);margin:0}
.score{background:var(--accent);color:var(--accent-fg);font-weight:700;border-radius:999px;padding:2px 10px;min-width:2.6em;text-align:center}
.badge{border:1.5px solid var(--new);color:var(--new);font-weight:700;font-size:.75rem;border-radius:6px;padding:1px 6px}
.group{color:var(--muted);font-size:.9rem}
.meta{margin:6px 0;color:var(--muted);font-size:.9rem}
.author{color:var(--fg);font-weight:600}
.facts{list-style:none;padding:0;margin:8px 0;display:flex;flex-wrap:wrap;gap:6px}
.facts li{background:var(--chip);border-radius:6px;padding:2px 8px;font-size:.88rem}
.facts .k{color:var(--muted)}
.facts .yes{color:var(--good)} .facts .no{color:var(--bad)}
.unk{color:var(--muted);font-style:italic}
.text{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}
.more{font:inherit;font-size:.9rem;background:none;border:1px solid var(--line);color:var(--accent);border-radius:8px;padding:6px 10px;cursor:pointer}
.card-foot{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:10px;font-size:.9rem}
.open{color:var(--accent);font-weight:600}
.also{color:var(--muted)}
a:focus-visible,button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.empty{color:var(--muted);text-align:center;padding:40px 0}
`;

const JS = `
(function(){
  var list=document.getElementById('list'); if(!list) return;
  var cards=Array.prototype.slice.call(list.children);
  var $=function(id){return document.getElementById(id)};
  var sort=$('sort'),group=$('fgroup'),area=$('farea'),onlyNew=$('fnew'),q=$('q'),count=$('count');
  var view=function(){var r=document.querySelector('input[name=view]:checked');return r?r.value:'match'};
  var num=function(c,k){var v=c.dataset[k];return v===''?null:Number(v)};
  var cmp={
    score:function(a,b){return num(b,'m')-num(a,'m')||num(b,'score')-num(a,'score')||num(b,'time')-num(a,'time')},
    newest:function(a,b){return num(b,'time')-num(a,'time')||num(b,'score')-num(a,'score')},
    priceAsc:function(a,b){var x=num(a,'price'),y=num(b,'price');if(x===null)return 1;if(y===null)return -1;return x-y},
    priceDesc:function(a,b){var x=num(a,'price'),y=num(b,'price');if(x===null)return 1;if(y===null)return -1;return y-x}
  };
  function apply(){
    var s=cmp[sort.value]||cmp.score,g=group.value,ar=area.value,n=onlyNew.checked,t=q.value.trim().toLowerCase(),shown=0,v=view();
    cards.slice().sort(s).forEach(function(c){
      list.appendChild(c);
      var ok=(v==='all'||(v==='match')===(c.dataset.m==='1'))&&(!g||c.dataset.group===g)&&(!ar||c.dataset.areas.split('|').indexOf(ar)>=0)&&(!n||c.dataset.new==='1')&&(!t||c.textContent.toLowerCase().indexOf(t)>=0);
      c.hidden=!ok; if(ok) shown++;
    });
    count.textContent=shown?shown+' post(s) shown':'Nothing to show with these filters.';
  }
  [sort,group,area,onlyNew].forEach(function(el){el.addEventListener('change',apply)});
  document.querySelectorAll('input[name=view]').forEach(function(el){el.addEventListener('change',apply)});
  q.addEventListener('input',apply);
  list.addEventListener('click',function(e){
    var b=e.target.closest('.more'); if(!b) return;
    var card=b.closest('.card'),open=b.getAttribute('aria-expanded')==='true';
    card.querySelector('.short').hidden=!open; card.querySelector('.full').hidden=open;
    b.setAttribute('aria-expanded',String(!open)); b.textContent=open?'Show full post':'Show less';
  });
  function rel(ms){var d=(Date.now()-ms)/60000;if(d<60)return Math.max(1,Math.round(d))+' min ago';d/=60;if(d<24)return Math.round(d)+' h ago';d/=24;return Math.round(d)+' d ago'}
  document.querySelectorAll('time[data-ts]').forEach(function(t){var r=t.parentNode.querySelector('.rel');if(r)r.textContent='('+rel(Number(t.dataset.ts))+')'});
  apply();
})();
`;

function options(values: string[]): string {
  return values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
}

export function renderHtml(items: ReportItem[], meta: ReportMeta): string {
  const nMatch = items.filter((i) => i.matched).length;
  const nFiltered = items.length - nMatch;
  const groupNames = [...new Set(items.map((i) => i.row.group_name))].sort();
  const areaNames = [...new Set(items.flatMap((i) => (i.row.areas ? i.row.areas.split(',') : [])))].sort();
  const run = meta.run;
  const runLine = run
    ? `Last scrape: <b>${esc(fmtDhaka(run.started_at))}</b> · seen <b>${run.posts_seen}</b> · new <b>${run.posts_new}</b> · matched <b>${run.posts_matched}</b>`
    : 'No scrape has run yet.';
  const groupsList = meta.groups.length
    ? `<details class="groups"><summary>${meta.groups.length} group(s) scraped${
        meta.groups.some((g) => g.error) ? ' — some failed' : ''
      }</summary><ul>${meta.groups
        .map((g) =>
          g.error
            ? `<li class="err">${esc(g.name)}: failed — ${esc(g.error)}</li>`
            : `<li>${esc(g.name)}: ${g.collected} posts</li>`,
        )
        .join('')}</ul></details>`
    : '';
  const errors = meta.errors.length
    ? `<p class="summary" style="color:var(--bad)">Errors: ${esc(meta.errors.join(' | '))}</p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>To-Let Report</title>
<style>${CSS}</style>
</head>
<body>
<main>
  <h1>To-Let Report</h1>
  <p class="summary">${runLine}</p>
  <p class="summary">Window: <b>${esc(meta.windowLabel)}</b> · Report generated ${esc(fmtDhaka(meta.generatedAt.getTime()))}</p>
  ${groupsList}
  ${errors}
  <p class="summary">Posts collected in this window: <b>${items.length}</b> — <b>${nMatch}</b> match your requirements, <b>${nFiltered}</b> filtered out.</p>
  <div class="views" role="radiogroup" aria-label="Which posts to show">
    <label><input type="radio" name="view" value="match" checked> Matches (${nMatch})</label>
    <label><input type="radio" name="view" value="filtered"> Filtered out (${nFiltered})</label>
    <label><input type="radio" name="view" value="all"> All collected (${items.length})</label>
  </div>
  <section class="controls" aria-label="Filters">
    <label class="wide">Search<input type="search" id="q" placeholder="e.g. attached, balcony, Rajabazar"></label>
    <label>Sort<select id="sort">
      <option value="score">Best match</option><option value="newest">Newest</option>
      <option value="priceAsc">Price: low to high</option><option value="priceDesc">Price: high to low</option>
    </select></label>
    <label>Group<select id="fgroup"><option value="">All groups</option>${options(groupNames)}</select></label>
    <label>Area<select id="farea"><option value="">All areas</option>${options(areaNames)}</select></label>
    <label class="check"><input type="checkbox" id="fnew"> New only</label>
  </section>
  <p id="count" aria-live="polite"></p>
  ${
    items.length
      ? `<div id="list">${items.map(card).join('\n')}</div>`
      : '<p class="empty">No posts collected in this window yet.</p>'
  }
</main>
<script>${JS}</script>
</body>
</html>`;
}
