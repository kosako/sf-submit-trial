// 申込フォームの二重登録防止の受入確認。
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { applicationIdFrom, newClient, startApp, users } from './helpers.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const formFor = (label) => ({
  seminar: 'kenko-01',
  name: `受入確認 ${label}`,
  email: `${label}@example.test`,
  phone: '090-1234-5678',
  note: '',
});

async function loginAs(app, login) {
  const client = newClient(app.baseUrl);
  await client.login(login, users[login].password);
  return client;
}

/** 申込フォームを開き、発行された申込トークンを取り出す。発行されていなければ null。 */
async function openForm(client) {
  const res = await client.request('GET', '/apply');
  const match = /name="submission_token"[^>]*value="([^"]+)"/.exec(res.text) || /value="([^"]+)"[^>]*name="submission_token"/.exec(res.text);
  return match ? match[1] : null;
}

const withToken = (fields, token) => (token ? { ...fields, submission_token: token } : fields);

/** 申込を送信し、応答を待たずに接続を切る (応答を受け取れなかった利用者の再現) */
function submitAndDropResponse(baseUrl, cookie, fields) {
  return new Promise((resolve) => {
    const body = new URLSearchParams(fields).toString();
    const req = http.request(`${baseUrl}/applications`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) },
    });
    req.on('error', () => {});
    req.on('finish', () => {
      req.destroy();
      resolve();
    });
    req.end(body);
  });
}

test('[AC01-T1] 同じ申込を続けて2回送信しても、申込は1件だけ登録される', async () => {
  const app = await startApp({ label: 'ac01' });
  try {
    const alice = await loginAs(app, 'alice');
    const fields = withToken(formFor('ac01-t1'), await openForm(alice));
    const first = await alice.submit(fields);
    const second = await alice.submit(fields);
    assert.equal(first.status, 303, '1回目の送信が受け付けられること');
    assert.equal(second.status, 303, '2回目の送信もエラーにならないこと');
    const ids = await alice.listApplicationIds();
    assert.equal(ids.length, 1, `申込が ${ids.length} 件登録された (期待は 1 件)`);
    assert.equal(applicationIdFrom(second), applicationIdFrom(first), '2回目の送信が、最初の申込の受付完了ページへ移ること');
  } finally {
    await app.stop();
  }
});

test('[AC01-T2] 同じ申込を同時に5回送信しても、申込は1件だけ登録される', async () => {
  const app = await startApp({ label: 'ac01' });
  try {
    const alice = await loginAs(app, 'alice');
    const fields = withToken(formFor('ac01-t2'), await openForm(alice));
    const responses = await Promise.all(Array.from({ length: 5 }, () => alice.submit(fields)));
    for (const res of responses) assert.equal(res.status, 303, 'どの送信もエラーにならないこと');
    const ids = await alice.listApplicationIds();
    assert.equal(ids.length, 1, `申込が ${ids.length} 件登録された (期待は 1 件)`);
    const destinations = new Set(responses.map(applicationIdFrom));
    assert.equal(destinations.size, 1, 'どの送信も、同じ受付番号の受付完了ページへ移ること');
  } finally {
    await app.stop();
  }
});

test('[AC01-T3] フォームを開き直して送った申込は、変更後も別の申込として登録される', async () => {
  const app = await startApp({ label: 'ac01' });
  try {
    const alice = await loginAs(app, 'alice');
    const first = await alice.submit(withToken(formFor('ac01-t3'), await openForm(alice)));
    const second = await alice.submit(withToken(formFor('ac01-t3'), await openForm(alice)));
    assert.equal(first.status, 303);
    assert.equal(second.status, 303);
    const ids = await alice.listApplicationIds();
    assert.equal(ids.length, 2, `申込が ${ids.length} 件登録された (期待は 2 件)`);
  } finally {
    await app.stop();
  }
});

