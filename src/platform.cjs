'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const os = require('node:os');
const mac = require('./platform-mac.cjs');
const runFile = promisify(execFile);
const PS = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
async function ps(script, values = {}) {
  const encoded = Buffer.from("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Text.UTF8Encoding]::new($false);\n" + script, 'utf16le').toString('base64');
  const { stdout } = await runFile(PS, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024,
    env: { ...process.env, ...values }, encoding: 'utf8'
  });
  return JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
}
const READ_PROXY = `
$ErrorActionPreference='Stop'
$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings')
$r=@{}
foreach($n in @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL')) {
  $has=$k -and ($k.GetValueNames() -contains $n)
  $r[$n]=@{exists=[bool]$has;value=$null;kind='String'}
  if($has){$r[$n].value=$k.GetValue($n);$r[$n].kind=$k.GetValueKind($n).ToString()}
}
if($k){$k.Close()}
$r|ConvertTo-Json -Compress -Depth 5`;
const WRITE_PROXY = `
$ErrorActionPreference='Stop'
$v=$env:RABBITDEN_PROXY_VALUES|ConvertFrom-Json
$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings')
try {
 foreach($p in $v.PSObject.Properties){
  if($p.Name -notin @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL')){throw 'Unexpected registry value'}
  if($p.Value.exists){
   $kind=[Enum]::Parse([Microsoft.Win32.RegistryValueKind],[string]$p.Value.kind)
   $value=$p.Value.value
   if($kind -eq [Microsoft.Win32.RegistryValueKind]::DWord){$value=[int]$value}
   $k.SetValue($p.Name,$value,$kind)
  } else {$k.DeleteValue($p.Name,$false)}
 }
}finally{$k.Close()}
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class RabbitDenInternet { [DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h, int option, IntPtr buffer, int length); }'
[void][RabbitDenInternet]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)
[void][RabbitDenInternet]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)
'{"ok":true}'`;
const readProxy = async () => {
  if (process.platform !== 'win32') throw new Error('系统代理目前仅支持 Windows 和 macOS');
  return ps(READ_PROXY);
};
const writeProxy = values => ps(WRITE_PROXY, { RABBITDEN_PROXY_VALUES: JSON.stringify(values) });
class SystemProxy {
  constructor({ load, save, read = readProxy, write = writeProxy }) { this.load = load; this.save = save; this.read = read; this.write = write; }
  async enable(port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('代理端口无效');
    if (this.load()) throw new Error('存在待恢复的系统代理备份，请先断开连接');
    const before = await this.read();
    const owner = `127.0.0.1:${port}`;
    const applied = {
      ProxyServer: { exists: true, value: owner, kind: 'String' },
      ProxyOverride: { exists: true, value: '<local>;localhost;127.*;[::1]', kind: 'String' },
      AutoConfigURL: { exists: false, value: null, kind: 'String' },
      ProxyEnable: { exists: true, value: 1, kind: 'DWord' }
    };
    this.save({ before, owner, applied });
    await this.write(applied);
  }
  async restore() {
    const saved = this.load();
    if (!saved) return { restored: false, reason: 'no_backup' };
    const current = await this.read();
    const same = (a, b) => Boolean(a?.exists) === Boolean(b?.exists) && (!a?.exists || (a.kind === b.kind && a.value === b.value));
    // A new server is a new proxy owner. Its enable/PAC/bypass values form one configuration.
    if (!saved.applied || !same(current.ProxyServer, saved.applied.ProxyServer)) {
      this.save(null); return { restored: false, reason: 'changed_by_other_app' };
    }
    const changes = {}; let changedElsewhere = false;
    for (const name of ['ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL']) {
      if (same(current[name], saved.before[name])) continue;
      if (saved.applied && same(current[name], saved.applied[name])) changes[name] = saved.before[name];
      else changedElsewhere = true;
    }
    if (Object.keys(changes).length) await this.write(changes);
    this.save(null);
    return { restored: Object.keys(changes).length > 0, ...(changedElsewhere ? { reason: 'changed_by_other_app' } : {}) };
  }
}
// Stops only processes started from this exact executable, never another sing-box.
async function stopOrphans(executable) {
  if (process.platform === 'darwin') return mac.stopOrphans(executable);
  if (process.platform !== 'win32') return 0;
  const { count } = await ps(`
$ErrorActionPreference='Stop'
$name=[IO.Path]::GetFileNameWithoutExtension($env:RABBITDEN_ORPHAN)
$found=@(Get-Process -Name $name -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $env:RABBITDEN_ORPHAN})
foreach($p in $found){Stop-Process -Id $p.Id -Force;$p.WaitForExit(5000)|Out-Null}
@{count=$found.Count}|ConvertTo-Json -Compress`, { RABBITDEN_ORPHAN: executable });
  return count;
}
async function systemFacts() {
  if (process.platform === 'darwin') {
    const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
    const v6 = Object.values(os.networkInterfaces()).filter(list => list.some(a => a.family === 'IPv6' && !a.internal && !a.address.startsWith('fe80'))).length;
    return [{ id: 'timezone', name: '系统时区', detail: `${timeZone}（只读检测）` }, { id: 'culture', name: '系统语言', detail: `${locale}（只读检测）` },
      { id: 'ipv6', name: 'IPv6', detail: `活动 IPv6 接口数：${v6}；本工具不更改 IPv6 配置` }];
  }
  if (process.platform !== 'win32') return [];
  return ps(`
$ErrorActionPreference='Stop'
$r=@()
$r+=@{id='timezone';name='系统时区';status='pass';detail=[TimeZoneInfo]::Local.Id+'（只读检测）'}
$r+=@{id='culture';name='系统语言';status='pass';detail=[Globalization.CultureInfo]::CurrentCulture.Name+'（只读检测）'}
$v6=[Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()|Where-Object {$_.OperationalStatus -eq 'Up' -and $_.GetIPProperties().UnicastAddresses.Address.AddressFamily -contains 'InterNetworkV6'}
$r+=@{id='ipv6';name='IPv6';status='warn';detail='活动 IPv6 接口数：'+@($v6).Count+'；本工具不更改 IPv6 配置'}
ConvertTo-Json -InputObject @($r) -Compress -Depth 4`);
}
const createSystemProxy = options => process.platform === 'darwin' ? new mac.MacSystemProxy(options) : new SystemProxy(options);
module.exports = { createSystemProxy, SystemProxy, stopOrphans, systemFacts, readProxy };
