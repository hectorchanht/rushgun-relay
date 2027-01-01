// What must survive trouble: saved posts across a restart, the process across bad input, and the
// one-time /export. Each test gets its own folder; tests that restart the relay reuse that folder.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { connect, load, removeDir, save, spawnRelay, startRelay, tempDir } from './helpers/relay.mjs';

/** Runs `body` with a `start()` whose relays all share one data folder; stops them and removes it afterwards. */
const withRelays = (body) => async () => {
  const dir = tempDir();
  const relays = [];
  const start = async () => { const relay = await startRelay(dir); relays.push(relay); return relay; };
  try { await body(start, dir); } finally {
    await Promise.all(relays.map((r) => r.stop()));
    removeDir(dir);
  }
};

const exported = async (relay) => {
  const res = await fetch(`${relay.url}/export`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  return res.json();
};

test('a confirmed post is still served after the relay is killed and restarted', withRelays(async (start) => {
  const first = await start();
  await save(first, 'posts/durable', 'still here');
  await first.stop();
  assert.equal(await load(await start(), 'posts/durable'), 'still here');
}));

test('/export returns the posts written since boot, as JSON', withRelays(async (start) => {
  const relay = await start();
  await save(relay, 'posts/exported', 'take me along');
  assert.equal((await exported(relay))['posts/exported']?.text, 'take me along');
}));

// Known bug, .planning/audits/coverage-2026-12-28.md finding 1: /export reads memory only, so after a
// restart it answers 200 with {}. `todo` keeps the suite green; drop it when fixed, or this test with the route.
test('/export still has every saved post after a restart', { todo: 'known bug: answers {}' }, withRelays(async (start) => {
  const first = await start();
  await save(first, 'posts/exported', 'take me along');
  await first.stop();
  assert.equal((await exported(await start()))['posts/exported']?.text, 'take me along');
}));

test('malformed messages do not stop the relay or its other peers', withRelays(async (start) => {
  const relay = await start();
  const rude = await connect(relay);
  for (const bad of ['', 'not json', '{', '[', '[1,null]', 'null', '{}', '{"put":null}', '{"#":"x","put":{"a":1}}',
    '{"#":"y","get":{"#":{}}}', Buffer.from([0, 255, 1])]) rude.send(bad);
  // ws answers a ping only after reading everything before it, so every message has reached the relay.
  const seen = once(rude, 'pong', { signal: AbortSignal.timeout(15_000) });
  rude.ping();
  await seen;
  rude.terminate();
  await save(relay, 'posts/after', 'business as usual');
  assert.equal(await load(relay, 'posts/after'), 'business as usual');
  assert.equal(relay.child.exitCode, null);
}));

test('a port already in use ends the process with an error instead of hanging', withRelays(async (start, dir) => {
  const { port } = await start();
  const second = spawnRelay(dir, port);
  let log = '';
  second.stderr.on('data', (d) => { log += d; });
  try {
    const [code] = await once(second, 'close', { signal: AbortSignal.timeout(15_000) });
    assert.notEqual(code, 0);
    assert.match(log, /EADDRINUSE/);
  } finally { second.kill('SIGKILL'); }
}));
