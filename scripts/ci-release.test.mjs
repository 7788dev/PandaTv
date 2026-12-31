import { test } from 'node:test';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createPackage } from '@electron/asar';
import { metadata, propertyValue, prepareSigning, cleanSigning, packageNames, checksums, updateManifest } from './ci-release.mjs';
import { changedTargets, validateRelease, releaseImpact } from './changed-targets.mjs';
import { syncVersions, checkVersions, parseVersions } from './versions.mjs';

test('release checks cover shared consumers and allow an independent native release', () => {
  const base = JSON.parse(readFileSync('versions.json', 'utf8'));
  const head = structuredClone(base);
  head.releaseVersion = '9.0.0';
  const read = revision => JSON.stringify(revision === 'base' ? base : head);
  const shared = ['src/renderer/Player.tsx'];
  assert.throws(() => validateRelease(shared, read), /desktop.version[\s\S]*android.version[\s\S]*ios.version/);
  assert.deepEqual(releaseImpact(shared).tv, []);
  assert.deepEqual(releaseImpact(['src/mobile/updates.ts']).desktop, []);
  assert.equal(releaseImpact(['src/shared/playback-rules.ts']).tv.length, 1);
  assert.equal(releaseImpact(['android/app/src/test/java/AppTest.kt']).android.length, 0);
  head.android.version = '2.0.0';
  assert.throws(() => validateRelease(['android/app/src/main/MainActivity.kt'], read), /android.versionCode/);
  head.android.versionCode++;
  validateRelease(['android/app/src/main/MainActivity.kt'], read);
  head.summaries = { common: '🐼'.repeat(40), ipad: '平板更新' };
  assert.equal(parseVersions(read('head')).summaries.ipad, '平板更新');
  for (const value of ['🐼'.repeat(41), 'a\nb', '', null]) {
    head.summaries.common = value;
    assert.throws(() => parseVersions(read('head')), /summaries.common/);
  }
});

test('TV runtime releases are independent, but the shared spider implementation ships to all clients', () => {
  const base = JSON.parse(readFileSync('versions.json', 'utf8'));
  const next = structuredClone(base);
  const bump = version => version.replace(/\d+$/, patch => String(Number(patch) + 1));
  next.releaseVersion = bump(base.releaseVersion);
  next.tv.version = bump(base.tv.version);
  next.tv.versionCode++;
  const readVersionFile = revision => JSON.stringify(revision === 'base' ? base : next);
  const tvOnly = ['src/tvbox-runtime/runtime.ts', 'versions.json'];
  validateRelease(tvOnly, readVersionFile);
  assert.deepEqual(changedTargets(tvOnly, { readVersionFile }), { desktop: false, tv: true, android: false, ios: false });
  next.tv = base.tv;
  const shared = ['src/shared/local-spiders.ts', 'versions.json'];
  assert.throws(() => validateRelease(shared, readVersionFile), /tv\.version[\s\S]*tv\.versionCode/);
  assert.deepEqual(changedTargets(shared, { readVersionFile }), { desktop: true, tv: true, android: true, ios: true });
});

test('CI and release classification rebuild consumers of shared files', () => {
  const all = { desktop: true, tv: true, android: true, ios: true };
  const none = { desktop: false, tv: false, android: false, ios: false };
  assert.deepEqual(changedTargets(['src/contract/constants.ts']), all);
  assert.deepEqual(changedTargets(['src/main/adult.ts']), all);
  assert.deepEqual(changedTargets(['src/shared/playback-rules.ts']), all);
  assert.deepEqual(changedTargets(['src/shared/hls.ts']), all);
  for (const source of ['src/main/danmu/service.ts', 'src/main/danmu/sources/iqiyi.ts', 'src/mobile/danmu-http.ts',
    'src/mobile/danmu-codec.ts', 'src/shared/hash.ts']) assert.deepEqual(changedTargets([source]), all, source);
  assert.deepEqual(changedTargets(['src/shared/source-rules.ts']), all);
  assert.deepEqual(changedTargets(['src/shared/custom-route-address.ts']), all);
  assert.deepEqual(changedTargets(['scripts/local-source-rules.ts']), { ...none, desktop: true, tv: true });
  assert.deepEqual(changedTargets(['scripts/changed-targets.mjs']), all);
  assert.deepEqual(changedTargets(['LICENSE']), all);
  assert.deepEqual(changedTargets(['resources/third-party-sources.txt']), all);
  assert.deepEqual(changedTargets(['resources/drpy/official-routes.json']), all);
  for (const path of ['e2e/mobile.production.spec.ts', 'e2e/mobile-fixture.ts', 'e2e/global-setup.ts',
    'e2e/quality-performance.ts', 'e2e/quality-reporter.ts']) {
    assert.deepEqual(changedTargets([path]), { ...all, tv: false }, path);
  }
  assert.deepEqual(changedTargets(['android/app/build.gradle.kts']), { ...none, android: true });
  for (const source of JSON.parse(readFileSync('android/tvbox-runtime-sources.json', 'utf8'))) {
    const path = `tv/app/src/main/java/${source}`;
    assert.ok(existsSync(path), path);
    assert.deepEqual(changedTargets([path]), { ...none, tv: true, android: true });
  }
  assert.deepEqual(changedTargets(['package-lock.json']), all);
  assert.deepEqual(changedTargets(['scripts/install-xcodegen.sh']), { ...none, ios: true });
  assert.deepEqual(changedTargets(['scripts/ios-simulators.mjs']), { ...none, ios: true });
  assert.deepEqual(changedTargets(['scripts/ios-https-fixture.mjs']), { ...none, ios: true });
  assert.deepEqual(changedTargets(['README.md']), none);
  assert.deepEqual(changedTargets([]), all);
  assert.deepEqual(changedTargets([], { allowEmpty: true }), none);
});

