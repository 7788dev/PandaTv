import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkVersions, readVersions, syncVersions } from './versions.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const versionPattern = /^\d+\.\d+\.\d+$/;

export function metadata(directory, tag = '') {
  const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(directory, 'package-lock.json'), 'utf8'));
  const tvGradle = readFileSync(join(directory, 'tv/app/build.gradle.kts'), 'utf8');
  const wrapper = readFileSync(join(directory, 'tv/gradle/wrapper/gradle-wrapper.properties'), 'utf8');
  const versions = readVersions(directory);
  const match = (pattern, text, label) => {
    const value = text.match(pattern)?.[1];
    if (!value) throw new Error(`Missing ${label}`);
    return value;
  };
  const cleanVersion = (raw, label) => {
    const value = String(raw || '').trim().replace(/^[~^=v]+/, '');
    if (!value) throw new Error(`Missing ${label}`);
    return value;
  };
  const values = {
    desktop_version: versions.desktop.version,
    electron_version: cleanVersion(pkg.devDependencies?.electron, 'electron version'),
    electron_builder_version: cleanVersion(pkg.devDependencies?.['electron-builder'], 'electron-builder version'),
    tv_version: versions.tv.version,
    tv_version_code: String(versions.tv.versionCode),
    android_version: versions.android.version,
    android_version_code: String(versions.android.versionCode),
    ios_version: versions.ios.version,
    ios_build_number: String(versions.ios.buildNumber),
    compile_sdk: match(/compileSdk\s*=\s*(\d+)/, tvGradle, 'compileSdk'),
    build_tools: match(/buildToolsVersion\s*=\s*"([\d.]+)"/, tvGradle, 'buildToolsVersion'),
    gradle_version: match(/gradle-([\d.]+)-bin\.zip/, wrapper, 'Gradle version'),
  };
  // API 37+ SDK package IDs include the minor version (verified with sdkmanager --list).
  values.sdk_platform = `android-${values.compile_sdk}${Number(values.compile_sdk) >= 37 ? '.0' : ''}`;
  if (![values.desktop_version, values.tv_version, values.android_version, values.ios_version].every(version => versionPattern.test(version))) {
    throw new Error('Expected stable x.y.z desktop, TV, Android and iOS versions');
  }
  if (lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) throw new Error('package.json and package-lock.json versions differ');
  if (tag && tag !== `v${pkg.version}`) throw new Error(`Release tag must be v${pkg.version}; received ${tag}`);
  return values;
}

// java.util.Properties reads ISO-8859-1 and treats backslashes as escapes.
export function propertyValue(value) {
  return String(value).split('').map(character => {
    if (character === '\n') return '\\n';
    if (character === '\r') return '\\r';
    if (character === '\t') return '\\t';
    if ('\\ :=#!'.includes(character)) return '\\' + character;
    const code = character.charCodeAt(0);
    return code > 126 || code < 32 ? '\\u' + code.toString(16).padStart(4, '0') : character;
  }).join('');
}

export function prepareSigning(directory, environment, target = 'tv') {
  const subdir = target === 'android' ? 'android' : 'tv';
  const androidKeys = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_STORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];
  const tvKeys = ['TV_KEYSTORE_BASE64', 'TV_STORE_PASSWORD', 'TV_KEY_ALIAS', 'TV_KEY_PASSWORD'];
  const useAndroidSecrets = subdir === 'android' && androidKeys.every(key => Boolean(environment[key]));
  const keys = useAndroidSecrets ? androidKeys : tvKeys;
  if (keys.some(key => !environment[key])) {
    throw new Error(
      subdir === 'android'
        ? 'Android signing requires all four ANDROID_* or TV_* signing secrets'
        : 'All four TV signing secrets are required for a release',
    );
  }
  const [b64Key, storePassKey, aliasKey, keyPassKey] = keys;
  const properties = join(directory, `${subdir}/keystore.properties`);
  const keyFile = join(directory, `${subdir}/.keystore/ci-release.jks`);
  if (existsSync(properties) || existsSync(keyFile)) throw new Error('Refusing to overwrite existing signing files');
  const encoded = environment[b64Key].replace(/\s/g, '');
  const key = Buffer.from(encoded, 'base64');
  if (!key.length || key.toString('base64') !== encoded) throw new Error(`${b64Key} is invalid`);
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, key, { mode: 0o600, flag: 'wx' });
  const entries = {
    storeFile: '.keystore/ci-release.jks',
    storePassword: environment[storePassKey],
    keyAlias: environment[aliasKey],
    keyPassword: environment[keyPassKey],
  };
  writeFileSync(properties, Object.entries(entries).map(([key, value]) => `${key}=${propertyValue(value)}\n`).join(''), { mode: 0o600, flag: 'wx' });
}

