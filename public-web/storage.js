const SMARTNEST_API_BASE = ''; // Replace with your Notepad URL/destination, e.g. 'https://your-domain.example'
const DB_NAME = 'smartnest_local_db';
const DB_VERSION = 1;
const LS_PREFIX = 'sn_local_';

let _dbPromise = null;

function lsRead(key, fallback) {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function lsWrite(key, val) {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(val));
  } catch (_) {}
}

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      _dbPromise = null;
      reject(new Error('IndexedDB open timed out'));
    }, 2500);
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      clearTimeout(timer);
      _dbPromise = null;
      return reject(e);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('users')) db.createObjectStore('users', { keyPath: 'email' });
      if (!db.objectStoreNames.contains('session')) db.createObjectStore('session', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('expenses')) db.createObjectStore('expenses', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('notifications')) db.createObjectStore('notifications', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('providers')) db.createObjectStore('providers', { keyPath: 'id', autoIncrement: true });
    };
    req.onblocked = () => {
      clearTimeout(timer);
      _dbPromise = null;
      reject(new Error('IndexedDB blocked'));
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      const db = req.result;
      db.onclose = () => { _dbPromise = null; };
      db.onversionchange = () => { _dbPromise = null; db.close(); };
      resolve(db);
    };
    req.onerror = () => {
      clearTimeout(timer);
      _dbPromise = null;
      reject(req.error);
    };
  });
  return _dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IndexedDB tx timed out')), 2500);
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    let settled = false;

    const doneAll = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        try { tx.abort(); } catch (_) {}
        reject(err);
      } else {
        resolve(val);
      }
    };

    tx.onabort = () => doneAll(tx.error || new Error('IndexedDB transaction aborted'));
    tx.onerror = () => doneAll(tx.error || new Error('IndexedDB transaction failed'));
    tx.oncomplete = () => doneAll(null, result);

    Promise.resolve()
      .then(() => fn(store, (v) => { result = v; }))
      .catch((err) => doneAll(err));
  });
}

const _carpenterCache = new Map();
let _activeSearchController = null;

