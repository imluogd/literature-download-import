#!/usr/bin/env node
/**
 * One-command pipeline: title/DOI -> PDF (literature-download) -> ENW/RIS
 * (literature-citation) -> combined EndNote import file.
 *
 * It deliberately stops before writing to EndNote. Import the combined ENW
 * with EndNote's File > Import > File and choose "Discard Duplicates".
 */
const { spawnSync } = require('child_process');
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
const PDF_SKILL = path.resolve(SKILL_ROOT, '..', 'literature-download');
const PDF_SCRIPT = path.join(PDF_SKILL, 'download-paper.js');
const CITATION_SCRIPT = path.join(SKILL_ROOT, 'download-citation.js');
const BUNDLE_SCRIPT = path.join(SKILL_ROOT, 'bundle-endnote.js');
const DEFAULT_OUT = path.join(WORKSPACE_ROOT, 'papers', 'citations');
const DEFAULT_PDF_OUT = path.join(WORKSPACE_ROOT, 'papers', 'downloads');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--doi') out.doi = argv[++i];
    else if (a === '--title') out.title = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--pdf-out') out.pdfOut = argv[++i];
    else if (a === '--no-pdf') out.noPdf = true;
    else if (a === '--skip-existing') out.skipExisting = true;
    else if (a === '--import') out.import = true;
    else if (a === '--window-title') out.windowTitle = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('Unknown argument: ' + a);
  }
  return out;
}

function runNode(script, args, cwd, timeout = 300000) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    windowsHide: true
  });
}

function usage() {
  console.log(`Usage:
  node run-pipeline.js --doi "10.1021/acs.jpca.6c03636"
  node run-pipeline.js --title "full paper title"
  Options:
    --doi <doi>       DOI
    --title <title>   Full title; resolved through Crossref by the PDF step
    --out <dir>       Citation output (default ${DEFAULT_OUT})
    --pdf-out <dir>   PDF output (default ${DEFAULT_PDF_OUT})
    --no-pdf          Skip the PDF download; only generate citations
    --skip-existing   Skip citation generation if the DOI is already in the manifest
    --import          Import the combined ENW into EndNote after bundling
    --window-title    EndNote window title to target, e.g. "My EndNote Library.enl"`);
}

function tail(s, n = 2000) {
  const t = String(s || '');
  return t.length > n ? t.slice(-n) : t;
}

const args = parseArgs(process.argv);
if (args.help) { usage(); process.exit(0); }
if (!args.doi && !args.title) { usage(); process.exit(2); }

let doi = args.doi || '';
let pdfOk = false;

if (!args.noPdf) {
  if (!fs.existsSync(PDF_SCRIPT)) {
    console.error('找不到 PDF skill：' + PDF_SCRIPT);
  } else {
    const pdfArgs = [];
    if (args.doi) pdfArgs.push('--doi', args.doi);
    else pdfArgs.push('--title', args.title);
    if (args.pdfOut) pdfArgs.push('--out', path.resolve(args.pdfOut));
    console.log('=== PDF STEP ===');
    const r = runNode(PDF_SCRIPT, pdfArgs, PDF_SKILL);
    process.stdout.write(r.stdout || '');
    process.stderr.write(r.stderr || '');
    pdfOk = r.status === 0;
    const m = String(r.stdout || '').match(/^DOI\s+(.+)$/m);
    if (m) doi = m[1].trim();
    if (!pdfOk) console.error('PDF step failed; citation step will continue if a DOI is available.');
  }
}

console.log('=== CITATION STEP ===');
const citationArgs = [];
if (doi) citationArgs.push('--doi', doi);
else citationArgs.push('--title', args.title);
if (args.out) citationArgs.push('--out', path.resolve(args.out));
if (args.skipExisting) citationArgs.push('--skip-existing');
const c = runNode(CITATION_SCRIPT, citationArgs, SKILL_ROOT);
process.stdout.write(c.stdout || '');
process.stderr.write(c.stderr || '');

if (c.status !== 0) {
  console.error('Citation step failed.');
  process.exit(1);
}

const citationDir = args.out ? path.resolve(args.out) : DEFAULT_OUT;
console.log('=== BUNDLE STEP ===');
const b = runNode(BUNDLE_SCRIPT, [citationDir], SKILL_ROOT, 60000);
process.stdout.write(b.stdout || '');
process.stderr.write(b.stderr || '');

let importSkipped = false;
if (args.import) {
  if (!args.windowTitle) {
    console.error('--import requires --window-title so the correct EndNote library is targeted.');
    process.exit(2);
  }
  if (!pdfOk) {
    console.log('=== ENDNOTE IMPORT STEP ===');
    console.log('IMPORT_SKIPPED PDF_FAILED');
    console.error('PDF step failed (or was skipped); not importing a record without an attachment.');
    console.error('Fix the PDF step first, then rerun with --import.');
    importSkipped = true;
  } else {
    const enwMatch = String(b.stdout || '').match(/^ENW\s+(.+?)\s+\d+$/m);
  if (!enwMatch) {
    console.error('Could not find the combined ENW path from bundle-endnote.js.');
    process.exit(2);
  }
  const importer = path.join(SKILL_ROOT, 'import-endnote.ps1');
  const powershell = process.env.LIT_POWERSHELL
    || (process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe');
  console.log('=== ENDNOTE IMPORT STEP ===');
  const r = spawnSync(powershell, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', importer,
    '-EnwPath', enwMatch[1].trim(), '-WindowTitle', args.windowTitle
  ], { encoding: 'utf8', timeout: 180000, windowsHide: true });
  process.stdout.write(r.stdout || '');
  process.stderr.write(r.stderr || '');
  if (r.status !== 0) {
    console.error('EndNote import step failed.');
    process.exit(1);
  }
    console.log('IMPORT_OK');
  }
}

console.log('PIPELINE_DONE');
console.log('PDF_OK', args.noPdf ? 'SKIPPED' : pdfOk);
console.log('CITATION_OK', c.status === 0);
console.log('NEXT', args.import
  ? (importSkipped ? 'EndNote import skipped: PDF failed' : 'EndNote import completed')
  : 'EndNote: File > Import > File; EndNote Import; Discard Duplicates');
if (!pdfOk && !args.noPdf) {
  console.error('Note: PDF step did not complete; citation may still be usable without an attachment.');
}
process.exit(0);
