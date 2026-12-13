import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('issue --verify checks the three original byte streams before printing', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'shot-verify-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const manifest = await readFile(new URL('../examples/generated/manifest.json', import.meta.url));
  const inputs = {
    'manifest.json': manifest,
    'stdout.log': 'example last line\n',
    'stderr.log': '## Bundle\n\nЖурнал сборки\n',
  };
  const rows = [];
  for (const [name, value] of Object.entries(inputs)) {
    await writeFile(join(folder, name), value);
    rows.push(createHash('sha256').update(value).digest('hex') + '  ' + name);
  }
  const run = (...flags) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), 'issue', ...flags, folder],
      { encoding: 'utf8' },
    );
  const sums = join(folder, 'SHA256SUMS');
  await writeFile(sums, rows.join('\r\n'));
  const good = run('--verify');
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /Журнал сборки/);
  assert.match(good.stdout, /example last line/);
  const stopped = () => {
    const result = run('--verify');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /checksum/);
  };
  for (const [file, value] of Object.entries(inputs)) {
    await writeFile(join(folder, file), 'modified');
    stopped();
    await writeFile(join(folder, file), value);
  }
  await writeFile(sums, rows.slice(1).join('\n'));
  stopped();
  await writeFile(sums, [...rows, rows[1]].join('\n'));
  stopped();
  assert.equal(run().stdout, good.stdout);
});

test('repository example keeps matching digests after checkout', () => {
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const example = fileURLToPath(new URL('../examples/generated', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'issue', '--verify', example], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /## Expected behavior/);
});

test('issue reads completed files up to the byte limit in both modes', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'shot-size-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const source = new URL('../examples/generated/manifest.json', import.meta.url);
  const manifest = await readFile(source);
  const limit = 1024 * 1024 + 128;
  const inputs = {
    'manifest.json': manifest,
    'stdout.log': Buffer.alloc(limit, 32),
    'stderr.log': Buffer.alloc(0),
  };
  const rows = [];
  for (const [name, bytes] of Object.entries(inputs)) {
    await writeFile(join(folder, name), bytes);
    rows.push(createHash('sha256').update(bytes).digest('hex') + '  ' + name);
  }
  const sums = rows.join('\n') + '\n';
  await writeFile(join(folder, 'SHA256SUMS'), sums);
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const run = (args) =>
    spawnSync(process.execPath, [cli, 'issue', ...args, folder], { encoding: 'utf8' });
  for (const args of [[], ['--verify']]) {
    const ok = run(args);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /## Expected behavior/);
  }
  for (const [name, bytes] of Object.entries({
    SHA256SUMS: Buffer.alloc(8193, 32),
    'manifest.json': Buffer.concat([manifest, Buffer.alloc(256 * 1024 + 1 - manifest.length, 32)]),
    'stdout.log': Buffer.alloc(limit + 1, 32),
    'stderr.log': Buffer.alloc(limit + 1, 32),
  })) {
    await writeFile(join(folder, name), bytes);
    for (const args of [[], ['--verify']]) {
      const rejected = run(args);
      assert.equal(rejected.status, 2, name);
      assert.equal(rejected.stdout, '');
    }
    await writeFile(join(folder, name), name === 'SHA256SUMS' ? sums : inputs[name]);
  }
});
