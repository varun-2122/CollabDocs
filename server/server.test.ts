import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
// @ts-ignore - y-websocket exports WebsocketProvider in dist/y-websocket.cjs
import { WebsocketProvider } from 'y-websocket';
import { createCollabServer } from './server';

interface DocPayload {
  id: string;
  title: string;
  view_token: string;
  roomKey: string;
  wsToken: string;
}

interface ResolvePayload {
  docId: string | null;
  roomKey: string;
  title: string;
  viewToken: string;
  role: 'editor' | 'viewer';
  wsToken: string;
}

interface VersionPayload {
  id: string;
  content: string;
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function startTestServer() {
  const handle = createCollabServer();
  await new Promise<void>((resolve) => {
    handle.server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = handle.server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    wsUrl: `ws://127.0.0.1:${addr.port}`,
    close: handle.close,
  };
}

async function loginDemo(baseUrl: string, id: string, name: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ demoUser: { id, name } }),
  });
  assert.equal(res.status, 200);
  return readJson<{ user: { id: string; name: string; color: string }; token: string }>(res);
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('auth, CRUD, title preservation, capability links, and version history', async () => {
  const srv = await startTestServer();
  try {
    // 1. Health check
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await readJson<{ status: string; storage: string }>(healthRes);
    assert.equal(health.status, 'ok');

    // 2. Unauthenticated requests rejected
    const unauthDocs = await fetch(`${srv.baseUrl}/api/documents`);
    assert.equal(unauthDocs.status, 401);

    const badTokenDocs = await fetch(`${srv.baseUrl}/api/documents`, {
      headers: { Authorization: 'Bearer invalid.token' },
    });
    assert.equal(badTokenDocs.status, 401);

    // 3. Login two users
    const divya = await loginDemo(srv.baseUrl, 'demo-divya', 'Divya Singh');
    const alex = await loginDemo(srv.baseUrl, 'demo-alex', 'Alex Chen');

    // 4. Create doc and rename it
    const createRes = await fetch(`${srv.baseUrl}/api/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${divya.token}`,
      },
      body: JSON.stringify({ id: 'doc-spec-1', title: 'Initial Spec' }),
    });
    assert.equal(createRes.status, 201);
    const created = await readJson<DocPayload>(createRes);
    assert.equal(created.title, 'Initial Spec');
    assert.ok(created.view_token.startsWith('view-'));
    assert.ok(created.wsToken);

    const renameRes = await fetch(`${srv.baseUrl}/api/documents/doc-spec-1`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${divya.token}`,
      },
      body: JSON.stringify({ title: 'Final Spec' }),
    });
    assert.equal(renameRes.status, 200);
    const renamed = await readJson<DocPayload>(renameRes);
    assert.equal(renamed.title, 'Final Spec');

    // 5. Re-ensuring the document MUST NOT overwrite its title with Untitled document
    const ensureRes = await fetch(`${srv.baseUrl}/api/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${divya.token}`,
      },
      body: JSON.stringify({ id: 'doc-spec-1', title: 'Untitled document' }),
    });
    assert.equal(ensureRes.status, 201);
    const ensured = await readJson<DocPayload>(ensureRes);
    assert.equal(ensured.title, 'Final Spec');

    // 6. Viewer capability link hides docId and blocks mutations
    const resolveViewerRes = await fetch(`${srv.baseUrl}/api/documents/resolve/${created.view_token}`);
    assert.equal(resolveViewerRes.status, 200);
    const viewerResolved = await readJson<ResolvePayload>(resolveViewerRes);
    assert.equal(viewerResolved.role, 'viewer');
    assert.equal(viewerResolved.docId, null);
    assert.equal(viewerResolved.roomKey, created.view_token);
    assert.ok(viewerResolved.wsToken);

    const viewerRenameRes = await fetch(`${srv.baseUrl}/api/documents/${created.view_token}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alex.token}`,
      },
      body: JSON.stringify({ title: 'Hijacked' }),
    });
    assert.equal(viewerRenameRes.status, 403);

    // 7. Version history save & list
    const emptySnapRes = await fetch(`${srv.baseUrl}/api/documents/doc-spec-1/versions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${divya.token}`,
      },
      body: JSON.stringify({ content: '<p></p>' }),
    });
    assert.equal(emptySnapRes.status, 400);

    const snapRes = await fetch(`${srv.baseUrl}/api/documents/doc-spec-1/versions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${divya.token}`,
      },
      body: JSON.stringify({ content: '<p>Snapshot v1</p>', color: divya.user.color }),
    });
    assert.equal(snapRes.status, 201);

    const viewerSnapRes = await fetch(`${srv.baseUrl}/api/documents/${created.view_token}/versions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alex.token}`,
      },
      body: JSON.stringify({ content: '<p>Forbidden</p>' }),
    });
    assert.equal(viewerSnapRes.status, 403);

    const listVersionsRes = await fetch(`${srv.baseUrl}/api/documents/${created.view_token}/versions`);
    assert.equal(listVersionsRes.status, 200);
    const versions = await readJson<VersionPayload[]>(listVersionsRes);
    assert.equal(versions.length, 1);
    assert.equal(versions[0].content, '<p>Snapshot v1</p>');

    // 8. Non-owner cannot delete document, owner can
    const alexDeleteRes = await fetch(`${srv.baseUrl}/api/documents/doc-spec-1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${alex.token}` },
    });
    assert.equal(alexDeleteRes.status, 403);

    const ownerDeleteRes = await fetch(`${srv.baseUrl}/api/documents/doc-spec-1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${divya.token}` },
    });
    assert.equal(ownerDeleteRes.status, 200);
  } finally {
    await srv.close();
  }
});

test('WebSocket Yjs sync persists state and blocks read-only viewer writes', async () => {
  const srv = await startTestServer();
  try {
    const owner = await loginDemo(srv.baseUrl, 'demo-divya', 'Divya Singh');
    const createRes = await fetch(`${srv.baseUrl}/api/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ id: 'doc-ws-1', title: 'WS Persistence Test' }),
    });
    const doc = await readJson<DocPayload>(createRes);

    const viewerResolveRes = await fetch(`${srv.baseUrl}/api/documents/resolve/${doc.view_token}`);
    const viewerInfo = await readJson<ResolvePayload>(viewerResolveRes);

    // 1. Editor connects and writes content
    const editorYDoc = new Y.Doc();
    const editorProvider = new WebsocketProvider(srv.wsUrl, doc.roomKey, editorYDoc, {
      params: { token: doc.wsToken },
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });

    await wait(150);
    editorYDoc.getText('content').insert(0, 'Hello CollabDocs!');
    await wait(150);

    // 2. Viewer connects, receives content, then tries to tamper
    const viewerYDoc = new Y.Doc();
    const viewerProvider = new WebsocketProvider(srv.wsUrl, viewerInfo.roomKey, viewerYDoc, {
      params: { token: viewerInfo.wsToken },
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });

    await wait(200);
    assert.equal(viewerYDoc.getText('content').toString(), 'Hello CollabDocs!');

    // Tamper attempt from viewer
    viewerYDoc.getText('content').insert(0, 'TAMPERED ');
    await wait(200);

    // Editor should remain untouched
    assert.equal(editorYDoc.getText('content').toString(), 'Hello CollabDocs!');

    // Disconnect both so server runs writeState and tears down active room
    viewerProvider.destroy();
    viewerYDoc.destroy();
    editorProvider.destroy();
    editorYDoc.destroy();
    await wait(250);

    // 3. Reconnect with a brand new Y.Doc and verify persisted state loads cleanly
    const reconnectedDoc = new Y.Doc();
    const reconnectedProvider = new WebsocketProvider(srv.wsUrl, doc.roomKey, reconnectedDoc, {
      params: { token: doc.wsToken },
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });

    await wait(250);
    assert.equal(reconnectedDoc.getText('content').toString(), 'Hello CollabDocs!');

    reconnectedProvider.destroy();
    reconnectedDoc.destroy();
  } finally {
    await srv.close();
  }
});
