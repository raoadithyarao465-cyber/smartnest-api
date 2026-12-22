const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Optional CORS for browser clients if hosted separately
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// TODO: Keep or paste your existing /api/... routes here (e.g., auth, expenses, notifications, providers)
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'smartnest-api' });
});

// Static web app from C:\xampp\smartnest-api\public-web
const webDir = path.join(__dirname, 'public-web');
app.use('/app', express.static(webDir, { extensions: ['html'] }));
app.get(/^\/app(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(webDir, 'index.html'));
});

// Optional: redirect root "/" to "/app"
app.get('/', (req, res) => {
  res.redirect('/app');
});

app.listen(PORT, () => {
  console.log(`SmartNest server running on port ${PORT}`);
});