#!/usr/bin/env node
/**
 * Combine all ENW/RIS files recorded in citation-manifest.json into one
 * EndNote import file. This only writes a new file; it never touches EndNote.
 */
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
const DEFAULT_DIR = process.env.LIT_CITATION_OUT || path.join(WORKSPACE_ROOT, 'papers', 'citations');

const dir = path.resolve(process.argv[2] || DEFAULT_DIR);
const manifestPath = path.join(dir, 'citation-manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('找不到 citation-manifest.json：' + manifestPath);
  process.exit(2);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const records = Array.isArray(manifest) ? manifest : [];
const enw = [];
const ris = [];
for (const r of records) {
  if (r.enw && fs.existsSync(r.enw)) enw.push(fs.readFileSync(r.enw, 'utf8').trim());
  if (r.ris && fs.existsSync(r.ris)) ris.push(fs.readFileSync(r.ris, 'utf8').trim());
}

if (!enw.length && !ris.length) {
  console.error('manifest 中没有可用的 ENW/RIS 文件。');
  process.exit(3);
}

const stamp = new Date().toISOString().slice(0, 10);
const enwPath = path.join(dir, `EndNote-Import-${stamp}.enw`);
const risPath = path.join(dir, `EndNote-Import-${stamp}.ris`);
if (enw.length) fs.writeFileSync(enwPath, enw.join('\n\n') + '\n', 'utf8');
if (ris.length) fs.writeFileSync(risPath, ris.join('\n\n') + '\n', 'utf8');

console.log('RECORDS', records.length);
if (enw.length) console.log('ENW', enwPath, fs.statSync(enwPath).size);
if (ris.length) console.log('RIS', risPath, fs.statSync(risPath).size);
console.log('IMPORT', 'EndNote: File > Import > File; EndNote Import; Discard Duplicates');
