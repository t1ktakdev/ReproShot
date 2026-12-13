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
