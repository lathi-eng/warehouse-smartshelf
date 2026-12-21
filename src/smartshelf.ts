import type { User } from 'firebase/auth';
import type { Unsubscribe } from 'firebase/firestore';
import {
  clearPreviousHistory,
  createActivityEvent,
  createShiftSession,
  deleteHardCopyFromCloud,
  ensureUserProfile,
  ensureWarehouseDoc,
  listAllUsers,
  loadWarehouseData,
  saveHardCopyToCloud,
  saveMovement,
  saveProduct,
  saveShelf,
  seedWarehouseBatch,
  signInWithGoogle,
  signOutUser,
  subscribeActivities,
  subscribeAuth,
  subscribeHardCopyRecords,
  subscribeSessions,
  updateShiftSession,
  updateUserAccess,
  type ActivityEventRecord,
  type HardCopyCloudRecord,
  type MovementRecord,
  type ProductRecord,
  type ShelfRecord,
  type ShiftSessionRecord,
  type UserProfile,
  type UserRole,
} from './cloudStore';
import { BOOTSTRAP_OWNER_EMAIL } from './firebase';

declare global {
  interface Window {
    ssCloudHardCopy?: {
      isConnected: () => boolean;
      getRecords: () => HardCopyCloudRecord[];
      saveRecord: (rec: Omit<HardCopyCloudRecord, 'userId' | 'iso'>) => boolean;
      deleteRecord: (id: string) => void;
      getActiveUserName: () => string;
    };
    ssOnHardCopyUpdated?: () => void;
    [key: string]: unknown;
  }
}

interface CatDef {
  icon: string;
  cond: string;
  rule: string;
}

interface ZoneDef {
  label: string;
  l: [number, number];
  w: [number, number];
  h: [number, number];
  kg: [number, number];
}

const CATS: Record<string, CatDef> = {
  Food: { icon: '🍎', cond: 'Cool and dry', rule: 'Keep cool and dry, away from chemicals and strong odours.' },
  Glassware: { icon: '🥂', cond: 'Padded, shock-safe', rule: 'Padded, low-vibration shelves to prevent breakage.' },
  Chemicals: { icon: '🧪', cond: 'Ventilated, hazard-rated', rule: 'Ventilated, hazard-rated shelves, kept separate from other goods.' },
  Electronics: { icon: '🔌', cond: 'Dry, anti-static', rule: 'Dry, anti-static storage away from moisture.' },
  Packaging: { icon: '📦', cond: 'Standard', rule: 'Standard bulk shelving for light, bulky items.' },
};

const ZONES: Record<string, ZoneDef> = {
  A: { label: 'Small & light', l: [5, 30], w: [5, 25], h: [3, 30], kg: [0.05, 5] },
  B: { label: 'Medium', l: [15, 45], w: [10, 35], h: [5, 30], kg: [0.1, 10] },
  C: { label: 'Large', l: [20, 70], w: [15, 50], h: [8, 45], kg: [1, 25] },
  D: { label: 'Bulky & heavy', l: [30, 100], w: [25, 70], h: [15, 80], kg: [5, 60] },
};

const SEED: Record<string, Array<[string, number, number, number, number, 'High' | 'Medium' | 'Low', number]>> = {
  Food: [['Packaged Snacks', 20, 15, 12, 2, 'High', 10], ['Rice Bag 5 kg', 35, 25, 10, 5, 'Medium', 4], ['Canned Beans Pack', 30, 20, 12, 4, 'Medium', 8], ['Cooking Oil Carton', 30, 22, 25, 6, 'Low', 6]],
  Glassware: [['Drinking Glass Set', 30, 22, 20, 3, 'High', 4], ['Glass Jars Carton', 35, 25, 25, 6, 'Medium', 1], ['Wine Glass Box', 32, 24, 28, 4, 'Medium', 3], ['Glass Vases', 25, 25, 35, 5, 'Low', 4]],
  Chemicals: [['Lab Cleaner 5L', 25, 20, 30, 5, 'High', 4], ['Acid Reagent Bottles', 30, 20, 28, 4, 'Medium', 2], ['Solvent Drum Small', 28, 28, 35, 8, 'Low', 2], ['Spill Control Kit', 35, 25, 20, 3, 'High', 3]],
  Electronics: [['Wireless Mouse', 12, 8, 5, 0.2, 'High', 40], ['Keyboard Carton', 45, 15, 6, 3, 'Medium', 10], ['Power Banks Box', 25, 18, 10, 2, 'High', 20], ['Router Pack', 25, 20, 10, 1.5, 'Low', 8]],
  Packaging: [['Cardboard Boxes Bundle', 40, 30, 10, 3, 'High', 20], ['Bubble Wrap Rolls', 35, 30, 30, 1, 'Medium', 1], ['Packing Tape Carton', 30, 22, 15, 4, 'Low', 12], ['Stretch Film Rolls', 30, 30, 35, 6, 'Medium', 4]],
};

const EXTRA_SAMPLE: Record<string, Array<[string, number, number, number, number, 'High' | 'Medium' | 'Low', number]>> = {
  Food: [['Dry Pasta Cases', 25, 20, 15, 3.5, 'High', 6], ['Bulk Flour Sacks', 55, 40, 25, 25, 'Low', 3]],
  Glassware: [['Lab Beaker Crates', 28, 22, 18, 3.2, 'High', 5], ['Tempered Bowl Sets', 42, 34, 28, 9, 'Low', 2]],
  Chemicals: [['Buffer Solution Case', 24, 18, 20, 4.2, 'High', 5], ['Industrial Degreaser', 50, 40, 40, 20, 'Low', 2]],
  Electronics: [['USB-C Dock Cartons', 22, 16, 12, 1.8, 'High', 12], ['27-inch Monitor Crates', 65, 45, 40, 18, 'Medium', 2]],
  Packaging: [['Mailer Pouch Cases', 25, 20, 14, 2.5, 'High', 10], ['Heavy Pallet Wrap', 50, 42, 35, 14, 'Low', 3]],
};

const BASE: Array<[string, 'A' | 'B' | 'C' | 'D', number, number, number, 'Easy access' | 'Standard' | 'High level']> = [
  ['A-01', 'A', 50, 40, 35, 'Easy access'],
  ['A-02', 'A', 60, 45, 40, 'Easy access'],
  ['B-01', 'B', 45, 35, 30, 'Standard'],
  ['B-02', 'B', 40, 35, 30, 'Standard'],
  ['C-01', 'C', 70, 50, 45, 'High level'],
  ['C-02', 'C', 35, 30, 25, 'High level'],
  ['D-01', 'D', 100, 60, 70, 'Standard'],
];

const PLACED = ['A-01', 'B-02', '', 'C-01'];
const PACK_TYPES = ['Carton', 'Pallet', 'Sack', 'Drum', 'Crate', 'Box', 'Bundle'];
const PACK_DEFAULT: Record<string, string> = {
  Food: 'Carton',
  Glassware: 'Carton',
  Chemicals: 'Carton',
  Electronics: 'Carton',
  Packaging: 'Bundle',
};
const CONDS = ['Cool and dry', 'Padded, shock-safe', 'Ventilated, hazard-rated', 'Dry, anti-static', 'Standard', 'Special'];
const RACK_COLORS = ['#2563eb', '#0d9488', '#d97706', '#4f46e5', '#e11d48', '#334155'];

// Application state
let authUser: User | null = null;
let userProfile: UserProfile | null = null;
let authReady = false;
let cat = ls('ss_cat') || '';
let products: ProductRecord[] = [];
let shelves: ShelfRecord[] = [];
let movements: MovementRecord[] = [];
let sessions: ShiftSessionRecord[] = [];
let activities: ActivityEventRecord[] = [];
let hardCopyRecords: HardCopyCloudRecord[] = [];
let teamUsers: UserProfile[] = [];
let curSessionId = sGet('ss_session_id') || '';
let loginRoleSelection: UserRole = 'staff';
let selectedRackShelf = '';
let selectedOwnerSessionId = '';
let signingIn = false;
let accessVerificationToken: string | null = null;
let accessVerifiedRole: UserRole | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

let unsubSessions: Unsubscribe | null = null;
let unsubActivities: Unsubscribe | null = null;
let unsubHardCopy: Unsubscribe | null = null;

function el<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function ls(k: string): string | null {
  try { return localStorage.getItem(k); } catch { return null; }
}
function lsSet(k: string, v: string): void {
  try { localStorage.setItem(k, v); } catch { /* ignore */ }
}
function sGet(k: string): string | null {
  try { return sessionStorage.getItem(k); } catch { return null; }
}
function sSet(k: string, v: string | null): void {
  try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* ignore */ }
}

function curRole(): UserRole {
  return userProfile?.role === 'owner' ? 'owner' : 'staff';
}

function userName(): string {
  return userProfile?.displayName || authUser?.displayName || ls('ss_active_staff_name') || 'Warehouse Staff';
}

function initials(n: string): string {
  const w = n.trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] || '') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase() || 'SS';
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function toast(msg: string, ms?: number): void {
  const t = el('toast');
  if (!t) return;
  t.textContent = msg;
  t.style.display = 'block';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.style.display = 'none'; }, ms || 2800);
}

function friendlyCloudErr(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (msg.includes('Quota exceeded')) return 'Firestore daily quota exceeded. Resets at midnight Pacific.';
  if (msg.includes('popup-closed-by-user')) return 'Sign-in cancelled before completion.';
  if (msg.includes('permission-denied') || msg.includes('insufficient permissions')) return 'Permission denied by database security rules.';
  if (msg.includes('550 KB')) return msg;
  return fallback;
}

function cleanupListeners(): void {
  if (unsubSessions) { unsubSessions(); unsubSessions = null; }
  if (unsubActivities) { unsubActivities(); unsubActivities = null; }
  if (unsubHardCopy) { unsubHardCopy(); unsubHardCopy = null; }
}

function setupCloudBridge(): void {
  window.ssCloudHardCopy = {
    isConnected: () => Boolean(authUser && userProfile && userProfile.active),
    getRecords: () => hardCopyRecords,
    saveRecord: (rec) => {
      if (!authUser || !userProfile) {
        toast('Please sign in to save hard-copy records.');
        return false;
      }
      const optimistic: HardCopyCloudRecord = {
        ...rec,
        userId: authUser.uid,
        iso: Date.now(),
      };
      hardCopyRecords = [optimistic, ...hardCopyRecords.filter((r) => r.id !== optimistic.id)];
      if (typeof window.ssOnHardCopyUpdated === 'function') window.ssOnHardCopyUpdated();

      saveHardCopyToCloud(optimistic)
        .then(() => {
          toast('Hard-copy record synced to Cloud Firestore.');
        })
        .catch((err) => {
          hardCopyRecords = hardCopyRecords.filter((r) => r.id !== optimistic.id);
          if (typeof window.ssOnHardCopyUpdated === 'function') window.ssOnHardCopyUpdated();
          toast(friendlyCloudErr(err, 'Failed to sync hard-copy record to cloud.'), 5000);
        });
      return true;
    },
    deleteRecord: (id) => {
      if (!authUser) return;
      const prev = [...hardCopyRecords];
      hardCopyRecords = hardCopyRecords.filter((r) => r.id !== id);
      if (typeof window.ssOnHardCopyUpdated === 'function') window.ssOnHardCopyUpdated();
      deleteHardCopyFromCloud(id)
        .then(() => toast('Hard-copy record deleted.'))
        .catch((err) => {
          hardCopyRecords = prev;
          if (typeof window.ssOnHardCopyUpdated === 'function') window.ssOnHardCopyUpdated();
          toast(friendlyCloudErr(err, 'Could not delete record.'), 4000);
        });
    },
    getActiveUserName: () => userName(),
  };
}