export function cleanSigning(directory, target = 'tv') {
  const subdir = target === 'android' ? 'android' : 'tv';
  const properties = join(directory, `${subdir}/keystore.properties`);
  // Never delete an existing developer key or configuration, even after a failed prepare.
  if (existsSync(properties) && readFileSync(properties, 'utf8').startsWith('storeFile=.keystore/ci-release.jks\n')) {
    rmSync(properties);
    rmSync(join(directory, `${subdir}/.keystore/ci-release.jks`), { force: true });
  }
}

export function packageNames(values, signed = true) {
  return [
    `Panda-${values.desktop_version}-Setup.exe`,
    `Panda-${values.desktop_version}-linux-x86_64.AppImage`,
    `Panda-${values.desktop_version}-linux-amd64.deb`,
    `Panda-${values.desktop_version}-mac-arm64.dmg`,
    `Panda-${values.desktop_version}-mac-x64.dmg`,
    `Panda-TV-${values.tv_version}${signed ? '' : '-unsigned'}.apk`,
    `Panda-Android-${values.android_version}${signed ? '' : '-unsigned'}.apk`,
    `Panda-iOS-${values.ios_version}-unsigned.ipa`,
  ];
}

export function checksums(directory, values) {
  const expected = packageNames(values);
  const actual = readdirSync(directory).filter(name => name !== 'SHA256SUMS.txt').sort();
  if (JSON.stringify(actual) !== JSON.stringify([...expected].sort())) {
    throw new Error('A release must contain exactly the Windows, Linux, macOS, signed TV APK, signed Android APK and unsigned iOS IPA packages');
  }
  const lines = expected.map(name => {
    const data = readFileSync(join(directory, name));
    if (!data.length) throw new Error(`Empty release artifact: ${name}`);
    return `${createHash('sha256').update(data).digest('hex')}  ${name}\n`;
  }).join('');
  writeFileSync(join(directory, 'SHA256SUMS.txt'), lines);
  return lines;
}

export function releaseSummaries(versions) {
  return Object.fromEntries(Object.entries(versions).map(([platform, config]) => [platform, config.summary.join('\n')]));
}

function releaseDescription(notes) {
  return notes.replace(/(?:^|\r?\n)<!-- panda-summary:[^\r\n]* -->\s*$/, '').trimEnd();
}

// Keep the same per-platform text available on the Releases API fallback.
// Escape comment delimiters and replace our own footer on draft retries.
export function releaseBody(notes, summaries) {
  const body = releaseDescription(notes);
  const json = JSON.stringify(summaries).replaceAll('-', '\\u002d').replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
  return `${body}\n\n<!-- panda-summary:${json} -->\n`;
}

export function updateManifest(directory, values, notes, sign, spki, summaries) {
  const base = 'https://github.com/7788dev/PandaTv/releases';
  const tag = `v${values.desktop_version}`;
  const assets = packageNames(values).map(name => {
    const data = readFileSync(join(directory, name));
    const sha = createHash('sha256').update(data).digest('hex');
    return {
      name, size: data.length, state: 'uploaded', digest: `sha256:${sha}`,
      browser_download_url: `${base}/download/${tag}/${name}`,
    };
  });
  const sums = assets.map(asset => `${asset.digest.slice(7)}  ${asset.name}\n`).join('');
  if (sums !== readFileSync(join(directory, 'SHA256SUMS.txt'), 'utf8')) throw new Error('Release packages changed after verification');
  const payload = JSON.stringify({
    tag_name: tag, html_url: `${base}/tag/${tag}`, draft: false, prerelease: false,
    body: releaseDescription(notes).slice(0, 1800), summaries, assets,
  });
  const signature = sign(payload);
  const key = { key: Buffer.from(spki, 'base64'), type: 'spki', format: 'der' };
  if (!verify('sha256', Buffer.from('Panda Release v1\n' + payload), key, Buffer.from(signature, 'base64'))) {
    throw new Error('Manifest signing key does not match the public key embedded in Panda');
  }
  const envelope = JSON.stringify({ payload, signature });
  if (Buffer.byteLength(envelope) > 32768) throw new Error('Update manifest too large');
  writeFileSync(join(directory, 'latest.json'), envelope);
}

