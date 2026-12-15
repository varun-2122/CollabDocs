# CollabDocs

A real-time collaborative rich-text document editor built with **React**, **TypeScript**, **Tiptap**, **Yjs CRDTs**, **WebSockets**, and **Neon PostgreSQL**.

---

## Architecture

```mermaid
flowchart LR
    Browser["React Client (Vite + Tiptap + Yjs)"]
    API["HTTP REST API (Node.js)"]
    WS["WebSocket Server (y-websocket)"]
    Guard["Viewer Write Guard & Persistence"]
    DB[("Neon PostgreSQL\n(or In-Memory Fallback)")]

    Browser -->|"Bearer JWT / REST"| API
    Browser <-->|"CRDT Updates & Awareness\n(?token=wsToken)"| WS
    WS --> Guard
    API --> DB
    Guard --> DB
```

### How It Works
- **Conflict-Free Sync:** Clients edit a shared `Y.Doc` through `@tiptap/extension-collaboration` and broadcast live cursor presence via `@tiptap/extension-collaboration-cursor` over `y-websocket`.
- **Capability Links & Read-Only Enforcement:**
  - `#doc-<id>` links grant editor access.
  - `#view-<token>` links resolve with `docId: null` (preventing exposure of the editable ID) and connect over a separate room key with `role: 'viewer'`. On the server, `isReadOnlyAllowedYjsMessage` allows `SyncStep1` and `Awareness` frames while dropping `SyncStep2` and `Update` mutations.
- **Persistence:** `server/server.ts` hooks into `y-websocket` (`setPersistence`) to load binary `yjs_state` on room bind and persist debounced/close-time CRDT updates alongside document metadata and version snapshots. If `DATABASE_URL` is omitted, `server/db.ts` falls back to an in-memory store for local development and tests.

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tiptap 2 (`StarterKit`, `Underline`, `Collaboration`, `CollaborationCursor`), `y-websocket`, `lucide-react` |
| **Backend** | Node.js `http`, `ws`, `yjs`, `y-websocket/bin/utils`, `tsx` |
| **Database** | Neon PostgreSQL (`@neondatabase/serverless`) with automatic in-memory fallback |
| **Auth & Security** | HMAC-SHA256 signed session & WebSocket tokens, Google Identity Services RS256 JWKS verification |

---

## Features

- **Document Dashboard:** Search, create, rename, delete (owner-only), copy editor links, and filter documents by the active user session.
- **Rich-Text Editor:** Headings (`H1`, `H2`), bold, italic, underline, bullet/numbered lists, code blocks, horizontal rules, undo/redo, live word & character counts, and starred document bookmarks.
- **Persistent Version History:** Save document snapshots to PostgreSQL and restore previous states across collaborators (editors only).
- **Export:** Print-ready PDF export and AST-based Markdown export (`tiptapJsonToMarkdown`).
- **Authentication:** 1-click demo collaborator profiles for instant multi-user testing, plus verified Google Sign-In when configured.

---

## Quick Start

### 1. Install Dependencies

```bash
npm --prefix server install
npm --prefix client install
```

### 2. Configure Environment Variables

Copy the example files (optional for local in-memory mode):

**PowerShell:**
```powershell
Copy-Item server/.env.example server/.env
Copy-Item client/.env.example client/.env
```

**macOS / Linux:**
```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

> Without `server/.env`, the server starts automatically with an in-memory store and an ephemeral process session secret. Set `DATABASE_URL` and a persistent `SESSION_SECRET` (16+ characters) for durable PostgreSQL storage.

### 3. Run Locally

Start the backend (`http://localhost:1234`) and frontend (`http://localhost:5173`) in separate terminals:

```bash
npm --prefix server run dev
npm --prefix client run dev
```

---

## Environment Variables

### Server (`server/.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `1234` | HTTP and WebSocket server port |
| `DATABASE_URL` | *(empty)* | Neon PostgreSQL connection string; uses in-memory storage if unset |
| `SESSION_SECRET` | *(random)* | Secret for signing HMAC-SHA256 session & WebSocket tokens (16+ chars recommended) |
| `CORS_ORIGIN` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated allowed frontend origins |
| `GOOGLE_CLIENT_ID` | *(empty)* | Google OAuth Web Client ID used to verify Google ID token `aud` claims |
| `ALLOW_DEMO_AUTH` | `true` | Set to `false` in production to disable 1-click demo profiles |