function formatDuration(startIso: number, endIso: number | null): string {
  const end = endIso ?? Date.now();
  const diffSec = Math.max(0, Math.floor((end - startIso) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function packLabel(p: ProductRecord): string {
  const n = Number(p.qty) || 1;
  const k = p.pack || 'Pack';
  return `${n} × ${k}${n > 1 ? (/(x|s|ch|sh)$/i.test(k) ? 'es' : 's') : ''}`;
}

function seedFor(c: string): { products: ProductRecord[]; shelves: ShelfRecord[] } {
  const cond = CATS[c].cond;
  const sh: ShelfRecord[] = BASE.map((r) => ({
    id: r[0],
    zone: r[1],
    length: r[2],
    width: r[3],
    height: r[4],
    level: r[5],
    condition: r[0] === 'B-01' ? 'Standard' : cond,
  }));
  const pr: ProductRecord[] = SEED[c].map((r, i) => ({
    id: i + 1,
    name: r[0],
    category: c,
    condition: cond,
    length: r[1],
    width: r[2],
    height: r[3],
    weight: r[4],
    priority: r[5],
    qty: r[6],
    pack: PACK_DEFAULT[c],
    shelf: '',
    status: 'Unallocated',
  }));
  pr.forEach((p, i) => {
    const s = sh.find((x) => x.id === PLACED[i]);
    if (s && !why(p, s, pr, c)) {
      p.shelf = s.id;
      p.status = 'Allocated';
    }
  });
  return { products: pr, shelves: sh };
}

function condOpts(sel: string): string {
  return CONDS.map((v) => `<option${v === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
}

function setUser(): void {
  const n = userName();
  const greet = el('greet');
  if (greet) greet.textContent = `Good day, ${n}`;
  const a = el('avatar');
  if (a) {
    a.textContent = initials(n);
    a.title = `${n} (${curRole() === 'owner' ? 'Warehouse Owner' : 'Staff'}) — ${userProfile?.email || ''}`;
  }
  const roleLabel = el('sidebarRoleLabel');
  if (roleLabel) roleLabel.textContent = curRole() === 'owner' ? 'OWNER PORTAL · CLOUD' : 'VERIFIED STAFF · CLOUD';
  const ownerBtn = el('ownerNavBtn');
  if (ownerBtn) ownerBtn.style.display = curRole() === 'owner' ? 'flex' : 'none';
  const userPill = el('topbarUserEmail');
  if (userPill) userPill.textContent = userProfile?.email || '';
  lsSet('ss_active_staff_name', n);
  const dashName = el<HTMLInputElement>('ssDashStaffName');
  if (dashName && (!dashName.value || dashName.value === 'Warehouse Staff')) dashName.value = n;
}

function resetLoginPasswordInput(): void {
  const pwInput = el<HTMLInputElement>('loginPassword');
  const toggleBtn = el<HTMLButtonElement>('toggleLoginPwBtn');
  if (pwInput) {
    pwInput.value = '';
    pwInput.type = 'password';
  }
  if (toggleBtn) {
    toggleBtn.textContent = 'Show';
    toggleBtn.setAttribute('aria-pressed', 'false');
    toggleBtn.setAttribute('aria-label', 'Show password');
  }
}

function toggleLoginPasswordVisibility(): void {
  const pwInput = el<HTMLInputElement>('loginPassword');
  const toggleBtn = el<HTMLButtonElement>('toggleLoginPwBtn');
  if (!pwInput || !toggleBtn) return;
  const showing = pwInput.type === 'text';
  pwInput.type = showing ? 'password' : 'text';
  toggleBtn.textContent = showing ? 'Show' : 'Hide';
  toggleBtn.setAttribute('aria-pressed', String(!showing));
  toggleBtn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
}

function setLoginError(message: string | null): void {
  const err = el('loginErr');
  if (!err) return;
  if (!message) {
    err.textContent = '';
    err.style.display = 'none';
  } else {
    err.textContent = message;
    err.style.display = 'block';
  }
}

async function refreshPasscodeStatus(): Promise<void> {
  const panel = el('loginSetupPanel');
  const staffGroup = el('setupStaffGroup');
  const ownerGroup = el('setupOwnerGroup');
  const submitBtn = el<HTMLButtonElement>('loginSubmitBtn');
  try {
    const res = await fetch('/api/auth/passcode-status', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      if (panel) panel.style.display = 'none';
      if (submitBtn) submitBtn.disabled = false;
      setLoginError('Password verification server is unavailable. Run with server.ts and set STAFF_ACCESS_PASSCODE and OWNER_ACCESS_PASSCODE.');
      return;
    }
    const status = (await res.json()) as { staffConfigured?: boolean; ownerConfigured?: boolean };
    const needStaff = !status.staffConfigured;
    const needOwner = !status.ownerConfigured;
    const pwGroup = el('loginPasswordGroup');
    if (needStaff || needOwner) {
      if (panel) panel.style.display = 'flex';
      if (staffGroup) staffGroup.style.display = needStaff ? 'flex' : 'none';
      if (ownerGroup) ownerGroup.style.display = needOwner ? 'flex' : 'none';
      if (pwGroup) pwGroup.style.display = 'none';
      if (submitBtn) submitBtn.style.display = 'none';
      setLoginError(null);
    } else {
      if (panel) panel.style.display = 'none';
      if (pwGroup) pwGroup.style.display = 'flex';
      if (submitBtn) submitBtn.style.display = 'inline-flex';
    }
  } catch {
    if (panel) panel.style.display = 'none';
    setLoginError('Could not reach the password verification server. Please check your connection and try again.');
  }
}

async function submitInitialPasscodes(): Promise<void> {
  const staffInp = el<HTMLInputElement>('setupStaffPassword');
  const ownerInp = el<HTMLInputElement>('setupOwnerPassword');
  const staffGroup = el('setupStaffGroup');
  const ownerGroup = el('setupOwnerGroup');
  const saveBtn = el<HTMLButtonElement>('saveSetupPwBtn');

  const needStaff = staffGroup ? staffGroup.style.display !== 'none' : true;
  const needOwner = ownerGroup ? ownerGroup.style.display !== 'none' : true;
  const staffPasscode = needStaff ? (staffInp?.value.trim() || '') : '';
  const ownerPasscode = needOwner ? (ownerInp?.value.trim() || '') : '';

  if (needStaff && staffPasscode.length < 6) {
    setLoginError('Staff access password must be at least 6 characters.');
    staffInp?.focus();
    return;
  }
  if (needOwner && ownerPasscode.length < 6) {
    setLoginError('Owner access password must be at least 6 characters.');
    ownerInp?.focus();
    return;
  }

  setLoginError(null);
  if (saveBtn) saveBtn.disabled = true;
  try {
    const res = await fetch('/api/auth/setup-passcodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        staffPasscode: needStaff ? staffPasscode : undefined,
        ownerPasscode: needOwner ? ownerPasscode : undefined,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setLoginError(data.error || 'Could not save initial access passwords.');
      return;
    }
    if (staffInp) staffInp.value = '';
    if (ownerInp) ownerInp.value = '';
    const panel = el('loginSetupPanel');
    const pwGroup = el('loginPasswordGroup');
    const submitBtn = el<HTMLButtonElement>('loginSubmitBtn');
    if (panel) panel.style.display = 'none';
    if (pwGroup) pwGroup.style.display = 'flex';
    if (submitBtn) submitBtn.style.display = 'inline-flex';
    toast('Access passwords saved securely. Enter your password to sign in.');
    el<HTMLInputElement>('loginPassword')?.focus();
  } catch {
    setLoginError('Could not reach the server to save access passwords.');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function setLoginRole(r: UserRole): void {
  loginRoleSelection = r;
  el('tabStaff')?.classList.toggle('active', r === 'staff');
  el('tabOwner')?.classList.toggle('active', r === 'owner');
  const eye = el('loginRoleEyebrow');
  if (eye) eye.textContent = r === 'owner' ? 'WAREHOUSE OWNER PORTAL' : 'WAREHOUSE STAFF ACCESS';
  const desc = el('loginRoleDesc');
  if (desc) {
    desc.textContent = r === 'owner'
      ? 'Enter the owner access password and sign in with a verified owner Google account to monitor staff shifts, handover notes, hard-copy proofs, and team access.'
      : 'Enter the staff access password and sign in securely with your Google account to manage shelves, inventory, voice shift handovers, and hard-copy uploads.';
  }
  const pwLabel = el('loginPasswordLabel');
  if (pwLabel) pwLabel.textContent = r === 'owner' ? 'OWNER ACCESS PASSWORD *' : 'STAFF ACCESS PASSWORD *';
  const pwInput = el<HTMLInputElement>('loginPassword');
  if (pwInput) pwInput.placeholder = r === 'owner' ? 'Enter Warehouse Owner password' : 'Enter Warehouse Staff password';
  resetLoginPasswordInput();
  const btnLabel = document.querySelector('#loginSubmitBtn span');
  if (btnLabel) btnLabel.textContent = r === 'owner' ? 'Continue with Google (Owner)' : 'Continue with Google (Staff)';
  const hint = el('loginHint');
  if (hint) {
    hint.innerHTML = r === 'owner'
      ? `Password verification and verified owner account <span class="mono">${esc(BOOTSTRAP_OWNER_EMAIL)}</span> (or approved owners) are required.`
      : 'An access password and verified Google account are both required before entering the workspace.';
  }
  setLoginError(null);
}

function openShowcaseLogin(role?: UserRole): void {
  setLoginRole(role || 'staff');
  if (authUser && userProfile && userProfile.active && accessVerificationToken) {
    startWorkspace();
    return;
  }
  showLogin();
}

function closeLoginModal(): void {
  resetLoginPasswordInput();
  setLoginError(null);
  el('login')?.classList.remove('show');
}

function openShowcasePreview(): void {
  const app = el('appShell');
  const hero = el('showcaseHero');
  if (app) app.style.display = 'none';
  if (hero) hero.style.display = 'block';
  window.scrollTo({ top: 0 });
  kvLayout();
}

function showLogin(): void {
  el('picker')?.classList.remove('show');
  el('login')?.classList.add('show');
  resetLoginPasswordInput();
  setLoginError(null);
  void refreshPasscodeStatus();
}

async function doGoogleLogin(): Promise<void> {
  if (signingIn) return;
  const btn = el<HTMLButtonElement>('loginSubmitBtn');
  const nameInput = el<HTMLInputElement>('loginDisplayName');
  const pwInput = el<HTMLInputElement>('loginPassword');
  const preferredName = nameInput?.value.trim() || '';
  const passcode = pwInput?.value.trim() || '';
  const roleLabel = loginRoleSelection === 'owner' ? 'Warehouse Owner' : 'Warehouse Staff';

  if (!passcode) {
    setLoginError(`Please enter the compulsory ${roleLabel} access password before signing in.`);
    pwInput?.focus();
    return;
  }

  signingIn = true;
  if (btn) btn.disabled = true;
  setLoginError(null);

  try {
    // 1. Verify the compulsory role password on the server before launching Google sign-in.
    const verifyRes = await fetch('/api/auth/verify-passcode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: loginRoleSelection, passcode }),
    });
    const verifyCt = verifyRes.headers.get('content-type') || '';
    if (!verifyCt.includes('application/json')) {
      throw new Error('Password verification server is unavailable. Run the full-stack server to sign in.');
    }
    const verifyData = (await verifyRes.json()) as {
      ok?: boolean;
      role?: UserRole;
      verificationToken?: string;
      error?: string;
      needsSetup?: boolean;
    };
    if (!verifyRes.ok || !verifyData.ok || !verifyData.verificationToken) {
      if (verifyData.needsSetup) void refreshPasscodeStatus();
      pwInput?.focus();
      pwInput?.select();
      throw new Error(verifyData.error || `Incorrect password for ${roleLabel} access.`);
    }

    // Keep token strictly in JS memory (never localStorage / sessionStorage).
    accessVerificationToken = verifyData.verificationToken;
    accessVerifiedRole = verifyData.role || loginRoleSelection;
    if (accessVerifiedRole !== loginRoleSelection) {
      accessVerificationToken = null;
      accessVerifiedRole = null;
      throw new Error(`Password verification failed for ${roleLabel} access.`);
    }
    resetLoginPasswordInput();

    // 2. Confirm token is still valid and complete Google authentication.
    const checkRes = await fetch('/api/auth/check-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessVerificationToken}`,
      },
      body: JSON.stringify({ role: loginRoleSelection }),
    });
    if (!checkRes.ok) {
      accessVerificationToken = null;
      accessVerifiedRole = null;
      throw new Error('Password verification expired. Please enter your password again.');
    }
    const user = await signInWithGoogle();
    if (!user.emailVerified) {
      accessVerificationToken = null;
      accessVerifiedRole = null;
      await signOutUser();
      throw new Error('Your Google account email must be verified before accessing SmartShelf.');
    }
    const profile = await ensureUserProfile(user, preferredName || undefined);
    if (!profile.active) {
      accessVerificationToken = null;
      accessVerifiedRole = null;
      await signOutUser();
      throw new Error('This account has been suspended by the warehouse owner.');
    }
    authUser = user;
    userProfile = profile;
    lsSet('ss_active_staff_name', profile.displayName);

    if (loginRoleSelection === 'owner' && profile.role !== 'owner') {
      toast('Signed in as Warehouse Staff. Owner role must be granted in the Owner Portal.', 5000);
    } else {
      toast(`Welcome, ${profile.displayName}!`);
    }

    await beginAuthenticatedSession(true);
    el('login')?.classList.remove('show');
    startWorkspace();
  } catch (e) {
    setLoginError(friendlyCloudErr(e, e instanceof Error ? e.message : 'Sign-in failed. Please try again.'));
  } finally {
    signingIn = false;
    if (btn) btn.disabled = false;
  }
}

