// The relay's one job: a post written by one browser reaches another. Starts the real server.js on a free
// port, in a temp folder (gun writes radata/ to its working directory), and talks to it over real sockets.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws'; // comes with gun

const SERVER = fileURLToPath(new URL('../server.js', import.meta.url));
const TIMEOUT = 15_000;
let relay, dir, port;

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => resolve(p));
  });
});

before(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'rushgun-relay-'));
  port = await freePort();
  relay = spawn(process.execPath, [SERVER], { cwd: dir, env: { ...process.env, PORT: String(port) } });
  let log = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`relay did not start:\n${log}`)), TIMEOUT);
    const read = (d) => { log += d; if (log.includes(`listening on ${port}`)) { clearTimeout(timer); resolve(); } };
    relay.stdout.on('data', read);
    relay.stderr.on('data', read);
    relay.once('exit', (code) => { clearTimeout(timer); reject(new Error(`relay exited ${code}:\n${log}`)); });
  });
});

after(async () => {
  if (relay && relay.exitCode === null) {
    const gone = new Promise((r) => relay.once('exit', r));
    relay.kill('SIGKILL');
    await gone;
  }
  rmSync(dir, { recursive: true, force: true });
});

const connect = () => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/gun`);
  ws.once('open', () => resolve(ws));
  ws.once('error', reject);
});

/** Resolves with the first value of `soul.text` this peer is sent. */
const receive = (ws, soul) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`nothing arrived for ${soul}`)), TIMEOUT);
  ws.on('message', (raw) => {
    const text = String(raw);
    if (!text.startsWith('{') && !text.startsWith('[')) return;
    for (const m of [JSON.parse(text)].flat()) {
      const msg = typeof m === 'string' ? JSON.parse(m) : m;
      const value = msg?.put?.[soul]?.text;
      if (value !== undefined) { clearTimeout(timer); resolve(value); }
    }
  });
});

const get = (soul) => JSON.stringify({ '#': `get-${soul}-${Math.random()}`, get: { '#': soul } });
const put = (soul, text) => JSON.stringify({
  '#': `put-${soul}-${Math.random()}`,
  put: { [soul]: { _: { '#': soul, '>': { text: Date.now() } }, text } },
});

test('health page answers', async () => {
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /relay is alive/);
});

test('a post from one peer reaches a peer that is already listening', async () => {
  const [writer, reader] = await Promise.all([connect(), connect()]);
  try {
    const arrived = receive(reader, 'posts/live');
    reader.send(get('posts/live'));
    writer.send(put('posts/live', 'hello from the other tab'));
    assert.equal(await arrived, 'hello from the other tab');
  } finally { writer.terminate(); reader.terminate(); }
});

test('a peer that joins later is sent the post it asks for', async () => {
  const writer = await connect();
  writer.send(put('posts/kept', 'written before you came'));
  const landed = receive(writer, 'posts/kept');
  writer.send(get('posts/kept'));
  await landed;
  writer.terminate();
  const late = await connect();
  try {
    const arrived = receive(late, 'posts/kept');
    late.send(get('posts/kept'));
    assert.equal(await arrived, 'written before you came');
  } finally { late.terminate(); }
});
