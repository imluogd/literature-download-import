#!/usr/bin/env node
/**
 * Resolve a paper by DOI or title through Crossref and generate EndNote-
 * compatible ENW and RIS citation files.
 *
 * This skill deliberately does NOT write to an EndNote library. Import the
 * generated .enw with EndNote's File > Import > File and choose
 * "Discard Duplicates"; double-clicking an .enw uses EndNote's default
 * "Import All" and can create duplicate records.
 */
for (const key of ['NO_PROXY', 'no_proxy']) {
  const cur = process.env[key] || '';
  if (!/(^|,)\s*(127\.0\.0\.1|localhost)\b/i.test(cur)) {
    process.env[key] = [cur, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  }
}

const fs = require('fs');
const path = require('path');

const SKILL_ROOT = fs.realpathSync(__dirname);
function findWorkspaceRoot(start) {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'papers'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start, '..', '..');
}
const WORKSPACE_ROOT = findWorkspaceRoot(SKILL_ROOT);
const CDP_URL = process.env.LIT_CDP_URL || 'http://127.0.0.1:9222';
const DEFAULT_OUT = process.env.LIT_CITATION_OUT || path.join(WORKSPACE_ROOT, 'papers', 'citations');
const PLAYWRIGHT = process.env.LIT_PLAYWRIGHT || path.resolve(SKILL_ROOT, '..', 'literature-download', 'node_modules', 'playwright-core');
const PDF_MANIFEST = path.join(WORKSPACE_ROOT, 'papers', 'downloads', 'manifest.json');

const { chromium } = require(PLAYWRIGHT);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--doi') out.doi = argv[++i];
    else if (a === '--title') out.title = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--pdf') out.pdf = argv[++i];
    else if (a === '--format') out.format = String(argv[++i] || '').toLowerCase();
    else if (a === '--skip-existing') out.skipExisting = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('Unknown argument: ' + a);
  }
  return out;
}

function usage() {
  console.log(`Usage:
  node download-citation.js --doi "10.1021/acs.jpca.6c03636"
  node download-citation.js --title "full paper title"
  Options:
    --doi <doi>       DOI, e.g. 10.1002/prep.202000087
    --title <title>   Full title; resolved through Crossref
    --pdf <file>      PDF to attach in EndNote (auto-detected from the PDF manifest)
    --out <dir>       Output directory (default ${DEFAULT_OUT})
    --format <fmt>    enw, ris, or both (default both)
    --skip-existing   Skip if the DOI is already in citation-manifest.json`);
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110);
}
function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}
function clean(s) {
  return decodeEntities(String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')).trim();
}
function normTitle(s) {
  return String(s || '').toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
function titleScore(a, b) {
  const A = new Set(normTitle(a).split(' ').filter(Boolean));
  const B = new Set(normTitle(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.max(A.size, B.size);
}
function isSupplementDoi(doi) {
  return /\.s\d{3}$/i.test(String(doi || ''));
}
function typeAdjustment(it) {
  const doi = String((it && it.DOI) || '').toLowerCase();
  const type = String((it && it.type) || '').toLowerCase();
  let adj = 0;
  if (isSupplementDoi(doi)) adj -= 0.35;
  if (doi.startsWith('10.2139/')) adj -= 0.25;
  if (type === 'journal-article') adj += 0.04;
  else if (type === 'proceedings-article') adj += 0.03;
  else if (type === 'book-chapter') adj += 0.01;
  else if (type === 'posted-content') adj -= 0.20;
  else if (type === 'component' || type === 'dataset' || type === 'peer-review') adj -= 0.35;
  return adj;
}
function yearOf(m) {
  const dp = (m.issued && m.issued['date-parts'])
    || (m['published-print'] && m['published-print']['date-parts'])
    || (m['published-online'] && m['published-online']['date-parts'])
    || [];
  return (dp[0] && dp[0][0]) || '';
}
function authorsOf(m) {
  return (m.author || []).map(a => {
    if (a.family && a.given) return `${a.family}, ${a.given}`;
    if (a.family) return a.family;
    return a.name || '';
  }).filter(Boolean);
}
function pagesOf(m) {
  const p = String(m.page || '').trim();
  if (!p) return ['', ''];
  const mm = p.match(/^([A-Za-z]?\d+)\s*[-\u2013]\s*([A-Za-z]?\d+)$/);
  return mm ? [mm[1], mm[2]] : [p, ''];
}
function journalOf(m) {
  return clean((m['container-title'] || [''])[0]);
}
function summaryOf(m, doi, pdfPath) {
  let abs = clean(m.abstract).replace(/^Abstract\s*/i, '');
  const sentences = abs.match(/[^.!?]+[.!?]+/g) || [];
  let text = sentences.slice(0, 3).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) text = clean((m.title || [''])[0]);
  if (text.length > 700) text = text.slice(0, 697).trim() + '...';
  const meta = [
    journalOf(m) ? `Journal: ${journalOf(m)}` : '',
    yearOf(m) ? `Year: ${yearOf(m)}` : '',
    doi ? `DOI: ${doi}` : '',
    pdfPath ? 'PDF attached' : 'PDF not attached'
  ].filter(Boolean).join('; ');
  return `Summary: ${text} | ${meta}`;
}

async function withRetry(label, fn, attempts = 3) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < attempts) {
        console.error(`RETRY ${label} ${i}/${attempts}: ${e.message.split('\n')[0]}`);
        await sleep(1200 * i);
      }
    }
  }
  throw last;
}