function main(command) {
  if (command === 'prepare') syncVersions(root);
  const values = metadata(root, process.env.PANDA_RELEASE_TAG || '');
  const output = join(root, '.tmp/ci-dist');
  switch (command) {
    case 'check-metadata': {
      const issues = checkVersions(root);
      if (issues.length) throw new Error(issues.join('\n'));
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''));
      console.log(JSON.stringify(values));
      break;
    }
    case 'prepare': {
      if (!process.env.GITHUB_ACTIONS) throw new Error('Registry preparation is limited to GitHub Actions');
      // Keep local mirrors intact; hosted runners use upstream registries with the same lockfile integrity hashes.
      const lockFile = join(root, 'package-lock.json');
      const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
      for (const item of Object.values(lock.packages)) {
        if (item.resolved?.startsWith('https://registry.npmmirror.com/')) item.resolved = item.resolved.replace('https://registry.npmmirror.com/', 'https://registry.npmjs.org/');
      }
      writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
      writeFileSync(join(root, '.npmrc'), 'registry=https://registry.npmjs.org/\n');
      for (const gradleSettings of ['tv/settings.gradle.kts', 'android/settings.gradle.kts']) {
        const settingsPath = join(root, gradleSettings);
        if (existsSync(settingsPath)) {
          writeFileSync(settingsPath, readFileSync(settingsPath, 'utf8').replace(/^.*maven\.aliyun\.com.*\r?\n/gm, ''));
        }
      }
      mkdirSync(join(root, '.tmp'), { recursive: true });
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''));
      console.log(JSON.stringify(values));
      break;
    }
    case 'prepare-signing':
      prepareSigning(root, process.env, 'tv');
      console.log('TV release signing files restored (credentials omitted)');
      break;
    case 'clean-signing':
      cleanSigning(root, 'tv');
      break;
    case 'prepare-signing-android':
      prepareSigning(root, process.env, 'android');
      console.log('Android mobile release signing files restored (credentials omitted)');
      break;
    case 'clean-signing-android':
      cleanSigning(root, 'android');
      break;
    case 'collect-windows': {
      const name = `Panda-${values.desktop_version}-Setup.exe`;
      mkdirSync(output, { recursive: true });
      copyFileSync(join(root, 'release', name), join(output, name));
      console.log(`Collected ${name}`);
      break;
    }
    case 'collect-linux': {
      mkdirSync(output, { recursive: true });
      const appImageCandidates = [
        `Panda-${values.desktop_version}-linux-x86_64.AppImage`,
        `Panda-${values.desktop_version}-linux-x64.AppImage`,
      ];
      const debCandidates = [
        `Panda-${values.desktop_version}-linux-amd64.deb`,
        `Panda-${values.desktop_version}-linux-x64.deb`,
      ];
      const appImageSrc = appImageCandidates.find(c => existsSync(join(root, 'release', c)));
      if (!appImageSrc) throw new Error(`Missing Linux AppImage package in release/ (${appImageCandidates.join(', ')})`);
      const appImageTarget = `Panda-${values.desktop_version}-linux-x86_64.AppImage`;
      copyFileSync(join(root, 'release', appImageSrc), join(output, appImageTarget));
      const debSrc = debCandidates.find(c => existsSync(join(root, 'release', c)));
      if (!debSrc) throw new Error(`Missing Linux deb package in release/ (${debCandidates.join(', ')})`);
      const debTarget = `Panda-${values.desktop_version}-linux-amd64.deb`;
      copyFileSync(join(root, 'release', debSrc), join(output, debTarget));
      console.log(`Collected ${appImageTarget}, ${debTarget}`);
      break;
    }
    case 'collect-macos': {
      mkdirSync(output, { recursive: true });
      const archFilter = process.env.PANDA_MAC_ARCH;
      const targets = archFilter
        ? [`Panda-${values.desktop_version}-mac-${archFilter}.dmg`]
        : [
            `Panda-${values.desktop_version}-mac-arm64.dmg`,
            `Panda-${values.desktop_version}-mac-x64.dmg`,
          ];
      for (const name of targets) {
        copyFileSync(join(root, 'release', name), join(output, name));
        console.log(`Collected ${name}`);
      }
      break;
    }
    case 'collect-tv': {
      const signed = process.env.PANDA_SIGNED_TV === 'true';
      const name = `Panda-TV-${values.tv_version}${signed ? '' : '-unsigned'}.apk`;
      const source = join(root, 'tv/app/build/outputs/apk/release', signed ? 'app-release.apk' : 'app-release-unsigned.apk');
      mkdirSync(output, { recursive: true });
      copyFileSync(source, join(output, name));
      console.log(`Collected ${name}`);
      break;
    }
    case 'collect-android': {
      const signed = process.env.PANDA_SIGNED_ANDROID === 'true';
      const name = `Panda-Android-${values.android_version}${signed ? '' : '-unsigned'}.apk`;
      const source = join(root, 'android/app/build/outputs/apk/release', signed ? 'app-release.apk' : 'app-release-unsigned.apk');
      mkdirSync(output, { recursive: true });
      copyFileSync(source, join(output, name));
      console.log(`Collected ${name}`);
      break;
    }
    case 'sign-updates': {
      const { spki } = JSON.parse(readFileSync(join(root, 'src/shared/update-key.json'), 'utf8'));
      const notes = readFileSync(join(root, '.tmp/release-notes.txt'), 'utf8');
      const summaries = releaseSummaries(readVersions(root));
      updateManifest(output, values, notes, payload => execFileSync('java', [join(root, 'scripts/SignUpdate.java')], {
        input: Buffer.from(payload), encoding: 'utf8',
      }), spki, summaries);
      writeFileSync(join(root, '.tmp/release-body.md'), releaseBody(notes, summaries));
      break;
    }
    case 'checksums':
      console.log(checksums(output, values));
      break;
    default:
      throw new Error(`Unknown CI release command: ${command}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv[2]);
