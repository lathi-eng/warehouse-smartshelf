import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAP_OWNER_EMAIL,
  db,
  googleProvider,
} from './firebase';
import { handleFirestoreError, OperationType } from './firestoreErrors';

export type UserRole = 'owner' | 'staff';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  role: UserRole;
  active: boolean;
}

export interface ShelfRecord {
  id: string;
  zone: 'A' | 'B' | 'C' | 'D';
  length: number;
  width: number;
  height: number;
  level: 'Easy access' | 'Standard' | 'High level';
  condition: string;
}

export interface ProductRecord {
  id: number;
  name: string;
  category: string;
  condition: string;
  length: number;
  width: number;
  height: number;
  weight: number;
  priority: 'High' | 'Medium' | 'Low';
  qty: number;
  pack: string;
  shelf: string;
  status: 'Allocated' | 'Unallocated';
}

export interface MovementRecord {
  id: string;
  date: string;
  product: string;
  type: string;
  location: string;
  note: string;
  actorUid?: string;
  actorName?: string;
}

export interface ShiftSessionRecord {
  id: string;
  userId: string;
  staffName: string;
  role: UserRole;
  category: string;
  loginTime: string;
  loginIso: number;
  logoutTime: string | null;
  logoutIso: number | null;
  shiftSummary: string;
  status: 'Active' | 'Completed';
}

export interface ActivityEventRecord {
  id: string;
  sessionId: string;
  userId: string;
  staffName: string;
  role: UserRole;
  category: string;
  timestamp: string;
  iso: number;
  actionType: string;
  detail: string;
}

export interface HardCopyCloudRecord {
  id: string;
  userId: string;
  staffName: string;
  source: 'Dashboard Hard Copy' | 'Logout Handover';
  note: string;
  timestamp: string;
  iso: number;
  fileType: 'image' | 'pdf';
  fileName: string;
  dataUrl: string;
}

const VALID_CATEGORIES = ['Food', 'Glassware', 'Chemicals', 'Electronics', 'Packaging'] as const;
const MAX_DATA_URL_LEN = 750000;

function clip(value: string | null | undefined, max: number, fallback = ''): string {
  const s = String(value ?? fallback).trim();
  return s.slice(0, max);
}

function safeId(raw: string, prefix: string): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 72);
  return cleaned || `${prefix}-${Date.now()}`;
}

export function isValidCategory(catId: string): boolean {
  return (VALID_CATEGORIES as readonly string[]).includes(catId);
}

export function isBootstrapOwnerEmail(email: string | null | undefined): boolean {
  return String(email || '').toLowerCase() === BOOTSTRAP_OWNER_EMAIL.toLowerCase();
}

export async function signInWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function registerWithEmail(email: string, password: string, displayName?: string): Promise<User> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const cleanName = displayName ? clip(displayName, 120) : '';
  if (cleanName) {
    try {
      await updateProfile(cred.user, { displayName: cleanName });
    } catch {
      /* profile name update is best-effort */
    }
  }
  await sendEmailVerification(cred.user);
  return cred.user;
}

export async function resendVerificationEmail(user: User): Promise<void> {
  await sendEmailVerification(user);
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export function subscribeAuth(cb: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, cb);
}

