# Third-party notices

兔子洞 RabbitDen is an independently implemented desktop client for isolated CLI workspaces and local proxy management. It is not an official Anthropic product. The packaged runtime includes the following unmodified third-party software.

| Component | Pinned version | License | Upstream |
|---|---|---|---|
| Electron | 45.8.2 | MIT, plus Chromium and Node.js notices | https://github.com/electron/electron/releases/tag/v45.8.2 |
| yaml | 2.9.1 | ISC | https://github.com/eemeli/yaml |
| sing-box command-line core | 1.14.10 | GPL-3.0-or-later | https://github.com/SagerNet/sing-box/releases/tag/v1.14.10 |

Electron's LICENSE.electron.txt and LICENSES.chromium.html are distributed in the application installation directory. The yaml package's license accompanies that package inside resources/app.asar.

The official sing-box executable is distributed under resources/bin. Its copyright/license notice is resources/bin/LICENSE-sing-box.txt and the complete GPL v3 text is resources/bin/COPYING-GPL-3.0.txt. An archive of the corresponding upstream source for the pinned release is included alongside the executable as sing-box-1.14.10-source.tar.gz. Build instructions and dependency declarations are in that source archive. Upstream source is also available at https://github.com/SagerNet/sing-box/tree/v1.14.10. No changes were made to the core or its cryptographic implementation. The core executes as a separate child process using its documented configuration format.

Build-only dependencies include electron-builder 26.18.0 (MIT), pnpm 11.25.0 (MIT), and 7-Zip (LGPL, installed separately); those build tools are not shipped as part of the application runtime.
