<#
  PC 보안 점검 - Windows 정보 수집기 (읽기 전용)
  - 이 스크립트는 설정을 바꾸지 않습니다. Get-* 와 레지스트리 읽기만 씁니다.
  - 비밀번호 같은 값은 읽어 오지 않습니다. 있는지 없는지만 적습니다.
  - 결과는 JSON 한 덩어리로 표준 출력에 씁니다. 바깥으로 보내지 않습니다.
  Windows PowerShell 5.1 과 PowerShell 7 모두에서 돌아가도록 씁니다.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$facts = [ordered]@{ schema = 1; collectedAt = (Get-Date).ToUniversalTime().ToString('o'); errors = @{} }

function Section([string]$name, [scriptblock]$block) {
  try { $facts[$name] = & $block }
  catch {
    $msg = $_.Exception.Message
    $kind = if ($_.Exception -is [System.UnauthorizedAccessException] -or $msg -match 'Access is denied|액세스가 거부|requires elevation|관리자') { 'needsAdmin' } else { 'error' }
    $facts.errors[$name] = @{ kind = $kind; message = $msg }
    $facts[$name] = $null
  }
}

function RegValue([string]$path, [string]$name) {
  try { return (Get-ItemProperty -Path $path -Name $name -ErrorAction Stop).$name } catch { return $null }
}
function RegExists([string]$path, [string]$name) {
  try { $null = Get-ItemProperty -Path $path -Name $name -ErrorAction Stop; return $true } catch { return $false }
}

Section 'env' {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $p = New-Object Security.Principal.WindowsPrincipal($id)
  @{
    isElevated   = $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    userName     = $env:USERNAME
    userSid      = $id.User.Value
    userProfile  = $env:USERPROFILE
    localAppData = $env:LOCALAPPDATA
    appData      = $env:APPDATA
    documents    = [Environment]::GetFolderPath('MyDocuments')
    desktop      = [Environment]::GetFolderPath('Desktop')
    sessionName  = $env:SESSIONNAME
    psVersion    = $PSVersionTable.PSVersion.ToString()
  }
}

Section 'os' {
  $cv = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  $os = Get-CimInstance Win32_OperatingSystem
  @{
    caption        = $os.Caption
    version        = $os.Version
    build          = [string](RegValue $cv 'CurrentBuildNumber')
    ubr            = RegValue $cv 'UBR'
    editionId      = RegValue $cv 'EditionID'
    displayVersion = RegValue $cv 'DisplayVersion'
    productType    = $os.ProductType
  }
}

Section 'hotfixes' {
  @(Get-HotFix | Where-Object { $_.InstalledOn } | ForEach-Object {
    @{ id = $_.HotFixID; installedOn = ([datetime]$_.InstalledOn).ToString('yyyy-MM-dd') }
  })
}

Section 'defender' {
  $s = Get-MpComputerStatus
  @{
    amServiceEnabled          = $s.AMServiceEnabled
    antivirusEnabled          = $s.AntivirusEnabled
    realTimeProtectionEnabled = $s.RealTimeProtectionEnabled
    isTamperProtected         = $s.IsTamperProtected
    signatureAgeDays          = $s.AntivirusSignatureAge
    signatureLastUpdated      = if ($s.AntivirusSignatureLastUpdated) { ([datetime]$s.AntivirusSignatureLastUpdated).ToString('o') } else { $null }
  }
}

Section 'defenderPrefs' {
  $m = Get-MpPreference
  @{ puaProtection = [int]$m.PUAProtection; controlledFolderAccess = [int]$m.EnableControlledFolderAccess }
}

Section 'avProducts' {
  @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct | ForEach-Object {
    @{ name = $_.displayName; productState = [int]$_.productState }
  })
}

Section 'firewall' {
  @(Get-NetFirewallProfile | ForEach-Object { @{ name = [string]$_.Name; enabled = [bool]($_.Enabled -eq $true -or [string]$_.Enabled -eq 'True') } })
}