async function beginAuthenticatedSession(createNew: boolean): Promise<void> {
  if (!authUser || !userProfile) return;
  const owner = curRole() === 'owner';

  cleanupListeners();
  unsubSessions = subscribeSessions(authUser.uid, owner, (rows) => {
    sessions = rows;
    if (owner) renderOwnerTracker();
  });
  unsubActivities = subscribeActivities(authUser.uid, owner, (rows) => {
    activities = rows;
    if (owner) renderOwnerTracker();
  });
  unsubHardCopy = subscribeHardCopyRecords(authUser.uid, owner, (rows) => {
    hardCopyRecords = rows;
    if (typeof window.ssOnHardCopyUpdated === 'function') window.ssOnHardCopyUpdated();
  });

  if (createNew || !curSessionId) {
    const now = Date.now();
    curSessionId = `sess-${now}-${Math.random().toString(36).slice(2, 6)}`;
    sSet('ss_session_id', curSessionId);
    const activeCat = ls('ss_cat') || (owner ? 'Food' : '');
    const sess: ShiftSessionRecord = {
      id: curSessionId,
      userId: authUser.uid,
      staffName: userProfile.displayName,
      role: userProfile.role,
      category: CATS[activeCat] ? activeCat : '',
      loginTime: new Date(now).toLocaleString(),
      loginIso: now,
      logoutTime: null,
      logoutIso: null,
      shiftSummary: '',
      status: 'Active',
    };
    sessions = [sess, ...sessions];
    try {
      await createShiftSession(sess);
      await logActivity('Login', owner ? 'Signed in as Warehouse Owner (Verified Google Auth)' : 'Signed in as Warehouse Staff (Verified Google Auth)');
    } catch (e) {
      toast(friendlyCloudErr(e, 'Could not record shift login in Firestore.'), 4500);
    }
  }

  if (owner) {
    try {
      teamUsers = await listAllUsers();
      renderTeamAccessPanel();
    } catch {
      /* ignore */
    }
  }
}

async function logActivity(actionType: string, detail: string): Promise<void> {
  if (!authUser || !userProfile) return;
  const now = Date.now();
  const ev: ActivityEventRecord = {
    id: `act-${now}-${Math.random().toString(36).slice(2, 7)}`,
    sessionId: curSessionId || `sess-${now}`,
    userId: authUser.uid,
    staffName: userName(),
    role: curRole(),
    category: cat || '',
    timestamp: new Date(now).toLocaleString(),
    iso: now,
    actionType,
    detail,
  };
  activities = [ev, ...activities];
  if (curRole() === 'owner') renderOwnerTracker();
  try {
    await createActivityEvent(ev);
  } catch (e) {
    toast(friendlyCloudErr(e, 'Failed to sync activity log.'));
  }
}

function handleLogoutClick(): void {
  if (curRole() === 'staff') {
    openLogoutModal();
  } else {
    void completeLogout('Owner session closed.');
  }
}

function openLogoutModal(): void {
  const sess = sessions.find((s) => s.id === curSessionId);
  const sessActs = activities.filter((a) => a.sessionId === curSessionId && a.actionType !== 'Login' && a.actionType !== 'Logout');
  const meta = el('logoutMeta');
  if (meta) {
    meta.innerHTML = `<span>Staff: <b>${esc(userName())}</b></span><span class="mono">Logged in: ${esc(sess ? sess.loginTime : 'Now')}</span>`;
  }
  const actEl = el('logoutSessionActions');
  if (actEl) {
    actEl.innerHTML = `<div style="font-size:11px;font-weight:600;margin-bottom:6px">Actions automatically tracked this shift (${sessActs.length})</div>` +
      (sessActs.length
        ? `<div class="session-actions-list">${sessActs.map((a) => `<div class="session-act-item"><span>${esc(a.detail)}</span><span class="mono" style="color:var(--muted)">${esc(a.actionType)}</span></div>`).join('')}</div>`
        : `<div class="empty" style="padding:12px;border:1px dashed var(--line);border-radius:8px">No shelf or inventory edits recorded yet.</div>`);
  }
  const inp = el<HTMLTextAreaElement>('shiftSummaryInput');
  if (inp) inp.value = '';
  const err = el('logoutErr');
  if (err) err.style.display = 'none';
  el('logoutModalBack')?.classList.add('show');
}

function closeLogoutModal(): void {
  el('logoutModalBack')?.classList.remove('show');
}

function submitStaffLogout(e: Event): void {
  e.preventDefault();
  const val = el<HTMLTextAreaElement>('shiftSummaryInput')?.value.trim() || '';
  const err = el('logoutErr');
  if (val.length < 3) {
    if (err) {
      err.textContent = 'Please describe what you did during this shift before logging out.';
      err.style.display = 'block';
    }
    return;
  }
  closeLogoutModal();
  void completeLogout(val);
}

async function completeLogout(shiftSummary: string): Promise<void> {
  const now = Date.now();
  const targetId = curSessionId;
  if (authUser && userProfile && targetId) {
    try {
      await updateShiftSession(targetId, {
        logoutTime: new Date(now).toLocaleString(),
        logoutIso: now,
        shiftSummary,
        status: 'Completed',
      });
      await logActivity('Logout', shiftSummary ? `Shift note: ${shiftSummary}` : 'Signed out');
    } catch {
      /* continue logout cleanly */
    }
  }

  cleanupListeners();
  try {
    await signOutUser();
  } catch {
    /* ignore */
  }
  authUser = null;
  userProfile = null;
  accessVerificationToken = null;
  accessVerifiedRole = null;
  curSessionId = '';
  sSet('ss_session_id', null);
  sessions = [];
  activities = [];
  hardCopyRecords = [];
  teamUsers = [];
  if (typeof window.ssOnHardCopyUpdated === 'function') window.ssOnHardCopyUpdated();

  const app = el('appShell');
  const hero = el('showcaseHero');
  if (app) app.style.display = 'none';
  if (hero) hero.style.display = 'block';
  window.scrollTo({ top: 0 });
  kvLayout();
  go('dashboard');
  toast('Signed out safely.');
}

async function loadCatFromCloud(c: string): Promise<void> {
  try {
    const data = await loadWarehouseData(c);
    if (!data.exists) {
      const seed = seedFor(c);
      shelves = seed.shelves;
      products = seed.products;
      movements = [];
      await ensureWarehouseDoc(c);
      await seedWarehouseBatch(c, shelves, products, [], userName(), curRole() === 'owner');
    } else {
      shelves = data.shelves;
      products = data.products;
      movements = data.movements;
    }
    selectedRackShelf = shelves[0]?.id || '';
  } catch (e) {
    toast(friendlyCloudErr(e, 'Could not load warehouse data from Firestore.'), 4500);
    const seed = seedFor(c);
    shelves = seed.shelves;
    products = seed.products;
    movements = [];
    selectedRackShelf = shelves[0]?.id || '';
  }
}

async function startWorkspace(): Promise<void> {
  if (!authUser || !userProfile) {
    showLogin();
    return;
  }
  const hero = el('showcaseHero');
  const app = el('appShell');
  if (hero) hero.style.display = 'none';
  if (app) app.style.display = 'flex';
  window.scrollTo({ top: 0 });
  setUser();

  if (curRole() === 'owner' && (!cat || !CATS[cat])) {
    cat = 'Food';
    lsSet('ss_cat', 'Food');
  }

  if (cat && CATS[cat]) {
    document.body.dataset.cat = cat;
    applyCat();
    await loadCatFromCloud(cat);
    renderAll();
    go(curRole() === 'owner' ? 'ownerTracker' : 'dashboard');
  } else {
    cat = '';
    openPicker();
  }
}

function openPicker(): void {
  const grid = el('catGrid');
  if (grid) {
    grid.innerHTML = Object.keys(CATS)
      .map((c) => `<button class="catcard" data-cat="${c}" onclick="chooseCat('${c}')"><span class="caticon">${CATS[c].icon}</span><b>${c}</b><small>${esc(CATS[c].rule)}</small><em>${esc(CATS[c].cond)}</em></button>`)
      .join('');
  }
  el('picker')?.classList.add('show');
}

async function chooseCat(c: string): Promise<void> {
  cat = c;
  lsSet('ss_cat', c);
  document.body.dataset.cat = c;
  el('picker')?.classList.remove('show');
  applyCat();
  await loadCatFromCloud(c);
  if (curSessionId) {
    try { await updateShiftSession(curSessionId, { category: c }); } catch { /* ignore */ }
  }
  void logActivity('Category Switch', `Switched active warehouse to ${c}`);
  go(curRole() === 'owner' ? 'ownerTracker' : 'dashboard');
  renderAll();
  toast(`${c} warehouse loaded from cloud`);
}

function applyCat(): void {
  const c = CATS[cat];
  if (!c) return;
  const icon = el('catIcon');
  if (icon) icon.textContent = c.icon;
  const name = el('catName');
  if (name) name.textContent = cat;
  const eye = el('dashEyebrow');
  if (eye) eye.textContent = `${cat.toUpperCase()} WAREHOUSE`;
  const sub = el('dashSub');
  if (sub) sub.textContent = `Overview of active storage capacity and inventory status in ${cat.toLowerCase()} storage.`;
  const banner = el('catBanner');
  if (banner) banner.innerHTML = `<span><b>${c.icon} Storage rule (${cat}):</b> ${esc(c.rule)}</span><span class="mono"><b>Required condition:</b> ${esc(c.cond)}</span>`;
  const pill = el('catPill');
  if (pill) pill.textContent = `${c.icon} Category: ${cat}`;
}

/* Volume math */
function pctOf(v: number, cap: number): number {
  if (!cap || v <= 0) return 0;
  const r = Math.round((v / cap) * 100);
  return r < 1 ? 1 : Math.min(100, r);
}
function unitVol(p: ProductRecord): number { return p.length * p.width * p.height; }
function pVol(p: ProductRecord): number { return unitVol(p) * (Number(p.qty) || 1); }
function shelfCap(s: ShelfRecord): number { return s.length * s.width * s.height; }
function shelfProducts(s: ShelfRecord, list: ProductRecord[] = products): ProductRecord[] { return list.filter((p) => p.shelf === s.id); }
function shelfUsed(s: ShelfRecord, list: ProductRecord[] = products): number { return shelfProducts(s, list).reduce((a, p) => a + pVol(p), 0); }
function shelfFree(s: ShelfRecord, list: ProductRecord[] = products): number { return Math.max(0, shelfCap(s) - shelfUsed(s, list)); }
function totalCapacity(): number { return shelves.reduce((a, s) => a + shelfCap(s), 0); }
function usedCapacity(): number { return shelves.reduce((a, s) => a + shelfUsed(s), 0); }
function pct(): number { return totalCapacity() ? Math.min(100, Math.round((usedCapacity() / totalCapacity()) * 100)) : 0; }

