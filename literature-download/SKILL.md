---
name: literature-download
description: Download paper PDFs by DOI or full title through USTC WebVPN using a visible CDP-controlled Chrome. Supports ACS, Wiley, Elsevier, APS, and generic DOI landing pages. PDF only; citation/EndNote files are handled by literature-citation. Requires a one-time USTC school-ID/WebVPN login.
---

# Literature PDF download by DOI or title

Use this skill when the user supplies a DOI or a full paper title and wants the **PDF** saved locally. Citation generation and EndNote import are out of scope here; use `literature-citation` for the ENW/RIS citation file. Discovery/search is out of scope: resolve the title through Crossref, then download the publisher PDF through the school's WebVPN.

## Scope split

- This skill: title/DOI → downloaded **PDF** + `papers/downloads/manifest.json`.
- `literature-citation`: title/DOI → **`.enw` / `.ris`** + `papers/citations/citation-manifest.json`.
- EndNote: `File > Import > File` with `Discard Duplicates`.

`literature-citation` reads this skill's `manifest.json` to attach the downloaded
PDF path to the citation automatically.

For a one-command run that downloads the PDF, generates the citation, and builds
the combined EndNote ENW, use `literature-citation/run-pipeline.js`.

## Hard prerequisites

1. Chrome is running with CDP on `http://127.0.0.1:9222`.
2. That Chrome uses a dedicated profile, by default `%LOCALAPPDATA%\lit-paper-browser\profile-chrome` (override with `LIT_CHROME_PROFILE`).
3. The profile is logged in to **USTC WebVPN** at `https://wvpn.ustc.edu.cn/` with the user's school ID.

The profile is deliberately separate from the user's daily Chrome so that automation never touches their main session. A fresh profile needs one manual login; the session then persists until USTC expires it.

**Never ask for, type, read, or store the school password.** Open the login page and let the user authenticate in the visible window.

## First-time setup

Run from the skill base directory (the directory containing this `SKILL.md`):

```powershell
cd "<skill base directory>"
powershell -NoProfile -ExecutionPolicy Bypass -File ".\ensure-browser.ps1"
```

If WebVPN shows the USTC unified-authentication page, ask the user to log in in that window. After login, verify the portal shows the user's school ID and the resource tiles (`图书馆`, `学校主页`, etc.). Do not continue until it does.

Then check readiness (waits up to 16 seconds for the SPA to render):

```powershell
node readiness-check.js
```

`LOGGED_IN: true` and exit code 0 mean the browser and WebVPN session are ready.

## Usage

Run from the skill base directory:

```powershell
# DOI
node download-paper.js --doi "10.1021/ef010261+"

# Full title (Crossref best match; threshold 0.72)
node download-paper.js --title "An experimental and kinetic modeling study of cyclopentadiene pyrolysis: First growth of polycyclic aromatic hydrocarbons"

# Custom output directory
node download-paper.js --doi "10.1002/prep.202000087" --out "<workspace>/papers/energetic-materials"
```

Default output: `<workspace>/papers/downloads`, computed from the skill's real path (two levels above the skill directory). The file is named `<doi> - <title>.pdf`. Each run appends/replaces a record in `<out>\manifest.json`.

The script prints `DOI`, `TITLE`, `PUBLISHER`, `SAVED`, `BYTES`, `IS_PDF`, and `MANIFEST`. Title lookups also print `TITLE_MATCH` and `MATCH_TYPE`. Treat a run as successful only when it prints `SAVED`, prints `IS_PDF true`, and exits with code 0.

Title candidates are ranked by title score plus a small type adjustment: `journal-article`/`proceedings-article` are preferred, while `.s001` supporting-information components and `10.2139/` SSRN preprints are downranked. `MATCH_TYPE` shows the selected Crossref type. If a title still resolves to a supplement or preprint, rerun with `--doi` and the main published article DOI.

## Paths and overrides

Skill-internal paths (`download-paper.js`, `ensure-browser.ps1`, `readiness-check.js`) are resolved relative to the skill base directory or `__dirname`, not the caller's current directory. Machine-specific paths are configurable:

- `LIT_OUT` — output directory (default `<workspace>\papers\downloads`).
- `LIT_CHROME_PROFILE` — dedicated Chrome profile (default `%LOCALAPPDATA%\lit-paper-browser\profile-chrome`).
- `LIT_CHROME` — Chrome executable (default: auto-detected from the standard Chrome install locations).
- `LIT_CDP_URL` — CDP endpoint (default `http://127.0.0.1:9222`).
- `LIT_CDP_PORT` — CDP port used by `ensure-browser.ps1` (default `9222`).

## Publisher routes used

All routes go through the WebVPN-encoded URL (`https://wvpn.ustc.edu.cn/https/<token>/...`), never direct publisher access.

