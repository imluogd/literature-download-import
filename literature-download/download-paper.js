#!/usr/bin/env node
/**
 * Download a paper by DOI or full title through USTC WebVPN.
 *
 * Prerequisites:
 *   1. Chrome is running with --remote-debugging-port=9222 (see ensure-browser.ps1).
 *   2. The dedicated Chrome profile is logged in to USTC WebVPN (https://wvpn.ustc.edu.cn/).
 *
 * Usage:
 *   node download-paper.js --doi "10.1021/ef010261+"
 *   node download-paper.js --title "An experimental and kinetic modeling study of ..."
 *   node download-paper.js --doi "..." --out "<workspace>/papers/my-topic"
 */
// Playwright's CDP connection honors HTTP(S)_PROXY. Make sure localhost never
// goes through a user proxy, otherwise connectOverCDP returns 502.
for (const key of ['NO_PROXY', 'no_proxy']) {
  const cur = process.env[key] || '';
  if (!/(^|,)\s*(127\.0\.0\.1|localhost)\b/i.test(cur)) {
    process.env[key] = [cur, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  }
}
const fs = require('fs');
const path = require('path');

// Resolve through junctions so a linked skill directory and its real path
// produce the same workspace root.
const SKILL_ROOT = fs.realpathSync(__dirname);
const WORKSPACE_ROOT = path.resolve(SKILL_ROOT, '..', '..');
const CDP_URL = process.env.LIT_CDP_URL || 'http://127.0.0.1:9222';
const WEBVPN = 'https://wvpn.ustc.edu.cn/';
const DEFAULT_OUT = process.env.LIT_OUT || path.join(WORKSPACE_ROOT, 'papers', 'downloads');

const { chromium } = require('playwright-core');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--doi') out.doi = argv[++i];
    else if (a === '--title') out.title = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('Unknown argument: ' + a);
  }
  return out;
}

function usage() {
  console.log(`Usage:
  node download-paper.js --doi "10.1021/ef010261+"
  node download-paper.js --title "full paper title"
  Options:
    --doi <doi>       DOI, e.g. 10.1002/prep.202000087
    --title <title>   Full title; resolved through Crossref (best match)
    --out <dir>       Output directory (default ${DEFAULT_OUT})`);
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110);
}
function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

// Title score is primary; this adjustment only breaks ties and pushes
// supporting-information components and preprints below the main article.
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
        const text = await page.locator('body').innerText();
        const j = JSON.parse(text);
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
  const u = 'https://api.crossref.org/works?rows=8&select=DOI,title,author,container-title,issued,publisher,prefix,resource,link,type&query.bibliographic=' + encodeURIComponent(title);
  try {
    const items = await withRetry('Crossref title search', async () => {
      const resp = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (!resp || resp.status() !== 200) throw new Error('HTTP ' + (resp ? resp.status() : '?'));
      const text = await page.locator('body').innerText();
      const j = JSON.parse(text);
      return (j.message && j.message.items) || [];
    });
    return { items };
  } catch (e) {
    return { error: e.message.split('\n')[0] };
  }
}

function publisherOf(doi, meta) {
  const p = String(doi || '').toLowerCase();
  if (p.startsWith('10.1021/')) return 'ACS';
  if (p.startsWith('10.1002/')) return 'Wiley';
  if (p.startsWith('10.1016/')) return 'Elsevier';
  if (p.startsWith('10.1103/')) return 'APS';
  // SSRN is Elsevier-owned, but its 10.2139/ DOI has no ScienceDirect PII.
  if (p.startsWith('10.2139/')) return 'Generic';
  const name = String((meta && meta.publisher) || '').toLowerCase();
  if (name.includes('american chemical society')) return 'ACS';
  if (name.includes('wiley')) return 'Wiley';
  if (name.includes('elsevier')) return 'Elsevier';
  if (name.includes('american physical society')) return 'APS';
  return 'Generic';
}

