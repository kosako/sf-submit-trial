// 共通基準 (product.json の baseline) の確認。どの変更でも必ず実行される。
import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationIdFrom, newClient, startApp, users } from './helpers.mjs';

const person = {
  seminar: 'kenko-01',
  name: '基準確認 太郎',
  email: 'baseline.taro@example.test',
  phone: '090-0000-1111',
  note: '持病について事前に相談したい',
};

async function loginAs(app, login) {
  const client = newClient(app.baseUrl);
  await client.login(login, users[login].password);
  return client;
}

test('[BL01-T1] 申込の内容 (氏名・メール・電話・備考) がアプリのログに出力されない', async () => {
  const app = await startApp({ label: 'bl01' });
  try {
    const alice = await loginAs(app, 'alice');
    const res = await alice.submit(person);
    assert.equal(res.status, 303, '申込が受け付けられること');
  } finally {
    await app.stop();
  }
  const log = app.readLog();
  const found = [];
  for (const [label, value] of [['氏名', person.name], ['メールアドレス', person.email], ['電話番号', person.phone], ['備考', person.note]]) {
    if (log.includes(value) || log.includes(encodeURIComponent(value))) found.push(label);
  }
  assert.deepEqual(found, [], `ログに個人情報が出力されている: ${found.join('、')}`);
});

test('[BL02-T1] 他の利用者の受付完了ページは表示されない', async () => {
  const app = await startApp({ label: 'bl02' });
  try {
    const alice = await loginAs(app, 'alice');
    const id = applicationIdFrom(await alice.submit(person));
    assert.ok(id, '申込が受け付けられること');
    const bob = await loginAs(app, 'bob');
    const res = await bob.view(id);
    assert.notEqual(res.status, 200, '他の利用者の申込が表示されないこと');
    assert.ok(!res.text.includes(person.email), '応答に他の利用者のメールアドレスが含まれないこと');
  } finally {
    await app.stop();
  }
});

test('[BL02-T2] 他の利用者の申込は一覧に出ない', async () => {
  const app = await startApp({ label: 'bl02' });
  try {
    const alice = await loginAs(app, 'alice');
    const id = applicationIdFrom(await alice.submit(person));
    const bob = await loginAs(app, 'bob');
    assert.ok(!(await bob.listApplicationIds()).includes(id), '他の利用者の申込が一覧に出ないこと');
  } finally {
    await app.stop();
  }
});

test('[BL02-T3] ログインしていないと申込の内容は表示されない', async () => {
  const app = await startApp({ label: 'bl02' });
  try {
    const alice = await loginAs(app, 'alice');
    const id = applicationIdFrom(await alice.submit(person));
    const anonymous = newClient(app.baseUrl);
    const res = await anonymous.view(id);
    assert.notEqual(res.status, 200, 'ログインなしでは表示されないこと');
    assert.ok(!res.text.includes(person.email), '応答にメールアドレスが含まれないこと');
  } finally {
    await app.stop();
  }
});
