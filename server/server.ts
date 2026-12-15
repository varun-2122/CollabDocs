import http from 'http';
import crypto from 'crypto';
import * as Y from 'yjs';
import { WebSocketServer, WebSocket } from 'ws';
// @ts-ignore - y-websocket provides runtime utilities in bin/utils
import { setupWSConnection, setPersistence, docs as rawActiveYDocs } from 'y-websocket/bin/utils';

type SharedYDoc = Y.Doc & { conns: Map<WebSocket, Set<number>> };
const activeYDocs = rawActiveYDocs as Map<string, SharedYDoc>;
import {
  initDb,
  isDatabaseConfigured,
  upsertUser,
  listDocuments,
  getDocumentByKey,
  ensureDocument,
  updateDocumentTitle,
  deleteDocument,
  getDocumentYjsState,
  saveDocumentYjsState,
  listDocumentVersions,
  createDocumentVersion,
} from './db';
import {
  extractBearerToken,
  isReadOnlyAllowedYjsMessage,
  pickUserColor,
  signSessionToken,
  signWsToken,
  verifyGoogleIdToken,
  verifySessionToken,
  verifyWsToken,
  SessionPayload,
} from './auth';

const DEFAULT_PORT = Number(process.env.PORT) || 1234;
const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MB
const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{3,128}$/;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function getAllowedOrigins(): string[] {
  const configured = process.env.CORS_ORIGIN?.trim();
  if (!configured) {
    return ['http://localhost:5173', 'http://127.0.0.1:5173'];
  }
  return configured
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function applyCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  const allowed = getAllowedOrigins();
  const origin = req.headers.origin;

  if (allowed.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', allowed[0]);
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function getJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        settled = true;
        reject(new HttpError(413, 'Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'Expected a JSON object body'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON request body'));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function getSessionFromRequest(req: http.IncomingMessage): SessionPayload | null {
  const token = extractBearerToken(req.headers.authorization);
  return token ? verifySessionToken(token) : null;
}

function requireSession(req: http.IncomingMessage): SessionPayload {
  const session = getSessionFromRequest(req);
  if (!session) {
    throw new HttpError(401, 'Authentication required');
  }
  return session;
}

function toUint8Array(data: Buffer | ArrayBuffer | Buffer[]): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data);
}

export interface CollabServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  close: () => Promise<void>;
}

