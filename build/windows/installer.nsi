Unicode true
!include "MUI2.nsh"
!include "x64.nsh"

!define Product "Tiny VSC Wails"
!define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\dev.tiny-vsc.editor.wails"
!define WebViewKey "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define MUI_ICON "..\icons\icon.ico"
!define MUI_UNICON "..\icons\icon.ico"

Name "${Product}"
OutFile "..\..\bin\release\tiny-vsc-wails-${Version}-windows-x64-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\${Product}"
InstallDirRegKey HKCU "${UninstallKey}" "InstallLocation"
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
VIProductVersion "${NumericVersion}.0"
VIAddVersionKey "ProductName" "${Product}"
VIAddVersionKey "CompanyName" "Kevin Svitač"
VIAddVersionKey "FileDescription" "${Product} Installer"
VIAddVersionKey "LegalCopyright" "© 2026 Kevin Svitač"
VIAddVersionKey "FileVersion" "${Version}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_ICONSTOP "${Product} requires 64-bit Windows."
        Abort
    ${EndIf}
FunctionEnd

Section "Install"
    SetRegView 32
    ReadRegStr $0 HKLM "${WebViewKey}" "pv"
    ${If} $0 == ""
        ReadRegStr $0 HKCU "${WebViewKey}" "pv"
    ${EndIf}
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
        DetailPrint "Installing the Microsoft Edge WebView2 Runtime"
        InitPluginsDir
        SetOutPath "$PLUGINSDIR"
        File "..\..\bin\MicrosoftEdgeWebview2Setup.exe"
        ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $1
        ${If} $1 != 0
            MessageBox MB_ICONSTOP "WebView2 installation failed ($1). Install the Microsoft Edge WebView2 Runtime and retry."
            Abort
        ${EndIf}
    ${EndIf}

    SetOutPath "$INSTDIR"
    File "..\..\bin\tiny-vsc.exe"
    File "..\..\LICENSE"
    CreateShortcut "$SMPROGRAMS\${Product}.lnk" "$INSTDIR\tiny-vsc.exe"
    WriteUninstaller "$INSTDIR\uninstall.exe"
    WriteRegStr HKCU "${UninstallKey}" "DisplayName" "${Product}"
    WriteRegStr HKCU "${UninstallKey}" "DisplayVersion" "${Version}"
    WriteRegStr HKCU "${UninstallKey}" "Publisher" "Kevin Svitač"
    WriteRegStr HKCU "${UninstallKey}" "URLInfoAbout" "https://github.com/SKevo18/tiny-vsc"
    WriteRegStr HKCU "${UninstallKey}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UninstallKey}" "DisplayIcon" "$INSTDIR\tiny-vsc.exe"
    WriteRegStr HKCU "${UninstallKey}" "UninstallString" '"$INSTDIR\uninstall.exe"'
    WriteRegDWORD HKCU "${UninstallKey}" "NoModify" 1
    WriteRegDWORD HKCU "${UninstallKey}" "NoRepair" 1
SectionEnd

Section "Uninstall"
    Delete "$SMPROGRAMS\${Product}.lnk"
    Delete "$INSTDIR\tiny-vsc.exe"
    Delete "$INSTDIR\LICENSE"
    Delete "$INSTDIR\uninstall.exe"
    RMDir "$INSTDIR"
    DeleteRegKey HKCU "${UninstallKey}"
SectionEnd
