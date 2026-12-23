# NeuroQuery — chat with any PDF

Ask questions about a PDF and get answers grounded strictly in its text, with clickable page citations that open and highlight the source passage. Each user has an account with their own documents, saved chats and search history.

## Features

- **Accounts:** sign up / sign in with email and password; profile page (name, password change, delete account).
- **Dashboard** with a left sidebar menu: Dashboard, Chat, My Documents, Sample Library, Recent Searches, Upload New Document, Profile.
- **Chat:** answers explain the document clearly with a practical example, cite page numbers and quote the source; the PDF viewer jumps to and highlights the cited passage.
- **Diagrams and images:** charts, diagrams, photos and scanned pages inside the PDF are extracted, described by a vision model (so they are searchable), shown in the chat when relevant, explained, and outlined in the PDF viewer.
- **Web comparison:** with "Web on", each answer also searches the internet and shows a "Document vs. web" comparison (agrees / differs / adds context) with clickable source links. Turn it off for document-only answers.
- **Multilingual voice (STT / TTS / Voice Mode):** pick **Auto-detect** or 16+ languages (English, Telugu, Hindi, Tamil, Kannada, Malayalam, Bengali, Marathi, Spanish, French, German, Portuguese, Arabic, Japanese, Chinese) directly in the chat bar. Use the **Mic** button for Speech-to-Text (zero-quota browser `SpeechRecognition` for explicit languages, or **Groq Whisper** `whisper-large-v3-turbo` fallback / auto-detect), **Listen** on any answer for free unlimited Text-to-Speech (`speechSynthesis` with Unicode script detection), and **Voice mode** for hands-free Speech-to-Speech conversations. Answers follow your chosen language while keeping document quotes verbatim.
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
  - `server/insight.ts`: the answer pipeline on [Groq](https://groq.com): vision model explains relevant diagrams, a search-enabled model gathers web findings, and a final model writes the structured answer (explanation, example, citations, document-vs-web comparison). Each step falls back to another model on rate limits, and the web/diagram steps are skipped (with a note) rather than failing the answer.

### Groq models and limits

| Step | Default model(s) | Override |
|---|---|---|
| Diagram reading (vision) | `qwen/qwen3.8-27b` | `GROQ_VISION_MODEL` |
| Web search | `openai/gpt-oss-120b`, `openai/gpt-oss-20b` | `GROQ_SEARCH_MODEL` |
| Final answer | `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` | `GROQ_ANSWER_MODEL` |

Groq's free tier allows about 8,000 tokens per minute and ~100 requests per day per model; one web search uses most of a minute's budget. For demos or real users, use Groq's paid Developer tier.

Limitation: diagrams drawn as vector graphics (lines and shapes rather than an embedded image) are not extracted as separate figures; their text labels are still searchable and they are visible in the PDF viewer.

## Run locally

**Prerequisites:** Node.js **22.18 or newer** (for native TypeScript type-stripping and the built-in `node:sqlite` module without experimental flags).

1. Install dependencies:
   ```bash
   npm install
   ```
2. Create `.env.local` with your Groq API key (see `.env.example` for all options):
   ```
   GROQ_API_KEY=gsk_...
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
| Environment | `GROQ_API_KEY` (required), `DATA_DIR` pointing at the persistent disk |

- **Render:** add a Disk (e.g. mounted at `/var/data`) and set `DATA_DIR=/var/data`. Free instances have no disk, so accounts would be lost on every restart.
- **Railway:** attach a Volume and set `DATA_DIR` to its mount path.
- Run a single instance: the SQLite file and uploads live on that instance's disk.
- Serve over HTTPS (all of these hosts do); session cookies are marked `Secure` automatically on HTTPS.
- Never commit `.env.local` or the `data/` folder (both are git-ignored).

## Notes

- Scanned (image-only) PDFs have no selectable text; their pages are extracted as images and described/transcribed in the background by the vision model so they become searchable once processed (set `DESCRIBE_SAMPLE_FIGURES=true` to also pre-describe built-in sample figures on startup).
- Per-user rate limits protect the Groq quota: `RATE_LIMIT_CHAT`, `RATE_LIMIT_UPLOAD`, `RATE_LIMIT_AUTH` (per minute).
