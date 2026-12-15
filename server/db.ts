import crypto from 'crypto';
import { neon } from '@neondatabase/serverless';
import dotenv from 'dotenv';

dotenv.config();

const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
  console.warn('⚠️  DATABASE_URL is not set in server/.env. Running with in-memory storage fallback.');
}

// Neon SQL tagged-template client
export const sql = connectionString ? neon(connectionString) : null;

export interface DbUser {
  id: string;
  name: string;
  email: string;
  avatar_url: string | null;
  color: string;
  created_at: string;
}

export interface DbDocument {
  id: string;
  title: string;
  view_token: string;
  owner_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbVersion {
  id: string;
  document_id: string;
  author_id: string | null;
  author_name: string;
  author_color: string;
  content: string;
  created_at: string;
}

// In-memory fallback store used when DATABASE_URL is absent
const memoryUsers = new Map<string, DbUser>();
const memoryDocs = new Map<string, DbDocument>();
const memoryYjsStates = new Map<string, string>();
const memoryVersions = new Map<string, DbVersion[]>();

export function isDatabaseConfigured(): boolean {
  return sql !== null;
}

function generateViewToken(): string {
  return 'view-' + crypto.randomBytes(12).toString('hex');
}

export async function initDb(): Promise<void> {
  if (!sql) {
    console.warn('⚠️  Skipping PostgreSQL setup: using in-memory store for this process.');
    return;
  }

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS documents (
        id VARCHAR(255) PRIMARY KEY,
        title VARCHAR(255) NOT NULL DEFAULT 'Untitled document',
        view_token VARCHAR(64) UNIQUE,
        owner_id VARCHAR(255),
        owner_name VARCHAR(255),
        owner_email VARCHAR(255),
        yjs_state TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `;

    await sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS view_token VARCHAR(64) UNIQUE;`;
    await sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner_id VARCHAR(255);`;
    await sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner_name VARCHAR(255);`;
    await sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner_email VARCHAR(255);`;
    await sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS yjs_state TEXT;`;

    await sql`
      CREATE TABLE IF NOT EXISTS document_versions (
        id VARCHAR(255) PRIMARY KEY,
        document_id VARCHAR(255) NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        author_id VARCHAR(255),
        author_name VARCHAR(255) NOT NULL,
        author_color VARCHAR(32) NOT NULL DEFAULT '#2563eb',
        content TEXT NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(255) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        avatar_url TEXT,
        color VARCHAR(32) DEFAULT '#2563eb',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `;

    console.log('✅ Connected to Neon PostgreSQL: "documents", "document_versions", and "users" verified.');
  } catch (err) {
    console.error('❌ Failed to initialize Neon PostgreSQL:', err);
    throw err;
  }
}

export async function upsertUser(input: {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  color: string;
}): Promise<DbUser> {
  if (!sql) {
    const existing = memoryUsers.get(input.id);
    const user: DbUser = {
      id: input.id,
      name: input.name,
      email: input.email,
      avatar_url: input.avatarUrl ?? existing?.avatar_url ?? null,
      color: existing?.color || input.color,
      created_at: existing?.created_at || new Date().toISOString(),
    };
    memoryUsers.set(input.id, user);
    return user;
  }

  const rows = (await sql`
    INSERT INTO users (id, name, email, avatar_url, color)
    VALUES (${input.id}, ${input.name}, ${input.email}, ${input.avatarUrl || null}, ${input.color})
    ON CONFLICT (id) DO UPDATE
    SET name = EXCLUDED.name,
        email = EXCLUDED.email,
        avatar_url = COALESCE(EXCLUDED.avatar_url, users.avatar_url),
        color = COALESCE(users.color, EXCLUDED.color)
    RETURNING id, name, email, avatar_url, color, created_at
  `) as DbUser[];
  return rows[0];
}

export async function listDocuments(userId?: string): Promise<DbDocument[]> {
  if (!sql) {
    const docs = Array.from(memoryDocs.values()).filter((doc) =>
      userId ? doc.owner_id === userId || doc.owner_id === null : true
    );
    return docs.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  }

  if (userId) {
    return (await sql`
      SELECT id, title, view_token, owner_id, owner_name, owner_email, created_at, updated_at
      FROM documents
      WHERE owner_id = ${userId} OR owner_id IS NULL
      ORDER BY updated_at DESC
    `) as DbDocument[];
  }

  return (await sql`
    SELECT id, title, view_token, owner_id, owner_name, owner_email, created_at, updated_at
    FROM documents
    ORDER BY updated_at DESC
  `) as DbDocument[];
}

export async function getDocumentByKey(key: string): Promise<DbDocument | null> {
  if (!sql) {
    const byId = memoryDocs.get(key);
    if (byId) return byId;
    for (const doc of memoryDocs.values()) {
      if (doc.view_token === key) return doc;
    }
    return null;
  }

  const rows = (await sql`
    SELECT id, title, view_token, owner_id, owner_name, owner_email, created_at, updated_at
    FROM documents
    WHERE id = ${key} OR view_token = ${key}
    LIMIT 1
  `) as DbDocument[];

  if (rows.length === 0) return null;

  const doc = rows[0];
  if (!doc.view_token) {
    const generatedViewToken = generateViewToken();
    await sql`UPDATE documents SET view_token = ${generatedViewToken} WHERE id = ${doc.id}`;
    doc.view_token = generatedViewToken;
  }
  return doc;
}

export async function ensureDocument(input: {
  id: string;
  title?: string;
  ownerId?: string | null;
  ownerName?: string | null;
  ownerEmail?: string | null;
}): Promise<DbDocument> {
  const docTitle = input.title?.trim() || 'Untitled document';
  const generatedViewToken = generateViewToken();

  if (!sql) {
    const existing = memoryDocs.get(input.id);
    if (existing) {
      if (!existing.owner_id && input.ownerId) {
        existing.owner_id = input.ownerId;
        existing.owner_name = input.ownerName ?? null;
        existing.owner_email = input.ownerEmail ?? null;
      }
      return existing;
    }

    const now = new Date().toISOString();
    const created: DbDocument = {
      id: input.id,
      title: docTitle,
      view_token: generatedViewToken,
      owner_id: input.ownerId ?? null,
      owner_name: input.ownerName ?? null,
      owner_email: input.ownerEmail ?? null,
      created_at: now,
      updated_at: now,
    };
    memoryDocs.set(input.id, created);
    return created;
  }

  const rows = (await sql`
    INSERT INTO documents (id, title, view_token, owner_id, owner_name, owner_email, updated_at)
    VALUES (
      ${input.id},
      ${docTitle},
      ${generatedViewToken},
      ${input.ownerId || null},
      ${input.ownerName || null},
      ${input.ownerEmail || null},
      CURRENT_TIMESTAMP
    )
    ON CONFLICT (id) DO UPDATE
    SET title = COALESCE(NULLIF(documents.title, ''), EXCLUDED.title),
        view_token = COALESCE(documents.view_token, EXCLUDED.view_token),
        owner_id = COALESCE(documents.owner_id, EXCLUDED.owner_id),
        owner_name = COALESCE(documents.owner_name, EXCLUDED.owner_name),
        owner_email = COALESCE(documents.owner_email, EXCLUDED.owner_email)
    RETURNING id, title, view_token, owner_id, owner_name, owner_email, created_at, updated_at
  `) as DbDocument[];

  return rows[0];
}

export async function updateDocumentTitle(id: string, title: string): Promise<DbDocument | null> {
  const safeTitle = title.trim() || 'Untitled document';

  if (!sql) {
    const existing = memoryDocs.get(id);
    if (!existing) return null;
    existing.title = safeTitle;
    existing.updated_at = new Date().toISOString();
    return existing;
  }

  const rows = (await sql`
    UPDATE documents
    SET title = ${safeTitle}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ${id}
    RETURNING id, title, view_token, owner_id, owner_name, owner_email, created_at, updated_at
  `) as DbDocument[];
  return rows[0] ?? null;
}

export async function deleteDocument(id: string): Promise<boolean> {
  if (!sql) {
    const existed = memoryDocs.delete(id);
    memoryYjsStates.delete(id);
    memoryVersions.delete(id);
    return existed;
  }

  const rows = (await sql`
    DELETE FROM documents WHERE id = ${id} RETURNING id
  `) as { id: string }[];
  return rows.length > 0;
}

export async function getDocumentYjsState(id: string): Promise<Uint8Array | null> {
  if (!sql) {
    const encoded = memoryYjsStates.get(id);
    return encoded ? new Uint8Array(Buffer.from(encoded, 'base64')) : null;
  }

  const rows = (await sql`
    SELECT yjs_state FROM documents WHERE id = ${id} LIMIT 1
  `) as { yjs_state: string | null }[];

  const encoded = rows[0]?.yjs_state;
  return encoded ? new Uint8Array(Buffer.from(encoded, 'base64')) : null;
}

export async function saveDocumentYjsState(id: string, state: Uint8Array): Promise<void> {
  const encoded = Buffer.from(state).toString('base64');

  if (!sql) {
    const doc = memoryDocs.get(id);
    if (!doc) return;
    memoryYjsStates.set(id, encoded);
    doc.updated_at = new Date().toISOString();
    return;
  }

  await sql`
    UPDATE documents
    SET yjs_state = ${encoded}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ${id}
  `;
}

export async function listDocumentVersions(documentId: string): Promise<DbVersion[]> {
  if (!sql) {
    return [...(memoryVersions.get(documentId) || [])];
  }

  return (await sql`
    SELECT id, document_id, author_id, author_name, author_color, content, created_at
    FROM document_versions
    WHERE document_id = ${documentId}
    ORDER BY created_at DESC
    LIMIT 100
  `) as DbVersion[];
}

export async function createDocumentVersion(input: {
  id: string;
  documentId: string;
  authorId: string | null;
  authorName: string;
  authorColor: string;
  content: string;
}): Promise<DbVersion> {
  if (!sql) {
    const version: DbVersion = {
      id: input.id,
      document_id: input.documentId,
      author_id: input.authorId,
      author_name: input.authorName,
      author_color: input.authorColor,
      content: input.content,
      created_at: new Date().toISOString(),
    };
    const existing = memoryVersions.get(input.documentId) || [];
    memoryVersions.set(input.documentId, [version, ...existing].slice(0, 100));
    const doc = memoryDocs.get(input.documentId);
    if (doc) doc.updated_at = version.created_at;
    return version;
  }

  const rows = (await sql`
    INSERT INTO document_versions (id, document_id, author_id, author_name, author_color, content)
    VALUES (${input.id}, ${input.documentId}, ${input.authorId}, ${input.authorName}, ${input.authorColor}, ${input.content})
    RETURNING id, document_id, author_id, author_name, author_color, content, created_at
  `) as DbVersion[];

  await sql`UPDATE documents SET updated_at = CURRENT_TIMESTAMP WHERE id = ${input.documentId}`;
  return rows[0];
}