export async function ensureUserProfile(user: User, preferredName?: string): Promise<UserProfile> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  const verifiedEmail = clip(user.email || '', 200);
  const defaultName = clip(preferredName || user.displayName || verifiedEmail.split('@')[0] || 'Warehouse Staff', 120, 'Warehouse Staff');

  if (!snap.exists()) {
    const role: UserRole = user.emailVerified && isBootstrapOwnerEmail(verifiedEmail) ? 'owner' : 'staff';
    try {
      await setDoc(ref, {
        uid: user.uid,
        displayName: defaultName,
        email: verifiedEmail,
        role,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
    return { uid: user.uid, displayName: defaultName, email: verifiedEmail, role, active: true };
  }

  const data = snap.data();
  const profile: UserProfile = {
    uid: user.uid,
    displayName: clip(data.displayName || defaultName, 120, defaultName),
    email: clip(data.email || verifiedEmail, 200),
    role: data.role === 'owner' || (user.emailVerified && isBootstrapOwnerEmail(verifiedEmail)) ? 'owner' : 'staff',
    active: data.active === true || (user.emailVerified && isBootstrapOwnerEmail(verifiedEmail)),
  };

  if (preferredName && clip(preferredName, 120) && clip(preferredName, 120) !== profile.displayName && profile.active) {
    const newName = clip(preferredName, 120);
    try {
      await updateDoc(ref, {
        displayName: newName,
        updatedAt: serverTimestamp(),
      });
      profile.displayName = newName;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  return profile;
}

export async function listAllUsers(): Promise<UserProfile[]> {
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs
      .map((d) => {
        const x = d.data();
        return {
          uid: String(x.uid || d.id),
          displayName: String(x.displayName || 'User'),
          email: String(x.email || ''),
          role: (x.role === 'owner' ? 'owner' : 'staff') as UserRole,
          active: x.active === true,
        };
      })
      .sort((a, b) => (a.role === b.role ? a.displayName.localeCompare(b.displayName) : a.role === 'owner' ? -1 : 1));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function updateUserAccess(uid: string, patch: { role?: UserRole; active?: boolean }): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...(patch.role ? { role: patch.role } : {}),
      ...(typeof patch.active === 'boolean' ? { active: patch.active } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function ensureWarehouseDoc(catId: string): Promise<void> {
  if (!isValidCategory(catId)) return;
  const path = `warehouses/${catId}`;
  const ref = doc(db, 'warehouses', catId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, { id: catId, name: catId, updatedAt: serverTimestamp() });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadWarehouseData(catId: string): Promise<{
  shelves: ShelfRecord[];
  products: ProductRecord[];
  movements: MovementRecord[];
  exists: boolean;
}> {
  if (!isValidCategory(catId)) {
    return { shelves: [], products: [], movements: [], exists: false };
  }
  const basePath = `warehouses/${catId}`;
  try {
    const [whSnap, shSnap, prSnap, mvSnap] = await Promise.all([
      getDoc(doc(db, 'warehouses', catId)),
      getDocs(query(collection(db, basePath, 'shelves'), limit(200))),
      getDocs(query(collection(db, basePath, 'products'), limit(250))),
      getDocs(query(collection(db, basePath, 'movements'), limit(200))),
    ]);

    const shelves: ShelfRecord[] = shSnap.docs
      .map((d) => {
        const x = d.data();
        return {
          id: String(x.id || d.id),
          zone: (['A', 'B', 'C', 'D'].includes(x.zone) ? x.zone : 'A') as ShelfRecord['zone'],
          length: Number(x.length) || 10,
          width: Number(x.width) || 10,
          height: Number(x.height) || 10,
          level: (['Easy access', 'Standard', 'High level'].includes(x.level) ? x.level : 'Standard') as ShelfRecord['level'],
          condition: String(x.condition || 'Standard'),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));

    const products: ProductRecord[] = prSnap.docs
      .map((d) => {
        const x = d.data();
        return {
          id: Number(x.id) || Number(d.id) || Date.now(),
          name: String(x.name || ''),
          category: String(x.category || catId),
          condition: String(x.condition || 'Standard'),
          length: Number(x.length) || 1,
          width: Number(x.width) || 1,
          height: Number(x.height) || 1,
          weight: Number(x.weight) || 1,
          priority: (['High', 'Medium', 'Low'].includes(x.priority) ? x.priority : 'Medium') as ProductRecord['priority'],
          qty: Math.max(1, Math.floor(Number(x.qty) || 1)),
          pack: String(x.pack || 'Carton'),
          shelf: String(x.shelf || ''),
          status: (x.status === 'Allocated' ? 'Allocated' : 'Unallocated') as ProductRecord['status'],
        };
      })
      .sort((a, b) => a.id - b.id);

    const movements: MovementRecord[] = mvSnap.docs
      .map((d) => {
        const x = d.data();
        const createdMs = x.createdAt?.toMillis ? x.createdAt.toMillis() : 0;
        return {
          id: String(x.id || d.id),
          date: String(x.date || ''),
          product: String(x.product || ''),
          type: String(x.type || ''),
          location: String(x.location || ''),
          note: String(x.note || ''),
          actorUid: x.actorUid ? String(x.actorUid) : undefined,
          actorName: x.actorName ? String(x.actorName) : undefined,
          _ms: createdMs,
        };
      })
      .sort((a, b) => b._ms - a._ms)
      .map(({ _ms: _, ...rest }) => rest);

    return { shelves, products, movements, exists: whSnap.exists() || shelves.length > 0 || products.length > 0 };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, basePath);
  }
}

export async function saveShelf(catId: string, shelf: ShelfRecord): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !isValidCategory(catId)) return;
  const shelfId = safeId(shelf.id.toUpperCase(), 'SH');
  const path = `warehouses/${catId}/shelves/${shelfId}`;
  const ref = doc(db, 'warehouses', catId, 'shelves', shelfId);
  const payload = {
    id: shelfId.slice(0, 40),
    zone: (['A', 'B', 'C', 'D'].includes(shelf.zone) ? shelf.zone : 'A') as ShelfRecord['zone'],
    length: Math.max(1, Number(shelf.length) || 1),
    width: Math.max(1, Number(shelf.width) || 1),
    height: Math.max(1, Number(shelf.height) || 1),
    level: (['Easy access', 'Standard', 'High level'].includes(shelf.level) ? shelf.level : 'Standard') as ShelfRecord['level'],
    condition: clip(shelf.condition, 60, 'Standard'),
    updatedBy: uid,
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveProduct(catId: string, product: ProductRecord): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !isValidCategory(catId)) return;
  const productId = safeId(String(product.id), 'p');
  const path = `warehouses/${catId}/products/${productId}`;
  const ref = doc(db, 'warehouses', catId, 'products', productId);
  const basePayload = {
    name: clip(product.name, 160, 'Unnamed Product'),
    condition: clip(product.condition, 60, 'Standard'),
    length: Math.max(0.01, Number(product.length) || 1),
    width: Math.max(0.01, Number(product.width) || 1),
    height: Math.max(0.01, Number(product.height) || 1),
    weight: Math.max(0.01, Number(product.weight) || 1),
    priority: (['High', 'Medium', 'Low'].includes(product.priority) ? product.priority : 'Medium') as ProductRecord['priority'],
    qty: Math.max(1, Math.floor(Number(product.qty) || 1)),
    pack: clip(product.pack, 40, 'Carton'),
    shelf: clip(product.shelf, 40, ''),
    status: (product.shelf ? 'Allocated' : 'Unallocated') as ProductRecord['status'],
    updatedBy: uid,
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, basePayload);
    } else {
      await setDoc(ref, {
        ...basePayload,
        id: Number(product.id) || Date.now(),
        category: catId,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveMovement(catId: string, movement: Omit<MovementRecord, 'id'> & { id?: string }, actorName: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !isValidCategory(catId)) return;
  const mvId = safeId(movement.id || `mv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, 'mv');
  const path = `warehouses/${catId}/movements/${mvId}`;
  try {
    await setDoc(doc(db, 'warehouses', catId, 'movements', mvId), {
      id: mvId.slice(0, 80),
      date: clip(movement.date || new Date().toLocaleString(), 64),
      product: clip(movement.product, 200, 'Inventory'),
      type: clip(movement.type, 60, 'Updated'),
      location: clip(movement.location, 60, '—'),
      note: clip(movement.note, 500, ''),
      actorUid: uid,
      actorName: clip(actorName, 120, 'Warehouse Staff'),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function seedWarehouseBatch(
  catId: string,
  shelves: ShelfRecord[],
  products: ProductRecord[],
  movements: MovementRecord[],
  actorName: string,
  isOwner: boolean,
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !isValidCategory(catId)) return;
  await ensureWarehouseDoc(catId);
  const basePath = `warehouses/${catId}`;
  try {
    const batch = writeBatch(db);
    if (isOwner) {
      const [existingSh, existingPr] = await Promise.all([
        getDocs(query(collection(db, basePath, 'shelves'), limit(200))),
        getDocs(query(collection(db, basePath, 'products'), limit(250))),
      ]);
      const keepSh = new Set(shelves.map((s) => safeId(s.id.toUpperCase(), 'SH')));
      const keepPr = new Set(products.map((p) => safeId(String(p.id), 'p')));
      existingSh.docs.forEach((d) => { if (!keepSh.has(d.id)) batch.delete(d.ref); });
      existingPr.docs.forEach((d) => { if (!keepPr.has(d.id)) batch.delete(d.ref); });
    }

    for (const s of shelves) {
      const sid = safeId(s.id.toUpperCase(), 'SH');
      const ref = doc(db, basePath, 'shelves', sid);
      const snap = await getDoc(ref);
      const payload = {
        id: sid.slice(0, 40),
        zone: (['A', 'B', 'C', 'D'].includes(s.zone) ? s.zone : 'A') as ShelfRecord['zone'],
        length: Math.max(1, Number(s.length) || 1),
        width: Math.max(1, Number(s.width) || 1),
        height: Math.max(1, Number(s.height) || 1),
        level: (['Easy access', 'Standard', 'High level'].includes(s.level) ? s.level : 'Standard') as ShelfRecord['level'],
        condition: clip(s.condition, 60, 'Standard'),
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      };
      if (snap.exists()) batch.update(ref, payload);
      else batch.set(ref, { ...payload, createdAt: serverTimestamp() });
    }

    for (const p of products) {
      const pid = safeId(String(p.id), 'p');
      const ref = doc(db, basePath, 'products', pid);
      const snap = await getDoc(ref);
      const payload = {
        name: clip(p.name, 160),
        condition: clip(p.condition, 60, 'Standard'),
        length: Math.max(0.01, Number(p.length) || 1),
        width: Math.max(0.01, Number(p.width) || 1),
        height: Math.max(0.01, Number(p.height) || 1),
        weight: Math.max(0.01, Number(p.weight) || 1),
        priority: (['High', 'Medium', 'Low'].includes(p.priority) ? p.priority : 'Medium') as ProductRecord['priority'],
        qty: Math.max(1, Math.floor(Number(p.qty) || 1)),
        pack: clip(p.pack, 40, 'Carton'),
        shelf: clip(p.shelf, 40, ''),
        status: (p.shelf ? 'Allocated' : 'Unallocated') as ProductRecord['status'],
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      };
      if (snap.exists()) batch.update(ref, payload);
      else batch.set(ref, { ...payload, id: Number(p.id) || Date.now(), category: catId, createdAt: serverTimestamp() });
    }

    movements.slice(0, 10).forEach((m, idx) => {
      const mid = safeId(m.id || `mv-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`, 'mv');
      batch.set(doc(db, basePath, 'movements', mid), {
        id: mid.slice(0, 80),
        date: clip(m.date, 64),
        product: clip(m.product, 200),
        type: clip(m.type, 60),
        location: clip(m.location, 60, '—'),
        note: clip(m.note, 500, ''),
        actorUid: uid,
        actorName: clip(actorName, 120, 'Warehouse Staff'),
        createdAt: serverTimestamp(),
      });
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, basePath);
  }
}

export async function createShiftSession(session: ShiftSessionRecord): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const sid = safeId(session.id, 'sess');
  const path = `sessions/${sid}`;
  try {
    await setDoc(doc(db, 'sessions', sid), {
      id: sid.slice(0, 80),
      userId: uid,
      staffName: clip(session.staffName, 120, 'Warehouse Staff'),
      role: session.role === 'owner' ? 'owner' : 'staff',
      category: clip(session.category, 40, ''),
      loginTime: clip(session.loginTime, 64),
      loginIso: Number(session.loginIso) || Date.now(),
      logoutTime: null,
      logoutIso: null,
      shiftSummary: '',
      status: 'Active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateShiftSession(
  sessionId: string,
  patch: Partial<Pick<ShiftSessionRecord, 'category' | 'logoutTime' | 'logoutIso' | 'shiftSummary' | 'status'>>,
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !sessionId) return;
  const sid = safeId(sessionId, 'sess');
  const path = `sessions/${sid}`;
  try {
    await updateDoc(doc(db, 'sessions', sid), {
      ...(patch.category !== undefined ? { category: clip(patch.category, 40, '') } : {}),
      ...(patch.logoutTime !== undefined ? { logoutTime: patch.logoutTime ? clip(patch.logoutTime, 64) : null } : {}),
      ...(patch.logoutIso !== undefined ? { logoutIso: patch.logoutIso } : {}),
      ...(patch.shiftSummary !== undefined ? { shiftSummary: clip(patch.shiftSummary, 2000, '') } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createActivityEvent(event: ActivityEventRecord): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const aid = safeId(event.id, 'act');
  const path = `activities/${aid}`;
  try {
    await setDoc(doc(db, 'activities', aid), {
      id: aid.slice(0, 80),
      sessionId: clip(event.sessionId, 80, 'default'),
      userId: uid,
      staffName: clip(event.staffName, 120, 'Warehouse Staff'),
      role: event.role === 'owner' ? 'owner' : 'staff',
      category: clip(event.category, 40, ''),
      timestamp: clip(event.timestamp, 64),
      iso: Number(event.iso) || Date.now(),
      actionType: clip(event.actionType, 60, 'Action'),
      detail: clip(event.detail, 1000, ''),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeSessions(
  uid: string,
  isOwner: boolean,
  onData: (rows: ShiftSessionRecord[]) => void,
): Unsubscribe {
  const path = 'sessions';
  const q = isOwner
    ? query(collection(db, path), limit(120))
    : query(collection(db, path), where('userId', '==', uid), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      const rows: ShiftSessionRecord[] = snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: String(x.id || d.id),
            userId: String(x.userId || ''),
            staffName: String(x.staffName || ''),
            role: (x.role === 'owner' ? 'owner' : 'staff') as UserRole,
            category: String(x.category || ''),
            loginTime: String(x.loginTime || ''),
            loginIso: Number(x.loginIso) || 0,
            logoutTime: x.logoutTime ? String(x.logoutTime) : null,
            logoutIso: typeof x.logoutIso === 'number' ? x.logoutIso : null,
            shiftSummary: String(x.shiftSummary || ''),
            status: (x.status === 'Completed' ? 'Completed' : 'Active') as 'Active' | 'Completed',
          };
        })
        .sort((a, b) => b.loginIso - a.loginIso);
      onData(rows);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export function subscribeActivities(
  uid: string,
  isOwner: boolean,
  onData: (rows: ActivityEventRecord[]) => void,
): Unsubscribe {
  const path = 'activities';
  const q = isOwner
    ? query(collection(db, path), limit(200))
    : query(collection(db, path), where('userId', '==', uid), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const rows: ActivityEventRecord[] = snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: String(x.id || d.id),
            sessionId: String(x.sessionId || ''),
            userId: String(x.userId || ''),
            staffName: String(x.staffName || ''),
            role: (x.role === 'owner' ? 'owner' : 'staff') as UserRole,
            category: String(x.category || ''),
            timestamp: String(x.timestamp || ''),
            iso: Number(x.iso) || 0,
            actionType: String(x.actionType || ''),
            detail: String(x.detail || ''),
          };
        })
        .sort((a, b) => b.iso - a.iso);
      onData(rows);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function clearPreviousHistory(keepSessionId: string): Promise<void> {
  const [sessSnap, actSnap] = await Promise.all([
    getDocs(query(collection(db, 'sessions'), limit(200))),
    getDocs(query(collection(db, 'activities'), limit(300))),
  ]);
  const batch = writeBatch(db);
  sessSnap.docs.forEach((d) => { if (d.id !== keepSessionId) batch.delete(d.ref); });
  actSnap.docs.forEach((d) => { if (d.data().sessionId !== keepSessionId) batch.delete(d.ref); });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'sessions/activities');
  }
}

export function subscribeHardCopyRecords(
  uid: string,
  isOwner: boolean,
  onData: (rows: HardCopyCloudRecord[]) => void,
): Unsubscribe {
  const path = 'hardCopyRecords';
  const q = isOwner
    ? query(collection(db, path), limit(50))
    : query(collection(db, path), where('userId', '==', uid), limit(30));
  return onSnapshot(
    q,
    (snap) => {
      const rows: HardCopyCloudRecord[] = snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: String(x.id || d.id),
            userId: String(x.userId || ''),
            staffName: String(x.staffName || ''),
            source: (x.source === 'Logout Handover' ? 'Logout Handover' : 'Dashboard Hard Copy') as HardCopyCloudRecord['source'],
            note: String(x.note || ''),
            timestamp: String(x.timestamp || ''),
            iso: Number(x.iso) || 0,
            fileType: (x.fileType === 'pdf' ? 'pdf' : 'image') as 'image' | 'pdf',
            fileName: String(x.fileName || 'record'),
            dataUrl: String(x.dataUrl || ''),
          };
        })
        .sort((a, b) => b.iso - a.iso);
      onData(rows);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function saveHardCopyToCloud(rec: Omit<HardCopyCloudRecord, 'userId' | 'iso'> & { iso?: number }): Promise<boolean> {
  const uid = auth.currentUser?.uid;
  if (!uid) return false;
  const dataUrl = String(rec.dataUrl || '');
  const validPrefix =
    /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) ||
    /^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/.test(dataUrl);
  if (!validPrefix || dataUrl.length > MAX_DATA_URL_LEN) {
    throw new Error('File must be a JPEG/PNG/WebP image or PDF under 550 KB for cloud sync.');
  }
  const id = safeId(rec.id, 'hc');
  const path = `hardCopyRecords/${id}`;
  try {
    await setDoc(doc(db, 'hardCopyRecords', id), {
      id: id.slice(0, 80),
      userId: uid,
      staffName: clip(rec.staffName, 120, 'Warehouse Staff'),
      source: rec.source === 'Logout Handover' ? 'Logout Handover' : 'Dashboard Hard Copy',
      note: clip(rec.note, 1000, ''),
      timestamp: clip(rec.timestamp || new Date().toLocaleString(), 64),
      iso: Number(rec.iso) || Date.now(),
      fileType: rec.fileType === 'pdf' ? 'pdf' : 'image',
      fileName: clip(rec.fileName || 'record', 200),
      dataUrl,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteHardCopyFromCloud(id: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !id) return;
  const rid = safeId(id, 'hc');
  const path = `hardCopyRecords/${rid}`;
  try {
    await deleteDoc(doc(db, 'hardCopyRecords', rid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
