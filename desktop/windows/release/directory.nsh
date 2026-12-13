!ifndef BUILD_UNINSTALLER
  !define MUI_DIRECTORYPAGE_TEXT_TOP "$(InstallFolderPrompt)"
  LangString InstallFolderPrompt 1033 "Click Install to use the suggested folder. To choose another location, click Browse or edit the path. Only the program moves. Your settings stay in your user profile."
  LangString InstallFolderPrompt 2052 "使用默认位置，直接点击“安装”。自定义安装位置，请点击“浏览”或修改下方路径。$\r$\n$\r$\n此选项仅更改程序位置，个人设置仍保存在当前用户的配置目录中。"
!endif

; Keep the assisted wizard on the current user's installation, including on admin accounts.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customInit
  ; Silent installs skip the mode page. Reject the all-users override before elevation.
  ${If} ${isForAllUsers}
  ${OrIf} $installMode != "CurrentUser"
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} ${Silent}
    Call CheckInstallFolder
  ${EndIf}
!macroend

!macro customInstall
  ; The assisted template handles --force-run only for silent installs.
  ; Preserve the updater's explicit restart without auto-starting manual installs.
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
  ${AndIfNot} ${Silent}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  ; The stock instFilesPre appends APP_FILENAME even to a registered one-click
  ; installation whose folder has the old package name. Preserve it verbatim.
  !define /redef MUI_PAGE_CUSTOMFUNCTION_PRE PrepareInstallFolder
  Function PrepareInstallFolder
    ${If} $INSTDIR != $perUserInstallationFolder
      ; Use an explicitly entered new or empty directory as-is. When the
      ; user chose a populated parent, let the wizard add the app subfolder.
      ${DirState} "$INSTDIR" $0
      ${If} $0 == 1
        Call instFilesPre
      ${EndIf}
    ${EndIf}
    Call CheckInstallFolder
  FunctionEnd

  ; NSIS removes the whole program directory on uninstall. Never adopt a
  ; populated folder other than the registered installation.
  Function CheckInstallFolder
    ${If} $INSTDIR != $perUserInstallationFolder
      ${DirState} "$INSTDIR" $0
      ${If} $0 == 1
        MessageBox MB_ICONSTOP|MB_OK "$(DirectoryInUse)$\r$\n$INSTDIR" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  FunctionEnd
  LangString DirectoryInUse 1033 "Choose an empty folder or the existing installation folder."
  LangString DirectoryInUse 2052 "请选择空文件夹或已有的安装目录。"
!macroend
