// 会員向けセミナー申込フォーム。
// 外注で作られ、その後の保守が止まっていた小さな製品、という想定の題材。
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || ':memory:';
const CRM_WEBHOOK_URL = process.env.CRM_WEBHOOK_URL || '';

const SEMINARS = [
  { id: 'kenko-01', title: '生活習慣を見直すセミナー (12月)' },
  { id: 'suimin-02', title: '睡眠の質を上げるセミナー (1月)' },
  { id: 'shokuji-03', title: '食事と血糖値のセミナー (2月)' },
];

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, login TEXT UNIQUE, password TEXT, display_name TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, user_id INTEGER);
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, seminar TEXT,
    name TEXT, email TEXT, phone TEXT, note TEXT, created_at TEXT
  );
  CREATE TABLE IF NOT EXISTS submission_tokens (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, application_id INTEGER, created_at TEXT
  );
`);
const seedUser = db.prepare('INSERT OR IGNORE INTO users (login, password, display_name) VALUES (?, ?, ?)');
seedUser.run('alice', 'alice-pass', 'Alice');
seedUser.run('bob', 'bob-pass', 'Bob');

function log(event, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function page(title, body, user) {
  const nav = user
    ? `<nav><span>${escapeHtml(user.display_name)} さん</span> <a href="/apply">申し込む</a> <a href="/applications">申込の一覧</a></nav>`
    : '';
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem;line-height:1.7}
label{display:block;margin-top:.8rem}input,select,textarea{width:100%;padding:.4rem;box-sizing:border-box}
button{margin-top:1rem;padding:.6rem 1.4rem}nav{border-bottom:1px solid #ccc;padding-bottom:.5rem;margin-bottom:1rem}
nav a{margin-left:1rem}.item{border:1px solid #ddd;padding:.6rem;margin:.6rem 0}</style></head>
<body>${nav}<h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
  res.end(body);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { location, ...headers });
  res.end();
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(raw))));
    req.on('error', reject);
  });
}

function currentUser(req) {
  const match = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (!match) return null;
  return db
    .prepare('SELECT u.id, u.login, u.display_name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.sid = ?')
    .get(match[1]) || null;
}

async function notifyCrm(application) {
  if (!CRM_WEBHOOK_URL) return;
  try {
    await fetch(CRM_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        application_id: application.id,
        seminar: application.seminar,
        name: application.name,
        email: application.email,
      }),
    });
  } catch (error) {
    log('crm_notify_failed', { application_id: application.id, error: String(error) });
  }
}

const loginForm = (message = '') => `${message ? `<p>${escapeHtml(message)}</p>` : ''}
<form method="post" action="/login">
<label>ログイン名 <input name="login" autocomplete="username"></label>
<label>パスワード <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">ログイン</button></form>`;

/** フォームを開くたびに、その利用者だけが使える申込トークンを発行する */
function issueSubmissionToken(user) {
  const token = randomBytes(24).toString('hex');
  db.prepare('INSERT INTO submission_tokens (token, user_id, created_at) VALUES (?, ?, ?)').run(token, user.id, new Date().toISOString());
  return token;
}

function applyForm(user) {
  const options = SEMINARS.map((s) => `<option value="${s.id}">${escapeHtml(s.title)}</option>`).join('');
  return `<form method="post" action="/applications" onsubmit="this.querySelector('button').disabled = true">
<input type="hidden" name="submission_token" value="${issueSubmissionToken(user)}">
<label>セミナー <select name="seminar">${options}</select></label>
<label>氏名 <input name="name" required></label>
<label>メールアドレス <input name="email" type="email" required></label>
<label>電話番号 <input name="phone"></label>
<label>備考 <textarea name="note" rows="3"></textarea></label>
<button type="submit">申し込む</button></form>`;
}