### Client (`client/.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:1234` | Base HTTP URL for REST API calls |
| `VITE_WS_URL` | `ws://localhost:1234` | Base WebSocket URL for Yjs sync |
| `VITE_GOOGLE_CLIENT_ID` | *(empty)* | Optional Google Identity Services Web Client ID |

---

## API & WebSocket Reference

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Server status and active storage mode (`postgresql` \| `in-memory`) |
| `POST /api/auth/login` | Public | Authenticate via Google ID token (`credential`) or `demoUser`; returns `{ user, token }` |
| `GET /api/documents` | Bearer | List documents owned by the authenticated user (or public legacy docs) |
| `POST /api/documents` | Bearer | Create or ensure a document without overwriting existing titles; returns `wsToken` |
| `GET /api/documents/resolve/:key` | Optional | Resolve `#doc-...` or `#view-...`; masks `docId` for viewers and issues `wsToken` |
| `PUT` / `PATCH /api/documents/:id` | Bearer | Rename a document (blocked for viewer capability tokens) |
| `DELETE /api/documents/:id` | Bearer | Delete a document and close active WebSocket room connections (owner-only) |
| `GET /api/documents/:key/versions` | Public | Fetch saved version snapshots for a document |
| `POST /api/documents/:key/versions` | Bearer | Save a version snapshot (blocked for viewer capability tokens) |
| `WS /<roomKey>?token=<wsToken>` | `wsToken` | Yjs document sync & awareness channel |

---

## Database Schema

`initDb()` in `server/db.ts` initializes and migrates three tables on startup when `DATABASE_URL` is configured:

- **`users`**: `id`, `name`, `email`, `avatar_url`, `color`, `created_at`
- **`documents`**: `id`, `title`, `view_token`, `owner_id`, `owner_name`, `owner_email`, `yjs_state` (base64-encoded Yjs update), `created_at`, `updated_at`
- **`document_versions`**: `id`, `document_id` (cascading FK), `author_id`, `author_name`, `author_color`, `content`, `created_at`

---

## Available Scripts

| Scope | Command | Description |
| --- | --- | --- |
| Server | `npm --prefix server run dev` | Start server with hot reload (`tsx watch server.ts`) |
| Server | `npm --prefix server start` | Run server once (`tsx server.ts`) |
| Server | `npm --prefix server run typecheck` | Run TypeScript compiler check (`tsc --noEmit`) |
| Server | `npm --prefix server test` | Run integration tests (`tsx --test server.test.ts`) |
| Client | `npm --prefix client run dev` | Start Vite dev server |
| Client | `npm --prefix client run lint` | Run ESLint across client sources |
| Client | `npm --prefix client run build` | Type-check and build production bundle (`tsc -b && vite build`) |

---

## Project Structure

```text
CollabDocs/
├── client/
│   ├── public/
│   ├── src/
│   │   ├── components/
│   │   │   ├── AccountPopover.tsx      # Account switcher & Google Sign-In modal
│   │   │   ├── Dashboard.tsx           # Document grid, search, rename/delete modals
│   │   │   └── DocumentEditor.tsx      # Tiptap + Yjs editor, menus, share & history UI
│   │   ├── context/
│   │   │   ├── AuthContext.tsx         # Auth session & token persistence
│   │   │   └── authTypes.ts            # Shared user types, demo profiles, useAuth hook
│   │   ├── utils/
│   │   │   └── markdownExport.ts       # Tiptap JSON AST to Markdown converter
│   │   ├── App.tsx                     # Hash router (#doc-... / #view-...)
│   │   └── config.ts                   # Env config & navigation helpers
│   └── .env.example
├── server/
│   ├── auth.ts                         # Session/WS tokens, Google JWKS verification, Yjs guard
│   ├── db.ts                           # PostgreSQL schema & queries + in-memory fallback
│   ├── server.ts                       # REST API, CORS, WebSocket & Yjs persistence server
│   ├── server.test.ts                  # Integration tests for REST, WS sync & viewer isolation
│   └── .env.example
└── README.md
```

---

## Author

- **GitHub:** [varun-2122/CollabDocs](https://github.com/varun-2122/CollabDocs)
