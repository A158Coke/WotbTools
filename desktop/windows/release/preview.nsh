!ifndef ONE_CLICK
  !include "${__FILEDIR__}\directory.nsh"
!endif

!ifndef BUILD_UNINSTALLER
  ; Authenticode covers this identity. NSIS itself uses a 32-bit bootstrap executable.
  VIAddVersionKey /LANG=1033 "OriginalFilename" "WoTBTools-preview-x64-Setup.exe"
!endif
