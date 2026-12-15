# Third-party notices

The desktop and mobile clients include JavaScript dependency notices under resources/licenses. The dependency-licenses.json file records their versions and licenses. Inter and Noto Sans SC fonts use the SIL Open Font License. The desktop and mobile Lucide artwork license is in resources/LICENSE-lucide.txt.

The Android mobile and Android TV clients bundle native dependency notices in android-native.txt and tv-native.txt, respectively.

The TVBox compatibility interfaces reference FongMi/TV, `fongmi` branch commit `cdc311120b03c310f8b475ae89108b6e178a052d`, under the Apache License 2.0. The TV JavaScript runtime bundles QuickJS and quickjs-emscripten 0.32.0 (MIT), CryptoJS 4.2.0 (MIT), and the shared DOM compatibility dependencies. Their complete notices are included in `tvbox-js/legal/runtime-licenses.txt` and the application About screen.

The shared pinyin initials dictionary is generated from pinyin-pro 3.29.5, Copyright (c) 2022-present zh-lx, MIT License. The license file is named LICENSE-pinyin-pro.txt. The title vocabulary contains public catalogue names used only to resolve search queries. Displayed metadata is retrieved from its upstream provider.

The desktop, mobile and Android TV danmu implementations incorporate code from `huangxd-/danmu_api` (https://github.com/huangxd-/danmu_api) under the GNU Affero General Public License v3.0 (AGPL-3.0). PandaTv extracts and modifies the matching, platform source adapters, segment parsers and comment filtering under `src/main/danmu/`. These modifications were first published in the project source on December 2, 2026. The mobile build uses the same service with the mobile transport and codec in `src/mobile/`. The full AGPL-3.0 text is in resources/licenses/AGPL-3.0.txt.

The corresponding PandaTv source and build instructions for a distributed binary are in the source archive attached to the same tagged release at https://github.com/7788dev/PandaTv/releases. The tag identifies the release source. For a package reused from an earlier release, use the source archive from the release that first published that package version.
