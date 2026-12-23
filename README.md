# NeuroQuery — chat with any PDF

Ask questions about a PDF and get answers grounded strictly in its text, with clickable page citations that open and highlight the source passage. Each user has an account with their own documents, saved chats and search history.

## Features

- **Accounts:** sign up / sign in with email and password; profile page (name, password change, delete account).
- **Dashboard** with a left sidebar menu: Dashboard, Chat, My Documents, Sample Library, Recent Searches, Upload New Document, Profile.
- **Chat:** answers explain the document clearly with a practical example, cite page numbers and quote the source; the PDF viewer jumps to and highlights the cited passage.
- **Diagrams and images:** charts, diagrams, photos and scanned pages inside the PDF are extracted, described by a vision model (so they are searchable), shown in the chat when relevant, explained, and outlined in the PDF viewer.
- **Web comparison:** with "Web on", each answer also searches the internet and shows a "Document vs. web" comparison (agrees / differs / adds context) with clickable source links. Turn it off for document-only answers.
- **Multilingual voice (STT / TTS / Voice Mode / Explain):** pick **Auto-detect**, **Tenglish (`abc`)**, **Hinglish**, or 20+ languages directly in the chat bar. Uses **Gemini (`gemini-3.5-flash-lite`)** native multimodal audio for STT, **Gemini Native TTS (`gemini-2.5-flash-preview-tts`)** with selectable male/female voices and speed control (automatic browser `speechSynthesis` fallback), an always-visible **Explain** button on every answer, an **Auto-explain on/off** toggle, and hands-free **Voice mode**.
- **Accuracy analytics:** every answer gets an accuracy score (0-100) built from: *document evidence* (the server checks that the quoted excerpt really appears word-for-word on the cited page), *web consensus* (how many sources back the web side) and *agreement* (share of compared facts that match). A fact-check lists each key fact as the document vs. the web states it (match / partly matches / conflict / document only / web only, with source links), plus a recommended **best answer** labelled document, web or both (`server/accuracy.ts`).
- **Export chat to PDF:** "Export PDF" in the chat toolbar downloads a styled report of the conversation: questions, answers, examples, verified quotes with page numbers, diagrams, accuracy analytics and web sources as clickable links (`server/exportPdf.ts`; Latin and Telugu fonts are bundled).
- **Upload formats:** PDF, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), JPG and PNG, up to 50 MB. Everything that is not a PDF is converted to PDF on upload (`server/convert.ts`, `server/convertOffice.ts`), so citations, the viewer, highlighting, diagrams and export work the same for every format:
  - **Word:** headings, paragraphs, bold/italic, lists, tables and embedded PNG/JPEG pictures (via mammoth + pdfkit).
  - **Excel:** every visible sheet as a table with dates, percentages and booleans shown as in Excel; the header row repeats on each page and wide sheets are split into column groups that repeat the first column. Up to 3,000 rows and 60 columns per sheet. Read directly with jszip + fast-xml-parser.
  - **PowerPoint:** one page per slide ("Slide N"): title, subtitle, bullet levels, tables, pictures and speaker notes. Slide designs (themes, backgrounds, shapes, animations) are not reproduced.
  - **Images:** text is read with offline OCR (tesseract.js, English + Telugu) and placed as an invisible text layer exactly over the words, so answers can quote and highlight text inside the picture. Low-confidence OCR shows a warning.
  - Not supported: legacy `.doc` / `.xls` / `.ppt` (users are asked to save as the newer format), EMF/WMF/SVG pictures inside Office files, CSV, other image types.
- **My Documents:** uploaded PDFs with open, rename, delete and question counts.
- **Sample Library:** predefined documents anyone can open.
- **Recent Searches:** every question you asked, searchable, one click back to the document.

## How it works