const SmartNestDB = {
  async register(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) throw new Error('Email and password are required');
    const user = { id: cleanEmail, userId: cleanEmail, email: cleanEmail, password: String(password), createdAt: Date.now() };
    try {
      const existing = await withStore('users', 'readonly', (s) => reqToPromise(s.get(cleanEmail)));
      if (existing) throw new Error('Account already exists');
      await withStore('users', 'readwrite', (s) => reqToPromise(s.put(user)));
      await withStore('session', 'readwrite', (s) => reqToPromise(s.put({ key: 'currentUser', user })));
    } catch (err) {
      if (err && err.message === 'Account already exists') throw err;
      const users = lsRead('users', {});
      if (users[cleanEmail]) throw new Error('Account already exists');
      users[cleanEmail] = user;
      lsWrite('users', users);
      lsWrite('session', user);
    }
    return user;
  },

  async login(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    try {
      const user = await withStore('users', 'readonly', (s) => reqToPromise(s.get(cleanEmail)));
      if (user) {
        if (user.password !== String(password)) throw new Error('Invalid credentials');
        await withStore('session', 'readwrite', (s) => reqToPromise(s.put({ key: 'currentUser', user })));
        return user;
      }
    } catch (err) {
      if (err && err.message === 'Invalid credentials') throw err;
    }
    const users = lsRead('users', {});
    const lsUser = users[cleanEmail];
    if (!lsUser || lsUser.password !== String(password)) throw new Error('Invalid credentials');
    lsWrite('session', lsUser);
    return lsUser;
  },

  async logout() {
    try { await withStore('session', 'readwrite', (s) => reqToPromise(s.delete('currentUser'))); } catch (_) {}
    lsWrite('session', null);
  },

  async getSession() {
    try {
      const row = await withStore('session', 'readonly', (s) => reqToPromise(s.get('currentUser')));
      if (row && row.user) return row.user;
    } catch (_) {}
    return lsRead('session', null);
  },

  async listExpenses(userId) {
    try {
      const all = await withStore('expenses', 'readonly', (s) => reqToPromise(s.getAll()));
      return all.filter((e) => !userId || e.userId === userId);
    } catch (_) {
      return lsRead('expenses', []).filter((e) => !userId || e.userId === userId);
    }
  },

  async addExpense(userId, expense) {
    const record = Object.assign({ createdAt: Date.now() }, expense, { userId });
    try {
      return await withStore('expenses', 'readwrite', async (s, done) => {
        const id = await reqToPromise(s.add(record));
        done(Object.assign({ id }, record));
      });
    } catch (_) {
      const all = lsRead('expenses', []);
      const saved = Object.assign({ id: Date.now() }, record);
      all.push(saved);
      lsWrite('expenses', all);
      return saved;
    }
  },

  async listNotifications(userId) {
    try {
      const all = await withStore('notifications', 'readonly', (s) => reqToPromise(s.getAll()));
      return all.filter((n) => !userId || n.userId === userId);
    } catch (_) {
      return lsRead('notifications', []).filter((n) => !userId || n.userId === userId);
    }
  },

  async addNotification(userId, message) {
    const record = { userId, message: String(message || ''), created_at: new Date().toISOString(), createdAt: Date.now() };
    try {
      return await withStore('notifications', 'readwrite', async (s, done) => {
        const id = await reqToPromise(s.add(record));
        done(Object.assign({ id }, record));
      });
    } catch (_) {
      const all = lsRead('notifications', []);
      const saved = Object.assign({ id: Date.now() }, record);
      all.push(saved);
      lsWrite('notifications', all);
      return saved;
    }
  },

  async getProviders(locationQuery = '', category = '') {
    let all = [];
    try {
      all = await withStore('providers', 'readonly', (s) => reqToPromise(s.getAll()));
    } catch (_) {
      all = lsRead('providers', []);
    }
    const q = String(locationQuery || '').trim().toLowerCase();
    const cat = String(category || '').trim().toLowerCase();
    return all.filter((p) => {
      const hay = [p.locationKey, p.area, p.location, p.name, p.category].filter(Boolean).join(' ').toLowerCase();
      return (!q || hay.includes(q)) && (!cat || String(p.category || '').toLowerCase().includes(cat));
    });
  },

  async addProvider({ name, category, area, rating = 4.5, contact = '' }) {
    const record = {
      name: String(name || '').trim(),
      category: String(category || '').trim(),
      area: String(area || '').trim(),
      locationKey: String(area || '').trim().toLowerCase(),
      rating: Number(rating) || 4.5,
      contact: String(contact || '').trim(),
      createdAt: Date.now()
    };
    try {
      return await withStore('providers', 'readwrite', async (s, done) => {
        const id = await reqToPromise(s.add(record));
        done(Object.assign({ id }, record));
      });
    } catch (_) {
      const all = lsRead('providers', []);
      const saved = Object.assign({ id: Date.now() }, record);
      all.push(saved);
      lsWrite('providers', all);
      return saved;
    }
  },

  async exportBackup() {
    try {
      const [users, expenses, notifications, providers] = await Promise.all([
        withStore('users', 'readonly', (s) => reqToPromise(s.getAll())),
        withStore('expenses', 'readonly', (s) => reqToPromise(s.getAll())),
        withStore('notifications', 'readonly', (s) => reqToPromise(s.getAll())),
        withStore('providers', 'readonly', (s) => reqToPromise(s.getAll()))
      ]);
      return { exportedAt: new Date().toISOString(), users, expenses, notifications, providers };
    } catch (_) {
      return {
        exportedAt: new Date().toISOString(),
        users: Object.values(lsRead('users', {})),
        expenses: lsRead('expenses', []),
        notifications: lsRead('notifications', []),
        providers: lsRead('providers', [])
      };
    }
  },

  async importBackup(parsed) {
    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid backup JSON');
    for (const [store, rows] of [
      ['users', parsed.users || []],
      ['expenses', parsed.expenses || []],
      ['notifications', parsed.notifications || []],
      ['providers', parsed.providers || []]
    ]) {
      try {
        await withStore(store, 'readwrite', async (s) => {
          for (const row of rows) await reqToPromise(s.put(row));
        });
      } catch (_) {
        if (store === 'users') {
          const map = {};
          for (const r of rows) map[r.email] = r;
          lsWrite('users', map);
        } else {
          lsWrite(store, rows);
        }
      }
    }
  },

  async searchCarpentersFast(query, { onUpdate } = {}) {
    const base = String(SMARTNEST_API_BASE || '').replace(/\/+$/, '');
    const key = `carpenter:${String(query || '').trim().toLowerCase()}`;
    const cached = _carpenterCache.get(key);
    const now = Date.now();
    const isFresh = cached && now - cached.ts < 60000;

    if (!base) return await this.getProviders(query, 'carpenter');

    if (_activeSearchController) _activeSearchController.abort();
    const controller = new AbortController();
    _activeSearchController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 2500);

    const fetchFresh = async () => {
      try {
        const url = `${base}/api/providers?category=carpenter&location=${encodeURIComponent(query || '')}`;
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = await res.json();
        const items = Array.isArray(payload) ? payload : (payload.providers || []);
        _carpenterCache.set(key, { ts: Date.now(), items });
        if (onUpdate) onUpdate(items);
        return items;
      } catch (err) {
        clearTimeout(timeoutId);
        if (err.name === 'AbortError' && cached) return cached.items;
        const localItems = await this.getProviders(query, 'carpenter');
        if (cached && !localItems.length) return cached.items;
        return localItems;
      }
    };

    if (isFresh) {
      fetchFresh();
      return cached.items;
    }
    return await fetchFresh();
  }
};

globalThis.SmartNestDB = SmartNestDB;
if (typeof window !== 'undefined') window.SmartNestDB = SmartNestDB;