async function crossrefByDoi(page, doi) {
  const encoded = doi.split('/').map(encodeURIComponent).join('/');
  const urls = [
    'https://api.crossref.org/works/' + encoded,
    'https://api.crossref.org/works/' + encodeURIComponent(doi)
  ];
  let last = 'not found';
  for (const u of urls) {
    try {
      return await withRetry('Crossref DOI ' + doi, async () => {
        const resp = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (!resp || resp.status() !== 200) throw new Error('HTTP ' + (resp ? resp.status() : '?'));
        const j = JSON.parse(await page.locator('body').innerText());
        if (!j.message) throw new Error(j['message-type'] || 'no message');
        return j.message;
      });
    } catch (e) {
      last = e.message.split('\n')[0];
    }
  }
  return { error: last };
}

async function crossrefSearch(page, title) {
  const u = 'https://api.crossref.org/works?rows=8&select=DOI,title,author,container-title,issued,published-print,published-online,publisher,type,volume,issue,page,ISSN,abstract,URL&query.bibliographic=' + encodeURIComponent(title);
  try {
    const items = await withRetry('Crossref title search', async () => {
      const resp = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!resp || resp.status() !== 200) throw new Error('HTTP ' + (resp ? resp.status() : '?'));
      const j = JSON.parse(await page.locator('body').innerText());
      return (j.message && j.message.items) || [];
    });
    return { items };
  } catch (e) {
    return { error: e.message.split('\n')[0] };
  }
}

function enwRecord(m, pdfPath) {
  const lines = ['%0 Journal Article'];
  for (const a of authorsOf(m)) lines.push('%A ' + a);
  lines.push('%T ' + clean((m.title || [''])[0]));
  const journal = journalOf(m);
  if (journal) lines.push('%J ' + journal);
  const year = yearOf(m);
  if (year) lines.push('%D ' + year);
  if (m.volume) lines.push('%V ' + m.volume);
  if (m.issue) lines.push('%N ' + m.issue);
  if (m.page) lines.push('%P ' + m.page);
  if (m.DOI) lines.push('%R ' + m.DOI);
  if (m.DOI) lines.push('%U https://doi.org/' + m.DOI);
  if (m.ISSN && m.ISSN[0]) lines.push('%@ ' + m.ISSN[0]);
  const abs = clean(m.abstract);
  if (abs) lines.push('%X ' + abs);
  const summary = summaryOf(m, m.DOI, pdfPath);
  if (summary) lines.push('%< ' + summary);
  if (pdfPath) lines.push('%> ' + pdfPath);
  return lines.join('\n');
}