function zoneIssue(p: ProductRecord, zid: string): string {
  const z = ZONES[zid];
  if (!z) return '';
  const chk: Array<[string, number, [number, number], string]> = [
    ['Length', p.length, z.l, 'cm'],
    ['Width', p.width, z.w, 'cm'],
    ['Height', p.height, z.h, 'cm'],
    ['Weight', p.weight, z.kg, 'kg'],
  ];
  for (const [n, v, r, u] of chk) {
    if (v < r[0] || v > r[1]) return `${n} ${v} ${u} is outside Division ${zid} limit (${r[0]}–${r[1]} ${u})`;
  }
  return '';
}

function need(p: ProductRecord, c = cat): string {
  return p.condition || CATS[c]?.cond || 'Standard';
}

function why(p: ProductRecord, s: ShelfRecord, list: ProductRecord[] = products, c = cat): string {
  if ((s.condition || 'Standard') !== need(p, c)) return `Needs ${need(p, c)} storage (shelf is ${s.condition || 'Standard'})`;
  const z = zoneIssue(p, s.zone);
  if (z) return z;
  if (p.length > s.length || p.width > s.width || p.height > s.height) return `Too large for shelf dimensions (${s.length} × ${s.width} × ${s.height} cm)`;
  const others = list.filter((x) => x.id !== p.id);
  const free = Math.max(0, shelfCap(s) - shelfUsed(s, others));
  const req = pVol(p);
  if (req > free) {
    const rp = Math.max(1, Math.round((req / shelfCap(s)) * 100));
    const n = Number(p.qty) || 1;
    return rp > 100
      ? `Too big for this shelf: these ${n} pack(s) need ${rp}% of its space, more than the whole shelf`
      : `Not enough space: these ${n} pack(s) need ${rp}% of this shelf, but only ${pctOf(free, shelfCap(s))}% is free`;
  }
  return '';
}

async function loadSampleData(): Promise<void> {
  if (!cat || !CATS[cat]) return;
  const cond = CATS[cat].cond;
  const base = seedFor(cat);
  const extraShelf: ShelfRecord = { id: 'D-02', zone: 'D', length: 100, width: 70, height: 75, level: 'Easy access', condition: cond };
  const nextShelves = [...base.shelves, extraShelf];
  const nextProducts = [...base.products];

  EXTRA_SAMPLE[cat].forEach((r, idx) => {
    const p: ProductRecord = {
      id: 100 + idx + 1,
      name: r[0],
      category: cat,
      condition: cond,
      length: r[1],
      width: r[2],
      height: r[3],
      weight: r[4],
      priority: r[5],
      qty: r[6],
      pack: idx === 1 ? 'Crate' : PACK_DEFAULT[cat],
      shelf: '',
      status: 'Unallocated',
    };
    const order = idx === 0 ? ['A-02', 'B-02'] : ['D-01', 'D-02'];
    for (const sid of order) {
      const target = nextShelves.find((x) => x.id === sid);
      if (target && !why(p, target, nextProducts, cat)) {
        p.shelf = target.id;
        p.status = 'Allocated';
        break;
      }
    }
    nextProducts.push(p);
  });

  const now = new Date();
  const nextMovements: MovementRecord[] = nextProducts
    .filter((p) => p.shelf)
    .map((p, idx) => ({
      id: `mv-sample-${Date.now()}-${idx}`,
      date: new Date(now.getTime() - (idx + 1) * 18 * 60000).toLocaleString(),
      product: `${p.name} (×${p.qty || 1})`,
      type: 'Allocated',
      location: p.shelf,
      note: `Sample batch placed by ${userName()}`,
    }));
  nextMovements.unshift({
    id: `mv-sample-top-${Date.now()}`,
    date: now.toLocaleString(),
    product: `${cat} Warehouse Dataset`,
    type: 'Sample Loaded',
    location: `${nextShelves.length} shelves`,
    note: `Sample inventory loaded by ${userName()}`,
  });

  shelves = nextShelves;
  products = nextProducts;
  movements = [...nextMovements, ...movements].slice(0, 200);
  renderAll();
  toast(`Syncing sample ${cat.toLowerCase()} inventory to Firestore...`, 2200);
  try {
    await seedWarehouseBatch(cat, shelves, products, nextMovements, userName(), curRole() === 'owner');
    await logActivity('Sample Loaded', `Loaded sample ${cat} warehouse dataset (${products.length} products, ${shelves.length} shelves)`);
    toast(`Sample ${cat.toLowerCase()} inventory saved to cloud`, 3200);
  } catch (e) {
    toast(friendlyCloudErr(e, 'Sample sync failed.'), 4500);
  }
}

/* Owner Tracker & Team Access */
function selectOwnerSession(sid: string): void {
  selectedOwnerSessionId = selectedOwnerSessionId === sid ? '' : sid;
  renderOwnerTracker();
}
function clearSessionFilter(): void {
  selectedOwnerSessionId = '';
  renderOwnerTracker();
}
async function clearOwnerHistory(): Promise<void> {
  if (curRole() !== 'owner') return;
  try {
    await clearPreviousHistory(curSessionId);
    selectedOwnerSessionId = '';
    toast('Previous shift history cleared from cloud');
  } catch (e) {
    toast(friendlyCloudErr(e, 'Could not clear history.'));
  }
}
function exportOwnerCsv(): void {
  const rows = [
    ['Staff Member', 'Role', 'Category', 'Login Time', 'Logout Time', 'Duration', 'Status', 'Shift Summary'],
    ...sessions.map((s) => [s.staffName, s.role, s.category || '—', s.loginTime, s.logoutTime || 'Still active', formatDuration(s.loginIso, s.logoutIso), s.status, s.shiftSummary || '—']),
  ];
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `smartshelf-staff-log-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function changeUserRole(uid: string, role: UserRole): Promise<void> {
  if (curRole() !== 'owner') return;
  try {
    await updateUserAccess(uid, { role });
    teamUsers = teamUsers.map((u) => (u.uid === uid ? { ...u, role } : u));
    renderTeamAccessPanel();
    toast(`Updated account role to ${role}`);
  } catch (e) {
    toast(friendlyCloudErr(e, 'Could not update role.'));
  }
}

async function toggleUserActive(uid: string, active: boolean): Promise<void> {
  if (curRole() !== 'owner') return;
  try {
    await updateUserAccess(uid, { active });
    teamUsers = teamUsers.map((u) => (u.uid === uid ? { ...u, active } : u));
    renderTeamAccessPanel();
    toast(active ? 'Account access restored' : 'Account suspended');
  } catch (e) {
    toast(friendlyCloudErr(e, 'Could not update access.'));
  }
}

function renderTeamAccessPanel(): void {
  const tbody = el('ownerTeamTable');
  if (!tbody) return;
  if (!teamUsers.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty">No registered accounts yet.</td></tr>';
    return;
  }
  tbody.innerHTML = teamUsers.map((u) => {
    const isSelf = u.uid === authUser?.uid;
    const isBoot = u.email.toLowerCase() === BOOTSTRAP_OWNER_EMAIL.toLowerCase();
    return `<tr>
      <td><span class="productname">${esc(u.displayName)}</span><span class="sub mono">${esc(u.email)}</span></td>
      <td>${isBoot ? '<span class="status-txt good">Primary Owner</span>' : `<select class="team-role-select" onchange="changeUserRole('${esc(u.uid)}', this.value)"><option value="staff"${u.role === 'staff' ? ' selected' : ''}>Staff</option><option value="owner"${u.role === 'owner' ? ' selected' : ''}>Owner</option></select>`}</td>
      <td><span class="status-txt ${u.active ? 'good' : 'bad'}">${u.active ? 'Active' : 'Suspended'}</span></td>
      <td class="num">${isBoot || isSelf ? '<span style="color:var(--muted);font-size:12px">Protected</span>' : `<button class="btn btn-sm ${u.active ? 'danger' : ''}" onclick="toggleUserActive('${esc(u.uid)}', ${!u.active})">${u.active ? 'Suspend' : 'Restore'}</button>`}</td>
    </tr>`;
  }).join('');
}

function renderOwnerTracker(): void {
  const activeCount = sessions.filter((s) => s.status === 'Active').length;
  const completed = sessions.filter((s) => s.status === 'Completed' && s.logoutIso);
  const avgText = completed.length
    ? formatDuration(0, Math.round(completed.reduce((sum, s) => sum + Math.max(0, (s.logoutIso || 0) - s.loginIso), 0) / completed.length))
    : '—';

  const setTxt = (id: string, val: string | number) => { const n = el(id); if (n) n.textContent = String(val); };
  setTxt('ownerActiveCount', activeCount);
  setTxt('ownerTotalShifts', sessions.length);
  setTxt('ownerTotalActions', activities.length);
  setTxt('ownerAvgDuration', avgText);
  setTxt('navActiveStaffBadge', activeCount ? String(activeCount) : '');

  const q = (el<HTMLInputElement>('ownerSearch')?.value || '').trim().toLowerCase();
  const stFilter = el<HTMLSelectElement>('ownerStatusFilter')?.value || '';
  const actFilter = el<HTMLSelectElement>('ownerActionFilter')?.value || '';

  const types = Array.from(new Set(activities.map((a) => a.actionType)));
  const actSel = el<HTMLSelectElement>('ownerActionFilter');
  if (actSel) {
    actSel.innerHTML = '<option value="">All action types</option>' + types.map((t) => `<option${t === actFilter ? ' selected' : ''}>${esc(t)}</option>`).join('');
  }

  const clearBtn = el('clearSessionFilterBtn');
  if (clearBtn) clearBtn.style.display = selectedOwnerSessionId ? 'inline-block' : 'none';

  const fs = sessions.filter((s) =>
    (!stFilter || s.status === stFilter) &&
    (!q || s.staffName.toLowerCase().includes(q) || (s.shiftSummary || '').toLowerCase().includes(q) || (s.category || '').toLowerCase().includes(q)),
  );
  setTxt('ownerSessionCount', `${fs.length} session${fs.length === 1 ? '' : 's'}`);
  const st = el('ownerSessionsTable');
  if (st) {
    st.innerHTML = fs.length
      ? fs.map((s) => `<tr class="clickable-row${selectedOwnerSessionId === s.id ? ' selected-row' : ''}" onclick="selectOwnerSession('${esc(s.id)}')">
          <td><span class="productname">${esc(s.staffName)}</span><span class="sub" style="text-transform:capitalize">${esc(s.role)}</span></td>
          <td>${esc(s.category || '—')}</td>
          <td class="mono">${esc(s.loginTime)}</td>
          <td class="mono">${esc(s.logoutTime || '—')}</td>
          <td class="mono">${formatDuration(s.loginIso, s.logoutIso)}</td>
          <td><span class="status-txt ${s.status === 'Active' ? 'good' : ''}">${s.status === 'Active' ? 'Active now' : 'Completed'}</span></td>
          <td style="min-width:240px">${s.shiftSummary ? esc(s.shiftSummary) : `<span style="color:var(--muted);font-style:italic">${s.status === 'Active' ? 'Shift in progress' : 'No summary entered'}</span>`}</td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="empty">No staff sessions match your filter.</td></tr>';
  }

  const fa = activities.filter((a) =>
    (!selectedOwnerSessionId || a.sessionId === selectedOwnerSessionId) &&
    (!actFilter || a.actionType === actFilter) &&
    (!q || a.staffName.toLowerCase().includes(q) || a.detail.toLowerCase().includes(q) || a.actionType.toLowerCase().includes(q)),
  );
  const at = el('ownerActivityTable');
  if (at) {
    at.innerHTML = fa.length
      ? fa.map((a) => `<tr>
          <td class="mono" style="white-space:nowrap">${esc(a.timestamp)}</td>
          <td class="productname" style="white-space:nowrap">${esc(a.staffName)}</td>
          <td>${esc(a.category || '—')}</td>
          <td style="white-space:nowrap"><span class="status-txt ${a.actionType === 'Allocated' || a.actionType === 'Login' ? 'good' : a.actionType === 'Stock Removed' || a.actionType === 'Logout' ? 'warn' : 'accent'}">${esc(a.actionType)}</span></td>
          <td>${esc(a.detail)}</td>
        </tr>`).join('')
      : '<tr><td colspan="5" class="empty">No activity events recorded for this filter.</td></tr>';
  }
  renderTeamAccessPanel();
}

