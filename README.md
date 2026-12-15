# CollabDocs

Real-time collaborative rich-text document editor built with React, TypeScript, Tiptap, Yjs CRDTs, WebSockets, and Neon PostgreSQL.

## Features

- **Real-time collaborative editing:** Conflict-free simultaneous editing and live collaborator cursor awareness powered by `Yjs`, `y-websocket`, and Tiptap (`@tiptap/extension-collaboration` & `@tiptap/extension-collaboration-cursor`).
- **Role-based capability links:** Separate `#doc-...` editor links and `#view-...` read-only viewer links. Viewer sockets receive live updates while write mutations (`SyncStep2` / `Update`) are rejected server-side.
- **Persistent storage & version snapshots:** Stores document metadata, binary Yjs CRDT state (`yjs_state`), users, and version snapshots (`document_versions`) in Neon PostgreSQL, with an automatic in-memory fallback when `DATABASE_URL` is unset.
- **Authentication:** HMAC-SHA256 signed session & WebSocket tokens, verified Google Identity Services RS256 ID token login, and 1-click collaborator demo profiles for local testing.
- **Rich editing & export:** Headings, lists, bold/italic/underline, code blocks, live word count, print-ready PDF export, and AST-based Markdown export.

## Project Structure

```text
CollabDocs/
├── client/                 # Vite + React + TypeScript frontend
│   ├── src/
│   │   ├── components/     # Dashboard, DocumentEditor, AccountPopover
│   │   ├── context/        # AuthProvider & auth context types
│   │   └── utils/          # Tiptap JSON to Markdown exporter
│   └── .env.example
└── server/                 # Node HTTP + WebSocket + Yjs persistence server
    ├── auth.ts             # Session/WS HMAC tokens, Google JWKS verification, Yjs message guard
    ├── db.ts               # Neon PostgreSQL queries + in-memory fallback store
    ├── server.ts           # REST API, CORS, WebSocket server & Yjs persistence hooks
    ├── server.test.ts      # Integration tests for auth, CRUD, WS sync, & viewer isolation
    └── .env.example
```

## Quick Start

### 1. Configure Environment Variables

Copy the example env files if needed:

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

- Without `server/.env`, the server starts in in-memory mode with an ephemeral session secret.
- To persist across server restarts, set `DATABASE_URL` in `server/.env` to a Neon PostgreSQL connection string and set a strong `SESSION_SECRET`.

### 2. Install Dependencies

```bash
npm --prefix server install
npm --prefix client install
```

### 3. Start Development Servers

Run the backend (`http://localhost:1234`) and frontend (`http://localhost:5173`) in separate terminals:

```bash
npm --prefix server run dev
npm --prefix client run dev
```

## Scripts

| Package | Command | Description |
| --- | --- | --- |
| `server` | `npm --prefix server run dev` | Start server with watch mode (`tsx watch server.ts`) |
| `server` | `npm --prefix server start` | Run server once (`tsx server.ts`) |
| `server` | `npm --prefix server run typecheck` | Run TypeScript type check (`tsc --noEmit`) |
| `server` | `npm --prefix server test` | Run integration tests (`tsx --test server.test.ts`) |
| `client` | `npm --prefix client run dev` | Start Vite dev server |
| `client` | `npm --prefix client run lint` | Run ESLint across client sources |
| `client` | `npm --prefix client run build` | Type-check and build production bundle (`tsc -b && vite build`) |

## Author

- **GitHub:** [varun-2122/CollabDocs](https://github.com/varun-2122/CollabDocs)
