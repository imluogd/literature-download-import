---
name: literature-citation
description: Resolve a paper by DOI or full title through Crossref and generate EndNote-compatible ENW/RIS citation files, with the downloaded PDF attached and a summary in the Research Notes field. Use with literature-download for PDFs; optionally import through EndNote File > Import > File with Discard Duplicates.
---

# Literature citation to EndNote

Use this skill when the user supplies a DOI or a full paper title and wants a
**citation file** suitable for EndNote. It resolves the record through Crossref,
writes `.enw` and/or `.ris`, and links the PDF produced by `literature-download`
when that PDF is present in the PDF manifest.

Citation generation is deliberately **read-only with respect to EndNote**.
The optional `import-endnote.ps1` is the only component that writes to EndNote;
it always uses `File > Import > File` with `Discard Duplicates` and never
deletes, moves, or edits existing references. Without `--import`, the workflow
stops at the generated ENW/RIS files.

## Scope split

- `literature-download` — title/DOI → **PDF** + `papers/downloads/manifest.json`.
- `literature-citation` — title/DOI → **`.enw` / `.ris`** + `papers/citations/citation-manifest.json`.
- EndNote — `File > Import > File` → `Discard Duplicates`.

The citation skill can run without the PDF skill; in that case the citation is
still generated, but no PDF path is attached.

## Pipeline

```text
title / DOI
  ├─ literature-download  → PDF + papers/downloads/manifest.json
  └─ literature-citation  → .enw/.ris + papers/citations/citation-manifest.json
                              └─ bundle-endnote.js → EndNote-Import-YYYY-MM-DD.enw
                                                   └─ EndNote > Import > File
                                                      (Discard Duplicates)
```

For a batch, run `download-citation.js` once per DOI/title, then
`bundle-endnote.js` once; import the combined file.

`run-pipeline.js` executes the PDF, citation, and bundle steps in one command.
With `--import --window-title "..."` it also calls `import-endnote.ps1`, which
performs EndNote's `File > Import > File` with `Discard Duplicates`. Without
those flags it stops before EndNote import, leaving the combined ENW for a
manual import.

## Prerequisites

1. Chrome is running with CDP on `http://127.0.0.1:9222`. This is the same
   dedicated browser used by `literature-download`.
2. `playwright-core` is available. By default the script loads it from the
   sibling `literature-download/node_modules/playwright-core`; override with
   `LIT_PLAYWRIGHT` if the skills are installed elsewhere.
3. Crossref access is required. USTC WebVPN login is **not** required for
   Crossref, but the browser must be running.

If the browser is not running, run from the `literature-download` directory:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ".\ensure-browser.ps1"
```

## Usage

Run from this skill's base directory:

```powershell
# One command: PDF -> citation -> combined ENW
node run-pipeline.js --doi "10.1021/acs.jpca.6c03636"
node run-pipeline.js --title "Multi-Temperature VOCs+OH rate coefficients prediction via GCN constrained by the Arrhenius equation"

# Add automatic EndNote import with Discard Duplicates
node run-pipeline.js --doi "10.1021/acs.jpca.6c03636" --import --window-title "My EndNote Library.enl"

# DOI
node download-citation.js --doi "10.1021/acs.jpca.6c03636"

# Full title (Crossref best match; type-aware ranking)
node download-citation.js --title "Multi-Temperature VOCs+OH rate coefficients prediction via GCN constrained by the Arrhenius equation"

# Explicit PDF attachment (otherwise auto-detected from papers/downloads/manifest.json)
node download-citation.js --doi "10.1016/j.cej.2025.169477" --pdf "<workspace>/papers/downloads/<doi> - <title>.pdf"

# Only one format, custom output directory
node download-citation.js --doi "10.1063/5.0301018" --format enw --out "<workspace>/papers/citations"