function risRecord(m, pdfPath) {
  const lines = ['TY  - JOUR'];
  for (const a of authorsOf(m)) lines.push('AU  - ' + a);
  lines.push('TI  - ' + clean((m.title || [''])[0]));
  const journal = journalOf(m);
  if (journal) lines.push('T2  - ' + journal);
  const year = yearOf(m);
  if (year) lines.push('PY  - ' + year);
  if (m.volume) lines.push('VL  - ' + m.volume);
  if (m.issue) lines.push('IS  - ' + m.issue);
  const [sp, ep] = pagesOf(m);
  if (sp) lines.push('SP  - ' + sp);
  if (ep) lines.push('EP  - ' + ep);
  if (m.DOI) lines.push('DO  - ' + m.DOI);
  if (m.DOI) lines.push('UR  - https://doi.org/' + m.DOI);
  if (m.ISSN && m.ISSN[0]) lines.push('SN  - ' + m.ISSN[0]);
  const abs = clean(m.abstract);
  if (abs) lines.push('AB  - ' + abs);
  const summary = summaryOf(m, m.DOI, pdfPath);
  if (summary) lines.push('N1  - ' + summary);
  if (pdfPath) lines.push('L1  - ' + pdfPath);
  lines.push('ER  -');
  return lines.join('\n');
}

function findPdf(doi, explicit) {
  if (explicit) {
    const p = path.resolve(explicit);
    return fs.existsSync(p) ? p : '';
  }
  try {
    const list = JSON.parse(fs.readFileSync(PDF_MANIFEST, 'utf8'));
    const hit = (Array.isArray(list) ? list : []).find(x => String(x.doi || '').toLowerCase() === String(doi || '').toLowerCase());
    return hit && hit.file && fs.existsSync(hit.file) ? hit.file : '';
  } catch {
    return '';
  }
}

function preparePdfLink(pdfPath, outDir, doi) {
  if (!pdfPath) return '';
  try {
    const dir = path.join(outDir, 'pdf-links');
    fs.mkdirSync(dir, { recursive: true });
    const name = String(doi).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') + '.pdf';
    const dest = path.join(dir, name);
    const srcStat = fs.statSync(pdfPath);
    const dstStat = fs.existsSync(dest) ? fs.statSync(dest) : null;
    if (!dstStat || dstStat.size !== srcStat.size || dstStat.mtimeMs < srcStat.mtimeMs) {
      fs.copyFileSync(pdfPath, dest);
    }
    return dest;
  } catch {
    return '';
  }
}

function citationManifestHas(outDir, doi) {
  const manifestPath = path.join(outDir, 'citation-manifest.json');
  try {
    const list = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return (Array.isArray(list) ? list : []).some(x => String(x.doi || '').toLowerCase() === String(doi || '').toLowerCase());
  } catch {
    return false;
  }
}

let work = null;
async function closeWorkPage() {
  if (!work) return;
  const page = work;
  work = null;
  await page.close().catch(() => {});
}