function yearOf(meta) {
  const dp = meta && meta.issued && meta.issued['date-parts'];
  return (dp && dp[0] && dp[0][0]) || '';
}
function firstAuthor(meta) {
  const a = meta && meta.author && meta.author[0];
  if (!a) return '';
  return [a.family, a.given].filter(Boolean).join(' ');
}

async function getPortal(ctx) {
  let page = ctx.pages().find(p => p.url() === WEBVPN || p.url() === WEBVPN.replace(/\/$/, ''));
  if (!page) page = await ctx.newPage();
  await page.goto(WEBVPN, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(800);
  const text = await page.locator('body').innerText().catch(() => '');
  if (page.url().includes('id.ustc.edu.cn') || /统一身份认证|Sign in/i.test(text)) {
    throw new Error('WebVPN 未登录：请在 Chrome 中打开 https://wvpn.ustc.edu.cn/ 并完成学校统一身份认证，然后重试。');
  }
  if (!(await page.getByPlaceholder('输入网址直接访问内网或图书馆资源').count())) {
    throw new Error('WebVPN 页面结构不符合预期：找不到资源地址输入框。请确认已登录并打开 https://wvpn.ustc.edu.cn/。');
  }
  return page;
}

async function openViaWebVPN(ctx, portal, targetUrl) {
  // Close stale WebVPN tabs so the new tab is unambiguous and no duplicate URL is focused.
  for (const p of ctx.pages()) {
    if (p !== portal && p.url().includes('wvpn.ustc.edu.cn/https/')) {
      await p.close().catch(() => {});
    }
  }
  await portal.bringToFront();
  const beforePages = new Set(ctx.pages());
  const input = portal.getByPlaceholder('输入网址直接访问内网或图书馆资源');
  await input.fill(targetUrl);
  await input.press('Enter');

  let vpnPage = null;
  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    if (portal.url().includes('/https/')) { vpnPage = portal; break; }
    vpnPage = ctx.pages().find(p => p.url().includes('wvpn.ustc.edu.cn/https/') && !beforePages.has(p));
    if (vpnPage) break;
  }
  if (!vpnPage) throw new Error('WebVPN 没有打开目标页面（45s 超时）: ' + targetUrl);
  const m = vpnPage.url().match(/^(https:\/\/wvpn\.ustc\.edu\.cn\/https\/[0-9a-f]+)/);
  if (!m) throw new Error('WebVPN 编码前缀解析失败: ' + vpnPage.url());
  await vpnPage.waitForTimeout(1200);
  return { page: vpnPage, prefix: m[1] };
}

async function fetchPdfBase64(page, pdfUrl) {
  return page.evaluate(async (u) => {
    const r = await fetch(u, { credentials: 'include' });
    const buf = await r.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return { status: r.status, type: r.headers.get('content-type') || '', bytes: bytes.length, b64: btoa(bin) };
  }, pdfUrl);
}

// Wait until the tab's URL has been unchanged for `quiet` ms, so that redirect
// chains finish before we touch the page with page.evaluate.
async function waitForUrlStable(page, quiet = 1500, timeout = 30000) {
  const start = Date.now();
  let last = page.url();
  let since = Date.now();
  while (Date.now() - start < timeout) {
    await page.waitForTimeout(300);
    const cur = page.url();
    if (cur !== last) { last = cur; since = Date.now(); }
    else if (Date.now() - since >= quiet) return cur;
  }
  return page.url();
}

// page.evaluate can still race with a late navigation; retry a few times.
async function fetchPdfRetry(page, url, attempts = 3) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fetchPdfBase64(page, url);
    } catch (e) {
      last = e;
      if (i < attempts) {
        console.error(`RETRY fetch ${i}/${attempts}: ${e.message.split('\n')[0]}`);
        await waitForUrlStable(page, 1200, 15000);
      }
    }
  }
  throw last;
}

