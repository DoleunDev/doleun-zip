import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SIGNATURE_PREFIX = 'untrusted comment: signature from tauri secret key\n';

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodeTauriSignature(signature) {
  if (typeof signature !== 'string') return null;
  const trimmed = signature.trim();
  if (!trimmed || trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    return null;
  }
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
  return decoded.startsWith(SIGNATURE_PREFIX) && decoded.includes('trusted comment:')
    ? decoded
    : null;
}

function isValidDownloadUrl(rawUrl, repo, tag, installer) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;

  const pathName = decodeURIComponent(url.pathname);
  const repoPath = `/${repo}`;
  if (url.hostname.toLowerCase() === 'api.github.com') {
    const prefix = `/repos${repoPath}/releases/assets/`;
    return (
      pathName.toLowerCase().startsWith(prefix.toLowerCase()) &&
      /^\d+$/.test(pathName.slice(prefix.length))
    );
  }
  if (url.hostname.toLowerCase() === 'github.com') {
    const expected = `${repoPath}/releases/download/${tag}/${installer}`;
    return pathName.toLowerCase() === expected.toLowerCase();
  }
  return false;
}

/**
 * 릴리스 산출물과 latest.json을 검증한다.
 * @param {{latestPath: string, bundleDir: string, version: string, tag: string, repo: string}} options
 */
export function verifyRelease({ latestPath, bundleDir, version, tag, repo }) {
  const errors = [];

  if (tag !== `v${version}`) {
    errors.push(`태그(${tag})가 버전(v${version})과 일치하지 않습니다.`);
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(latestPath, 'utf8'));
  } catch (error) {
    errors.push(`latest.json을 읽을 수 없습니다: ${latestPath} (${error.message})`);
    return { ok: false, errors };
  }
  if (!isObject(manifest)) {
    errors.push('latest.json의 최상위 값이 객체가 아닙니다.');
    return { ok: false, errors };
  }

  if (manifest.version !== version) {
    errors.push(
      `latest.json의 버전(${String(manifest.version)})이 기대 버전(${version})과 다릅니다.`,
    );
  }
  if (typeof manifest.notes !== 'string') {
    errors.push('latest.json의 notes가 문자열이 아닙니다.');
  }
  if (
    manifest.pub_date !== undefined &&
    (typeof manifest.pub_date !== 'string' || Number.isNaN(Date.parse(manifest.pub_date)))
  ) {
    errors.push('latest.json의 pub_date가 올바른 날짜 형식이 아닙니다.');
  }

  const platforms = isObject(manifest.platforms) ? manifest.platforms : null;
  if (!platforms) {
    errors.push('latest.json의 platforms가 객체가 아닙니다.');
  }

  let installer = null;
  let installerSignature = null;
  let bundleFiles = [];
  try {
    bundleFiles = readdirSync(bundleDir);
  } catch (error) {
    errors.push(`설치 파일 폴더를 읽을 수 없습니다: ${bundleDir} (${error.message})`);
  }
  const installers = bundleFiles.filter((name) => name.toLowerCase().endsWith('-setup.exe'));
  if (installers.length !== 1) {
    errors.push(
      `NSIS 설치 파일(-setup.exe)이 정확히 1개여야 하는데 ${installers.length}개입니다.`,
    );
  } else {
    installer = installers[0];
    if (!installer.includes(`_${version}_`) || !installer.includes('_x64-')) {
      errors.push(`설치 파일 이름(${installer})이 버전 ${version}의 Windows x64 이름과 다릅니다.`);
    }
    try {
      if (statSync(resolve(bundleDir, installer)).size === 0) {
        errors.push(`설치 파일이 비어 있습니다: ${installer}`);
      }
    } catch (error) {
      errors.push(`설치 파일을 확인할 수 없습니다: ${installer} (${error.message})`);
    }
    try {
      installerSignature = readFileSync(resolve(bundleDir, `${installer}.sig`), 'utf8').trim();
    } catch {
      errors.push(`설치 파일의 서명 파일(${installer}.sig)이 없습니다.`);
    }
  }

  if (installerSignature !== null && !decodeTauriSignature(installerSignature)) {
    errors.push('설치 파일의 .sig가 올바른 Tauri 서명이 아닙니다.');
  }

  if (platforms) {
    const windowsKeys = Object.keys(platforms).filter(
      (key) => key === 'windows-x86_64' || key === 'windows-x86_64-nsis',
    );
    if (windowsKeys.length === 0) {
      errors.push('latest.json에 windows-x86_64 플랫폼 항목이 없습니다.');
    }
    for (const key of windowsKeys) {
      const entry = platforms[key];
      if (!isObject(entry)) {
        errors.push(`latest.json의 ${key} 항목이 객체가 아닙니다.`);
        continue;
      }
      const signature = typeof entry.signature === 'string' ? entry.signature.trim() : '';
      if (!decodeTauriSignature(signature)) {
        errors.push(`latest.json의 ${key}.signature가 올바른 Tauri 서명이 아닙니다.`);
      }
      if (installerSignature !== null && signature !== installerSignature) {
        errors.push(`latest.json의 ${key}.signature가 설치 파일의 .sig와 다릅니다.`);
      }
      if (typeof entry.url !== 'string' || entry.url.length === 0) {
        errors.push(`latest.json의 ${key}.url이 비어 있습니다.`);
      } else if (installer && !isValidDownloadUrl(entry.url, repo, tag, installer)) {
        errors.push(
          `latest.json의 ${key}.url(${entry.url})이 ${repo} ${tag} 릴리스의 설치 파일 주소가 아닙니다.`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const result = {};
  const keys = {
    '--latest': 'latestPath',
    '--bundle-dir': 'bundleDir',
    '--version': 'version',
    '--tag': 'tag',
    '--repo': 'repo',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = keys[argv[i]];
    if (!key || i + 1 >= argv.length) {
      throw new Error(
        '사용법: node scripts/verify-release.mjs --latest <latest.json> --bundle-dir <nsis 폴더> --version <버전> --tag <태그> --repo <owner/repo>',
      );
    }
    result[key] = argv[i + 1];
    i += 1;
  }
  if (Object.keys(keys).some((flag) => !result[keys[flag]])) {
    throw new Error(
      '사용법: node scripts/verify-release.mjs --latest <latest.json> --bundle-dir <nsis 폴더> --version <버전> --tag <태그> --repo <owner/repo>',
    );
  }
  return result;
}

function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = verifyRelease(options);
    if (!result.ok) {
      console.error('릴리스 검증 실패:');
      for (const error of result.errors) console.error(`- ${error}`);
      process.exit(1);
    }
    console.log(`릴리스 검증 통과: ${options.repo} ${options.tag} (${options.version})`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