test('a desktop-only version bump leaves existing mobile and TV packages eligible for reuse', () => {
  const paths = ['versions.json', 'package.json', 'package-lock.json'];
  const base = Object.fromEntries(paths.map(path => [path, JSON.parse(readFileSync(path, 'utf8'))]));
  const head = structuredClone(base);
  const nextDesktop = '9.0.0';
  head['versions.json'].desktop.version = nextDesktop;
  head['package.json'].version = nextDesktop;
  head['package-lock.json'].version = head['package-lock.json'].packages[''].version = nextDesktop;
  const readVersionFile = (revision, path) => JSON.stringify((revision === 'base' ? base : head)[path]);
  assert.deepEqual(changedTargets(paths, { readVersionFile }), { desktop: true, tv: false, android: false, ios: false });
  head['versions.json'].android.versionCode++;
  assert.deepEqual(changedTargets(paths, { readVersionFile }), { desktop: true, tv: false, android: true, ios: false });
  head['package-lock.json'].packages[''].dependencies.linkedom = '0.0.0';
  assert.deepEqual(changedTargets(paths, { readVersionFile }), { desktop: true, tv: true, android: true, ios: true });
});

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'panda-release-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('builds validate every version mirror before writing and leave synchronized files untouched', t => {
  const root = temporary(t);
  mkdirSync(join(root, 'ios'));
  writeFileSync(join(root, 'versions.json'), readFileSync('versions.json'));
  const pkg = join(root, 'package.json'), lock = join(root, 'package-lock.json'), ios = join(root, 'ios/project.yml');
  writeFileSync(pkg, '{}');
  writeFileSync(lock, '{"packages":{"":{}}}');
  writeFileSync(ios, 'MARKETING_VERSION: "0"\n');
  assert.throws(() => syncVersions(root), /CURRENT_PROJECT_VERSION/);
  assert.equal(readFileSync(pkg, 'utf8'), '{}');
  writeFileSync(ios, 'MARKETING_VERSION: "0"\nCURRENT_PROJECT_VERSION: "1"\n');
  syncVersions(root);
  assert.deepEqual(checkVersions(root), []);
  const mirrors = [pkg, lock, ios];
  for (const path of mirrors) utimesSync(path, 1000000000, 1000000000);
  syncVersions(root);
  for (const path of mirrors) assert.equal(statSync(path).mtimeMs, 1000000000000);
});

test('the ASAR gate rejects test and script directories on the packaging host', async t => {
  const root = temporary(t);
  const tree = join(root, 'package');
  mkdirSync(join(tree, 'resources'), { recursive: true });
  writeFileSync(join(tree, 'resources/search-titles.tsv'), '# Panda title index v1\n');
  writeFileSync(join(tree, 'resources/search-initials.json'), '{"version":1}');
  writeFileSync(join(tree, 'resources/play-sources.json'), readFileSync('resources/play-sources.json'));
  mkdirSync(join(tree, 'resources/licenses'));
  for (const path of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'resources/licenses/AGPL-3.0.txt', 'resources/third-party-sources.txt']) {
    writeFileSync(join(tree, path), readFileSync(path));
  }
  const inspect = async name => {
    const file = join(root, name + '.asar');
    await createPackage(tree, file);
    return spawnSync(process.execPath, ['scripts/asar-check.cjs', file], { encoding: 'utf8' });
  };
  assert.equal((await inspect('clean')).status, 0);
  for (const directory of ['tests', 'scripts']) {
    mkdirSync(join(tree, directory));
    writeFileSync(join(tree, directory, 'sample.txt'), 'sample');
  }
  const rejected = await inspect('extra');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /\/tests\/sample\.txt/);
  assert.match(rejected.stderr, /\/scripts\/sample\.txt/);
  writeFileSync(join(tree, 'resources/play-sources.json'), '{"sources":[]}');
  const bundled = await inspect('bundled-sources');
  assert.equal(bundled.status, 1);
  assert.match(bundled.stderr, /Missing or invalid bundled default source manifest/);
});

