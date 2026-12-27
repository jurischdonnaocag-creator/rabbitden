# RabbitDen 🐰

[简体中文](README.md) | **English**

**One profile, one burrow.** Keep several Claude Code setups fully apart on Windows and macOS, and route them through proxy nodes you supply.

> Independent open-source project, not affiliated with Anthropic; "Claude" is used only to describe compatibility. RabbitDen provides no proxy service, nodes or accounts. Its checks describe your local machine only and do not guarantee the status of any third-party account. Please follow the terms of the services you use and your local laws.

> **The app's interface is currently in Chinese only.** Feedback on an English interface is welcome in [Issues](https://github.com/jurischdonnaocag-creator/rabbitden/issues).

![Home screen: the rabbit is out of its burrow, so the connection is up](docs/images/home.png)

## Features

- **Separate profiles.** Each profile has its own Claude Code data directory, so logins and sessions never mix. Several can be open at once.
- **Subscription import.** Share links, Base64, Clash YAML and sing-box JSON. Every node that was not imported is listed with the reason.
- **Real node tests.** A test sends an actual request through the selected node instead of only checking the port, and never falls back to a direct connection.
- **Routing rules.** Proxy, direct or block by domain, with import and export.
- **Checks with evidence.** Each local check shows what it found. A failed critical check stops the connection or launch and explains what to do.
- **Local first.** No telemetry. Nodes and subscriptions are encrypted with your system credentials (Windows user credentials or the macOS keychain); logs and exported reports are redacted.

Supported nodes: HTTP, SOCKS5, Shadowsocks, Trojan, VMess and VLESS.

## Download

Get the latest version from [Releases](https://github.com/jurischdonnaocag-creator/rabbitden/releases/latest).

| System | File | Status |
| --- | --- | --- |
| Windows 10 / 11, 64-bit | `RabbitDen-Setup-<version>-x64.exe` or the portable `.zip` | Automated tests pass |
| macOS 13+, Intel | `RabbitDen-<version>-mac-x64.dmg` | Automated tests pass; launching through Terminal could not be verified automatically |
| macOS 13+, Apple silicon | `RabbitDen-<version>-mac-arm64.dmg` | **Not yet tested on real hardware** |

You also need the [official Claude Code](https://code.claude.com/docs/en/overview) and your own proxy node.

The builds are not signed with a paid certificate, so verify them against `SHA256SUMS.txt` first and do not run a file that does not match:

- **Windows:** `Get-FileHash .\<file> -Algorithm SHA256`. Windows may warn about an unknown publisher.
- **macOS:** `shasum -a 256 <file>`. The app is not notarized, so the first launch is blocked; allow it under System Settings → Privacy & Security → Open Anyway.

## Quick start

1. **Import a subscription** (导入订阅) from the home screen: paste an HTTPS link or the configuration text.
2. **Test a node** (测试) on the nodes page (线路).
3. **Create a profile** on the profiles page (配置), go back to the home screen, choose **Connect** (连接), then **Launch Claude Code** (启动 Claude Code). The first time, choose the official sign-in (登录官方账号).

When the rabbit is out of its burrow, you are connected.

## Limits

- The proxy applies to Claude Code started from RabbitDen and, if you turn on the system proxy, to programs that follow the system proxy setting. It does not capture all traffic; there is no TUN mode.
- All profiles share the currently selected node.
- Profiles are separate directories, not a sandbox: Claude Code still runs with your user's permissions.
- RabbitDen does not change DNS, IPv6, the firewall, time zone, language or location, and does not fake device information.
- It goes online only to update subscriptions you entered, to contact `example.com` for node tests and checks, and to open documentation in your browser.

## Building and contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) (Chinese). Report security issues privately through **Security → Report a vulnerability**, not in public issues.

## License

RabbitDen's code is under the [MIT License](LICENSE). The installers also include an unmodified copy of sing-box under **GPL-3.0-or-later**, with its license and source in `resources/bin`. See [NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