Section 'bitlocker' {
  $v = Get-BitLockerVolume -MountPoint $env:SystemDrive
  @{ mountPoint = $v.MountPoint; protectionStatus = [string]$v.ProtectionStatus; volumeStatus = [string]$v.VolumeStatus; encryptionPercentage = $v.EncryptionPercentage }
}

Section 'uac' {
  $k = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  @{
    enableLUA                  = RegValue $k 'EnableLUA'
    consentPromptBehaviorAdmin = RegValue $k 'ConsentPromptBehaviorAdmin'
    promptOnSecureDesktop      = RegValue $k 'PromptOnSecureDesktop'
    inactivityTimeoutSecs      = RegValue $k 'InactivityTimeoutSecs'
  }
}

Section 'localUsers' {
  @(Get-LocalUser | ForEach-Object {
    @{ name = $_.Name; sid = $_.SID.Value; enabled = [bool]$_.Enabled; passwordRequired = [bool]$_.PasswordRequired; lastLogon = if ($_.LastLogon) { ([datetime]$_.LastLogon).ToString('yyyy-MM-dd') } else { $null } }
  })
}

Section 'admins' {
  @(Get-LocalGroupMember -SID 'S-1-5-32-544' | ForEach-Object {
    @{ name = [string]$_.Name; sid = if ($_.SID) { $_.SID.Value } else { $null }; source = [string]$_.PrincipalSource; objectClass = [string]$_.ObjectClass }
  })
}

Section 'autologon' {
  $k = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  # 비밀번호 값은 읽지 않고, 값이 있는지만 적습니다.
  @{ autoAdminLogon = [string](RegValue $k 'AutoAdminLogon'); hasDefaultPassword = (RegExists $k 'DefaultPassword') }
}

Section 'screenLock' {
  $d = 'HKCU:\Control Panel\Desktop'
  @{
    screenSaveActive    = [string](RegValue $d 'ScreenSaveActive')
    screenSaverIsSecure = [string](RegValue $d 'ScreenSaverIsSecure')
    screenSaveTimeOut   = [string](RegValue $d 'ScreenSaveTimeOut')
  }
}

Section 'rdp' {
  $k = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
  @{
    fDenyTSConnections = RegValue $k 'fDenyTSConnections'
    userAuthentication = RegValue "$k\WinStations\RDP-Tcp" 'UserAuthentication'
  }
}

Section 'smb' {
  $c = Get-SmbServerConfiguration
  @{ enableSMB1Protocol = [bool]$c.EnableSMB1Protocol }
}

Section 'shares' {
  @(Get-SmbShare | ForEach-Object {
    $share = $_
    $access = @()
    try {
      $access = @(Get-SmbShareAccess -Name $share.Name | ForEach-Object { @{ account = [string]$_.AccountName; right = [string]$_.AccessRight; type = [string]$_.AccessControlType } })
    } catch { $access = $null }
    @{ name = $share.Name; path = $share.Path; special = [bool]$share.Special; access = $access }
  })
}

Section 'installed' {
  $roots = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  $seen = @{}
  @(foreach ($r in $roots) {
    Get-ItemProperty -Path $r -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object {
      $key = "$($_.DisplayName)|$($_.DisplayVersion)"
      if (-not $seen.ContainsKey($key)) {
        $seen[$key] = $true
        @{ name = [string]$_.DisplayName; version = [string]$_.DisplayVersion; publisher = [string]$_.Publisher; installDate = [string]$_.InstallDate }
      }
    }
  })
}

Section 'backup' {
  $fhConfig = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\FileHistory\Configuration'
  $docs = [Environment]::GetFolderPath('MyDocuments')
  $desk = [Environment]::GetFolderPath('Desktop')
  @{
    fileHistoryConfigured = (Test-Path -LiteralPath $fhConfig)
    documentsInOneDrive   = ($docs -match '\\OneDrive')
    desktopInOneDrive     = ($desk -match '\\OneDrive')
  }
}

$facts | ConvertTo-Json -Depth 6 -Compress
