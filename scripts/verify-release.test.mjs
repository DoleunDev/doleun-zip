import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyRelease } from './verify-release.mjs';

const INSTALLER_NAME = 'Doleun_Zip_1.2.3_x64-setup.exe';
const SIGNATURE = Buffer.from(
  [
    'untrusted comment: signature from tauri secret key',
    'RWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    'trusted comment: timestamp:1700000000\tfile:Doleun_Zip_1.2.3_x64-setup.exe',
    'RWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    '',
  ].join('\n'),
).toString('base64');

const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createRelease({ latest = {}, platforms, signature = SIGNATURE } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'doleun-zip-release-'));
  dirs.push(root);
  const bundleDir = join(root, 'bundle');
  mkdirSync(bundleDir);
  writeFileSync(join(bundleDir, INSTALLER_NAME), 'installer');
  writeFileSync(join(bundleDir, `${INSTALLER_NAME}.sig`), signature);
  const latestPath = join(root, 'latest.json');
  const manifest = {
    version: '1.2.3',
    notes: '설치 파일입니다.',
    pub_date: '2026-12-25T00:00:00.000Z',
    platforms: platforms ?? {
      'windows-x86_64': {
        signature,
        url: 'https://api.github.com/repos/DoleunDev/doleun-zip/releases/assets/123',
      },
      'windows-x86_64-nsis': {
        signature,
        url: 'https://api.github.com/repos/DoleunDev/doleun-zip/releases/assets/123',
      },
    },
    ...latest,
  };
  writeFileSync(latestPath, JSON.stringify(manifest, null, 2));
  return { latestPath, bundleDir };
}

describe('verifyRelease', () => {
  const baseOptions = {
    version: '1.2.3',
    tag: 'v1.2.3',
    repo: 'DoleunDev/doleun-zip',
  };

  it('accepts a valid Windows NSIS release with latest.json and signature', () => {
    const { latestPath, bundleDir } = createRelease();

    expect(verifyRelease({ ...baseOptions, latestPath, bundleDir })).toEqual({
      ok: true,
      errors: [],
    });
  });

  it('accepts GitHub release download URLs with encoded names', () => {
    const { latestPath, bundleDir } = createRelease({
      platforms: {
        'windows-x86_64-nsis': {
          signature: SIGNATURE,
          url: `https://github.com/DoleunDev/doleun-zip/releases/download/v1.2.3/${INSTALLER_NAME}`,
        },
      },
    });

    expect(verifyRelease({ ...baseOptions, latestPath, bundleDir })).toEqual({
      ok: true,
      errors: [],
    });
  });

  it('rejects a tag or manifest version that does not match the app version', () => {
    const { latestPath, bundleDir } = createRelease({ latest: { version: '1.2.4' } });

    const result = verifyRelease({
      ...baseOptions,
      latestPath,
      bundleDir,
      tag: 'v0.0.1',
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining('버전(1.2.4)'));
    expect(result.errors).toContainEqual(expect.stringContaining('태그(v0.0.1)'));
  });

  it('rejects missing release artifacts', () => {
    const { latestPath, bundleDir } = createRelease();
    rmSync(join(bundleDir, `${INSTALLER_NAME}.sig`));

    const result = verifyRelease({ ...baseOptions, latestPath, bundleDir });

    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining('.sig'));
  });

  it('rejects a latest.json signature that differs from the installer signature', () => {
    const otherSignature = Buffer.from(
      `untrusted comment: signature from tauri secret key\nAAAA\ntrusted comment: timestamp:1\nBBBB\n`,
    ).toString('base64');
    const { latestPath, bundleDir } = createRelease();

    const manifest = JSON.parse(readFileSync(latestPath, 'utf8'));
    manifest.platforms['windows-x86_64'].signature = otherSignature;
    writeFileSync(latestPath, JSON.stringify(manifest));

    const result = verifyRelease({ ...baseOptions, latestPath, bundleDir });

    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining('windows-x86_64.signature'));
  });

  it('rejects malformed latest.json and download URLs from another release', () => {
    const { latestPath, bundleDir } = createRelease({
      platforms: {
        'windows-x86_64-nsis': {
          signature: SIGNATURE,
          url: 'https://example.com/Doleun_Zip_1.2.3_x64-setup.exe',
        },
      },
    });
    writeFileSync(latestPath, '{not json');

    let result = verifyRelease({ ...baseOptions, latestPath, bundleDir });
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining('latest.json을 읽을 수 없습니다'));

    const valid = createRelease({
      platforms: {
        'windows-x86_64-nsis': {
          signature: SIGNATURE,
          url: 'https://example.com/Doleun_Zip_1.2.3_x64-setup.exe',
        },
      },
    });
    result = verifyRelease({ ...baseOptions, ...valid });
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.stringContaining('설치 파일 주소가 아닙니다'));
  });

  it('exposes the verification result through the CLI exit code', () => {
    const valid = createRelease();
    const script = resolve('scripts/verify-release.mjs');
    const args = (options) => [
      script,
      '--latest',
      options.latestPath,
      '--bundle-dir',
      options.bundleDir,
      '--version',
      baseOptions.version,
      '--tag',
      baseOptions.tag,
      '--repo',
      baseOptions.repo,
    ];

    const pass = spawnSync(process.execPath, args(valid), { encoding: 'utf8' });
    expect(pass.status).toBe(0);

    rmSync(valid.bundleDir, { recursive: true, force: true });
    const fail = spawnSync(process.execPath, args(valid), { encoding: 'utf8' });
    expect(fail.status).toBe(1);
  });
});
