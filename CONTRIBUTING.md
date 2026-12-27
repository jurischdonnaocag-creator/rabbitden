# 参与贡献

## 开发环境

需要 64 位 Windows、Node.js 22.16 或更新版本，以及 7-Zip。

```powershell
.\tools\setup.ps1
node --test test/*.test.cjs
node_modules\electron\dist\electron.exe .
.\build.ps1 -SkipSetup
```

`setup.ps1` 会下载固定版本的 Electron、sing-box 和打包工具；可执行内容均校验哈希。非 Windows 系统可以运行大部分测试；需要代理核心的测试会跳过，除非用 `RABBITDEN_TEST_CORE` 指定能运行它的程序。

## 约定

- 先写能复现问题的测试，再修改代码。
- 不要提交真实的节点、订阅、账号或 IP。示例请用 `example.com` 和 `203.0.113.0/24`。
- 失败必须明确提示：不静默丢弃数据，代理失败时不改用直连。
- 版本号只在 `package.json` 修改，并同步更新 `CHANGELOG.md` 顶部条目，新增 `docs/releases/v<版本>.md`。

## 不接受的功能

- 遥测或数据上报，内置节点、订阅或账号。
- 伪造硬件标识、定位或系统信息，以及为规避第三方服务的地区限制、账号限制或风控而做的功能。
