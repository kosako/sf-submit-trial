// 受入確認の共通の道具。製品を外から (HTTP 越しに) 動かして確かめる。
// 製品のコードを import しない。起動の方法は product.json に従う。
import { spawn } from 'node:child_process';
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const product = JSON.parse(readFileSync(path.join(ROOT, 'product.json'), 'utf8'));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitReady(url, child) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (hasExited(child)) {
      const reason = child.signalCode ?? `exit ${child.exitCode}`;
      throw new Error(`製品が起動直後に終了した (${reason})`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // まだ起動していない
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('製品が 10 秒以内に起動しなかった');
}

let sequence = 0;

/** 製品を新しい空のデータで起動する。env で追加の環境変数を渡せる。 */
export async function startApp({ env = {}, label = 'app' } = {}) {
  const port = await freePort();
  const workDir = mkdtempSync(path.join(tmpdir(), `${product.product}-`));
  const logDir = process.env.FACTORY_RUN_DIR ? path.join(process.env.FACTORY_RUN_DIR, 'app-logs') : workDir;
  mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `${label}-${process.pid}-${++sequence}.log`);

  const startEnv = {};
  for (const [key, value] of Object.entries(product.start.env || {})) {
    startEnv[key] = value.replace('{port}', String(port)).replace('{db}', path.join(workDir, 'app.db'));
  }
  const [command, ...args] = product.start.command;
  const launcher = process.env.FACTORY_APP_LAUNCHER;
  if (launcher !== undefined) chmodSync(workDir, 0o777);
  const cmd = [command === 'node' ? process.execPath : command, ...args];
  if (launcher !== undefined) cmd.unshift(launcher);
  const fd = openSync(logPath, 'a');
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd: ROOT,
    env: { ...process.env, ...startEnv, ...env },
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitReady(baseUrl + (product.start.ready_path || '/'), child);
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }

  return {
    baseUrl,
    logPath,
    /** 製品が標準出力と標準エラーに書いた内容 */
    readLog: () => readFileSync(logPath, 'utf8'),
    async stop() {
      if (hasExited(child)) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      await exited;
      clearTimeout(timer);
    },
  };
}

/** cookie を保つ利用者 1 人分のブラウザ代わり。リダイレクトは自動で追わない。 */
export function newClient(baseUrl) {
  let cookie = '';

  async function request(method, pathname, { form, headers = {} } = {}) {
    const res = await fetch(baseUrl + pathname, {
      method,
      redirect: 'manual',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...headers,
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }

  return {
    request,
    cookie: () => cookie,
    async login(login, password) {
      const res = await request('POST', '/login', { form: { login, password } });
      if (res.status !== 303) throw new Error(`ログインに失敗した (status ${res.status})`);
    },
    /** 申込フォームを送信する。fields には追加の項目も渡せる。 */
    submit: (fields) => request('POST', '/applications', { form: fields }),
    /** 自分の申込の受付番号の一覧 */
    async listApplicationIds() {
      const res = await request('GET', '/applications');
      return [...res.text.matchAll(/data-application-id="(\d+)"/g)].map((m) => m[1]);
    },
    view: (id) => request('GET', `/applications/${id}`),
  };
}

/** 申込の応答 (303) から受付番号を取り出す。取り出せなければ null。 */
export function applicationIdFrom(response) {
  const match = /^\/applications\/(\d+)$/.exec(response.location || '');
  return match ? match[1] : null;
}

/** 検証用の利用者 */
export const users = Object.fromEntries(product.demo_users.map((u) => [u.login, u]));