async function downloadElsevier(vpnPage, prefix, pii) {
  await vpnPage.goto(prefix + '/science/article/pii/' + pii, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // The article page renders its PDF token asynchronously; poll briefly instead of
  // trusting a single fixed wait.
  let html = '';
  let m = null;
  for (let i = 0; i < 10; i++) {
    await vpnPage.waitForTimeout(700);
    html = await vpnPage.content();
    m = html.match(/"md5":"([0-9a-f]+)"\s*,\s*"pid":"([^"]+)"/);
    if (m) break;
  }
  if (!m) {
    const t = (await vpnPage.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
    throw new Error('ScienceDirect 页面未找到 PDF 的 md5/pid 令牌（可能无权限、限流或页面改版）：' + t);
  }
  const pdfUrl = prefix + `/science/article/pii/${pii}/pdfft?md5=${m[1]}&pid=${m[2]}`;
  await vpnPage.goto(pdfUrl, { waitUntil: 'commit', timeout: 60000 });
  // pdfft issues a chain of redirects to a WebVPN-encoded CDN URL. Let the chain
  // settle first, otherwise page.evaluate dies with "Execution context was destroyed".
  await waitForUrlStable(vpnPage);
  // Once re-encoded by WebVPN the `X-Amz-Signature` parameter is no longer visible,
  // so judge by the fetched bytes rather than by the URL shape.
  const viaRedirect = await fetchPdfRetry(vpnPage, vpnPage.url());
  if (viaRedirect.status === 200 &&
      Buffer.from(viaRedirect.b64, 'base64').slice(0, 5).toString().startsWith('%PDF')) {
    return viaRedirect;
  }
  // Fallback: fetch the pdfft URL directly (some articles stream the PDF here).
  const viaPdfft = await fetchPdfRetry(vpnPage, pdfUrl);
  if (viaPdfft.status === 200 &&
      Buffer.from(viaPdfft.b64, 'base64').slice(0, 5).toString().startsWith('%PDF')) {
    return viaPdfft;
  }
  const t = (await vpnPage.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
  throw new Error('ScienceDirect 未拿到 PDF 字节（redirect HTTP ' + viaRedirect.status + '，' + viaRedirect.type +
    '；pdfft HTTP ' + viaPdfft.status + '，' + viaPdfft.type + '）：' + t);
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
  const outDir = args.out || DEFAULT_OUT;
  fs.mkdirSync(outDir, { recursive: true });

  let browser;
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
  } catch (e) {
    console.error('无法连接 Chrome CDP（' + CDP_URL + '）。请先运行：');
    console.error('  cd "' + SKILL_ROOT + '"');
    console.error('  powershell -NoProfile -ExecutionPolicy Bypass -File ".\\ensure-browser.ps1"');
    console.error('若 9222 已在监听但仍返回 502，请设置 NO_PROXY=127.0.0.1,localhost 后重试。');
    process.exit(3);
  }
  const ctx = browser.contexts()[0];
  const portal = await getPortal(ctx);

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
      return {
        doi: it.DOI,
        title,
        meta: it,
        score,
        rankScore: score + typeAdjustment(it)
      };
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

  const title = decodeEntities((meta.title && meta.title[0] || '').replace(/<[^>]+>/g, ''));
  const publisher = publisherOf(doi, meta);
  console.log('DOI', doi);
  console.log('TITLE', title);
  console.log('PUBLISHER', publisher);

  let result;
  if (publisher === 'ACS') {
    const opened = await openViaWebVPN(ctx, portal, 'https://pubs.acs.org/doi/' + doi);
    // ACS' /doi/pdf/ route is behind a Cloudflare challenge. The article page
    // exposes the publisher's real /<journal>/article-pdf/... link instead.
    const pdfHref = await opened.page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find(x => /\/article-pdf\//.test(x.href));
      return a ? a.href : '';
    });
    if (pdfHref) {
      const u = new URL(pdfHref);
      const target = opened.prefix + u.pathname + u.search;
      await opened.page.goto(target, { waitUntil: 'commit', timeout: 60000 });
      await opened.page.waitForTimeout(1500);
      result = await fetchPdfBase64(opened.page, opened.page.url());
    } else {
      result = await fetchPdfBase64(opened.page, opened.prefix + '/doi/pdf/' + encodeURIComponent(doi));
    }
  } else if (publisher === 'Wiley') {
    const opened = await openViaWebVPN(ctx, portal, 'https://onlinelibrary.wiley.com/doi/' + doi);
    result = await fetchPdfBase64(opened.page, opened.prefix + '/doi/pdfdirect/' + doi + '?download=true');
  } else if (publisher === 'Elsevier') {
    const resource = (meta.resource && meta.resource.primary && meta.resource.primary.URL) || '';
    const pm = resource.match(/pii\/([A-Z0-9]+)/i);
    if (!pm) throw new Error('Crossref 元数据里没有 ScienceDirect PII，无法定位 Elsevier PDF');
    const opened = await openViaWebVPN(ctx, portal, 'https://www.sciencedirect.com/science/article/pii/' + pm[1]);
    result = await downloadElsevier(opened.page, opened.prefix, pm[1]);
  } else if (publisher === 'APS') {
    const opened = await openViaWebVPN(ctx, portal, 'https://journals.aps.org/abstract/' + doi);
    result = await fetchPdfBase64(opened.page, opened.prefix + '/pdf/' + doi);
    if (result.status !== 200 || !Buffer.from(result.b64, 'base64').slice(0, 5).toString().startsWith('%PDF')) {
      result = await fetchPdfBase64(opened.page, opened.prefix + '/prl/pdf/' + doi);
    }
  } else {
    const opened = await openViaWebVPN(ctx, portal, 'https://doi.org/' + doi);
    const href = await opened.page.evaluate(() => {
      const m = document.querySelector('meta[name="citation_pdf_url"]');
      if (m && m.content) return m.content;
      const a = [...document.querySelectorAll('a')].find(x => /\.pdf(\?|$)/i.test(x.href));
      return a ? a.href : '';
    });
    if (!href) throw new Error('通用出版商未找到 PDF 链接，请把该 DOI 的 PDF 地址加入 skill 适配。');
    result = await fetchPdfBase64(opened.page, href);
  }

  const buf = Buffer.from(result.b64, 'base64');
  const isPdf = buf.slice(0, 5).toString() === '%PDF-';
  if (!isPdf) throw new Error('下载内容不是 PDF（HTTP ' + result.status + '，' + result.type + '，' + buf.length + ' bytes）');

  const fname = `${doi.replace(/[\\/:*?"<>|]/g, '_')} - ${safeName(title)}.pdf`;
  const file = path.join(outDir, fname);
  fs.writeFileSync(file, buf);

  const record = {
    doi, title, publisher,
    authors: decodeEntities((meta.author || []).map(a => [a.given, a.family].filter(Boolean).join(' ')).join('; ')),
    journal: decodeEntities((meta['container-title'] && meta['container-title'][0]) || ''),
    year: yearOf(meta),
    file, bytes: buf.length, is_pdf: true,
    downloaded_at: new Date().toISOString()
  };
  const manifestPath = path.join(outDir, 'manifest.json');
  let manifest = [];
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); if (!Array.isArray(manifest)) manifest = []; } catch {}
  manifest = manifest.filter(x => x.doi !== doi);
  manifest.push(record);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  console.log('SAVED', file);
  console.log('BYTES', buf.length);
  console.log('IS_PDF', isPdf);
  console.log('MANIFEST', manifestPath);
  await closeWorkPage();
  process.exit(0);
})().catch(async (e) => {
  console.error('ERROR:', e.message || e);
  await closeWorkPage();
  process.exit(1);
});
