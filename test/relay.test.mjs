// The relay's one job: a post written by one browser reaches another.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { connect, get, put, receive, removeDir, startRelay, tempDir } from './helpers/relay.mjs';

let relay, dir;
before(async () => { dir = tempDir(); relay = await startRelay(dir); });
after(async () => { await relay?.stop(); removeDir(dir); });

test('health page answers', async () => {
  const res = await fetch(`${relay.url}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /relay is alive/);
});

test('a post from one peer reaches a peer that is already listening', async () => {
  const [writer, reader] = await Promise.all([connect(relay), connect(relay)]);
  try {
    const arrived = receive(reader, 'posts/live');
    reader.send(get('posts/live'));
    writer.send(put('posts/live', 'hello from the other tab'));
    assert.equal(await arrived, 'hello from the other tab');
  } finally { writer.terminate(); reader.terminate(); }
});

test('a peer that joins later is sent the post it asks for', async () => {
  const writer = await connect(relay);
  writer.send(put('posts/kept', 'written before you came'));
  const landed = receive(writer, 'posts/kept');
  writer.send(get('posts/kept'));
  await landed;
  writer.terminate();
  const late = await connect(relay);
  try {
    const arrived = receive(late, 'posts/kept');
    late.send(get('posts/kept'));
    assert.equal(await arrived, 'written before you came');
  } finally { late.terminate(); }
});
