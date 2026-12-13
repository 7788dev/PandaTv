# GitHub 云端构建与发布

仓库为 `7788dev/PandaTv`。工作流使用 GitHub 托管的 Windows、Ubuntu 和 macOS 机器，无需开发电脑在线。配置提交并推送到默认分支后生效。

## 平时提交（质量门槛 CI）

推送 `master` 或提交 Pull Request 自动运行 [CI](../.github/workflows/ci.yml)，按变更路径只触发受影响平台（纯文档提交直接跳过构建），全部复用唯一的[构建流程](../.github/workflows/build.yml)（`test-profile: ci`）：

- 桌面端（Windows / Linux / macOS）并行执行：Ubuntu runner 运行 TypeScript、规则参数、移动端前端打包（`npm run build:mobile`）、单元测试和发布脚本；Windows、Ubuntu 与 Apple（`macos-26-intel`）runner 分别打包 NSIS `.exe`、Linux `.AppImage` + `.deb`（启用 `XZ_DEFAULTS=-T0` 多核并行压缩）与 macOS `.dmg`（`mac.identity: "-"` ad-hoc 签名、`ULFO` 压缩；平时 CI 仅构建 `arm64` DMG，发版或手动勾选 `all-mac-archs` 时同时构建 `arm64` + `x64`），先校验 `codesign` 与 `_CodeSignature/CodeResources`，再核验 asar，并在编译后的 Electron 应用中运行离线交互、弹幕与远程更新回归（Windows 以 `--workers=2` 并行运行完整 36 项离线 E2E，Linux / macOS 运行核心冒烟验证）。所有任务均使用稀疏检出跳过 `docs/` 历史大文件（TV 仅保留黄金用例所需的 `docs/evidence/manifest-*.m3u8`），Electron 与 electron-builder 缓存按精确版本号绑定，跨发版迭代不失效。macOS 包未使用 Developer ID 证书，也未公证；ad-hoc 签名保证包结构完整，首次启动仍可能需要清理隔离属性。
- Android 手机 / 平板（`android/`）：先运行 `npm run build:mobile` 打包统一 React 移动端前端并注入 `android/app/src/main/assets/web/`，再在 JDK 21 + Android SDK 37 环境下执行 `testDebugUnitTest`、`lintRelease`（`NewApi` 致命检查，保持 `minSdk = 24`）与 `assembleRelease`，并校验 APK 内的 `assets/web/index.html`、默认线路清单、原生/JavaScript 依赖许可。
- iPhone & iPad 通用包（`ios/`）：在 [build.yml](../.github/workflows/build.yml) 中使用独立的 `macos-26` ARM runner，与桌面 macOS 构建并行。先运行 `npm run build:mobile` 并将产物复制至 `ios/App/WebBundle/`；[原生验证脚本](../ios/ci/test.sh) 准备本机 HTTPS 服务、生成 Xcode 工程。模拟器模式只编译一次测试产物，再预启动每个可用 iOS 主版本的 iPhone 和 iPad，执行完整 `PandaTests`，验证原生方向、代理、实际媒体解码及生产前端启动与布局。HTTPS 用例通过生产代理连接本机 TLS 服务，模拟器只信任本次运行的测试 CA，仍保留正常的证书和域名校验；测试密钥不进入 app 或诊断附件。启动和测试有明确时限，失败立即停止，保留 XCTest 结果与日志，关闭额外的全量系统诊断收集，避免失败后继续等待数分钟。手动触发 CI 时可选择 `unit`，使用同一 HTTPS 夹具执行 macOS 原生 `PandaCoreTests`，包括真实 TLS 代理认证。仅 macOS 测试目标将临时 CA 公钥证书用作本机测试域名的信任锚，沿用 URLSession 的域名和证书校验。编译与执行分别限时 3 分钟，并分别保存日志。测试通过后才编译并校验兼容 iOS / iPadOS 15.0+（`UIDeviceFamily = [1, 2]`）的未签名 arm64 真机 IPA（`Panda-iOS-<版本>-unsigned.ipa`）并上传。`none` 仍只检查 IPA 打包。
- Android TV（`tv/`）：先运行 `npm run build:tvbox` 构建随包的 QuickJS WASM host，再使用 JDK 21、从项目读取的 Gradle / Android SDK 版本、双端黄金向量一致性、单测、兼容性 lint、release APK。保持 `minSdk = 22`。
- 安装包上传到该次 Actions 运行的 Artifacts（`windows-dist`、`linux-dist`、`macos-dist`、`tv-dist`、`android-dist` 保留 14 天，`Panda-iOS-unsigned` 保留 30 天，测试诊断和截图保留 7 天）。自动 CI 的 APK 包标为 `-unsigned.apk`，仅供编译检查，不能作为正常安装包使用。

各端安装包校验会检查随包附带的 `play-sources.json` 与仓库中的清单一致。应用运行时从 jsDelivr 刷新清单，下载失败时使用本机缓存或随包清单。

云端安装依赖使用官方 npm、Google Maven、Maven Central 与 Gradle 分发服务。只在临时 runner 上调整镜像地址，不修改仓库的本机镜像配置；npm 版本和 integrity 校验值沿用锁文件。

## 手动获取新包

