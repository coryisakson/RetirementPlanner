; Inno Setup script for the Retirement & Tax Planner (per-user, no admin).
; Build from the repo root after build_windows.py:
;   iscc /DAppVersion=0.1.0 desktop\windows\installer.iss
; Output: dist\installer\RetirementPlanner-Setup-<version>.exe

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6B0E1F5A-3D7C-4C0B-9A52-7E3F1D9C4A10}
AppName=Retirement & Tax Planner
AppVersion={#AppVersion}
AppPublisher=Retirement Planner
DefaultDirName={localappdata}\Programs\RetirementPlanner
DefaultGroupName=Retirement & Tax Planner
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir=..\..\dist\installer
OutputBaseFilename=RetirementPlanner-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Retirement & Tax Planner
UninstallDisplayIcon={app}\RetirementPlanner.exe
ArchitecturesInstallIn64BitMode=x64compatible

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; Flags: unchecked

[Files]
Source: "..\..\dist\RetirementPlanner\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\Retirement & Tax Planner"; Filename: "{app}\RetirementPlanner.exe"
Name: "{autodesktop}\Retirement & Tax Planner"; Filename: "{app}\RetirementPlanner.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\RetirementPlanner.exe"; Description: "Launch Retirement & Tax Planner"; Flags: nowait postinstall skipifsilent

; One-click update (/SILENT /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS /RELAUNCH=1): the app has already
; exited, so Restart Manager has nothing to restart; start it again here.
Filename: "{app}\RetirementPlanner.exe"; Flags: nowait; Check: RelaunchRequested

; Uninstall removes only {app}. Your plans live in %LOCALAPPDATA%\RetirementPlanner\data and are left alone.

[Code]
function RelaunchRequested: Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCH|0}') = '1';
end;