(async () => {
  const args = parseArgs(process.argv);
  if (args.help) { usage(); return; }
  if (!args.doi && !args.title) { usage(); process.exit(2); }
  const format = args.format || 'both';
  if (!['enw', 'ris', 'both'].includes(format)) throw new Error('--format must be enw, ris, or both');

  const outDir = path.resolve(args.out || DEFAULT_OUT);
  fs.mkdirSync(outDir, { recursive: true });

  let browser;
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
  } catch (e) {
    console.error('无法连接 Chrome CDP（' + CDP_URL + '）。请先运行 literature-download 的 ensure-browser.ps1。');
    process.exit(3);
  }
  const ctx = browser.contexts()[0];
  work = await ctx.newPage();

  let doi = args.doi;
  let meta = null;

  if (doi) {
    meta = await crossrefByDoi(work, doi);
    if (meta.error) throw new Error('Crossref DOI 查询失败：' + meta.error);
    await closeWorkPage();
  } else {
    const search = await crossrefSearch(work, args.title);
    if (search.error) throw new Error('Crossref 标题查询失败：' + search.error);
    const ranked = (search.items || []).map(it => {
      const title = (it.title && it.title[0]) || '';
      const score = titleScore(args.title, title);
      return { doi: it.DOI, title, meta: it, score, rankScore: score + typeAdjustment(it) };
    }).sort((a, b) => b.rankScore - a.rankScore || b.score - a.score);
    if (!ranked.length) throw new Error('Crossref 没有找到匹配文献，请改用 --doi。');
    await closeWorkPage();
    if (ranked[0].score < 0.72) {
      console.error('标题匹配度不足，请改用 --doi。候选：');
      for (const r of ranked) {
        console.error(`  ${r.score.toFixed(2)}  ${(r.meta.type || '?')}  ${r.doi}  ${r.title}`);
      }
      process.exit(4);
    }
    doi = ranked[0].doi;
    meta = ranked[0].meta;
    console.log('TITLE_MATCH', ranked[0].score.toFixed(2), doi);
    console.log('MATCH_TYPE', ranked[0].meta.type || 'unknown');
  }

  const title = clean((meta.title || [''])[0]);
  if (args.skipExisting && citationManifestHas(outDir, doi)) {
    console.log('SKIP_EXISTING', doi);
    console.log('TITLE', title);
    console.log('MANIFEST', path.join(outDir, 'citation-manifest.json'));
    await closeWorkPage();
    process.exit(0);
  }
  const pdfPath = findPdf(doi, args.pdf);
  // EndNote's ENW import truncates attachment paths at spaces. Use a
  // space-free copy for the %> field; keep the original path in the manifest.
  const pdfLink = preparePdfLink(pdfPath, outDir, doi);
  const enw = enwRecord(meta, pdfLink);
  const ris = risRecord(meta, pdfLink);
  const base = `${doi.replace(/[\\/:*?"<>|]/g, '_')} - ${safeName(title)}`;

  const outputs = {};
  if (format === 'enw' || format === 'both') {
    const p = path.join(outDir, base + '.enw');
    fs.writeFileSync(p, enw + '\n', 'utf8');
    outputs.enw = p;
  }
  if (format === 'ris' || format === 'both') {
    const p = path.join(outDir, base + '.ris');
    fs.writeFileSync(p, ris + '\n', 'utf8');
    outputs.ris = p;
  }

  const record = {
    doi,
    title,
    type: meta.type || '',
    authors: authorsOf(meta).join('; '),
    journal: journalOf(meta),
    year: yearOf(meta),
    volume: meta.volume || '',
    issue: meta.issue || '',
    pages: meta.page || '',
    summary: summaryOf(meta, doi, pdfLink),
    pdf: pdfPath,
    pdf_link: pdfLink,
    enw: outputs.enw || '',
    ris: outputs.ris || '',
    generated_at: new Date().toISOString()
  };
  const manifestPath = path.join(outDir, 'citation-manifest.json');
  let manifest = [];
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!Array.isArray(manifest)) manifest = [];
  } catch {}
  manifest = manifest.filter(x => String(x.doi || '').toLowerCase() !== doi.toLowerCase());
  manifest.push(record);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  console.log('DOI', doi);
  console.log('TITLE', title);
  console.log('TYPE', meta.type || 'unknown');
  if (outputs.enw) console.log('ENW', outputs.enw);
  if (outputs.ris) console.log('RIS', outputs.ris);
  console.log('PDF', pdfPath || '(not attached)');
  console.log('MANIFEST', manifestPath);
  await closeWorkPage();
  process.exit(0);
})().catch(async (e) => {
  console.error('ERROR:', e.message || e);
  await closeWorkPage();
  process.exit(1);
});