GitHub → Actions → **CI** → **Run workflow**，选择分支，可按需勾选单个或多个平台、`all-mac-archs`、`ios-test-mode`（`unit` / `simulator` / `none`）以及 **signed-tv** / **signed-android** 使用发行签名。成功后下载 `windows-dist`、`linux-dist`、`macos-dist`、`android-dist`、`tv-dist` 和 `Panda-iOS-unsigned`。iOS / iPadOS IPA 需自签后侧载安装到 iPhone / iPad。

等价命令（在已有新代码的分支上）：

```powershell
gh workflow run ci.yml --ref feat/mobile-unified-client
gh run list --workflow ci.yml
gh run watch <run-id> --exit-status
gh run download <run-id> --dir release/cloud
```

## 正式发版

1. 只修改根目录的 [`versions.json`](../versions.json)：`desktop`、`android`、`tv`、`ios` 各自定义版本号，Android TV 和 Android 手机 / 平板同时维护 `versionCode`，iOS 维护 `buildNumber`。Gradle 工程直接读取该文件；`npm run versions:sync` 会将桌面镜像版本写入 `package.json`、`package-lock.json`，并将 iOS 版本写入 `ios/project.yml`。`npm run build` / `npm run build:mobile` / `npm run dev` 会自动先同步。各端版本独立，发布标签跟随桌面版本。
2. 提交、推送代码，等待该提交的 CI 通过。
3. 为已验收的提交创建并推送与新桌面版本对应的标签：

   ```powershell
   $releaseVersion = node -p "require('./versions.json').desktop.version"
   git tag -a "v$releaseVersion" -m "Panda $releaseVersion"
   if ($LASTEXITCODE -eq 0) { git push origin "v$releaseVersion" }
   ```

4. [Release 工作流](../.github/workflows/release.yml)定位为**正式发版打包**（`test-profile: release`）：
   - 桌面端在三平台重新编译并执行 asar 与核心冒烟验证；
   - Android TV、Android 手机 / 平板与 Universal iOS / iPadOS 根据上一个公开 Release 以来的源码、依赖和各端版本变化决定构建范围。仅提高桌面版本时，其他端已有对应安装包与 `SHA256SUMS.txt` 即可复用，发布时执行 `sha256sum --check --strict`。也可在 `workflow_dispatch` 勾选 `rebuild-tv` / `rebuild-android` / `rebuild-ios` 重新构建。iOS 打包校验 IPA 内的版本和构建号均与 `versions.json` 一致。
   - 最终由 `scripts/ci-release.mjs checksums` 核验全部八个安装包并生成新的 `SHA256SUMS.txt`，上传至草稿 Release 全部成功后公开。

Release 附件为：
- `Panda-<桌面版本>-Setup.exe`
- `Panda-<桌面版本>-linux-x86_64.AppImage`
- `Panda-<桌面版本>-linux-amd64.deb`
- `Panda-<桌面版本>-mac-arm64.dmg`
- `Panda-<桌面版本>-mac-x64.dmg`
- `Panda-TV-<TV版本>.apk`
- `Panda-Android-<Android版本>.apk`
- `Panda-iOS-<iOS版本>-unsigned.ipa`
- `SHA256SUMS.txt`

标签与源码版本不符、任一构建或检查失败、缺少签名密钥或缺少附件时均不能发布。先上传到草稿，全部上传成功后公开。已公开的版本不自动覆盖。

## Android 签名（TV 与移动端）

在仓库 **Settings → Secrets and variables → Actions** 配置以下 repository secrets；不得把值写入源码、日志、Issue 或附件：

| Secret | 内容 |
| --- | --- |
| `TV_KEYSTORE_BASE64` | 现有 `tv/.keystore/release.jks` 的完整 Base64 |
| `TV_STORE_PASSWORD` | 原 keystore 的 storePassword |
| `TV_KEY_ALIAS` | 原 keyAlias |
| `TV_KEY_PASSWORD` | 原 keyPassword |
| `ANDROID_KEYSTORE_BASE64`（可选） | 独立移动端签名 keystore（未配置时自动复用 `TV_*` 同一开发者密钥） |
| `ANDROID_STORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`（可选） | 对应移动端签名参数 |

TV 必须复用原密钥，工作流核对既有证书 SHA256 `d49e8eaee47712b2dac54444ef627d53fd2bf302ddc67ecdcbd3d8d695073fcd` 以保持覆盖升级能力。签名配置只存在于本次 runner，结束时清理，不上传到 artifact。普通自动 CI 不使用签名密钥，外部 fork PR 也不需要 secret。

## 验证边界

云端 CI 的 Electron 回归使用离线 fixture 检查 UI、布局与本地媒体控制；移动端与平板端通过编译后的 `dist-mobile/` 前端包结合轻量原生外壳单测（Android JUnit 4 `LocalProxyServerTest` + iOS XCTest `PandaShellTests`）与打包校验（APK `assets/web/` 与 IPA `UIDeviceFamily = [1, 2]` / `MinimumOSVersion = 15.0` / `WebBundle/index.html`）守门。TV 导航、焦点和播放分别用 [导航脚本](../scripts/verify-tv-navigation.py)、[动效脚本](../scripts/verify-tv-motion.py) 与 [播放切换脚本](../scripts/verify-tv-playback-transitions.py) 核验。

发布脚本测试为 `npm run test:release`。完整验证记录见 [CI 接入证据](evidence/ci-release.txt)。