export function createCollabServer(): CollabServerHandle {
  const deletedDocs = new Set<string>();
  const pendingSaveTimers = new Map<string, NodeJS.Timeout>();
  const pendingLoads = new Map<string, Promise<void>>();

  async function persistYDocNow(docName: string, ydoc: Y.Doc): Promise<void> {
    const loadPromise = pendingLoads.get(docName);
    if (loadPromise) {
      await loadPromise;
    }
    if (deletedDocs.has(docName)) return;
    const state = Y.encodeStateAsUpdate(ydoc);
    await saveDocumentYjsState(docName, state);
  }

  function schedulePersist(docName: string, ydoc: Y.Doc): void {
    const existingTimer = pendingSaveTimers.get(docName);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
      pendingSaveTimers.delete(docName);
      persistYDocNow(docName, ydoc).catch((err) => {
        console.error(`Failed to persist Yjs state for ${docName}:`, err);
      });
    }, 800);

    pendingSaveTimers.set(docName, timer);
  }

  setPersistence({
    provider: null,
    bindState: (docName: string, ydoc: Y.Doc) => {
      let destroyed = false;
      ydoc.on('destroy', () => {
        destroyed = true;
      });

      const loadPromise = (async () => {
        try {
          const persisted = await getDocumentYjsState(docName);
          if (!destroyed && persisted && persisted.byteLength > 0) {
            Y.applyUpdate(ydoc, persisted, 'persistence-load');
          }
        } catch (err) {
          console.error(`Failed to load persisted Yjs state for ${docName}:`, err);
        } finally {
          pendingLoads.delete(docName);
        }
      })();

      pendingLoads.set(docName, loadPromise);

      ydoc.on('update', (_update: Uint8Array, origin: unknown) => {
        if (origin === 'persistence-load' || deletedDocs.has(docName)) return;
        schedulePersist(docName, ydoc);
      });
    },
    writeState: async (docName: string, ydoc: Y.Doc) => {
      const existingTimer = pendingSaveTimers.get(docName);
      if (existingTimer) {
        clearTimeout(existingTimer);
        pendingSaveTimers.delete(docName);
      }
      await persistYDocNow(docName, ydoc);
    },
  });

  const server = http.createServer(async (req, res) => {
    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      // --- Health Check ---
      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, {
          status: 'ok',
          storage: isDatabaseConfigured() ? 'postgresql' : 'in-memory',
        });
        return;
      }

      // --- API: User Authentication (Google OAuth & Demo Profiles) ---
      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await getJsonBody(req);
        let userId = '';
        let userName = '';
        let userEmail = '';
        let userAvatar: string | null = null;
        let userColor = '#2563eb';

        if (typeof body.credential === 'string' && body.credential.trim()) {
          try {
            const googleIdentity = await verifyGoogleIdToken(body.credential.trim());
            userId = googleIdentity.sub;
            userName = googleIdentity.name;
            userEmail = googleIdentity.email;
            userAvatar = googleIdentity.picture || null;
            userColor = pickUserColor(userName);
          } catch (err: any) {
            throw new HttpError(401, err.message || 'Invalid Google credential');
          }
        } else if (body.demoUser && typeof body.demoUser === 'object') {
          if (process.env.ALLOW_DEMO_AUTH === 'false') {
            throw new HttpError(403, 'Demo authentication is disabled');
          }
          const rawName = String(body.demoUser.name || '').trim();
          if (!rawName) {
            throw new HttpError(400, 'Demo user name is required');
          }
          const rawId = String(body.demoUser.id || '').trim();
          userId = rawId || `demo-${rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
          userName = rawName.slice(0, 80);
          userEmail = String(body.demoUser.email || `${userId}@collabdocs.dev`).trim();
          userAvatar = body.demoUser.avatarUrl ? String(body.demoUser.avatarUrl) : null;
          userColor = pickUserColor(userName, body.demoUser.color);
        } else {
          throw new HttpError(400, 'Authentication payload required');
        }

        const user = await upsertUser({
          id: userId,
          name: userName,
          email: userEmail,
          avatarUrl: userAvatar,
          color: userColor,
        });

        const token = signSessionToken({
          id: user.id,
          name: user.name,
          email: user.email,
        });

        sendJson(res, 200, { user, token });
        return;
      }

      // --- API: List Documents for Authenticated User ---
      if (pathname === '/api/documents' && req.method === 'GET') {
        const session = requireSession(req);
        const docs = await listDocuments(session.sub);
        sendJson(res, 200, docs);
        return;
      }

      // --- API: Resolve Document by ID or Capability view_token ---
      if (pathname.startsWith('/api/documents/resolve/') && req.method === 'GET') {
        const rawKey = pathname.slice('/api/documents/resolve/'.length);
        const key = decodeURIComponent(rawKey).trim();
        if (!key) {
          throw new HttpError(400, 'Document key is required');
        }

        const doc = await getDocumentByKey(key);
        if (!doc) {
          throw new HttpError(404, 'Document not found');
        }

        const session = getSessionFromRequest(req);
        const isViewerToken = doc.view_token === key;
        const role: 'editor' | 'viewer' = isViewerToken ? 'viewer' : 'editor';
        const wsToken = signWsToken(doc.id, role, session?.sub || 'anonymous');

        sendJson(res, 200, {
          // Never expose the editable docId to viewer capability link holders
          docId: isViewerToken ? null : doc.id,
          roomKey: isViewerToken ? doc.view_token : doc.id,
          title: doc.title,
          viewToken: doc.view_token,
          role,
          wsToken,
          ownerId: doc.owner_id,
          ownerName: doc.owner_name,
          ownerEmail: doc.owner_email,
        });
        return;
      }

      // --- API: Create or Ensure Document ---
      if (pathname === '/api/documents' && req.method === 'POST') {
        const session = requireSession(req);
        const body = await getJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';

        if (!id || !VALID_DOC_ID_REGEX.test(id) || id.startsWith('view-')) {
          throw new HttpError(400, 'Invalid document ID');
        }

        deletedDocs.delete(id);

        const title = typeof body.title === 'string' ? body.title.trim() : undefined;
        const doc = await ensureDocument({
          id,
          title,
          ownerId: session.sub,
          ownerName: session.name,
          ownerEmail: session.email,
        });

        const wsToken = signWsToken(doc.id, 'editor', session.sub);
        sendJson(res, 201, {
          ...doc,
          roomKey: doc.id,
          role: 'editor',
          wsToken,
        });
        return;
      }

      // --- API: Document Version History ---
      const versionsMatch = /^\/api\/documents\/([^/]+)\/versions$/.exec(pathname);
      if (versionsMatch) {
        const key = decodeURIComponent(versionsMatch[1]).trim();
        const doc = await getDocumentByKey(key);
        if (!doc) {
          throw new HttpError(404, 'Document not found');
        }

        if (req.method === 'GET') {
          const versions = await listDocumentVersions(doc.id);
          sendJson(res, 200, versions);
          return;
        }

        if (req.method === 'POST') {
          const session = requireSession(req);
          if (doc.view_token === key) {
            throw new HttpError(403, 'Viewers cannot create version snapshots');
          }

          const body = await getJsonBody(req);
          const content = typeof body.content === 'string' ? body.content : '';
          if (!content || content === '<p></p>') {
            throw new HttpError(400, 'Snapshot content cannot be empty');
          }
          if (content.length > 512 * 1024) {
            throw new HttpError(413, 'Snapshot content exceeds maximum size');
          }

          const version = await createDocumentVersion({
            id: 'v-' + crypto.randomUUID(),
            documentId: doc.id,
            authorId: session.sub,
            authorName: session.name,
            authorColor: pickUserColor(session.name, body.color),
            content,
          });

          sendJson(res, 201, version);
          return;
        }
      }

      // --- API: Update Document Title ---
      const singleDocMatch = /^\/api\/documents\/([^/]+)$/.exec(pathname);
      if (singleDocMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
        requireSession(req);
        const key = decodeURIComponent(singleDocMatch[1]).trim();
        const existing = await getDocumentByKey(key);
        if (!existing) {
          throw new HttpError(404, 'Document not found');
        }
        if (existing.view_token === key) {
          throw new HttpError(403, 'Viewers cannot rename documents');
        }

        const body = await getJsonBody(req);
        const newTitle = typeof body.title === 'string' ? body.title.trim() : '';
        if (!newTitle) {
          throw new HttpError(400, 'Document title cannot be empty');
        }

        const updated = await updateDocumentTitle(existing.id, newTitle);
        sendJson(res, 200, updated);
        return;
      }

      // --- API: Delete Document ---
      if (singleDocMatch && req.method === 'DELETE') {
        const session = requireSession(req);
        const key = decodeURIComponent(singleDocMatch[1]).trim();
        const existing = await getDocumentByKey(key);
        if (!existing) {
          throw new HttpError(404, 'Document not found');
        }
        if (existing.view_token === key) {
          throw new HttpError(403, 'Viewers cannot delete documents');
        }
        if (existing.owner_id && existing.owner_id !== session.sub) {
          throw new HttpError(403, 'Only the document owner can delete this document');
        }

        deletedDocs.add(existing.id);
        const pendingTimer = pendingSaveTimers.get(existing.id);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingSaveTimers.delete(existing.id);
        }

        const sharedDoc = activeYDocs.get(existing.id);
        if (sharedDoc) {
          for (const conn of Array.from(sharedDoc.conns.keys())) {
            try {
              (conn as WebSocket).close(1000, 'Document deleted');
            } catch {
              // ignore close errors
            }
          }
          activeYDocs.delete(existing.id);
          sharedDoc.destroy();
        }

        await deleteDocument(existing.id);
        sendJson(res, 200, { success: true, deletedId: existing.id });
        return;
      }

      if (pathname.startsWith('/api/')) {
        throw new HttpError(404, 'API route not found');
      }

      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('CollabDocs Collaboration & Database Server is running!\n');
    } catch (err: any) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      console.error('Unhandled server error:', err);
      sendJson(res, 500, { error: err?.message || 'Internal server error' });
    }
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', async (ws, req) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const roomKey = decodeURIComponent(reqUrl.pathname.replace(/^\/+/, '')).trim();
      const wsToken = reqUrl.searchParams.get('token') || reqUrl.searchParams.get('wsToken');

      let targetDocId = '';
      let role: 'editor' | 'viewer' = 'viewer';

      if (wsToken) {
        const verified = verifyWsToken(wsToken);
        if (!verified) {
          ws.close(4401, 'Invalid or expired WebSocket token');
          return;
        }
        const doc = await getDocumentByKey(verified.docId);
        if (!doc) {
          ws.close(4404, 'Document not found');
          return;
        }
        targetDocId = doc.id;
        role = verified.role;
      } else {
        if (!roomKey) {
          ws.close(4400, 'Document room key required');
          return;
        }
        const doc = await getDocumentByKey(roomKey);
        if (!doc) {
          ws.close(4404, 'Document not found');
          return;
        }
        targetDocId = doc.id;
        role = doc.view_token === roomKey ? 'viewer' : 'editor';
      }

      if (role === 'viewer') {
        const originalOn = ws.on.bind(ws);
        ws.on = ((event: string | symbol, listener: (...args: any[]) => void) => {
          if (event === 'message') {
            return originalOn('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
              const bytes = toUint8Array(data);
              if (isReadOnlyAllowedYjsMessage(bytes)) {
                listener(data, isBinary);
              }
            });
          }
          return originalOn(event, listener);
        }) as typeof ws.on;
      }

      setupWSConnection(ws, req, { docName: targetDocId });
    } catch (err) {
      console.error('WebSocket connection setup error:', err);
      ws.close(1011, 'WebSocket initialization failed');
    }
  });

  return {
    server,
    wss,
    close: async () => {
      for (const timer of pendingSaveTimers.values()) {
        clearTimeout(timer);
      }
      pendingSaveTimers.clear();

      for (const [docName, sharedDoc] of Array.from(activeYDocs.entries())) {
        try {
          await persistYDocNow(docName, sharedDoc);
        } catch {
          // ignore cleanup persistence errors
        }
        sharedDoc.destroy();
        activeYDocs.delete(docName);
      }

      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    },
  };
}

if (require.main === module) {
  const { server } = createCollabServer();
  server.listen(DEFAULT_PORT, async () => {
    console.log(`🚀 CollabDocs server is running on port ${DEFAULT_PORT}`);
    try {
      await initDb();
    } catch {
      // Logged in initDb
    }
  });
}