function renderDashboard(): void {
  const alloc = products.filter((p) => p.shelf);
  const units = products.reduce((a, p) => a + (Number(p.qty) || 1), 0);
  const occ = pct();
  const setTxt = (id: string, val: string | number) => { const n = el(id); if (n) n.textContent = String(val); };
  setTxt('statProducts', products.length);
  const spSub = el('statProductsSub');
  if (spSub) spSub.innerHTML = `<em>${alloc.length} allocated</em> · ${products.length - alloc.length} unallocated · ${units} packs`;
  setTxt('statShelves', shelves.length);
  setTxt('statOccupied', `${occ}%`);
  setTxt('statAvailable', `${100 - occ}%`);
  setTxt('occupiedSub', `${alloc.reduce((a, p) => a + (Number(p.qty) || 1), 0)} packs stored`);
  setTxt('ringPct', `${occ}%`);
  const ring = el('capacityRing');
  if (ring) ring.style.background = `conic-gradient(var(--accent) 0 ${occ}%, #242834 ${occ}% 100%)`;
  setTxt('usedUnits', `${occ}% full`);
  setTxt('freeUnits', `${100 - occ}% free`);
  const ub = el('usedBar'); if (ub) ub.style.width = `${occ}%`;
  const fb = el('freeBar'); if (fb) fb.style.width = `${100 - occ}%`;
  setTxt('volumeMeta', `${Math.round(usedCapacity() / 1000).toLocaleString()} L used / ${Math.round(totalCapacity() / 1000).toLocaleString()} L total`);

  const recent = products.slice(-4).reverse();
  const rp = el('recentProducts');
  if (rp) {
    rp.innerHTML = recent.length
      ? recent.map((p) => `<tr><td><span class="productname">${esc(p.name)}</span><span class="sub mono">#${p.id}</span></td><td class="mono">${packLabel(p)}</td><td class="mono">${esc(p.shelf || '—')}</td><td class="num"><span class="status-txt ${p.shelf ? 'good' : 'warn'}">${p.shelf ? 'Allocated' : 'Unallocated'}</span></td></tr>`).join('')
      : '<tr><td colspan="4" class="empty">No products yet.</td></tr>';
  }

  const alerts = getAlerts();
  const da = el('dashboardAlerts');
  if (da) da.innerHTML = alerts.slice(0, 3).map(alertHTML).join('') || '<div class="empty">No alerts. Everything looks good.</div>';
  setTxt('navAlertBadge', alerts.length ? String(alerts.length) : '');
}

function renderProducts(): void {
  const q = (el<HTMLInputElement>('productSearch')?.value || '').toLowerCase();
  const rows = products.filter((p) => p.name.toLowerCase().includes(q));
  const pt = el('productsTable');
  if (pt) {
    pt.innerHTML = rows.length
      ? rows.map((p) => `<tr><td><span class="productname">${esc(p.name)}</span><span class="sub mono">ID #${p.id}</span></td><td class="mono">${p.length} × ${p.width} × ${p.height} cm<span class="sub">Total ${Math.round(p.weight * (Number(p.qty) || 1) * 100) / 100} kg</span></td><td class="mono">${packLabel(p)}</td><td class="mono">${p.weight} kg</td><td>${esc(need(p))}</td><td>${esc(p.priority)}</td><td class="mono">${esc(p.shelf || '—')}</td><td><span class="status-txt ${p.shelf ? 'good' : 'warn'}">${p.shelf ? 'Allocated' : 'Unallocated'}</span></td><td class="num"><button class="btn" onclick="editProduct(${p.id})">Edit</button></td></tr>`).join('')
      : '<tr><td colspan="9" class="empty">No matching products found.</td></tr>';
  }
}

function shelfStatus(s: ShelfRecord): 'Full' | 'Available' | 'Partial' {
  const u = shelfUsed(s);
  return u >= shelfCap(s) ? 'Full' : u === 0 ? 'Available' : 'Partial';
}

function renderZoneLimits(): void {
  const zl = el('zoneLimits');
  if (!zl) return;
  zl.innerHTML = Object.keys(ZONES).map((k) => {
    const z = ZONES[k];
    return `<tr><td class="mono"><b>Division ${k}</b></td><td>${esc(z.label)}</td><td class="mono">${z.l[0]}–${z.l[1]} cm</td><td class="mono">${z.w[0]}–${z.w[1]} cm</td><td class="mono">${z.h[0]}–${z.h[1]} cm</td><td class="mono">${z.kg[0]}–${z.kg[1]} kg</td></tr>`;
  }).join('');
}

function selectRackShelf(sid: string): void {
  selectedRackShelf = sid;
  renderRackGrid();
}

function renderRackGrid(): void {
  const gridEl = el('rackGrid2D');
  const inspEl = el('rackInspector');
  if (!gridEl || !inspEl) return;
  if (!shelves.some((s) => s.id === selectedRackShelf)) selectedRackShelf = shelves[0]?.id || '';

  const tierOrder: Record<string, number> = { 'High level': 0, Standard: 1, 'Easy access': 2 };
  gridEl.innerHTML = Object.keys(ZONES).map((z) => {
    const bays = shelves.filter((s) => s.zone === z).sort((a, b) => (tierOrder[a.level] ?? 1) - (tierOrder[b.level] ?? 1) || a.id.localeCompare(b.id));
    return `<div class="rack-col">
      <div class="rack-col-head"><div><b>Division ${z}</b><small>${esc(ZONES[z].label)}</small></div><span class="mono" style="font-size:11px;color:var(--muted)">${bays.length} bay${bays.length === 1 ? '' : 's'}</span></div>
      <div class="rack-upright">
        ${bays.length ? bays.map((s) => {
          const cap = shelfCap(s), used = shelfUsed(s), n = pctOf(used, cap), st = shelfStatus(s), ps = shelfProducts(s);
          const near = n >= 85 && st !== 'Full';
          const cls = st === 'Full' ? 'bad' : near ? 'warn' : st === 'Available' ? 'good' : 'accent';
          const label = st === 'Full' ? 'Full' : near ? 'Near Full' : st;
          return `<button type="button" class="rack-bay${s.id === selectedRackShelf ? ' selected' : ''}" onclick="selectRackShelf('${esc(s.id)}')">
            <div class="rack-bay-top"><b class="mono">${esc(s.id)}</b><span class="status-txt ${cls}">${label}</span></div>
            <div class="rack-bay-sub">${esc(s.level)}</div>
            <div class="rack-chamber">${ps.length ? ps.map((p, idx) => { const seg = Math.max(4, Math.round((pVol(p) / cap) * 100)); return `<div class="rack-seg" style="width:${seg}%;background:${RACK_COLORS[idx % RACK_COLORS.length]}" title="${esc(p.name)}">${seg >= 18 ? `${seg}%` : ''}</div>`; }).join('') : '<div class="rack-empty-slot">EMPTY BAY</div>'}</div>
            <div class="rack-bay-foot mono"><span>${n}% used</span><span>${ps.length} SKU${ps.length === 1 ? '' : 's'}</span></div>
          </button>`;
        }).join('') : '<div class="empty" style="padding:18px 6px">No bays</div>'}
      </div>
    </div>`;
  }).join('');

  const active = shelves.find((s) => s.id === selectedRackShelf);
  if (!active) { inspEl.innerHTML = '<div class="empty">No shelves configured yet.</div>'; return; }
  const cap = shelfCap(active), used = shelfUsed(active), n = pctOf(used, cap), ps = shelfProducts(active);
  inspEl.innerHTML = `<div>
    <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid var(--line);padding-bottom:10px">
      <div><div style="font-size:11px;font-weight:600;color:var(--accent)">Bay Inspector · Division ${esc(active.zone)}</div><b class="mono" style="font-size:20px">${esc(active.id)}</b></div>
      <b class="mono" style="font-size:13px">${n}% full</b>
    </div>
    <div class="insp-grid">
      <div><small>Dimensions</small><span class="mono">${active.length} × ${active.width} × ${active.height} cm</span></div>
      <div><small>Access Tier</small><span>${esc(active.level)}</span></div>
      <div><small>Condition</small><span>${esc(active.condition || 'Standard')}</span></div>
      <div><small>Free Space</small><span class="mono">${Math.max(0, 100 - n)}% free</span></div>
    </div>
    <div style="border-top:1px solid var(--line);padding-top:10px">
      <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:600"><span>Stored Cargo (${ps.length})</span><span class="mono" style="font-weight:400;color:var(--muted)">${ps.reduce((a, p) => a + (Number(p.qty) || 1), 0)} packs</span></div>
      ${ps.length ? ps.map((p, idx) => `<div class="insp-item"><div><span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${RACK_COLORS[idx % RACK_COLORS.length]}"></span><b>${esc(p.name)}</b><div class="mono" style="font-size:11px;color:var(--muted)">${packLabel(p)} · ${pctOf(pVol(p), cap)}% of bay</div></div><button class="linkbtn" onclick="editProduct(${p.id})">Edit</button></div>`).join('') : `<div class="empty" style="padding:18px;border:1px dashed var(--line-strong);border-radius:8px;margin-top:8px">No cargo allocated to ${esc(active.id)}.</div>`}
    </div>
  </div><button class="btn" style="width:100%;margin-top:14px" onclick="go('allocation')">Open Smart Allocation →</button>`;
}

function renderShelves(): void {
  renderRackGrid();
  renderZoneLimits();
  const q = (el<HTMLInputElement>('shelfSearch')?.value || '').toLowerCase();
  const st = el<HTMLSelectElement>('shelfStatus')?.value || '';
  const list = shelves.filter((s) => s.id.toLowerCase().includes(q) && (!st || shelfStatus(s) === st));
  const sg = el('shelfGrid');
  if (!sg) return;
  sg.innerHTML = list.length
    ? list.map((s) => {
        const cap = shelfCap(s), used = shelfUsed(s), n = pctOf(used, cap), status = shelfStatus(s), ps = shelfProducts(s);
        const units = ps.reduce((a, p) => a + (Number(p.qty) || 1), 0);
        return `<div class="shelf">
          <div class="shelfhead"><b class="mono">${esc(s.id)}</b><span class="status-txt ${status === 'Full' ? 'bad' : status === 'Available' ? 'good' : 'accent'}">${status}</span></div>
          <p>Division ${esc(s.zone)} · ${esc(s.level)} · ${esc(s.condition || 'Standard')}</p>
          <div class="bar"><i style="width:${n}%;background:${n >= 90 ? 'var(--bad)' : 'var(--accent)'}"></i></div>
          <div class="shelfmeta"><span>Space used</span><b class="mono">${n}% full</b></div>
          <div class="shelfmeta"><span>Space left</span><b class="mono">${Math.max(0, 100 - n)}% free</b></div>
          <div class="shelfmeta"><span>Products allocated</span><b class="mono">${ps.length} SKU${ps.length === 1 ? '' : 's'} · ${units} pack${units === 1 ? '' : 's'}</b></div>
          <div class="shelfmeta"><span>Dimensions</span><span class="mono">${s.length} × ${s.width} × ${s.height} cm</span></div>
          ${ps.length ? `<div class="shelfprods">${ps.map((p) => `<div class="shelfmeta"><span>${esc(p.name)} <button class="linkbtn" onclick="editProduct(${p.id})">Edit</button></span><span class="mono">${packLabel(p)} · ${pctOf(pVol(p), cap)}%</span></div>`).join('')}</div>` : ''}
        </div>`;
      }).join('')
    : '<div class="empty">No shelves match your search.</div>';
}

function fillAllocation(): void {
  const sel = el<HTMLSelectElement>('allocateProduct');
  if (!sel) return;
  const old = sel.value;
  sel.innerHTML = '<option value="">Choose a product</option>' + products.map((p) => `<option value="${p.id}">${esc(p.name)} (×${p.qty || 1})${p.shelf ? ` (already on ${p.shelf})` : ''}</option>`).join('');
  if (products.some((p) => String(p.id) === old)) sel.value = old;
}

function showRecommendations(): void {
  const sel = el<HTMLSelectElement>('allocateProduct');
  const box = el('recommendations');
  if (!sel || !box) return;
  const id = Number(sel.value);
  const p = products.find((x) => x.id === id);
  if (!p) { box.innerHTML = '<div class="empty">Choose a product to see matching shelf recommendations.</div>'; return; }
  const ok: Array<ShelfRecord & { free: number; score: number }> = [];
  const no: Array<{ s: ShelfRecord; r: string }> = [];
  shelves.forEach((s) => {
    const r = why(p, s);
    if (r) { no.push({ s, r }); return; }
    const free = shelfFree(s);
    const score = 2 + (p.priority === 'High' && s.level === 'Easy access' ? 3 : 0) + (p.priority === 'Low' && s.level === 'High level' ? 1 : 0) + (free - pVol(p)) / shelfCap(s);
    ok.push({ ...s, free, score });
  });
  ok.sort((a, b) => b.score - a.score);
  const skipped = no.length ? `<details style="margin-top:14px"><summary class="linkbtn" style="cursor:pointer">Why other shelves were skipped (${no.length})</summary>${no.map((n) => `<div class="alert"><div><b class="mono">${esc(n.s.id)}</b><small>${esc(n.r)}</small></div></div>`).join('')}</details>` : '';
  const none = !shelves.some((s) => (s.condition || 'Standard') === need(p))
    ? `No shelf provides "${esc(need(p))}" storage. Add a suitable shelf in Shelf Management.`
    : 'No single shelf has enough free volume, or a matching division, for this product.';
  box.innerHTML = (ok.length
    ? `<div class="recommend"><b>Storage requirement: ${esc(need(p))}</b><br>Recommendations validate storage condition, division limits, free space, and access priority.</div>` +
      ok.map((s, i) => `<div class="alert"><div style="flex:1"><b class="mono">${esc(s.id)} ${i === 0 ? '<span class="status-txt good">· Best match</span>' : ''}</b><small>Division ${esc(s.zone)} · ${s.length} × ${s.width} × ${s.height} cm · ${pctOf(s.free, shelfCap(s))}% free now, ${pctOf(s.free - pVol(p), shelfCap(s))}% left after allocating · room for ${Math.floor(s.free / unitVol(p))} pack${Math.floor(s.free / unitVol(p)) === 1 ? '' : 's'} · ${esc(s.level)} · ${esc(s.condition || 'Standard')}</small></div><button class="btn primary" onclick="allocate(${p.id},'${esc(s.id)}')">Allocate</button></div>`).join('')
    : `<div class="empty">${none}<br><br><button class="btn primary" onclick="openModal('shelf')">+ Add shelf</button></div>${splitBox(p)}`) + skipped;
}

async function allocate(pid: number, sid: string): Promise<void> {
  const p = products.find((x) => x.id === pid);
  const s = shelves.find((x) => x.id === sid);
  if (!p || !s) return;
  if (p.shelf) { toast('This product is already allocated. Record a movement first.'); return; }
  const r = why(p, s);
  if (r) { toast(`Allocation check failed: ${r}`, 5000); return; }
  p.shelf = s.id;
  p.status = 'Allocated';
  const mv: MovementRecord = { id: `mv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, date: new Date().toLocaleString(), product: `${p.name} (×${p.qty || 1})`, type: 'Allocated', location: s.id, note: `Shelf allocation confirmed by ${userName()}` };
  movements.unshift(mv);
  renderAll(); fillAllocation();
  const sel = el<HTMLSelectElement>('allocateProduct');
  if (sel) sel.value = String(pid);
  showRecommendations();
  try {
    await saveProduct(cat, p);
    await saveMovement(cat, mv, userName());
    await logActivity('Allocated', `Allocated ${p.name} (×${p.qty || 1}) to shelf ${s.id}`);
    toast(`Product allocated to ${sid}`);
  } catch (e) {
    toast(friendlyCloudErr(e, 'Allocation failed to sync.'));
  }
}

