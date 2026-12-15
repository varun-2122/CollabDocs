import crypto from 'crypto';

export interface SessionPayload {
  sub: string;
  name: string;
  email: string;
  iat: number;
  exp: number;
}

export interface WsTokenPayload {
  docId: string;
  role: 'editor' | 'viewer';
  userId: string;
  exp: number;
}

export interface GoogleIdentity {
  sub: string;
  name: string;
  email: string;
  picture?: string;
}

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
let warnedMissingSecret = false;

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn('⚠️  SESSION_SECRET is not set (or < 16 chars). Using ephemeral process secret.');
  }
  return EPHEMERAL_SECRET;
}

function signPayload(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedPayload<T extends { exp?: number }>(token: string): T | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (typeof decoded.exp === 'number' && decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function signSessionToken(user: { id: string; name: string; email: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: user.id,
    name: user.name,
    email: user.email,
    iat: now,
    exp: now + 60 * 60 * 24 * 7,
  };
  return signPayload(payload);
}

export function verifySessionToken(token: string): SessionPayload | null {
  const payload = verifySignedPayload<SessionPayload>(token);
  if (!payload || !payload.sub || !payload.name) return null;
  return payload;
}

export function signWsToken(docId: string, role: 'editor' | 'viewer', userId: string): string {
  const payload: WsTokenPayload = {
    docId,
    role,
    userId,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 12,
  };
  return signPayload(payload);
}

export function verifyWsToken(token: string): WsTokenPayload | null {
  const payload = verifySignedPayload<WsTokenPayload>(token);
  if (!payload || !payload.docId || (payload.role !== 'editor' && payload.role !== 'viewer')) {
    return null;
  }
  return payload;
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

interface JwkKey {
  kid: string;
  kty: string;
  alg?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

let cachedGoogleJwks: { keys: JwkKey[]; expiresAt: number } | null = null;

async function fetchGoogleJwks(forceRefresh = false): Promise<JwkKey[]> {
  const now = Date.now();
  if (!forceRefresh && cachedGoogleJwks && cachedGoogleJwks.expiresAt > now) {
    return cachedGoogleJwks.keys;
  }

  const response = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!response.ok) {
    throw new Error(`Failed to fetch Google JWKS (${response.status})`);
  }

  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
  const ttlSeconds = maxAgeMatch ? Math.max(60, parseInt(maxAgeMatch[1], 10)) : 3600;
  const data = (await response.json()) as { keys?: JwkKey[] };

  if (!Array.isArray(data.keys)) {
    throw new Error('Invalid Google JWKS payload');
  }

  cachedGoogleJwks = {
    keys: data.keys,
    expiresAt: now + ttlSeconds * 1000,
  };
  return data.keys;
}

/**
 * Verifies a Google Identity Services ID token (RS256 signature, issuer, expiry, and audience).
 */
export async function verifyGoogleIdToken(idToken: string): Promise<GoogleIdentity> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Google ID token');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    iss?: string;
    aud?: string;
    exp?: number;
    sub?: string;
    name?: string;
    email?: string;
    email_verified?: boolean;
    picture?: string;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Google JWT algorithm or missing kid');
  }

  const validIssuers = new Set(['accounts.google.com', 'https://accounts.google.com']);
  if (!payload.iss || !validIssuers.has(payload.iss)) {
    throw new Error('Invalid Google JWT issuer');
  }

  if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('Google ID token expired');
  }

  const expectedAud = (process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (!expectedAud) {
    throw new Error('GOOGLE_CLIENT_ID is not configured on the server');
  }
  if (payload.aud !== expectedAud) {
    throw new Error('Google ID token audience mismatch');
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Matching Google signing key not found');
  }

  const publicKey = crypto.createPublicKey({
    key: jwk as unknown as crypto.JsonWebKeyInput['key'],
    format: 'jwk',
  });
  const isValid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
    publicKey,
    Buffer.from(sigB64, 'base64url')
  );

  if (!isValid) {
    throw new Error('Invalid Google ID token signature');
  }

  if (!payload.sub || !payload.email) {
    throw new Error('Google ID token missing subject or email');
  }

  return {
    sub: payload.sub,
    name: payload.name || payload.email.split('@')[0] || 'Google User',
    email: payload.email,
    picture: payload.picture,
  };
}

function readVarUint(bytes: Uint8Array, startOffset: number): { value: number; nextOffset: number } | null {
  let num = 0;
  let multiplier = 1;
  let offset = startOffset;

  while (offset < bytes.length) {
    const byte = bytes[offset++];
    num += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return { value: num, nextOffset: offset };
    }
    multiplier *= 128;
    if (offset - startOffset > 5) return null;
  }
  return null;
}

/**
 * Allows only Yjs SyncStep1 (read request) and Awareness messages for read-only viewer sockets.
 * Blocks SyncStep2 (1) and Update (2) so viewers cannot mutate shared document state.
 */
export function isReadOnlyAllowedYjsMessage(bytes: Uint8Array): boolean {
  const msgType = readVarUint(bytes, 0);
  if (!msgType) return false;

  // 1 = messageAwareness
  if (msgType.value === 1) {
    return true;
  }

  // 0 = messageSync; sub-type 0 = SyncStep1
  if (msgType.value === 0) {
    const syncType = readVarUint(bytes, msgType.nextOffset);
    return syncType !== null && syncType.value === 0;
  }

  return false;
}

const USER_COLOR_PALETTE = ['#2563eb', '#7c3aed', '#db2777', '#059669', '#d97706', '#dc2626'];

export function pickUserColor(name: string, preferred?: string): string {
  if (preferred && /^#[0-9a-f]{3,8}$/i.test(preferred)) {
    return preferred;
  }
  const hash = name.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return USER_COLOR_PALETTE[hash % USER_COLOR_PALETTE.length];
}