# After several runs: combine all records into one import file
node bundle-endnote.js
```

Options:

| Option | Meaning |
|---|---|
| `--doi <doi>` | DOI to resolve. |
| `--title <title>` | Full title; resolved through Crossref. |
| `--pdf <file>` | PDF to place in the ENW `%>` (File Attachments) field. |
| `--out <dir>` | Output directory (default `<workspace>\papers\citations`). |
| `--format <fmt>` | `enw`, `ris`, or `both` (default `both`). |
| `--skip-existing` | Skip if the DOI is already in `citation-manifest.json`. |

`run-pipeline.js` accepts `--doi`/`--title`, plus `--out`, `--pdf-out`,
`--no-pdf`, `--skip-existing`, and `--import --window-title`. It runs the PDF
downloader, the citation generator, and `bundle-endnote.js` in sequence, and
prints the final ENW/RIS paths. `--import` calls `import-endnote.ps1` with
`Discard Duplicates`; without it, the pipeline stops before EndNote import.

If the PDF step failed (or `--no-pdf` was used), `--import` is **skipped** and
the pipeline prints `IMPORT_SKIPPED PDF_FAILED`. It will not create a
no-attachment EndNote record that later cannot receive a PDF via
`Discard Duplicates`.

Outputs:

- `<doi> - <title>.enw` — EndNote tagged format, includes `%>` PDF attachment when found.
- `<doi> - <title>.ris` — RIS format, includes `L1` PDF path when found.
- `citation-manifest.json` — DOI, title, type, authors, journal, year, volume,
  issue, pages, summary, PDF path, staged `pdf_link`, ENW/RIS paths.
- `pdf-links\<doi>.pdf` — space-free PDF copies used by ENW `%>`; EndNote's
  tagged import does not reliably handle spaces in attachment paths. Keep this
  directory while its ENWs may be imported; EndNote may store an absolute link.
- `EndNote-Import-YYYY-MM-DD.enw` / `.ris` — combined file from
  `bundle-endnote.js`; use this to import all records in one operation.

The script prints `DOI`, `TITLE`, `TYPE`, `ENW`, `RIS`, `PDF`, and `MANIFEST`.
A title lookup also prints `TITLE_MATCH` and `MATCH_TYPE`.

## Import into EndNote (safe method)

1. Open the target EndNote library.
2. Select `File > Import > File`.
3. Choose the generated `.enw` (or the combined `EndNote-Import-YYYY-MM-DD.enw`).
4. Set **Import Option** to `EndNote Import`.
5. Set **Duplicates** to `Discard Duplicates`.
6. Set **Text Translation** to `UTF-8`.
7. Click `Import`.

For `.ris`, choose **Import Option** = `Reference Manager (RIS)` and the same
`Discard Duplicates` setting.

`Discard Duplicates` is EndNote's **library-level** check: it compares the
incoming record against the open library and skips it when EndNote considers it
a duplicate. By default EndNote compares Author, Year, Title, and Reference
Type; if your library's records differ in those fields, set DOI as an additional
duplicate field in `Edit > Preferences > Duplicates` for more reliable matching.
`--skip-existing` is narrower — it only checks this skill's
`citation-manifest.json`, so it prevents regenerating a citation file but does
not know what is already inside EndNote.

Important: `Discard Duplicates` only prevents a **new duplicate record**. It does
not update an existing record and does not attach a PDF to an already-present
record. If the paper is already in the library without a PDF, importing the ENW
again will skip it; attaching that PDF is a separate update step.

**Do not double-click the `.enw` as the normal workflow.** EndNote's default
open/import behavior is `Import All`, so a library that already contains the
paper can receive a duplicate. The explicit `File > Import > File` dialog is
what lets you choose `Discard Duplicates`.

After import, the new records appear in EndNote's temporary **Imported
References** group. Check the paperclip/File Attachments column for the PDF.
If the PDF is not attached, confirm the path in the `.enw` `%>` line still
exists, or attach it with `References > File Attachments > Attach File`.

## Automatic import (optional)

`import-endnote.ps1` performs the same `File > Import > File` operation through
Win32 UI automation and always selects:

- Import Option: `EndNote Import`
- Duplicates: `Discard Duplicates`
- Text Translation: `UTF-8`

Run it with the **exact EndNote library window title** so it cannot import into
the wrong library:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ".\import-endnote.ps1" `
  -EnwPath "<workspace>\papers\citations\EndNote-Import-YYYY-MM-DD.enw" `
  -WindowTitle "My EndNote Library.enl"
```

Use `-InspectOnly` to open the dialog, select the file/options, verify that the
Import button is enabled, then cancel without importing:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ".\import-endnote.ps1" `
  -EnwPath "..." -WindowTitle "My EndNote Library.enl" -InspectOnly
```

The script dismisses EndNote's summary dialog after import and exits 0. It does
not delete, move, or edit existing references. If the EndNote menu layout differs
from EndNote 21's classic menu, the script reports `Import File dialog not found`
rather than guessing.

