# literature-download + literature-citation

Two companion agent **skills** that turn a paper title or DOI into:

1. a downloaded **PDF**, and
2. an **EndNote-ready citation** (`.enw` / `.ris`) that already carries the PDF
   attachment and a short summary in the *Research Notes* field,

with an optional one-command step that imports the result into EndNote using
**File > Import > File** and **Discard Duplicates**.

Everything is plain Node.js + PowerShell. No external services beyond Crossref,
the publisher sites you already have access to, and EndNote itself.

## What is in here

```text
literature-download/     title/DOI -> PDF
  SKILL.md               skill instructions
  download-paper.js      Crossref lookup + WebVPN PDF download
  ensure-browser.ps1     starts a dedicated CDP Chrome
  readiness-check.js     verifies CDP + WebVPN session

literature-citation/     title/DOI -> ENW/RIS -> (optional) EndNote import
  SKILL.md               skill instructions
  download-citation.js   Crossref -> ENW/RIS + PDF link + Research Notes
  bundle-endnote.js      merges many ENW/RIS into one import file
  run-pipeline.js        PDF -> citation -> bundle -> optional import
  import-endnote.ps1     Win32 UI automation for Import File + Discard Duplicates
```

## Requirements

- Windows 10/11
- Node.js 18+
- Google Chrome
- `playwright-core` (`npm install` inside `literature-download/`)
- Access to the publisher content you use, through your institution (the
  bundled flow assumes a WebVPN portal; adapt `WEBVPN` / `StartUrl` if yours
  differs)
- EndNote 21 (only needed for the automatic import step)

## Install

Clone this repository so the two skill folders sit side by side, then:

```powershell
cd literature-download
npm install

# start the automation Chrome (dedicated profile, CDP on 9222)
powershell -NoProfile -ExecutionPolicy Bypass -File .\ensure-browser.ps1

# sign in to your WebVPN portal once in that Chrome window, then:
node .\readiness-check.js
# expect: LOGGED_IN: true
```

The dedicated Chrome profile lives in
`%LOCALAPPDATA%\lit-paper-browser\profile-chrome` by default. It is deliberately
separate from your daily browser.

## Usage

### Download a PDF

```powershell
cd literature-download
node download-paper.js --doi "10.1021/acs.jpca.6c03636"
node download-paper.js --title "Multi-Temperature VOCs + OH Rate Coefficients Prediction ..."
```

### Generate a citation file

```powershell
cd literature-citation
node download-citation.js --doi "10.1021/acs.jpca.6c03636"
```

Outputs a `.enw`, a `.ris`, and updates `citation-manifest.json`. The ENW
contains `%<` (Research Notes) and `%>` (PDF attachment) fields.

### One command: PDF -> citation -> combined ENW

```powershell
node run-pipeline.js --doi "10.1021/acs.jpca.6c03636"
```

### ...and import it into EndNote

```powershell
node run-pipeline.js --doi "10.1021/acs.jpca.6c03636" `
  --import --window-title "My EndNote Library.enl"
```

`--window-title` must match the EndNote library window, because several
libraries can be open at once.

Or import an existing ENW directly:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\import-endnote.ps1 `
  -EnwPath ".\EndNote-Import-YYYY-MM-DD.enw" `
  -WindowTitle "My EndNote Library.enl"
```

Add `-InspectOnly` to open the dialog, select the file and options, confirm the
Import button is enabled, then cancel without importing.

## What the importer guarantees

`import-endnote.ps1` always selects:

| Option | Value |
|---|---|
| Import Option | `EndNote Import` |
| Duplicates | `Discard Duplicates` |
| Text Translation | `UTF-8` |

It never deletes, moves, or edits existing references. It shows a 3 second
countdown and checks the foreground window immediately before every click and
keystroke; if focus moved, it aborts, closes the dialogs it opened, and exits 1.

`Discard Duplicates` prevents *new duplicate records*. It does not update an
existing record and does not attach a PDF to a record that is already present.

## Environment variables

| Variable | Meaning | Default |
|---|---|---|
| `LIT_OUT` | PDF output directory | `<workspace>/papers/downloads` |
| `LIT_CITATION_OUT` | citation output directory | `<workspace>/papers/citations` |
| `LIT_CHROME_PROFILE` | dedicated Chrome profile | `%LOCALAPPDATA%\lit-paper-browser\profile-chrome` |
| `LIT_CHROME` | Chrome executable | auto-detected |
| `LIT_CDP_URL` | CDP endpoint | `http://127.0.0.1:9222` |
| `LIT_CDP_PORT` | CDP port for `ensure-browser.ps1` | `9222` |
| `LIT_PLAYWRIGHT` | path to `playwright-core` if not in the sibling skill | sibling skill |
| `LIT_POWERSHELL` | `powershell.exe` used by `run-pipeline.js --import` | `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` |

`<workspace>` is the directory two levels above the skill folder.

## Publisher routes

All requests go through the WebVPN-encoded URL, never direct publisher access.

| Publisher | DOI prefix | Route |
|---|---|---|
| ACS | `10.1021/` | article page -> `/article-pdf/...` (falls back to `/doi/pdf/`) |
| Wiley | `10.1002/` | `/doi/pdfdirect/<doi>?download=true` |
| Elsevier | `10.1016/` | article page -> `md5`/`pid` -> `pdfft` -> signed S3 URL |
| APS | `10.1103/` | `/pdf/<doi>` (falls back to `/prl/pdf/<doi>`) |
| other | — | DOI landing page -> `citation_pdf_url` or a `.pdf` link |

Title lookups are ranked by Crossref title score plus a small type adjustment:
`journal-article` / `proceedings-article` are preferred, while `.s001`
supporting-information components and `10.2139/` preprints are downranked.

## Known limits

- **Rate limits are real.** Elsevier in particular throttles aggressive batches.
  Use a slow cadence (a minute between retries works much better than a few
  seconds) and expect a few article-level failures.
- **Cloudflare-protected publishers** (for example some Taylor & Francis
  articles) return an interstitial that automation should not try to bypass.
- **EndNote UI automation is layout dependent.** The importer drives the classic
  EndNote 21 menu and the standard Win32 import dialog. A different layout or
  language makes it fail with `Import File dialog not found` rather than click
  blindly.
- **Do not touch the mouse or keyboard while the importer runs.** It uses global
  mouse events and Unicode `SendInput`; the foreground guard is best effort.
- **PDF attachment paths must not contain spaces.** Citations point at
  space-free copies under `papers/citations/pdf-links/`; keep that directory.
- **Crossref only.** This is not a discovery tool and does not scrape Google
  Scholar.

## Legal

Use this only for content you are entitled to access, for personal research.
Do not redistribute downloaded PDFs.
