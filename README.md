# Pocket

*Catch a falling star, put it in your pocket, save it for a rainy day.*

A place for every idea, scrap, link and half-thought, kept in a few big **pockets**
(say Thesis, Creative Writing, Work) rather than a tree of folders. Everything is one
searchable table underneath. You get things back out by scrolling the document, by
searching, by describing a sort in plain language ("everything about this character",
"ideas I haven't looked at in a while"), or by wandering a 3D constellation map where
related scraps cluster into named constellations.

![Document view](docs/screenshots/document.jpg)

![Constellation view](docs/screenshots/constellation.jpg)

## What it does

- **Capture never waits.** Paste text, a link or a file and it's saved instantly. A
  link's title and excerpt are fetched in the background.
- **Background enrichment.** A queue asks a small, cheap AI model for a one-line
  summary, theme tags, named entities and the pocket a scrap best fits. Everything
  works before enrichment runs, and if the model is unreachable the scrap just stays
  untagged until the next pass.
- **Sort your pocket.** Type what you want and an agent with **read-only** tools
  browses the pocket and returns a *lens*: named groups of scraps. The ids it returns
  are checked against the database, so a made-up id simply drops out. Suggested lenses
  are stored as cheap definitions and only run when opened.
- **Extract key info.** For a long pasted AI answer with a few real facts in it, distil
  it into one tidy note while keeping the original. A pasted list becomes *one* note
  with searchable rows, not a dozen disconnected fragments.
- **Running lists.** A short paste that looks like another row for an existing list
  (a name, a title) prompts "add it to that list?" before it's saved.
- **Constellations.** Local embeddings → 3D layout (UMAP) → clusters (k-means) →
  nearest-neighbour edges → a model names each cluster. Recomputed as a batch job, and
  new scraps are placed next to their nearest neighbour straight away.
- **Nothing is forgotten.** Every scrap tracks when you last saw it, so the sort agent
  can answer "ideas I haven't looked at in a while".

## How it works

- **Stack.** Vite + React 19 + TypeScript, `@react-three/fiber` for the map. Express 5
  and Node's built-in `node:sqlite` with FTS5.
- **`server/ai/`** has one module per AI job. `runtime.ts` is the only place the
  model is called, and `credentials.ts` decides which credential a call may
  spend (see below).
- **`server/ingest/embed.ts`** runs local sentence embeddings (`bge-small-en-v1.5`
  through Transformers.js). There's no API cost per scrap. The model (~130 MB) downloads
  into `data/models/` on first use.
- **`server/map/layout.ts`** is the constellation pipeline.
- **`server/tools/pocket.ts`** holds the read-only tools the sort agent can call.

## Run it

Requires **Node 24+**.

```bash
npm install
cp .env.example .env
npm run seed      # a dozen invented scraps; downloads the embedding model once
npm run dev       # http://localhost:5973 (API on :5978)
```

Data lives in `./data/` (SQLite, uploads, the embedding model), which is gitignored.
`npm run backup` writes a dated copy of the database into `./backups/`.

### AI features

The AI features use the [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview).
By default Pocket spends your [Claude Code](https://claude.com/claude-code) login: have
Claude Code installed and signed in on the same machine. `ANTHROPIC_API_KEY` in `.env`
is an optional reserve, used only when the subscription turns a request away and that
call allows a fallback.

Without it, capture, search, browsing and the map layout all still work. Scraps
simply aren't tagged, and constellations stay unnamed.

## Tests

```bash
npm run typecheck
npm test
```

## License

MIT. See [LICENSE](LICENSE).
