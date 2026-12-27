# 兔子洞 RabbitDen

**简体中文** | [English](https://github.com/jurischdonnaocag-creator/rabbitden/blob/main/README.en.md)

**一个配置一个洞，互不串门。**

在 Windows 和 macOS 上管理多个相互独立的 Claude Code 配置，并让它们使用你自己的代理线路。

> 独立开源项目，与 Anthropic 无隶属关系；文中的 Claude 仅用于说明兼容性。不提供代理服务、节点或账号。检查结果只反映本机状态，不保证任何第三方账号不受限制。请遵守你所使用服务的条款和当地法律。

![首页](docs/images/home.png)

## 功能

- **独立配置**：每个配置有自己的 Claude Code 数据目录，登录状态和会话互不混用，可以同时打开。
- **订阅导入**：分享链接、Base64、Clash YAML、sing-box JSON。没有导入的线路会逐条说明原因。
- **真实线路测试**：经所选线路实际发出请求，而不是只测端口。失败时不会改用直连。
- **分流规则**：按域名走代理、直连或阻止，支持导入导出。
- **环境检测**：每项都给出证据；关键项未通过时阻断连接或启动，并说明怎么处理。
- **本地优先**：没有遥测。线路和订阅用系统凭据（Windows 用户凭据或 macOS 钥匙串）加密保存，日志和导出的报告会脱敏。

支持 HTTP、SOCKS5、Shadowsocks、Trojan、VMess、VLESS 线路。

| 订阅导入报告 | 分流规则 |
| --- | --- |
| ![订阅](docs/images/subscriptions.png) | ![规则](docs/images/rules.png) |

## 下载与安装

支持 **64 位 Windows 10 / 11**，以及 **macOS 13 或更新版本**（Apple 芯片和 Intel 各有一个安装包，1.4.0 起；其中 **Apple 芯片版未实际测试**）。其他系统和架构不提供安装包。

**macOS**：下载 `RabbitDen-<版本>-mac-arm64.dmg`（M 系列芯片）或 `RabbitDen-<版本>-mac-x64.dmg`（Intel），打开后把 RabbitDen 拖进“应用程序”。安装包没有经过 Apple 公证，首次打开会被拦截：请先核对校验值，再到“系统设置 → 隐私与安全性”点“仍要打开”。更新版本后，系统可能会再次询问是否允许访问钥匙串。

**Windows**：

1. 从本仓库 Releases 下载 `RabbitDen-Setup-<版本>-x64.exe`，或免安装的 `RabbitDen-Portable-<版本>-x64.zip`。
2. 用同页的 `SHA256SUMS.txt` 核对：`Get-FileHash .\文件名 -Algorithm SHA256`。
3. 安装包没有代码签名，Windows 可能提示“未知发布者”。校验值不一致时请不要运行。

另外需要自行安装[官方 Claude Code](https://code.claude.com/docs/en/overview)，并准备自己的代理线路。

## 三步上手

1. **导入订阅**：在首页点“导入订阅”，粘贴 HTTPS 链接或配置内容，查看导入报告。
2. **测试线路**：在“线路”选择一条，点击“测试”，确认显示“经代理请求成功”。
3. **连接并启动**：在“配置”新建一个并选择项目目录，回到首页点“连接”，再点“启动 Claude Code”。首次使用先点“登录官方账号”。

## 使用边界

- 代理只作用于从本软件启动的 Claude Code；勾选“系统代理”后，也作用于遵循系统代理设置的程序。它不接管整机流量，不保证其他程序或 Claude Code 启动的子程序都走代理。
- 所选线路不可用时请求会失败，不会改用直连。你自己设为“直连”的域名除外。
- 所有配置共用当前选中的线路。配置隔离是目录级隔离，不是沙箱：Claude Code 仍以你的用户权限运行。
- 不修改 DNS、IPv6、防火墙、时区、语言或定位；不伪造设备信息。
- **没有 TUN 模式**：它会修改整机路由和 DNS，尚无实测条件，所以没有提供。
- 联网行为只有：更新订阅时访问你填写的地址；测试线路和环境检测时访问 `example.com`；打开文档时使用系统浏览器。

## 卸载与数据

卸载时会询问是否同时删除本机数据，**默认保留**你的线路、订阅、配置和 Claude Code 数据；静默卸载和升级始终保留。选择“是”会删除整个数据目录，无法撤销。免安装版直接删除程序文件夹即可，数据可从“设置 → 打开数据目录”找到后手动删除。项目目录始终不受影响。

只想清除某个配置的登录和会话时，用“配置”里的“重置”。设置会先导出到数据目录的 `profile-exports`；其中自行填写的密钥会原样保留。

## 常见问题

**提示“本地监听端口未通过”？** 端口被其他程序占用，请在“设置”换一个端口。

**线路测试失败但端口可达？** 说明服务器在线，但认证、加密方式或线路本身有问题。请按提示核对。

**软件崩溃后上不了网？** 重新打开一次，它会恢复崩溃前的系统代理设置。

**切换配置后，已打开的终端变了吗？** 不会。终端沿用启动时的配置，需要关闭后重新启动。

## 交流群

QQ 群：1139453598（兔子洞 RabbitDen）。欢迎交流用法、反馈问题。

<img src="docs/images/qq-group.png" alt="兔子洞 RabbitDen QQ 群二维码，群号 1139453598" width="240">

## 从源码构建

见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

本项目代码使用 [MIT 许可证](LICENSE)。安装包内另含未经修改的 sing-box，按 **GPL-3.0-or-later** 单独授权，许可证全文和对应源码随包安装在 `resources/bin`。详见 [NOTICE](NOTICE) 和 [第三方声明](THIRD-PARTY-NOTICES.md)。

---

## English summary

RabbitDen (兔子洞, "rabbit hole") is a Windows (x64) and macOS (Apple silicon and Intel) desktop tool that keeps multiple Claude Code configurations in separate directories and routes them through proxy nodes you supply. It imports subscriptions with a per-entry report, tests nodes with real proxied requests that never fall back to a direct connection, manages domain routing rules, and blocks launch when a critical local check fails. No telemetry, no bundled nodes or accounts, no TUN mode. The macOS builds are not notarized, and the Apple silicon build has not been tested on real hardware.

Independent project, not affiliated with Anthropic. Checks describe local state only and do not guarantee the status of any third-party account. MIT licensed; the bundled sing-box core is GPL-3.0-or-later.