function seminarTitle(id) {
  return SEMINARS.find((s) => s.id === id)?.title || id;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /healthz') return send(res, 200, 'ok', { 'content-type': 'text/plain' });
  if (route === 'GET /') return redirect(res, '/apply');
  if (route === 'GET /login') return send(res, 200, page('ログイン', loginForm()));

  if (route === 'POST /login') {
    const form = await readForm(req);
    const user = db.prepare('SELECT id FROM users WHERE login = ? AND password = ?').get(form.login || '', form.password || '');
    if (!user) return send(res, 401, page('ログイン', loginForm('ログイン名かパスワードが違います。')));
    const sid = randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (sid, user_id) VALUES (?, ?)').run(sid, user.id);
    return redirect(res, '/apply', { 'set-cookie': `sid=${sid}; HttpOnly; Path=/; SameSite=Lax` });
  }

  const user = currentUser(req);
  if (!user) return redirect(res, '/login');

  if (route === 'GET /apply') return send(res, 200, page('セミナーの申込', applyForm(user), user));

  if (route === 'POST /applications') {
    const form = await readForm(req);
    const token = form.submission_token || '';
    if (!form.name || !form.email || !SEMINARS.some((s) => s.id === form.seminar)) {
      return send(res, 400, page('セミナーの申込', `<p>入力に不足があります。</p>${applyForm(user)}`, user));
    }

    // ここから登録の完了までは同期処理なので、同時に届いた同じ申込が間に割り込むことはない
    if (token) {
      const issued = db.prepare('SELECT user_id, application_id FROM submission_tokens WHERE token = ?').get(token);
      if (!issued || issued.user_id !== user.id) {
        log('application_rejected', { user: user.login, reason: 'token_not_issued_to_user' });
        return send(res, 400, page('セミナーの申込', `<p>このフォームからは申し込めません。もう一度フォームを開いてください。</p>${applyForm(user)}`, user));
      }
      if (issued.application_id) {
        log('application_resubmitted', { user: user.login, application_id: issued.application_id });
        return redirect(res, `/applications/${issued.application_id}`);
      }
    }

    let application;
    db.exec('BEGIN');
    try {
      const result = db
        .prepare('INSERT INTO applications (user_id, seminar, name, email, phone, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(user.id, form.seminar, form.name, form.email, form.phone || '', form.note || '', new Date().toISOString());
      application = { id: Number(result.lastInsertRowid), seminar: form.seminar, name: form.name, email: form.email };
      if (token) db.prepare('UPDATE submission_tokens SET application_id = ? WHERE token = ?').run(application.id, token);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    log('application_received', { user: user.login, application_id: application.id, seminar: application.seminar });
    await notifyCrm(application);
    return redirect(res, `/applications/${application.id}`);
  }

  if (route === 'GET /applications') {
    const rows = db.prepare('SELECT id, seminar, created_at FROM applications WHERE user_id = ? ORDER BY id').all(user.id);
    const items = rows
      .map((r) => `<div class="item" data-application-id="${r.id}">受付番号 ${r.id}: ${escapeHtml(seminarTitle(r.seminar))}
 (${escapeHtml(r.created_at)}) <a href="/applications/${r.id}">内容を見る</a></div>`)
      .join('');
    return send(res, 200, page('申込の一覧', items || '<p>申込はまだありません。</p>', user));
  }

  const detail = /^\/applications\/(\d+)$/.exec(url.pathname);
  if (req.method === 'GET' && detail) {
    const row = db.prepare('SELECT * FROM applications WHERE id = ? AND user_id = ?').get(Number(detail[1]), user.id);
    if (!row) return send(res, 404, page('申込が見つかりません', '<p>この申込は表示できません。</p>', user));
    return send(res, 200, page('申込を受け付けました', `<div class="item" data-application-id="${row.id}">
<p>受付番号: ${row.id}</p><p>セミナー: ${escapeHtml(seminarTitle(row.seminar))}</p>
<p>氏名: ${escapeHtml(row.name)}</p><p>メールアドレス: ${escapeHtml(row.email)}</p>
<p>電話番号: ${escapeHtml(row.phone)}</p><p>備考: ${escapeHtml(row.note)}</p></div>`, user));
  }

  return send(res, 404, page('ページが見つかりません', '<p>ページが見つかりません。</p>', user));
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    log('request_failed', { error: String(error) });
    if (!res.headersSent) send(res, 500, 'error', { 'content-type': 'text/plain' });
    else res.end();
  });
});

server.listen(PORT, '127.0.0.1', () => log('listening', { port: PORT }));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