- **Frontend:** React + Vite + Tailwind. PDFs are rendered in the browser with pdf.js.
- **Backend:** Express (`server.ts`).
  - `server/db.ts`: SQLite through Node's built-in `node:sqlite` (no database server to install). Users, sessions, documents and chat messages live in `DATA_DIR/neuroquery.db`; uploaded PDFs in `DATA_DIR/uploads/<userId>/`.
  - `server/auth.ts`: scrypt password hashing and HttpOnly session cookies.
  - `server/ai.ts`: extracts text from each PDF page and picks the pages most relevant to the question.
  - `server/figures.ts` + `server/figureStore.ts`: extract embedded images with their page positions, store them in `DATA_DIR/figures/`, and describe them in the background with a vision model.
  - `server/gemini.ts`: Gemini native multimodal Speech-to-Text (`gemini-3.5-flash-lite`), language-aware spoken explanations, and Gemini Native TTS (`gemini-2.5-flash-preview-tts`).
  - `server/insight.ts`: the answer pipeline on [Google Gemini](https://aistudio.google.com): vision model explains relevant diagrams, Google Search grounding gathers web findings, and Gemini writes the structured answer (explanation, example, citations, document-vs-web comparison). Each step falls back to another model on rate limits, and the web/diagram steps are skipped (with a note) rather than failing the answer.

### Gemini models

| Step | Default model(s) | Override |
|---|---|---|
| Upload summary | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` | `GEMINI_MODEL` |
| Diagram reading (vision) | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` | `GEMINI_VISION_MODEL` |
| Web search (grounding) | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` | `GEMINI_SEARCH_MODEL` |
| Final answer | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` | `GEMINI_ANSWER_MODEL` |
| Voice STT | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` | `GEMINI_STT_MODEL` |
| Voice TTS | `gemini-2.5-flash-preview-tts` | `GEMINI_TTS_MODEL` |

*(Note: Google Search grounding requires Search grounding quota / billing enabled in Google AI Studio; on free-tier keys without it, web search is skipped gracefully with a note and document answers continue normally.)*

Limitation: diagrams drawn as vector graphics (lines and shapes rather than an embedded image) are not extracted as separate figures; their text labels are still searchable and they are visible in the PDF viewer.

## Run locally

**Prerequisites:** Node.js **22.18 or newer** (for native TypeScript type-stripping and the built-in `node:sqlite` module without experimental flags).

1. Install dependencies:
   ```bash
   npm install
   ```
2. Create `.env.local` with your Gemini API key (see `.env.example` for all options):
   ```
   GEMINI_API_KEY=AIza...
   ```
3. Start the dev server and open http://localhost:3000, then create an account:
   ```bash
   npm run dev
   ```

For production: `npm run build` then `npm start`.

## Admin panel and demo accounts

Accounts have a role: `user` or `admin`. Admins see an extra **Admin panel** section in the sidebar:

- **Overview:** total users (and active this week), documents, pages, questions, storage, a 14-day chart of questions and new users, most-asked documents, newest users and recent activity.
- **Users:** search, promote to admin / remove admin, disable (signs them out and blocks sign-in) / re-enable, delete (removes their documents and chats).
- **All documents:** every uploaded PDF with its owner; delete any of them.
- **Activity:** every question asked on the platform, searchable, with whether it was answered from the document.

Admins can't disable, demote or delete themselves. The admin API (`/api/admin/*`, `server/admin.ts`) refuses non-admins with 403.

### Demo accounts

```bash
npm run seed
```

creates (once; running it again changes nothing):

- **Admin:** `admin@neuroquery.demo`
- **User:** `demo@neuroquery.demo`, with an uploaded document, two opened samples and saved chats
- four extra users (one disabled) so the admin charts and lists look realistic

Passwords are generated and written to `DATA_DIR/demo-credentials.txt` (git-ignored, readable only by you). To choose them yourself, set `DEMO_ADMIN_PASSWORD` / `DEMO_USER_PASSWORD` before seeding (this also resets them on existing demo accounts). On a host, set `SEED_DEMO=true` (plus the two passwords) to seed automatically at startup.

## Deploying

The app is a single Node server that stores data on disk, so it needs a host with a **persistent disk**:

| Setting | Value |
|---|---|
| Build command | `npm install && npm run build` |
| Start command | `npm start` |
| Node version | 22.18+ |
| Environment | `GEMINI_API_KEY` (required), `DATA_DIR` pointing at the persistent disk |

- **Render:** add a Disk (e.g. mounted at `/var/data`) and set `DATA_DIR=/var/data`. Free instances have no disk, so accounts would be lost on every restart.
- **Railway:** attach a Volume and set `DATA_DIR` to its mount path.
- Run a single instance: the SQLite file and uploads live on that instance's disk.
- Serve over HTTPS (all of these hosts do); session cookies are marked `Secure` automatically on HTTPS.
- Never commit `.env.local` or the `data/` folder (both are git-ignored).

## Notes

- Scanned (image-only) PDFs have no selectable text; their pages are extracted as images and described/transcribed in the background by the vision model so they become searchable once processed (set `DESCRIBE_SAMPLE_FIGURES=true` to also pre-describe built-in sample figures on startup).
- Per-user rate limits protect your Gemini quota: `RATE_LIMIT_CHAT`, `RATE_LIMIT_UPLOAD`, `RATE_LIMIT_AUTH`, `RATE_LIMIT_VOICE` (per minute).
