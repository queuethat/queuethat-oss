// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPkpass, type PassSigner } from './pkpass.ts';

// A throwaway CA signs a throwaway "Pass Type ID" certificate. openssl checks the output, so
// these tests prove Wallet's own rules (detached CMS, SHA-256, chain) without Apple certificates.
let dir: string;
let signer: PassSigner;
const sh = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'pkpass-'));
  sh(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-subj',
    '/CN=Test WWDR',
    '-days',
    '2',
  );
  sh(
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'leaf.key',
    '-out',
    'leaf.csr',
    '-subj',
    '/CN=Pass Type ID: pass.test',
  );
  sh(
    'x509',
    '-req',
    '-in',
    'leaf.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-out',
    'leaf.pem',
    '-days',
    '2',
  );
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  // leaf.key is PKCS#8 from req -nodes; the PKCS#1 form is covered by the second case.
  signer = {
    certificate: read('leaf.pem'),
    privateKey: read('leaf.key'),
    intermediates: [read('ca.pem')],
  };
});

async function build() {
  const bytes = await buildPkpass(
    { serialNumber: 's1' },
    { 'icon.png': Uint8Array.of(1, 2, 3) },
    signer,
  );
  const file = join(dir, 'out.pkpass');
  writeFileSync(file, bytes);
  const out = join(dir, 'x' + Math.random().toString(36).slice(2));
  execFileSync('unzip', ['-q', file, '-d', out]);
  return out;
}

describe('buildPkpass', () => {
  it('produces a zip with the files, a manifest and a signature openssl verifies', async () => {
    const out = await build();
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    expect(Object.keys(manifest).sort()).toEqual(['icon.png', 'pass.json']);
    expect(manifest['icon.png']).toBe('7037807198c22a7d2b0807371d763779a84fdfcf'); // sha1 of 01 02 03
    const verified = execFileSync(
      'openssl',
      [
        'smime',
        '-verify',
        '-binary',
        '-inform',
        'DER',
        '-in',
        join(out, 'signature'),
        '-content',
        join(out, 'manifest.json'),
        '-CAfile',
        join(dir, 'ca.pem'),
        '-purpose',
        'any',
        '-out',
        '/dev/null',
      ],
      { stdio: 'pipe' },
    );
    expect(verified).toBeDefined(); // a bad signature throws (non-zero exit)
  });

  it('fails verification when the manifest changes after signing', async () => {
    const out = await build();
    writeFileSync(join(out, 'manifest.json'), '{"pass.json":"00"}');
    expect(() =>
      execFileSync(
        'openssl',
        [
          'smime',
          '-verify',
          '-binary',
          '-inform',
          'DER',
          '-in',
          join(out, 'signature'),
          '-content',
          join(out, 'manifest.json'),
          '-CAfile',
          join(dir, 'ca.pem'),
          '-purpose',
          'any',
          '-out',
          '/dev/null',
        ],
        { stdio: 'pipe' },
      ),
    ).toThrow();
  });

  it('accepts a PKCS#1 (BEGIN RSA PRIVATE KEY) key', async () => {
    sh('rsa', '-in', 'leaf.key', '-traditional', '-out', 'leaf1.key');
    const pkcs1 = readFileSync(join(dir, 'leaf1.key'), 'utf8');
    expect(pkcs1).toContain('BEGIN RSA PRIVATE KEY');
    const bytes = await buildPkpass({}, {}, { ...signer, privateKey: pkcs1 });
    expect(bytes.length).toBeGreaterThan(500);
  });
});
