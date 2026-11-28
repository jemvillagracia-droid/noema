; NOEMA Windows installer (per-user, no administrator rights needed).
; Built with: makensis -DVERSION=x.y.z build/installer.nsi  (expects release/win-unpacked from electron-builder)
Unicode true
!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define APPNAME "NOEMA"
!define EXENAME "NOEMA.exe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\NOEMA"

Name "${APPNAME}"
OutFile "..\release\NOEMA-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\NOEMA"
InstallDirRegKey HKCU "Software\NOEMA" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "NOEMA ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "NOEMA"
VIAddVersionKey "FileDescription" "NOEMA Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "NOEMA"
VIAddVersionKey "LegalCopyright" "(c) NOEMA"

!include "MUI2.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install NOEMA"
!define MUI_WELCOMEPAGE_TEXT "NOEMA turns your PDFs, handouts, Word files, slides and photographed pages into quizzes in seconds.$\r$\n$\r$\nEverything works offline and stays on this computer.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXENAME}"
!define MUI_FINISHPAGE_RUN_TEXT "Open NOEMA now"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "NOEMA" SecMain
  SectionIn RO
  ; close a running copy so files can be replaced (upgrade in place)
  nsExec::Exec 'taskkill /IM "${EXENAME}" /F'
  Sleep 500
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\resources"
  File /r "..\release\win-unpacked\*.*"
  File "icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall NOEMA.exe"

  CreateShortCut "$SMPROGRAMS\NOEMA.lnk" "$INSTDIR\${EXENAME}" "" "$INSTDIR\${EXENAME}" 0
  CreateShortCut "$DESKTOP\NOEMA.lnk" "$INSTDIR\${EXENAME}" "" "$INSTDIR\${EXENAME}" 0

  WriteRegStr HKCU "Software\NOEMA" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "NOEMA"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "NOEMA"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall NOEMA.exe"'
  WriteRegStr HKCU "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall NOEMA.exe" /S'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM "${EXENAME}" /F'
  Sleep 500
  Delete "$SMPROGRAMS\NOEMA.lnk"
  Delete "$DESKTOP\NOEMA.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "Software\NOEMA"
  ; Your quizzes in %APPDATA%\NOEMA are kept so a reinstall picks them up.
SectionEnd
