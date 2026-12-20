const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const session = require('express-session');

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);
app.use(express.json());
app.use(express.static('public'));

app.use(
  session({
    secret: process.env.SESSION_SECRET || 'change-this-secret-key',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd
    }
  })
);

let db;

async function initDb() {
  const sslConfig =
    process.env.DB_SSL === 'true'
      ? { ssl: { rejectUnauthorized: true } }
      : {};

  db = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'smartnest_db',
    waitForConnections: true,
    connectionLimit: 10,
    ...sslConfig
  });
}

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Unauthorized. Please sign in.' });
  }
  next();
}

app.post('/api/auth/register', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const password = req.body.password || '';

  if (!email || password.length < 6) {
    return res.status(400).json({ error: 'Email and password (min 6 chars) required.' });
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const [result] = await db.execute(
      'INSERT INTO users (email, password_hash, is_active) VALUES (?, ?, 1)',
      [email, hash]
    );
    return res.status(201).json({ ok: true, userId: result.insertId, email });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Email is already registered.' });
    }
    return res.status(500).json({ error: 'Database error.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const password = req.body.password || '';

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const [rows] = await db.execute(
    'SELECT id, email, password_hash, is_active FROM users WHERE email = ? LIMIT 1',
    [email]
  );

  if (rows.length === 0 || rows[0].is_active !== 1) {
    return res.status(401).json({ error: 'Member not registered. Please register first.' });
  }

  const match = await bcrypt.compare(password, rows[0].password_hash);
  if (!match) {
    return res.status(401).json({ error: 'Wrong password.' });
  }

  req.session.userId = rows[0].id;
  req.session.email = rows[0].email;
  return res.json({ ok: true, email: rows[0].email });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ ok: true, userId: req.session.userId, email: req.session.email });
});

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`SmartNest API running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Database startup error:', err.message);
    process.exit(1);
  });