| Publisher | DOI prefix | PDF route |
|---|---|---|
| ACS | `10.1021/` | article page -> `/article-pdf/...` PDF link; fall back to `/doi/pdf/<doi>` |
| Wiley | `10.1002/` | `/doi/pdfdirect/<doi>?download=true` |
| Elsevier | `10.1016/` | article page -> parse `md5`/`pid` -> `pdfft` -> signed S3 PDF |
| APS | `10.1103/` | `/pdf/<doi>` (falls back to `/prl/pdf/<doi>`) |
| Generic | other | DOI landing page -> `citation_pdf_url` or `.pdf` link |

Wiley's `/doi/pdf/...` returns 502 through WebVPN; use `pdfdirect`. Elsevier's `pdfft` URL alone returns an HTML challenge; the browser must follow it to the signed S3 URL and then fetch that URL.

ACS's `/doi/pdf/<doi>` is often blocked by a Cloudflare `Just a moment...` challenge (HTTP 403) even when the article page loads normally. The script reads the article page's publisher-provided `/article-pdf/...` link and fetches that instead; `/doi/pdf/` is only a fallback when no such link exists.

SSRN's `10.2139/` prefix is routed as `Generic`, not Elsevier: SSRN is Elsevier-owned but has no ScienceDirect PII.

## Verification

- File header must be `%PDF-`. The script enforces this and exits non-zero otherwise.
- Re-open the PDF and check the page count/title when the user needs visual confirmation.
- Keep the generated `manifest.json`; it records DOI, title, publisher, journal, year, bytes, and local path.

## Notes and limits

- **School access is mandatory.** Direct ACS/Wiley/Elsevier/APS requests from this machine hit Cloudflare or anti-bot pages. Do not try to bypass them.
- **Crossref tab:** DOI/title resolution opens a temporary `api.crossref.org` tab in the automation Chrome. The script closes it as soon as resolution finishes (and on failure); if a run is interrupted, close any leftover tab.
- **CAPTCHA / human verification:** stop and ask the user to complete it in the visible window. Never click it programmatically, never use a solver, and never retry around it.
- **Google Scholar** is not part of this skill. It aggressively rate-limits (HTTP 429) shared VPN IPs. Use Crossref/OpenAlex/Semantic Scholar for discovery, or let the user provide the DOI/title.
- **Rate:** one paper at a time; leave at least 3–5 seconds between downloads. Do not bulk-scrape a publisher or download an entire journal issue.
- **License:** use only within the school's subscription terms, for personal research. Do not redistribute PDFs.
- **Session expiry:** if WebVPN redirects to `id.ustc.edu.cn`, or the script reports `WebVPN 未登录`, ask the user to log in again. Do not attempt to automate the login form.
- **Unsupported publisher:** if the DOI is not ACS/Wiley/Elsevier/APS and the generic landing page has no `citation_pdf_url`/PDF link, stop and report which publisher needs an adapter. Do not guess a PDF URL.

## Troubleshooting

| Symptom | Action |
|---|---|
| `无法连接 Chrome CDP` | Run `ensure-browser.ps1`; confirm port 9222 is listening. |
| CDP returns 502 or looks like "port not open" while 9222 is listening | The user's global proxy intercepted `127.0.0.1`. Set `NO_PROXY=127.0.0.1,localhost` before running. `download-paper.js`/`readiness-check.js` add this automatically; external wrappers must too. |
| `WebVPN 未登录` | User logs in at `https://wvpn.ustc.edu.cn/` in the visible Chrome. |
| Crossref `chrome-error://chromewebdata` | The script retries the Crossref request 3 times with backoff; if all attempts fail, rerun the command. |
| Title match below 0.72 | Script prints Crossref candidates; rerun with `--doi`. |
| Title resolves to `.s001` or a preprint | Auto-downranked by type; check `MATCH_TYPE`. If it still wins, use `--doi` with the main published article DOI. |
| ACS `/doi/pdf/` returns 403 "Just a moment..." | Expected Cloudflare challenge; the script uses the article page's `/article-pdf/` link instead. If the article page itself shows CAPTCHA, stop and ask the user. |
| Wiley 502 | Confirm route is `/doi/pdfdirect/...`, not `/doi/pdf/...`. |
| Elsevier `未找到 md5/pid` | Article may be unavailable or page changed; open the article in Chrome and inspect. |
| Downloaded file is HTML | Publisher challenge/anti-bot page; do not bypass. Report the URL and ask the user to verify access. |
| WebVPN prefix parse failure | Reload the portal and retry; the encoded token may have expired. |

## Files

- `download-paper.js` — CLI implementation.
- `readiness-check.js` — waits for the WebVPN SPA and verifies CDP + login.
- `ensure-browser.ps1` — starts/reuses the CDP Chrome and opens WebVPN.
- `package.json` — `playwright-core` dependency.
