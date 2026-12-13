import { createHash } from 'node:crypto';
import { readdir, lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { issueBody } from './report.js';
import { Sanitizer } from './sanitize.js';
import { LOG_LIMIT, type Manifest } from './types.js';
export class IssueIntegrityError extends Error {}
async function boundedFile(file: string, limit: number, checksums?: string): Promise<string> {
  const initial = await lstat(file, { bigint: true });
  if (!initial.isFile() || initial.size > BigInt(limit))
    throw new Error('Capture contains an invalid, linked or oversized file.');
  const input = await open(file, 'r');
  let bytes: Buffer;
  try {
    const current = await input.stat({ bigint: true });
    if (
      !current.isFile() ||
      current.dev !== initial.dev ||
      current.ino !== initial.ino ||
      current.size !== initial.size
    )
      throw new Error('Capture file changed while opening.');
    // Read only the reported length plus one EOF probe, even if the file grows.
    const size = Number(current.size);
    const buffer = Buffer.alloc(size + 1);
    let used = 0;
    while (used <= size) {
      const { bytesRead } = await input.read(buffer, used, buffer.length - used, used);
      if (bytesRead === 0) break;
      used += bytesRead;
    }
    if (used !== size) throw new Error('Capture file changed while reading.');
    bytes = buffer.subarray(0, used);
  } finally {
    await input.close();
  }
  if (checksums !== undefined) {
    // Resolve only the three known inputs, never paths supplied by a checksum file.
    const suffix = '  ' + path.basename(file);
    const matches = checksums.split(/\r?\n/).filter((line) => line.endsWith(suffix));
    const expected = createHash('sha256').update(bytes).digest('hex') + suffix;
    if (matches.length !== 1 || matches[0] !== expected)
      throw new IssueIntegrityError('Invalid checksum for issue input.');
  }
  return bytes.toString('utf8');
}
function isManifest(m: unknown): m is Manifest {
  if (!m || typeof m !== 'object') return false;
  const v = m as Manifest;
  return (
    v.schemaVersion === 1 &&
    v.tool?.name === 'reproshot' &&
    Array.isArray(v.command?.argv) &&
    v.command.argv.every((x) => typeof x === 'string') &&
    typeof v.command.display === 'string' &&
    typeof v.result?.durationMs === 'number' &&
    !!v.environment?.runtimes &&
    typeof v.environment.cwd === 'string' &&
    !!v.git &&
    Array.isArray(v.git.notes) &&
    !!v.logs?.stdout &&
    !!v.logs.stderr &&
    typeof v.redaction?.detectedSecrets === 'number' &&
    !!v.score &&
    Array.isArray(v.files) &&
    v.files.every((x) => typeof x === 'string') &&
    Array.isArray(v.warnings) &&
    !!v.limits &&
    !!v.reproduction
  );
}
export async function readIssue(
  directory?: string,
  cwd = process.cwd(),
  verify = false,
): Promise<string> {
  let selected = directory ? path.resolve(cwd, directory) : null;
  if (!selected) {
    const root = path.join(cwd, '.reproshot');
    let entries;
    try {
      if (!(await lstat(root)).isDirectory()) throw new Error('Invalid capture root.');
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      throw new Error('No local captures. Run reproshot -- <command> first.');
    }
    for (const entry of entries
      .filter((e) => e.isDirectory() && /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}$/.test(e.name))
      .sort((a, b) => b.name.localeCompare(a.name))) {
      const candidate = path.join(root, entry.name);
      try {
        await boundedFile(path.join(candidate, 'SHA256SUMS'), 8192);
        selected = candidate;
        break;
      } catch {
        /* Skip incomplete bundles. */
      }
    }
    if (!selected) throw new Error('No completed local captures.');
  }
  if (!(await lstat(selected)).isDirectory())
    throw new Error('Capture directory must not be a symlink.');
  const sums = await boundedFile(path.join(selected, 'SHA256SUMS'), 8192);
  const checksums = verify ? sums : undefined;
  const parsed: unknown = JSON.parse(
    await boundedFile(path.join(selected, 'manifest.json'), 256 * 1024, checksums),
  );
  if (!isManifest(parsed))
    throw new Error('Unsupported or invalid manifest; expected schemaVersion 1.');
  const [stdout, stderr] = await Promise.all(
    ['stdout.log', 'stderr.log'].map((name) =>
      boundedFile(path.join(selected!, name), LOG_LIMIT + 128, checksums),
    ),
  );
  const body = issueBody(parsed, stdout!, stderr!);
  const sanitizer = new Sanitizer();
  sanitizer.discover(body);
  return sanitizer.sanitize(body);
}
