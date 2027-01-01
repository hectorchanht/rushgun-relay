// Shared harness: runs the real server.js as a child process and talks to it over real sockets.
// gun writes radata/ to its working directory, so each relay runs in a folder the caller picks.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws'; // comes with gun

const SERVER = fileURLToPath(new URL('../../server.js', import.meta.url));
const TIMEOUT = 15_000;

export const tempDir = () => mkdtempSync(path.join(os.tmpdir(), 'rushgun-relay-'));
export const removeDir = (dir) => rmSync(dir, { recursive: true, force: true });

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

/** Starts server.js without waiting. Multicast is off, so test relays never trade posts with each other or the LAN. */
export const spawnRelay = (dir, port) =>
  spawn(process.execPath, [SERVER], { cwd: dir, env: { ...process.env, PORT: String(port), MULTICAST: 'false' } });

/** Resolves once the relay is listening, with its port, process and a `stop()` that kills it. */
export const startRelay = async (dir) => {
  const port = await freePort();
  const child = spawnRelay(dir, port);
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await gone;
  };
  let log = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`relay did not start:\n${log}`)), TIMEOUT);
      const read = (d) => { log += d; if (log.includes(`listening on ${port}`)) { clearTimeout(timer); resolve(); } };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`relay exited ${code}:\n${log}`)); });
    });
  } catch (err) { await stop(); throw err; }
  return { child, port, stop, url: `http://127.0.0.1:${port}` };
};

export const connect = ({ port }) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/gun`);
  ws.once('open', () => resolve(ws));
  ws.once('error', reject);
});

/** Resolves with the first defined value `pick` returns for a gun message sent to this peer. */
const waitFor = (ws, what, pick) => new Promise((resolve, reject) => {
  const done = (settle, value) => { clearTimeout(timer); ws.off('message', read); settle(value); };
  const timer = setTimeout(() => done(reject, new Error(`nothing arrived for ${what}`)), TIMEOUT);
  const read = (raw) => {
    const text = String(raw);
    if (!text.startsWith('{') && !text.startsWith('[')) return;
    for (const m of [JSON.parse(text)].flat()) {
      const value = pick(typeof m === 'string' ? JSON.parse(m) : m);
      if (value !== undefined) { done(resolve, value); return; }
    }
  };
  ws.on('message', read);
});

/** Resolves with the first value of `soul.text` this peer is sent. */
export const receive = (ws, soul) => waitFor(ws, soul, (msg) => msg?.put?.[soul]?.text);

export const get = (soul) => JSON.stringify({ '#': `get-${soul}-${Math.random()}`, get: { '#': soul } });
export const put = (soul, text, id = `put-${soul}-${Math.random()}`) => JSON.stringify({
  '#': id,
  put: { [soul]: { _: { '#': soul, '>': { text: Date.now() } }, text } },
});

/** Writes a post and resolves once the relay confirms it is on disk. */
export const save = async (relay, soul, text) => {
  const ws = await connect(relay);
  try {
    const id = `save-${soul}-${Math.random()}`;
    const acked = waitFor(ws, `the ack of ${soul}`, (msg) => (msg?.['@'] === id && (msg.ok || msg.err) ? msg : undefined));
    ws.send(put(soul, text, id));
    const { err } = await acked;
    if (err) throw new Error(`relay refused ${soul}: ${err}`);
  } finally { ws.terminate(); }
};

/** Asks for a post as a newly connected peer. */
export const load = async (relay, soul) => {
  const ws = await connect(relay);
  try {
    const arrived = receive(ws, soul);
    ws.send(get(soul));
    return await arrived;
  } finally { ws.terminate(); }
};
