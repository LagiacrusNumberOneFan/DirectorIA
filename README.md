# DirectorIA · prototipo de explicaciones audiovisuales de 30 segundos

DirectorIA convierte una idea y, opcionalmente, documentos o enlaces públicos en una explicación audiovisual original con un storyboard revisable de exactamente 30 segundos. OpenAI prepara el storyboard y Runway Dev (Kling 4) puede generar un MP4 real cuando el servidor tiene su clave configurada y el usuario confirma el costo.

## Current state

- `directoria-mejorado.html` is the DirectorIA interface.
- `server.mjs` is a minimal local Node.js server for OpenAI Responses API and render-job orchestration.
- `src/lib/runway-provider.mjs` isolates Runway Dev API calls behind a replaceable provider adapter.
- `src/` remains the planned application source tree; this prototype intentionally has no framework or third-party dependencies.
- `docs/` holds product and technical decisions as they are made.
- `public/` holds static assets; generated or user-provided media should not be committed unless specifically intended as a project asset.

## Planned source areas

- `src/features/explainer/`: topic input, generation flow, and explainer page state.
- `src/features/script/`: narration, timing, and script generation/editing.
- `src/features/storyboard/`: scenes, visual direction, and timeline presentation.
- `src/features/render/`: video preview, rendering orchestration, export, and download.
- `src/components/`: reusable interface components.
- `src/lib/`: shared utilities and service adapters.
- `src/styles/`: design tokens and global styles.
- `src/types/`: shared domain types and schemas.
- `tests/`: automated checks and fixtures once a test stack is selected.

## Product invariant

Every completed explainer must have a total runtime of exactly 30 seconds. Represent scene durations explicitly and ensure their sum is 30 seconds. Keep narration, captions, and scene timing aligned; validate duration before preview/export. Do not silently claim a render succeeded when a media provider or render job failed.

## Run locally

Requires Node.js 20.12 or newer. Copy `.env.example` to `.env`, set `OPENAI_API_KEY` and `OPENAI_MODEL` using values from your OpenAI account, and add `RUNWAYML_API_SECRET` from a Runway Dev project if you want real rendering. Install FFmpeg on the server machine and make `ffmpeg` available on `PATH`, or set `FFMPEG_PATH` to the absolute path of `ffmpeg.exe`. DirectorIA blocks paid render requests before sending them to Runway when FFmpeg is unavailable, so it can safely trim small provider duration overruns. Keep provider keys in `.env` on the server only. Then run:

```powershell
node server.mjs
```

Open `http://127.0.0.1:4177`. Do not open the HTML using `file://`; browser code cannot reach the local API in that mode. Keep `.env` private and never paste a key into the HTML or commit it. OpenAI usage may incur account charges. No API call is made by starting the server; a call is made only after the user submits the form and confirms consent.

Files and URLs are optional. The local server accepts up to four PDF, Word, RTF, TXT or Markdown files (15 MB total) and three HTTP(S) links. Requests and files are processed in memory and sent to OpenAI for analysis; DirectorIA does not persist them. Public link access and video transcripts depend on what OpenAI web search can access.

Runway Dev rendering is a separate paid operation. The app asks for an explicit confirmation before sending the reviewed visual storyboard to Kling 4 at 720p for 30 seconds. The published estimate consulted for the promotion through November 30, 2026 UTC is about $3.77 per generation before tax; verify current pricing in Runway before rendering. OpenAI credits do not apply to Runway. A retry is another generation and may cost again. Startup and storyboard analysis do not call Runway. After success, the server downloads the provider's expiring URL to a temporary local MP4. If its container duration is up to 0.5 seconds longer than 30 seconds, FFmpeg re-encodes it to 24 fps and 720 frames, then DirectorIA validates the resulting container duration within 1 ms of 30.000 seconds. This introduces a small re-encoding step. Short outputs and overruns greater than 0.5 seconds are rejected; no unverified file is shown as final. The temporary file is deleted after one hour, and render-job state is memory-only and is lost if the local server restarts.

Kling 4 creates its own native audio. DirectorIA requests nonverbal ambient audio and does not guarantee that the reviewed narration is spoken or synchronized with the clip. The SRT remains a separate download and is not burned into the MP4. The storyboard is converted into one continuous visual prompt; its five scene boundaries guide the progression but are not independently generated or frame-accurate cuts.

See [docs/source-ingestion.md](docs/source-ingestion.md) for data flow, limits and provider boundaries.