**Do not click, type, or switch windows while the importer is running.** The
importer uses global mouse events and Unicode `SendInput`; another click/focus
change can send input to the wrong window. Run it unattended, then verify the
result.

The importer now has a foreground guard: it shows a 3-second countdown, then
checks `GetForegroundWindow()` immediately before every menu click / filename
click / text input / Import click. If the foreground is no longer the expected
EndNote window or dialog, it aborts, closes any dialogs it opened, and exits 1.
This is a best-effort guard, not a hard input lock; a click in the tiny window
between check and input can still race.

The result dialog text is not always exposed by EndNote 21. If `RESULT` is empty,
the import still completed if the dialog closed and the script exited 0; verify
the record count in EndNote before relying on it.

The one-command pipeline can call it after bundling:

```powershell
node run-pipeline.js --doi "10.1021/acs.jpca.6c03636" `
  --import --window-title "My EndNote Library.enl"
```

`--import` requires `--window-title`; this is deliberate, because multiple
EndNote library windows can be open.

## Title matching

Crossref candidates are ranked by title score plus a type adjustment:
`journal-article`/`proceedings-article` are preferred; `.s001` supporting-
information components and `10.2139/` SSRN preprints are downranked.
`MATCH_TYPE` shows the selected Crossref type. If a title still resolves to a
supplement or preprint, rerun with `--doi` and the main published DOI.

## Research Notes summary

Each ENW record includes a `%<` line, which EndNote imports into the
**Research Notes** field. The summary is deterministic (no LLM call):

- first 2–3 sentences of the Crossref abstract (up to 700 characters);
- if no abstract exists, the paper title;
- followed by `Journal`, `Year`, `DOI`, and whether the PDF is attached.

Example shape:

```text
Summary: <2–3 abstract sentences> | Journal: ...; Year: ...; DOI: ...; PDF attached
```

This is intentionally separate from the Abstract field, so you can edit your own
notes in Research Notes without touching the publisher abstract.

## EndNote field mapping

| ENW tag | EndNote field |
|---|---|
| `%0` | Reference Type (`Journal Article`) |
| `%A` | Author (one per line) |
| `%T` | Title |
| `%J` | Journal |
| `%D` | Year |
| `%V` / `%N` / `%P` | Volume / Issue / Pages |
| `%R` | DOI |
| `%U` | URL |
| `%@` | ISSN |
| `%X` | Abstract |
| `%<` | Research Notes (summary) |
| `%>` | File Attachments (absolute PDF path) |

For RIS, `N1` carries the same summary into the Notes field; `L1` carries the
PDF path. ENW is the primary format for EndNote because it maps `%<` to
Research Notes explicitly.

The `%>` value points into `papers/citations/pdf-links/` and contains no spaces.
EndNote's tagged import truncates attachment paths at spaces; the staged copy is
what makes PDF attachment work reliably. The original PDF remains in
`papers/downloads/`.

## Notes and limits

- **No library writes.** This skill never imports, edits, moves, or deletes
  EndNote records; it only writes citation files and its own manifest.
- **PDF attachment is a link.** The `%>` field stores the absolute PDF path.
  Moving the PDF later breaks the link; re-run with `--pdf` or attach it in
  EndNote.
- **One record at a time.** Run once per DOI/title. For a batch, loop over the
  PDF manifest or extend the CLI deliberately rather than bulk-importing.
- **Crossref flakiness.** The script retries Crossref requests three times with
  backoff; if all attempts fail, rerun the command.
- **HTML/anti-bot pages are not bypassed.** This skill only uses Crossref JSON;
  publisher PDF access belongs to `literature-download`.
- **License.** Use citations and PDFs within the school's subscription terms
  and for personal research.

## Files

- `download-citation.js` — Crossref resolver and ENW/RIS writer.
- `bundle-endnote.js` — combine all manifest entries into one ENW/RIS.
- `run-pipeline.js` — title/DOI → PDF → citation → bundle → optional import.
- `import-endnote.ps1` — Win32 UI automation for Import File + Discard Duplicates.
- `REVIEW-FOR-LLM.md` — audit brief; not used at runtime.
- `SKILL.md` — this document.
- Sibling skill: `../literature-download` — PDF downloader and browser setup.