function splitPlan(p: ProductRecord): { plan: Array<{ sid: string; n: number }>; left: number } | null {
  const q = Number(p.qty) || 1;
  if (q < 2) return null;
  const one: ProductRecord = { ...p, qty: 1 };
  const c: Array<{ s: ShelfRecord; n: number; score: number }> = [];
  shelves.forEach((s) => {
    if (why(one, s)) return;
    const n = Math.min(q, Math.floor(shelfFree(s) / unitVol(p)));
    if (n > 0) c.push({ s, n, score: (p.priority === 'High' && s.level === 'Easy access' ? 1000 : 0) + n });
  });
  c.sort((a, b) => b.score - a.score);
  let left = q;
  const plan: Array<{ sid: string; n: number }> = [];
  for (const x of c) { if (left <= 0) break; const n = Math.min(left, x.n); plan.push({ sid: x.s.id, n }); left -= n; }
  return { plan, left };
}

function splitBox(p: ProductRecord): string {
  const r = splitPlan(p);
  if (!r || !r.plan.length) return '';
  const q = Number(p.qty) || 1;
  const txt = r.plan.map((x) => `${x.n} on ${x.sid}`).join(', ');
  return `<div class="recommend"><b>Split across shelves</b><br>${r.left > 0 ? `Only ${q - r.left} of ${q} packs fit right now (${txt}). The other ${r.left} will stay unallocated.` : `No single shelf can hold all ${q} packs, but together they fit: ${txt}.`}<br><br><button class="btn primary" onclick="applySplit(${p.id})">${r.left > 0 ? 'Allocate what fits' : 'Split and allocate'}</button></div>`;
}

async function applySplit(pid: number): Promise<void> {
  const p = products.find((x) => x.id === pid);
  if (!p || p.shelf) return;
  const r = splitPlan(p);
  if (!r || !r.plan.length) { toast('No shelf can take even one pack.', 4000); return; }
  const base = p.name;
  const tpl = { ...p };
  const parts = r.plan.length + (r.left > 0 ? 1 : 0);
  const touched: ProductRecord[] = [];
  const newMoves: MovementRecord[] = [];
  let k = 0;
  r.plan.forEach((x) => {
    let t: ProductRecord;
    if (k === 0) t = p;
    else { t = { ...tpl, id: Date.now() + k }; products.push(t); }
    k++;
    t.name = `${base} – part ${k} of ${parts}`;
    t.qty = x.n;
    t.shelf = x.sid;
    t.status = 'Allocated';
    touched.push(t);
    const mv: MovementRecord = { id: `mv-${Date.now()}-${k}`, date: new Date().toLocaleString(), product: `${t.name} (×${x.n})`, type: 'Allocated', location: x.sid, note: `Split allocation confirmed by ${userName()}` };
    movements.unshift(mv);
    newMoves.push(mv);
  });
  if (r.left > 0) {
    const rem: ProductRecord = { ...tpl, id: Date.now() + k + 1, name: `${base} – part ${parts} of ${parts}`, qty: r.left, shelf: '', status: 'Unallocated' };
    products.push(rem);
    touched.push(rem);
  }
  renderAll(); fillAllocation();
  const sel = el<HTMLSelectElement>('allocateProduct');
  if (sel) sel.value = '';
  showRecommendations();
  try {
    await Promise.all([
      ...touched.map((t) => saveProduct(cat, t)),
      ...newMoves.map((m) => saveMovement(cat, m, userName())),
    ]);
    await logActivity('Split Allocated', `Split ${base} across ${r.plan.map((x) => `${x.n} on ${x.sid}`).join(', ')}`);
    toast(r.left > 0 ? `Placed ${Number(tpl.qty) - r.left} packs. ${r.left} waiting for space.` : `Product split across ${r.plan.length} shelves`, 4500);
  } catch (e) {
    toast(friendlyCloudErr(e, 'Split allocation failed to sync.'));
  }
}

interface AlertItem {
  title: string;
  desc: string;
  kind: 'bad' | 'warn';
  action?: boolean;
}

function getAlerts(): AlertItem[] {
  const a: AlertItem[] = [];
  shelves.forEach((s) => {
    const cap = shelfCap(s), u = shelfUsed(s);
    if (u >= cap) a.push({ title: `Shelf ${s.id} is full`, desc: 'This shelf has no space left.', kind: 'bad' });
    else if (u / cap >= 0.85) a.push({ title: `Shelf ${s.id} is nearly full`, desc: `Only ${pctOf(cap - u, cap)}% of the space is left.`, kind: 'warn' });
  });
  products.filter((p) => !p.shelf).forEach((p) => a.push({ title: `${p.name} is not allocated`, desc: 'Choose a suitable shelf to complete product placement.', kind: 'warn' }));
  const wait = products.filter((p) => !p.shelf), wv = wait.reduce((x, p) => x + pVol(p), 0), tc = totalCapacity();
  if (tc && (pct() >= 90 || (wait.length && wv > Math.max(0, tc - usedCapacity())))) {
    a.unshift({ title: pct() >= 100 ? 'Warehouse is full' : `Warehouse is ${pct()}% full`, desc: `${wait.length ? `${wait.length} product(s) waiting for space. ` : ''}Add a new shelf or dispatch stock.`, kind: 'bad', action: true });
  }
  return a;
}

function alertHTML(a: AlertItem): string {
  return `<div class="alert"><div class="alerticon" style="${a.kind === 'bad' ? 'background:var(--bad-bg);color:var(--bad)' : ''}">${a.kind === 'bad' ? '!' : '⚠'}</div><div style="flex:1"><b>${esc(a.title)}</b><small>${esc(a.desc)}</small></div>${a.action ? '<button class="btn primary" onclick="openModal(\'shelf\')">+ Add shelf</button>' : ''}</div>`;
}

function renderAlerts(): void {
  const box = el('allAlerts');
  if (box) box.innerHTML = getAlerts().map(alertHTML).join('') || '<div class="empty">No alerts at the moment. All tracked shelves are within configured limits.</div>';
}

function renderMovements(): void {
  const mt = el('movementTable');
  if (!mt) return;
  mt.innerHTML = movements.length
    ? movements.map((m) => `<tr><td class="mono">${esc(m.date)}</td><td class="productname">${esc(m.product)}</td><td><span class="status-txt ${m.type === 'Allocated' ? 'good' : m.type === 'Removed' ? 'warn' : 'accent'}">${esc(m.type)}</span></td><td class="mono">${esc(m.location || '—')}</td><td>${esc(m.note || '—')}</td></tr>`).join('')
    : '<tr><td colspan="5" class="empty">No movements recorded yet.</td></tr>';
}