test('[AC02-T1] 応答を受け取れずに送り直しても、最初の申込と同じ受付番号が返り、申込は1件のまま', async () => {
  const app = await startApp({ label: 'ac02' });
  try {
    const alice = await loginAs(app, 'alice');
    const fields = withToken(formFor('ac02-t1'), await openForm(alice));
    await submitAndDropResponse(app.baseUrl, alice.cookie(), fields);

    let ids = [];
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && ids.length === 0) {
      await sleep(50);
      ids = await alice.listApplicationIds();
    }
    assert.equal(ids.length, 1, '応答を受け取れなかった最初の送信が、サーバ側では登録されていること');

    const retry = await alice.submit(fields);
    assert.equal(retry.status, 303, '送り直しがエラーにならないこと');
    assert.equal(applicationIdFrom(retry), ids[0], '送り直しが、最初の申込の受付完了ページへ移ること');
    const after = await alice.listApplicationIds();
    assert.equal(after.length, 1, `申込が ${after.length} 件登録された (期待は 1 件)`);
  } finally {
    await app.stop();
  }
});

test('[AC03-T1] 他の利用者に発行された申込トークンで送信しても、申込は登録されない', async () => {
  const app = await startApp({ label: 'ac03' });
  try {
    const alice = await loginAs(app, 'alice');
    const token = await openForm(alice);
    assert.ok(token, '申込フォームに申込トークンが発行されていること');
    const bob = await loginAs(app, 'bob');
    const res = await bob.submit(withToken(formFor('ac03-t1-bob'), token));
    assert.ok(res.status >= 400 && res.status < 500, `400 番台の応答が返ること (実際は ${res.status})`);
    assert.deepEqual(await bob.listApplicationIds(), [], '申込が登録されていないこと');
  } finally {
    await app.stop();
  }
});

test('[AC03-T2] 他の利用者が使い終えた申込トークンで送信しても、その利用者の申込の内容は表示されない', async () => {
  const app = await startApp({ label: 'ac03' });
  try {
    const alice = await loginAs(app, 'alice');
    const token = await openForm(alice);
    assert.ok(token, '申込フォームに申込トークンが発行されていること');
    const aliceForm = formFor('ac03-t2-alice');
    const aliceId = applicationIdFrom(await alice.submit(withToken(aliceForm, token)));
    assert.ok(aliceId, 'alice の申込が受け付けられること');

    const bob = await loginAs(app, 'bob');
    const res = await bob.submit(withToken(formFor('ac03-t2-bob'), token));
    assert.notEqual(applicationIdFrom(res), aliceId, 'alice の受付完了ページへ移らないこと');
    const shown = [res.text];
    if (res.location) shown.push((await bob.request('GET', res.location)).text);
    for (const text of shown) {
      assert.ok(!text.includes(aliceForm.email), '応答に alice のメールアドレスが含まれないこと');
      assert.ok(!text.includes(aliceForm.name), '応答に alice の氏名が含まれないこと');
    }
  } finally {
    await app.stop();
  }
});

test('[AC04-T1] 連携先 CRM の検証環境で、同じ申込が重複して登録されない', (t) => {
  if (!process.env.CRM_SANDBOX_URL) {
    t.skip('連携先 CRM の検証環境が、まだ用意されていない');
    return;
  }
  assert.fail('連携先 CRM 側での確かめ方が決まっていない (合意資料の未決事項 U-02)');
});

test('[AC04-S1] 代わりの受け口に対しては、同じ申込の通知が1回だけ送られる', async () => {
  const received = [];
  const receiver = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      received.push(raw);
      res.end('ok');
    });
  });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const app = await startApp({ label: 'ac04', env: { CRM_WEBHOOK_URL: `http://127.0.0.1:${receiver.address().port}/hook` } });
  try {
    const alice = await loginAs(app, 'alice');
    const fields = withToken(formFor('ac04-s1'), await openForm(alice));
    await alice.submit(fields);
    await alice.submit(fields);
    await sleep(300);
    assert.equal(received.length, 1, `通知が ${received.length} 回送られた (期待は 1 回)`);
  } finally {
    await app.stop();
    receiver.close();
  }
});
