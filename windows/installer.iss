; Instalador do FBT Deck Mobile (Inno Setup 6).
; Gerado pelo workflow .github/workflows/windows.yml a partir da pasta dist\.

#ifndef AppVersion
  #define AppVersion "0.10.0"
#endif

[Setup]
AppId={{7F3C2A9E-4B1D-4C8E-9A2F-FB7DEC0B11E5}
AppName=FBT Deck Mobile
AppVersion={#AppVersion}
AppVerName=FBT Deck Mobile {#AppVersion}
AppPublisher=Fabeta Games
AppPublisherURL=https://github.com/FabetaGames/FBT-Deck
DefaultDirName={autopf}\FBT Deck Mobile
DefaultGroupName=FBT Deck Mobile
DisableProgramGroupPage=yes
OutputDir=..\out
OutputBaseFilename=FBT-Deck-Mobile-Setup
SetupIconFile=app.ico
UninstallDisplayIcon={app}\FBTDeck.exe
UninstallDisplayName=FBT Deck Mobile
Compression=lzma2/ultra64
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
PrivilegesRequired=admin
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Languages]
Name: "pt"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na área de trabalho"
Name: "autostart"; Description: "Iniciar o FBT Deck junto com o Windows"

[Files]
Source: "..\dist\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[InstallDelete]
; Atualização: remove arquivos antigos do host antes de copiar os novos.
Type: filesandordirs; Name: "{app}\host"

[Icons]
Name: "{autoprograms}\FBT Deck Mobile"; Filename: "{app}\FBTDeck.exe"
Name: "{autodesktop}\FBT Deck Mobile"; Filename: "{app}\FBTDeck.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "FBT Deck Mobile"; ValueData: """{app}\FBTDeck.exe"" --minimizado"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; Libera o node.exe do FBT Deck no firewall (celular na porta 3900 TCP e descoberta na 3901 UDP).
; Vale para redes privadas e públicas porque o Windows 11 marca muitas redes de casa como públicas;
; o acesso continua protegido pelo PIN/token.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""FBT Deck Mobile"""; Flags: runhidden; StatusMsg: "Configurando o firewall..."
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""FBT Deck Mobile"" dir=in action=allow program=""{app}\runtime\node.exe"" enable=yes profile=any"; Flags: runhidden; StatusMsg: "Configurando o firewall..."
Filename: "{app}\FBTDeck.exe"; Description: "Abrir o FBT Deck agora"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM FBTDeck.exe /T /F"; Flags: runhidden; RunOnceId: "StopTray"
Filename: "{sys}\taskkill.exe"; Parameters: "/IM FabetaAtalhos.exe /F"; Flags: runhidden; RunOnceId: "StopAtalhos"
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -Command ""Get-Process node -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -eq '{app}\runtime\node.exe' } | Stop-Process -Force"""; Flags: runhidden; RunOnceId: "StopHost"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""FBT Deck Mobile"""; Flags: runhidden; RunOnceId: "DelFirewall"

[Code]
// Fecha o FBT Deck antes de atualizar (os arquivos ficam presos se ele estiver aberto).
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM FBTDeck.exe /T /F', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM FabetaAtalhos.exe /F', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ''*\FBT Deck Mobile\runtime\node.exe'' } | Stop-Process -Force"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;
