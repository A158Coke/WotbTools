!include "${__FILEDIR__}\directory.nsh"

!ifndef BUILD_UNINSTALLER
  ; Authenticode covers this identity. NSIS itself uses a 32-bit bootstrap executable.
  VIAddVersionKey /LANG=1033 "OriginalFilename" "WoTBTools-stable-x64-Setup.exe"
!endif
