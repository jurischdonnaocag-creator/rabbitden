'use strict';
const fs = require('node:fs');
// Every running core keeps a config file here and removes it when it stops, so a
// file present at startup means the last run ended without cleaning up.
async function recover({ runtimeDir, hasProxyBackup, restoreProxy, stopOrphans }) {
  const notes = [];
  if (hasProxyBackup) {
    try { await restoreProxy(); notes.push(['info', '已处理上次异常退出遗留的系统代理设置']); }
    catch { notes.push(['error', '系统代理尚未恢复，请点击断开重试']); }
  }
  if (fs.existsSync(runtimeDir) && fs.readdirSync(runtimeDir).length) {
    try {
      const count = await stopOrphans();
      if (count) notes.push(['warn', `已停止上次异常退出遗留的 ${count} 个代理核心进程`]);
    } catch { notes.push(['error', '无法检查遗留的代理核心进程；如端口被占用，请在任务管理器或活动监视器中结束 sing-box']); }
  }
  // These files hold node credentials and are never reused, so remove them in every case.
  try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch { notes.push(['error', '临时配置未能删除，将在下次启动时重试']); }
  return notes;
}
module.exports = { recover };