function go(id: string): void {
  if (id === 'ownerTracker' && curRole() !== 'owner') id = 'dashboard';
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  el(id)?.classList.add('active');
  document.querySelectorAll<HTMLButtonElement>('.nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === id));
  const crumb = el('crumb');
  if (crumb) {
    crumb.textContent = ({ ownerTracker: 'Staff Activity Tracker', dashboard: 'Dashboard', products: 'Products', shelves: 'Shelf Management', allocation: 'Smart Allocation', movements: 'Stock Movements', alerts: 'Alerts' } as Record<string, string>)[id] || 'Dashboard';
  }
  if (id === 'ownerTracker') renderOwnerTracker();
  if (id === 'allocation') fillAllocation();
  if (id === 'products') renderProducts();
  if (id === 'shelves') renderShelves();
  if (id === 'movements') renderMovements();
  if (id === 'alerts') renderAlerts();
}

function renderAll(): void {
  if (curRole() === 'owner') renderOwnerTracker();
  renderDashboard();
  renderProducts();
  renderShelves();
  renderMovements();
  renderAlerts();
}

function openModal(type: 'product' | 'shelf'): void {
  const body = el('modalBody');
  const title = el('modalTitle');
  if (!body || !title || !cat || !CATS[cat]) return;
  title.textContent = type === 'product' ? 'Add a product' : 'Configure a shelf';
  if (type === 'product') {
    body.innerHTML = `<form onsubmit="addProduct(event)"><div class="formgrid">
      <div class="formgroup full"><label>PRODUCT NAME</label><input name="name" required placeholder="e.g. ${esc(SEED[cat][0][0])}"></div>
      <div class="formgroup"><label>LENGTH (CM)</label><input name="length" type="number" min="1" step="any" required></div>
      <div class="formgroup"><label>WIDTH (CM)</label><input name="width" type="number" min="1" step="any" required></div>
      <div class="formgroup"><label>HEIGHT (CM)</label><input name="height" type="number" min="1" step="any" required></div>
      <div class="formgroup"><label>WEIGHT OF 1 PACK (KG)</label><input name="weight" type="number" min=".01" step="any" required></div>
      <div class="formgroup"><label>BULK PACKING TYPE</label><select name="pack">${PACK_TYPES.map((k) => `<option${k === PACK_DEFAULT[cat] ? ' selected' : ''}>${k}</option>`).join('')}</select></div>
      <div class="formgroup"><label>NUMBER OF PACKS</label><input name="qty" type="number" min="1" step="1" value="1" required></div>
      <div class="formgroup"><label>ACCESS PRIORITY</label><select name="priority"><option>Medium</option><option>High</option><option>Low</option></select></div>
      <div class="formgroup"><label>CATEGORY (LOCKED)</label><input name="category" value="${esc(cat)}" readonly class="ro"></div>
      <div class="formgroup full"><label>STORAGE REQUIREMENT</label><select name="condition">${condOpts(CATS[cat].cond)}</select></div></div>
      <div class="recommend"><b>Bulk storage:</b> enter the dimensions and weight of <b>one bulk pack</b>. Space used = L × W × H × number of packs.</div>
      <div id="formErr"></div>
      <div class="modalactions"><button type="button" class="btn" onclick="closeModal()">Cancel</button><button class="btn primary">Save product</button></div></form>`;
  } else {
    body.innerHTML = `<form onsubmit="addShelf(event)"><div class="formgrid">
      <div class="formgroup"><label>SHELF ID</label><input name="id" required placeholder="e.g. D-02"></div>
      <div class="formgroup"><label>DIVISION</label><select name="zone">${Object.keys(ZONES).map((k) => `<option value="${k}">${k} – ${esc(ZONES[k].label)}</option>`).join('')}</select></div>
      <div class="formgroup"><label>LENGTH (CM)</label><input name="length" type="number" min="1" step="any" required></div>
      <div class="formgroup"><label>WIDTH (CM)</label><input name="width" type="number" min="1" step="any" required></div>
      <div class="formgroup"><label>HEIGHT (CM)</label><input name="height" type="number" min="1" step="any" required></div>
      <div class="formgroup"><label>ACCESS LEVEL</label><select name="level"><option>Standard</option><option>Easy access</option><option>High level</option></select></div>
      <div class="formgroup full"><label>STORAGE CONDITION</label><select name="condition">${condOpts(CATS[cat].cond)}</select></div></div>
      <div class="recommend">Capacity is calculated automatically from length × width × height.</div>
      <div class="modalactions"><button type="button" class="btn" onclick="closeModal()">Cancel</button><button class="btn primary">Save shelf</button></div></form>`;
  }
  el('modalback')?.classList.add('show');
}

function closeModal(): void { el('modalback')?.classList.remove('show'); }

async function addProduct(e: Event): Promise<void> {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const f = new FormData(form);
  const p: ProductRecord = {
    id: Date.now(),
    name: String(f.get('name') || '').trim(),
    length: Number(f.get('length')),
    width: Number(f.get('width')),
    height: Number(f.get('height')),
    weight: Number(f.get('weight')),
    qty: Math.floor(Number(f.get('qty'))),
    pack: String(f.get('pack') || 'Carton'),
    category: cat,
    condition: String(f.get('condition') || CATS[cat].cond),
    priority: (f.get('priority') as ProductRecord['priority']) || 'Medium',
    shelf: '',
    status: 'Unallocated',
  };
  const err = el('formErr');
  if (!p.name || !(p.qty >= 1) || !(p.length > 0) || !(p.width > 0) || !(p.height > 0) || !(p.weight > 0)) {
    if (err) { err.className = 'formerr'; err.textContent = 'Please enter a name, positive dimensions and weight, and a quantity of at least 1.'; }
    return;
  }
  if (!Object.keys(ZONES).some((z) => !zoneIssue(p, z))) {
    if (err) { err.className = 'formerr'; err.innerHTML = '<b>Not added.</b> Outside limits of every shelf division:<br>' + Object.keys(ZONES).map((z) => `• ${esc(zoneIssue(p, z))}`).join('<br>'); }
    return;
  }
  products.push(p);
  closeModal(); renderAll();
  try {
    await saveProduct(cat, p);
    await logActivity('Product Added', `Added ${p.name} (${packLabel(p)}, ${p.length}×${p.width}×${p.height} cm, ${p.weight} kg)`);
    toast('Product saved to Firestore');
  } catch (er) {
    toast(friendlyCloudErr(er, 'Could not save product to cloud.'));
  }
}

async function addShelf(e: Event): Promise<void> {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const id = String(f.get('id') || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '-');
  if (!id || shelves.some((s) => s.id.toUpperCase() === id)) { toast('That shelf ID already exists or is invalid.'); return; }
  const s: ShelfRecord = {
    id,
    zone: (f.get('zone') as ShelfRecord['zone']) || 'A',
    length: Number(f.get('length')),
    width: Number(f.get('width')),
    height: Number(f.get('height')),
    level: (f.get('level') as ShelfRecord['level']) || 'Standard',
    condition: String(f.get('condition') || 'Standard'),
  };
  shelves.push(s);
  closeModal(); renderAll();
  try {
    await saveShelf(cat, s);
    await logActivity('Shelf Added', `Configured shelf ${s.id} (Division ${s.zone}, ${s.length}×${s.width}×${s.height} cm, ${s.condition})`);
    toast('Shelf saved to Firestore');
  } catch (er) {
    toast(friendlyCloudErr(er, 'Could not save shelf to cloud.'));
  }
}

function openMovement(): void {
  const allocated = products.filter((p) => p.shelf);
  if (!allocated.length) { toast('No allocated products available to move.'); return; }
  const title = el('modalTitle');
  const body = el('modalBody');
  if (!title || !body) return;
  title.textContent = 'Record stock removal';
  body.innerHTML = `<form onsubmit="removeProduct(event)">
    <div class="formgroup"><label>SELECT PRODUCT TO REMOVE</label><select class="field" style="width:100%" name="pid">${allocated.map((p) => `<option value="${p.id}">${esc(p.name)} (×${p.qty || 1}) — ${esc(p.shelf)}</option>`).join('')}</select></div>
    <div class="formgroup" style="margin-top:12px"><label>NOTE</label><input name="note" placeholder="e.g. Moved for dispatch"></div>
    <div class="modalactions"><button type="button" class="btn" onclick="closeModal()">Cancel</button><button class="btn primary">Record removal</button></div></form>`;
  el('modalback')?.classList.add('show');
}

async function removeProduct(e: Event): Promise<void> {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const p = products.find((x) => x.id === Number(f.get('pid')));
  if (!p || !p.shelf) return;
  const old = p.shelf;
  const note = String(f.get('note') || '').trim();
  p.shelf = '';
  p.status = 'Unallocated';
  const mv: MovementRecord = { id: `mv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, date: new Date().toLocaleString(), product: `${p.name} (×${p.qty || 1})`, type: 'Removed', location: old, note: `${note || 'Stock removed'} — by ${userName()}` };
  movements.unshift(mv);
  closeModal(); renderAll();
  try {
    await saveProduct(cat, p);
    await saveMovement(cat, mv, userName());
    await logActivity('Stock Removed', `Removed ${p.name} (×${p.qty || 1}) from shelf ${old}${note ? ` — ${note}` : ''}`);
    toast('Stock movement synced to cloud');
  } catch (er) {
    toast(friendlyCloudErr(er, 'Could not sync stock removal.'));
  }
}

function editProduct(id: number): void {
  const p = products.find((x) => x.id === id);
  const title = el('modalTitle');
  const body = el('modalBody');
  if (!p || !title || !body) return;
  title.textContent = 'Edit product';
  body.innerHTML = `<form onsubmit="saveProductEdit(event)"><input type="hidden" name="id" value="${p.id}"><div class="formgrid">
    <div class="formgroup full"><label>PRODUCT NAME</label><input name="name" required value="${esc(p.name)}"></div>
    <div class="formgroup"><label>BULK PACKING TYPE</label><select name="pack">${PACK_TYPES.map((k) => `<option${k === (p.pack || 'Carton') ? ' selected' : ''}>${k}</option>`).join('')}</select></div>
    <div class="formgroup"><label>NUMBER OF PACKS</label><input name="qty" type="number" min="1" step="1" value="${Number(p.qty) || 1}" required></div>
    <div class="formgroup"><label>LENGTH OF 1 PACK (CM)</label><input name="length" type="number" min="1" step="any" value="${p.length}" required></div>
    <div class="formgroup"><label>WIDTH OF 1 PACK (CM)</label><input name="width" type="number" min="1" step="any" value="${p.width}" required></div>
    <div class="formgroup"><label>HEIGHT OF 1 PACK (CM)</label><input name="height" type="number" min="1" step="any" value="${p.height}" required></div>
    <div class="formgroup"><label>WEIGHT OF 1 PACK (KG)</label><input name="weight" type="number" min=".01" step="any" value="${p.weight}" required></div>
    <div class="formgroup"><label>ACCESS PRIORITY</label><select name="priority">${['Medium', 'High', 'Low'].map((v) => `<option${v === p.priority ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="formgroup"><label>STORAGE REQUIREMENT</label><select name="condition">${condOpts(need(p))}</select></div></div>
    <div class="recommend">${p.shelf ? `Currently stored on shelf <b>${esc(p.shelf)}</b>. ` : 'Not allocated yet. '}Lower the <b>number of packs</b> when stock is dispatched.</div>
    <div id="formErr"></div>
    <div class="modalactions"><button type="button" class="btn" onclick="closeModal()">Cancel</button><button class="btn primary">Save changes</button></div></form>`;
  el('modalback')?.classList.add('show');
}

async function saveProductEdit(e: Event): Promise<void> {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const p = products.find((x) => x.id === Number(f.get('id')));
  const err = el('formErr');
  if (!p) return;
  const u: ProductRecord = {
    ...p,
    name: String(f.get('name') || '').trim(),
    pack: String(f.get('pack') || 'Carton'),
    qty: Math.floor(Number(f.get('qty'))),
    length: Number(f.get('length')),
    width: Number(f.get('width')),
    height: Number(f.get('height')),
    weight: Number(f.get('weight')),
    priority: (f.get('priority') as ProductRecord['priority']) || 'Medium',
    condition: String(f.get('condition') || need(p)),
  };
  if (!u.name || !(u.qty >= 1) || !(u.length > 0) || !(u.width > 0) || !(u.height > 0) || !(u.weight > 0)) {
    if (err) { err.className = 'formerr'; err.textContent = 'Please enter a name, positive sizes and weight, and at least 1 pack.'; }
    return;
  }
  let r = '';
  if (p.shelf) { const sh = shelves.find((x) => x.id === p.shelf); const w = sh ? why(u, sh) : ''; if (w) r = `Not saved: ${w} (shelf ${sh?.id}).`; }
  else if (!Object.keys(ZONES).some((z) => !zoneIssue(u, z))) r = 'Not saved: outside limits of every shelf division.';
  if (r) { if (err) { err.className = 'formerr'; err.textContent = r; } return; }
  const oldQ = Number(p.qty) || 1;
  Object.assign(p, u);
  const qtyChanged = oldQ !== u.qty;
  const mv: MovementRecord = { id: `mv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, date: new Date().toLocaleString(), product: p.name, type: qtyChanged ? 'Quantity updated' : 'Edited', location: p.shelf || '—', note: `${qtyChanged ? `Packs changed from ${oldQ} to ${u.qty}` : 'Product details updated'} by ${userName()}` };
  movements.unshift(mv);
  closeModal(); renderAll();
  try {
    await saveProduct(cat, p);
    await saveMovement(cat, mv, userName());
    await logActivity('Product Edited', qtyChanged ? `Updated ${p.name} pack count from ${oldQ} to ${u.qty}` : `Edited details for ${p.name}`);
    toast(qtyChanged ? `Updated: ${p.name} now ${packLabel(p)}` : 'Product updated in cloud');
  } catch (er) {
    toast(friendlyCloudErr(er, 'Could not sync product update.'));
  }
}

/* KV Freight Scroll Hero Controller (preserved verbatim) */
const KV_CLIP_1080 = 'https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/409763c0-95f4-49d3-a601-dc564d55072b.mp4';
const KV_CLIP_720 = 'https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/b3718419-7a0a-478d-bfb0-0ff8bef7f3f7.mp4';
const KV_VIEWPORTS = 1.15;
const kvState = {
  vw: 1440, vh: 960, clipTop: 0, clipH: 960,
  aPx: 1100, bPx: 960, stripTravel: 0, giantTravel: 1200,
  manualOffset: 0, targetTime: 0, currentTime: 0,
  lastScrollY: 0, lastTimeMs: performance.now(), smoothedSpeed: 0,
};

function kvEnsureVideoSrc(): void {
  const v = el<HTMLVideoElement>('kvVideo');
  if (!v) return;
  const want = window.innerWidth <= 900 ? KV_CLIP_720 : KV_CLIP_1080;
  if (v.getAttribute('src') !== want) { v.setAttribute('src', want); v.load(); }
}

function kvApplyTransforms(): void {
  const track = el('showcaseHero');
  if (!track || track.style.display === 'none') return;
  const sy = window.scrollY;
  const pA = Math.min(1, Math.max(0, sy / Math.max(1, kvState.aPx)));
  kvState.targetTime = pA * 4.04;
  const introOpen = pA < 0.14;
  const started = pA > 0.04;
  const settled = pA >= 0.88;
  const heroIntro = el('kvHeroIntro'), giantWrap = el('kvGiantWrap'), band = el('kvBand');
  const speed = el('kvSpeed'), cue = el('kvScrollCue'), bottomBar = el('kvBottomBar');
  const bgBand = el('kvBgBand'), strip = el('kvStrip'), giant = el('kvGiant');

  if (heroIntro) { heroIntro.style.opacity = introOpen ? '1' : '0'; heroIntro.style.transform = introOpen ? 'translateY(0)' : 'translateY(-14px)'; heroIntro.style.pointerEvents = introOpen ? 'auto' : 'none'; }
  if (giantWrap) giantWrap.style.opacity = introOpen ? '0' : '1';
  if (band) { band.style.opacity = settled ? '1' : '0'; band.style.pointerEvents = settled ? 'auto' : 'none'; }
  if (speed) speed.style.opacity = started ? '1' : '0';
  if (cue) cue.style.opacity = settled ? '0' : '1';
  if (bottomBar) bottomBar.classList.toggle('visible', settled);
  if (bgBand) {
    const ratio = kvState.targetTime < 3.1 ? 0.829 : kvState.targetTime >= 3.75 ? 0.448 : 0.829 - ((kvState.targetTime - 3.1) / 0.65) * (0.829 - 0.448);
    bgBand.style.top = `${kvState.clipTop + ratio * kvState.clipH}px`;
  }
  const pB = Math.min(1, Math.max(0, (sy - kvState.aPx) / Math.max(1, kvState.bPx)));
  if (pA < 0.82) kvState.manualOffset = 0;
  const rawX = pB * kvState.stripTravel + kvState.manualOffset;
  const clampedX = Math.min(kvState.stripTravel, Math.max(0, rawX));
  kvState.manualOffset = clampedX - pB * kvState.stripTravel;
  if (strip) strip.style.transform = `translate3d(${-clampedX}px, 0, 0)`;
  if (giant) {
    const hProgress = kvState.stripTravel > 0 ? clampedX / kvState.stripTravel : pB;
    giant.style.transform = `translate3d(${kvState.vw * 0.14 - hProgress * kvState.giantTravel}px, 0, 0)`;
  }
}

function kvLayout(): void {
  const track = el('showcaseHero');
  const scene = track?.querySelector('.kv-scene') as HTMLElement | null;
  const video = el<HTMLVideoElement>('kvVideo');
  const strip = el('kvStrip');
  const giant = el('kvGiant');
  if (!track || !video || !strip || track.style.display === 'none') return;
  kvEnsureVideoSrc();
  const vw = window.innerWidth;
  const vh = (scene && scene.clientHeight) || window.innerHeight;
  track.style.setProperty('--u', `${Math.min(vw / 1440, vh / 960)}px`);
  let clipW: number, clipH: number, clipLeft: number, clipTop: number;
  if (vw <= 768 || vw <= vh) {
    clipW = 1.55 * vw; clipH = clipW * (1080 / 1920); clipLeft = 0.5 * vw - 0.4 * clipW; clipTop = 0.44 * vh - 0.448 * clipH;
  } else {
    const scale = Math.max(vw / 1920, vh / 1080); clipW = 1920 * scale; clipH = 1080 * scale; clipLeft = (vw - clipW) / 2; clipTop = (vh - clipH) / 2;
  }
  video.style.width = `${clipW}px`; video.style.height = `${clipH}px`; video.style.left = `${clipLeft}px`; video.style.top = `${clipTop}px`;
  track.style.setProperty('--edge-px', `${clipTop + 0.448 * clipH}px`);
  const aPx = KV_VIEWPORTS * vh;
  const stripTravel = Math.max(0, strip.scrollWidth - vw + (parseFloat(getComputedStyle(strip).paddingLeft) || 24));
  const bPx = Math.max(vh * 0.85, (stripTravel / Math.max(vw, 320)) * vh * 0.9);
  const giantTravel = giant ? Math.max(vw * 0.85, giant.scrollWidth * 0.52) : vw;
  track.style.height = `${vh + aPx + bPx}px`;
  Object.assign(kvState, { vw, vh, clipTop, clipH, aPx, bPx, stripTravel, giantTravel });
  kvApplyTransforms();
}

function kvOnScroll(): void {
  const track = el('showcaseHero');
  if (!track || track.style.display === 'none') return;
  const sy = window.scrollY;
  const now = performance.now();
  const dt = Math.max(16, now - kvState.lastTimeMs);
  const instant = Math.min(99, Math.abs(sy - kvState.lastScrollY) / dt / 0.032);
  kvState.smoothedSpeed = kvState.smoothedSpeed * 0.8 + instant * 0.2;
  kvState.lastScrollY = sy; kvState.lastTimeMs = now;
  kvApplyTransforms();
}

function nudgeKvStrip(deltaPx: number): void {
  if (window.scrollY < kvState.aPx * 0.9) window.scrollTo({ top: kvState.aPx + 24, behavior: 'smooth' });
  kvState.manualOffset += deltaPx;
  kvApplyTransforms();
}

function kvTick(): void {
  const track = el('showcaseHero');
  const video = el<HTMLVideoElement>('kvVideo');
  const speed = el('kvSpeed');
  if (track && track.style.display !== 'none' && video) {
    const diff = kvState.targetTime - kvState.currentTime;
    if (Math.abs(diff) > 0.004) {
      kvState.currentTime += diff * 0.32;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 4.04;
      const clamped = Math.min(dur, Math.max(0, kvState.currentTime));
      if (video.readyState >= 1 && !video.seeking && Math.abs(video.currentTime - clamped) > 0.012) video.currentTime = clamped;
    }
    if (kvState.smoothedSpeed > 0.15) {
      kvState.smoothedSpeed *= 0.92;
      if (speed) speed.textContent = `${String(Math.min(99, Math.round(kvState.smoothedSpeed))).padStart(2, '0')} KM/H`;
    } else if (kvState.smoothedSpeed > 0) {
      kvState.smoothedSpeed = 0;
      if (speed) speed.textContent = '00 KM/H';
    }
  }
  requestAnimationFrame(kvTick);
}

function scrollToKvServices(): void {
  kvState.manualOffset = 0;
  const vh = kvState.vh || window.innerHeight;
  window.scrollTo({ top: KV_VIEWPORTS * vh + Math.min(180, vh * 0.18), behavior: 'smooth' });
}

function bindKvControls(): void {
  const band = el('kvBand');
  if (!band) return;
  let dragging = false, startX = 0, startY = 0, startManual = 0;
  let horizontalLocked: boolean | null = null;
  band.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX; startY = e.touches[0].clientY; startManual = kvState.manualOffset; horizontalLocked = null;
  }, { passive: true });
  band.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const dx = startX - e.touches[0].clientX;
    const dy = startY - e.touches[0].clientY;
    if (horizontalLocked === null && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) horizontalLocked = Math.abs(dx) > Math.abs(dy);
    if (horizontalLocked) { e.preventDefault(); kvState.manualOffset = startManual + dx * 1.15; kvApplyTransforms(); }
  }, { passive: false });
  band.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    dragging = true; startX = e.clientX; startManual = kvState.manualOffset; band.classList.add('is-grabbing');
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    kvState.manualOffset = startManual + (startX - e.clientX) * 1.1; kvApplyTransforms();
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return; dragging = false; band.classList.remove('is-grabbing');
  });
  band.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 2) { e.preventDefault(); kvState.manualOffset += e.deltaX; kvApplyTransforms(); }
  }, { passive: false });
}

export function initSmartShelf(): void {
  setupCloudBridge();

  // Bind global inline handlers used by the preserved SmartShelf HTML
  Object.assign(window, {
    setLoginRole,
    openShowcaseLogin,
    closeLoginModal,
    openShowcasePreview,
    showLogin,
    doGoogleLogin,
    toggleLoginPasswordVisibility,
    submitInitialPasscodes,
    handleLogoutClick,
    openLogoutModal,
    closeLogoutModal,
    submitStaffLogout,
    openPicker,
    chooseCat,
    loadSampleData,
    selectOwnerSession,
    clearSessionFilter,
    clearOwnerHistory,
    exportOwnerCsv,
    changeUserRole,
    toggleUserActive,
    renderOwnerTracker,
    renderProducts,
    renderShelves,
    selectRackShelf,
    showRecommendations,
    allocate,
    applySplit,
    go,
    openModal,
    closeModal,
    addProduct,
    addShelf,
    openMovement,
    removeProduct,
    editProduct,
    saveProductEdit,
    nudgeKvStrip,
    scrollToKvServices,
  });

  document.querySelectorAll<HTMLButtonElement>('.nav button').forEach((b) => {
    b.addEventListener('click', () => { if (b.dataset.view) go(b.dataset.view); });
  });

  bindKvControls();
  el<HTMLInputElement>('loginPassword')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void doGoogleLogin();
    }
  });
  window.addEventListener('resize', kvLayout);
  window.addEventListener('scroll', kvOnScroll, { passive: true });
  if (document.fonts && document.fonts.ready) void document.fonts.ready.then(kvLayout);
  const strip = el('kvStrip');
  if (typeof ResizeObserver !== 'undefined' && strip) new ResizeObserver(kvLayout).observe(strip);
  el<HTMLVideoElement>('kvVideo')?.addEventListener('loadedmetadata', function () {
    this.pause();
    kvApplyTransforms();
  });
  requestAnimationFrame(kvTick);

  // Firebase Auth Readiness Gate
  const gate = el('authGate');
  if (gate) gate.style.display = 'flex';

  subscribeAuth(async (user) => {
    if (signingIn) return;
    authUser = user;
    if (!authReady) authReady = true;

    if (!user || !user.emailVerified) {
      userProfile = null;
      cleanupListeners();
      if (gate) gate.style.display = 'none';
      const app = el('appShell');
      const hero = el('showcaseHero');
      if (app) app.style.display = 'none';
      if (hero) hero.style.display = 'block';
      kvLayout();
      return;
    }

    try {
      const profile = await ensureUserProfile(user);
      if (!profile.active) {
        await signOutUser();
        toast('Your account has been suspended by the warehouse owner.', 5000);
        if (gate) gate.style.display = 'none';
        return;
      }
      userProfile = profile;
      lsSet('ss_active_staff_name', profile.displayName);
      await beginAuthenticatedSession(!curSessionId);
      if (gate) gate.style.display = 'none';
      await startWorkspace();
    } catch (err) {
      if (gate) gate.style.display = 'none';
      toast(friendlyCloudErr(err, 'Failed to verify account session.'), 5000);
      const app = el('appShell');
      const hero = el('showcaseHero');
      if (app) app.style.display = 'none';
      if (hero) hero.style.display = 'block';
      kvLayout();
    }
  });
}