test('metadata matches independent desktop, TV, Android and iOS versions and the release tag', () => {
  const values = metadata(resolve('.'));
  assert.ok(values.tv_version_code);
  assert.ok(values.android_version_code);
  assert.ok(values.ios_build_number);
  assert.ok(values.gradle_version);
  assert.match(values.electron_version, /^\d+\.\d+\.\d+/);
  assert.match(values.electron_builder_version, /^\d+\.\d+\.\d+/);
  assert.match(values.android_version, /^\d+\.\d+\.\d+$/);
  assert.match(values.ios_version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(metadata(resolve('.'), `v${values.release_version}`), values);
  assert.throws(() => metadata(resolve('.'), 'v0.0.0'), /Release tag must be/);
  assert.throws(() => metadata(resolve('.'), 'v1.2.3; echo unsafe'), /Release tag must be/);
});

test('signing requires all secrets and rejects malformed base64 without creating files', t => {
  const directory = temporary(t);
  const environment = { TV_KEYSTORE_BASE64: 'bad!', TV_STORE_PASSWORD: 'store', TV_KEY_ALIAS: 'alias', TV_KEY_PASSWORD: 'key' };
  assert.throws(() => prepareSigning(directory, {}), /four TV signing secrets/);
  assert.throws(() => prepareSigning(directory, environment), /invalid/);
  assert.deepEqual(readdirSync(directory), []);
});

test('signing properties preserve special characters and are cleaned after use for both tv and android', t => {
  const directory = temporary(t);
  const environment = { TV_KEYSTORE_BASE64: Buffer.from('test key').toString('base64'), TV_STORE_PASSWORD: ' leading:=!#\\\n中文', TV_KEY_ALIAS: 'panda', TV_KEY_PASSWORD: 'key' };
  prepareSigning(directory, environment, 'tv');
  assert.equal(readFileSync(join(directory, 'tv/.keystore/ci-release.jks'), 'utf8'), 'test key');
  assert.ok(readFileSync(join(directory, 'tv/keystore.properties'), 'utf8').includes(`storePassword=${propertyValue(environment.TV_STORE_PASSWORD)}\n`));
  assert.equal(propertyValue(' 中文\\\n'), '\\ \\u4e2d\\u6587\\\\\\n');
  cleanSigning(directory, 'tv');
  assert.equal(existsSync(join(directory, 'tv/keystore.properties')), false);
  assert.equal(existsSync(join(directory, 'tv/.keystore/ci-release.jks')), false);

  prepareSigning(directory, environment, 'android');
  assert.equal(readFileSync(join(directory, 'android/.keystore/ci-release.jks'), 'utf8'), 'test key');
  cleanSigning(directory, 'android');
  assert.equal(existsSync(join(directory, 'android/keystore.properties')), false);
  assert.equal(existsSync(join(directory, 'android/.keystore/ci-release.jks')), false);
});

test('preparing or cleaning CI signing never replaces a developer configuration', t => {
  const directory = temporary(t);
  mkdirSync(join(directory, 'tv'), { recursive: true });
  writeFileSync(join(directory, 'tv/keystore.properties'), 'storeFile=.keystore/release.jks\n');
  mkdirSync(join(directory, 'tv/.keystore'), { recursive: true });
  writeFileSync(join(directory, 'tv/.keystore/ci-release.jks'), 'existing key');
  const environment = { TV_KEYSTORE_BASE64: Buffer.from('new key').toString('base64'), TV_STORE_PASSWORD: 'store', TV_KEY_ALIAS: 'alias', TV_KEY_PASSWORD: 'key' };
  assert.throws(() => prepareSigning(directory, environment), /overwrite/);
  cleanSigning(directory);
  assert.equal(readFileSync(join(directory, 'tv/keystore.properties'), 'utf8'), 'storeFile=.keystore/release.jks\n');
  assert.equal(readFileSync(join(directory, 'tv/.keystore/ci-release.jks'), 'utf8'), 'existing key');
});

test('unsigned CI APKs cannot pass the release artifact gate', t => {
  const directory = temporary(t);
  const values = { desktop_version: '1.2.3', tv_version: '4.5.6', android_version: '1.2.3', ios_version: '7.8.9' };
  for (const name of packageNames(values, false)) writeFileSync(join(directory, name), 'test');
  assert.throws(() => checksums(directory, values), /signed TV APK/);
});

test('only publishes a manifest signed for the exact verified platform files', t => {
  const directory = temporary(t);
  const values = { desktop_version: '1.10.1', tv_version: '1.9.0', android_version: '2.3.4', ios_version: '1.1.9' };
  for (const name of packageNames(values)) writeFileSync(join(directory, name), 'test-' + name);
  checksums(directory, values);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const signer = data => sign('sha256', Buffer.from('Panda Release v1\n' + data), privateKey).toString('base64');
  assert.throws(() => updateManifest(directory, values, '', () => 'bad', spki), /signing key/);
  updateManifest(directory, values, '支持断点续传', signer, spki);
  const { payload, signature } = JSON.parse(readFileSync(join(directory, 'latest.json'), 'utf8'));
  assert.ok(verify('sha256', Buffer.from('Panda Release v1\n' + payload), publicKey, Buffer.from(signature, 'base64')));
  const release = JSON.parse(payload);
  assert.equal(release.assets.length, 8);
  assert.equal(release.body, '支持断点续传');
  assert.equal(release.assets[5].browser_download_url, 'https://github.com/7788dev/PandaTv/releases/download/v1.10.1/Panda-TV-1.9.0.apk');
  updateManifest(directory, { ...values, release_version: '2.0.0' }, '详细说明'.repeat(800), signer, spki, { common: '通用', tv: '电视' });
  const scoped = JSON.parse(JSON.parse(readFileSync(join(directory, 'latest.json'), 'utf8')).payload);
  assert.equal(scoped.tag_name, 'v2.0.0');
  assert.match(scoped.body, /<!-- panda-updates-v1 {"common":"通用","tv":"电视"} -->$/);
  assert.match(scoped.assets[0].browser_download_url, /v2\.0\.0\/Panda-1\.10\.1-Setup\.exe$/);
  writeFileSync(join(directory, release.assets[5].name), 'other bytes');
  assert.throws(() => updateManifest(directory, values, '', signer, spki), /packages changed/);
  const pin = JSON.parse(readFileSync('src/shared/update-key.json', 'utf8')).spki;
  assert.ok(readFileSync('tv/app/src/main/java/app/panda/tv/data/TvUpdates.kt', 'utf8').includes('"' + pin + '"'));
});

test('release requires all eight nonempty packages and hashes the exact bytes', t => {
  const directory = temporary(t);
  const values = { desktop_version: '1.2.3', tv_version: '4.5.6', android_version: '2.3.4', ios_version: '7.8.9' };
  const names = packageNames(values);
  const [windows, linuxAppImage, linuxDeb, macArm64, macX64, tv, android, ios] = names;
  assert.equal(android, 'Panda-Android-2.3.4.apk');
  assert.equal(ios, 'Panda-iOS-7.8.9-unsigned.ipa');
  assert.equal(linuxAppImage, 'Panda-1.2.3-linux-x86_64.AppImage');
  assert.equal(linuxDeb, 'Panda-1.2.3-linux-amd64.deb');
  assert.equal(macArm64, 'Panda-1.2.3-mac-arm64.dmg');
  assert.equal(macX64, 'Panda-1.2.3-mac-x64.dmg');
  for (const name of [windows, linuxAppImage, linuxDeb, macArm64, macX64, tv, android]) writeFileSync(join(directory, name), 'abc');
  assert.throws(() => checksums(directory, values), /unsigned iOS IPA/);
  const wrongIos = join(directory, 'Panda-iOS-7.8.8-unsigned.ipa');
  writeFileSync(wrongIos, 'hello');
  assert.throws(() => checksums(directory, values), /unsigned iOS IPA/);
  rmSync(wrongIos);
  writeFileSync(join(directory, ios), '');
  assert.throws(() => checksums(directory, values), { message: `Empty release artifact: ${ios}` });
  writeFileSync(join(directory, ios), 'hello');
  writeFileSync(join(directory, tv), '');
  assert.throws(() => checksums(directory, values), { message: `Empty release artifact: ${tv}` });
  writeFileSync(join(directory, tv), 'abc');
  const output = checksums(directory, values);
  assert.ok(output.includes(`ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${windows}\n`));
  assert.ok(output.includes(`ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${linuxAppImage}\n`));
  assert.ok(output.includes(`ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${macArm64}\n`));
  assert.ok(output.includes(`ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${android}\n`));
  assert.ok(output.includes(`2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824  ${ios}\n`));
  assert.equal(readFileSync(join(directory, 'SHA256SUMS.txt'), 'utf8'), output);
  assert.equal(checksums(directory, values), output);
});
