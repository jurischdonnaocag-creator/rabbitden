; Offers to delete the user's data when uninstalling. The default, and the only behaviour of
; silent uninstalls and updates, is to keep it. Versions before 1.3.0 used other directory
; names, so all are checked (see src/data-dir.cjs); a directory without our own store is left alone.
!macro deleteRabbitDenData NAME
  ${if} ${FileExists} "$APPDATA\${NAME}\profiles.bin"
    ; rmdir removes a junction itself, never the files it points to.
    nsExec::Exec '"$SYSDIR\cmd.exe" /D /C rmdir /S /Q "$APPDATA\${NAME}"'
    Pop $R0
    ${if} ${FileExists} "$APPDATA\${NAME}\*.*"
      MessageBox MB_OK|MB_ICONEXCLAMATION "部分数据未能删除，请关闭正在使用它的程序后手动删除：$\r$\nSome data could not be deleted. Close programs using it and delete it manually:$\r$\n$APPDATA\${NAME}" /SD IDOK
    ${endIf}
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "是否同时删除本机数据（线路、订阅、Claude 配置、登录状态和会话）？此操作无法撤销。项目目录不受影响。$\r$\n$\r$\n选择“否”将保留数据，重新安装后可继续使用。$\r$\n$\r$\nAlso delete local data (nodes, subscriptions, configurations, sign-ins and sessions)? This cannot be undone." /SD IDNO IDNO rabbitDenKeepData
      !insertmacro deleteRabbitDenData "RabbitDen"
      !insertmacro deleteRabbitDenData "Claude 环境工作台"
      !insertmacro deleteRabbitDenData "claude-environment-workbench"
    rabbitDenKeepData:
  ${endIf}
!macroend
