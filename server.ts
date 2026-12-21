import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

type AccessRole = 'staff' | 'owner';

interface ScryptHashRecord {
  salt: string;
  hash: string;
}

const TOKEN_TTL_MS = 15 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;

// Ephemeral signing key fallback stays strictly in memory if SESSION_SECRET is unset.
const SIGNING_KEY = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

// First-run claimed hashes live in server memory; configured process.env secrets always take precedence.
const claimedHashes: Partial<Record<AccessRole, ScryptHashRecord>> = {};
const failedAttempts = new Map<string, { count: number; resetAt: number }>();

function hashPasscode(passcode: string, salt?: string): ScryptHashRecord {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, actualSalt, 32).toString('hex');
  return { salt: actualSalt, hash: derived };
}

function getEnvPasscode(role: AccessRole): string {
  const raw = role === 'owner' ? process.env.OWNER_ACCESS_PASSCODE : process.env.STAFF_ACCESS_PASSCODE;
  return typeof raw === 'string' ? raw.trim() : '';
}

const envHashCache: Partial<Record<AccessRole, { raw: string; record: ScryptHashRecord }>> = {};

function getActiveHash(role: AccessRole): ScryptHashRecord | null {
  const envPass = getEnvPasscode(role);
  if (envPass.length > 0) {
    const cached = envHashCache[role];
    if (!cached || cached.raw !== envPass) {
      envHashCache[role] = { raw: envPass, record: hashPasscode(envPass) };
    }
    return envHashCache[role]!.record;
  }
  return claimedHashes[role] || null;
}

function verifyAgainstRecord(passcode: string, record: ScryptHashRecord): boolean {
  const candidateHex = crypto.scryptSync(passcode, record.salt, 32).toString('hex');
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(record.hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function signVerificationToken(role: AccessRole): string {
  const payload = Buffer.from(
    JSON.stringify({
      role,
      exp: Date.now() + TOKEN_TTL_MS,
      nonce: crypto.randomBytes(8).toString('hex'),
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token: string, expectedRole?: AccessRole): { valid: boolean; role?: AccessRole } {
  if (typeof token !== 'string' || !token.includes('.')) return { valid: false };
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false };
  const [payload, providedSig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_KEY).update(payload).digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false };
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    if ((parsed.role !== 'staff' && parsed.role !== 'owner') || typeof parsed.exp !== 'number') {
      return { valid: false };
    }
    if (Date.now() > parsed.exp) return { valid: false };
    if (expectedRole && parsed.role !== expectedRole) return { valid: false };
    return { valid: true, role: parsed.role };
  } catch {
    return { valid: false };
  }
}

function isValidRole(value: unknown): value is AccessRole {
  return value === 'staff' || value === 'owner';
}

function getClientKey(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown');
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const entry = failedAttempts.get(key);
  if (!entry) return false;
  if (now >= entry.resetAt) {
    failedAttempts.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILED_ATTEMPTS;
}

function recordFailure(key: string): void {
  const now = Date.now();
  const entry = failedAttempts.get(key);
  if (!entry || now >= entry.resetAt) {
    failedAttempts.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearFailures(key: string): void {
  failedAttempts.delete(key);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of failedAttempts.entries()) {
    if (now >= v.resetAt) failedAttempts.delete(k);
  }
}, RATE_WINDOW_MS).unref();

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.get('/api/auth/passcode-status', (_req: Request, res: Response) => {
  const staffEnv = getEnvPasscode('staff').length > 0;
  const ownerEnv = getEnvPasscode('owner').length > 0;
  res.json({
    staffConfigured: staffEnv || Boolean(claimedHashes.staff),
    ownerConfigured: ownerEnv || Boolean(claimedHashes.owner),
    envLocked: {
      staff: staffEnv,
      owner: ownerEnv,
    },
  });
});

app.post('/api/auth/setup-passcodes', (req: Request, res: Response) => {
  const body = (req.body || {}) as { staffPasscode?: unknown; ownerPasscode?: unknown };
  const staffAlready = getEnvPasscode('staff').length > 0 || Boolean(claimedHashes.staff);
  const ownerAlready = getEnvPasscode('owner').length > 0 || Boolean(claimedHashes.owner);

  if (staffAlready && ownerAlready) {
    res.status(409).json({ error: 'Access passwords are already configured.' });
    return;
  }

  const nextStaff = typeof body.staffPasscode === 'string' ? body.staffPasscode.trim() : '';
  const nextOwner = typeof body.ownerPasscode === 'string' ? body.ownerPasscode.trim() : '';

  if (!staffAlready && (nextStaff.length < 6 || nextStaff.length > 128)) {
    res.status(400).json({ error: 'Staff access password must be between 6 and 128 characters.' });
    return;
  }
  if (!ownerAlready && (nextOwner.length < 6 || nextOwner.length > 128)) {
    res.status(400).json({ error: 'Owner access password must be between 6 and 128 characters.' });
    return;
  }

  if (!staffAlready) claimedHashes.staff = hashPasscode(nextStaff);
  if (!ownerAlready) claimedHashes.owner = hashPasscode(nextOwner);

  res.status(201).json({
    ok: true,
    staffConfigured: true,
    ownerConfigured: true,
  });
});

app.post('/api/auth/verify-passcode', (req: Request, res: Response) => {
  const clientKey = getClientKey(req);
  if (isRateLimited(clientKey)) {
    res.status(429).json({ error: 'Too many failed attempts. Please wait a minute and try again.' });
    return;
  }

  const body = (req.body || {}) as { role?: unknown; passcode?: unknown };
  if (!isValidRole(body.role)) {
    res.status(400).json({ error: 'Invalid login role.' });
    return;
  }
  if (typeof body.passcode !== 'string') {
    res.status(400).json({ error: 'Access password is required.' });
    return;
  }

  const passcode = body.passcode.trim();
  if (passcode.length === 0 || passcode.length > 128) {
    res.status(400).json({ error: 'Please enter a valid access password.' });
    return;
  }

  const record = getActiveHash(body.role);
  if (!record) {
    res.status(503).json({
      error: 'Access passwords are not configured yet. Complete the first-run setup or configure server secrets.',
      needsSetup: true,
    });
    return;
  }

  const ok = verifyAgainstRecord(passcode, record);
  if (!ok) {
    recordFailure(clientKey);
    const label = body.role === 'owner' ? 'Warehouse Owner' : 'Warehouse Staff';
    res.status(401).json({ error: `Incorrect password for ${label} access.` });
    return;
  }

  clearFailures(clientKey);
  res.json({
    ok: true,
    role: body.role,
    verificationToken: signVerificationToken(body.role),
    expiresInSec: Math.floor(TOKEN_TTL_MS / 1000),
  });
});

app.post('/api/auth/check-token', (req: Request, res: Response) => {
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const body = (req.body || {}) as { token?: unknown; role?: unknown };
  const token = bearer || (typeof body.token === 'string' ? body.token : '');
  const expectedRole = isValidRole(body.role) ? body.role : undefined;
  const result = verifyToken(token, expectedRole);
  if (!result.valid) {
    res.status(401).json({ valid: false });
    return;
  }
  res.json({ valid: true, role: result.role });
});

async function startServer(): Promise<void> {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SmartShelf server listening on http://localhost:${PORT}`);
  });
}

void startServer();
