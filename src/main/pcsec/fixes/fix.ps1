<#
  PC 보안 점검 - 고치기 실행기
  사용자가 프로그램 화면에서 항목을 확인하고 Windows 관리자 확인 창(UAC)까지 통과한 뒤에만 실행됩니다.
  명령은 항목마다 이 파일에 고정되어 있습니다. 바깥에서 받는 값은 base64 JSON 으로만 받고 다시 검사합니다.
  결과(이전 상태·이후 상태)는 -ResultPath 파일에 JSON 으로 씁니다.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[A-Z]{3,4}-[0-9A-Z]{2,6}$')][string]$Id,
  [ValidatePattern('^[A-Za-z0-9+/=]*$')][string]$ParamsB64 = '',
  [Parameter(Mandatory)][string]$ResultPath
)
$ErrorActionPreference = 'Stop'
$result = [ordered]@{ id = $Id; ok = $false; before = $null; after = $null; message = '' }

function Save() { $result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ResultPath -Encoding UTF8 }
function Reg([string]$p, [string]$n) { try { (Get-ItemProperty -Path $p -Name $n -ErrorAction Stop).$n } catch { $null } }

try {
  $params = @{}
  if ($ParamsB64) { $params = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ParamsB64)) | ConvertFrom-Json }
  $sys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  $ts  = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'

  switch ($Id) {
    'SYS-03' {
      $result.before = (Get-MpComputerStatus).RealTimeProtectionEnabled
      Set-MpPreference -DisableRealtimeMonitoring $false
      $result.after = (Get-MpComputerStatus).RealTimeProtectionEnabled
    }
    'SYS-04' {
      $result.before = (Get-MpComputerStatus).AntivirusSignatureAge
      Update-MpSignature
      $result.after = (Get-MpComputerStatus).AntivirusSignatureAge
    }
    'SYS-06' {
      $result.before = @(Get-NetFirewallProfile | ForEach-Object { @{ name = [string]$_.Name; enabled = [string]$_.Enabled } })
      Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled True
      $result.after = @(Get-NetFirewallProfile | ForEach-Object { @{ name = [string]$_.Name; enabled = [string]$_.Enabled } })
    }
    'SYS-08' {
      $result.before = @{ EnableLUA = (Reg $sys 'EnableLUA'); ConsentPromptBehaviorAdmin = (Reg $sys 'ConsentPromptBehaviorAdmin'); PromptOnSecureDesktop = (Reg $sys 'PromptOnSecureDesktop') }
      Set-ItemProperty -Path $sys -Name EnableLUA -Value 1 -Type DWord
      Set-ItemProperty -Path $sys -Name ConsentPromptBehaviorAdmin -Value 5 -Type DWord
      Set-ItemProperty -Path $sys -Name PromptOnSecureDesktop -Value 1 -Type DWord
      $result.after = @{ EnableLUA = 1; ConsentPromptBehaviorAdmin = 5; PromptOnSecureDesktop = 1 }
      $result.message = '다시 시작해야 적용됩니다.'
    }
    'SYS-09' {
      $result.before = [int](Get-MpPreference).PUAProtection
      Set-MpPreference -PUAProtection Enabled
      $result.after = [int](Get-MpPreference).PUAProtection
    }
    'ACC-02' {
      $rid = switch ([string]$params.account) { 'guest' { '501' } 'administrator' { '500' } default { throw '허용되지 않은 계정입니다.' } }
      $user = Get-LocalUser | Where-Object { $_.SID.Value -like 'S-1-5-21-*' -and $_.SID.Value.EndsWith("-$rid") } | Select-Object -First 1
      if (-not $user) { throw '기본 계정을 찾지 못했습니다.' }
      if ($rid -eq '500') {
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        if ($me -eq $user.SID.Value) { throw '지금 이 계정으로 로그인해 있어 끄지 않습니다.' }
        $otherAdmins = @(Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.SID -and $_.SID.Value -ne $user.SID.Value -and $_.PrincipalSource -ne 'Unknown' })
        $enabledOther = @($otherAdmins | Where-Object { $_.PrincipalSource -ne 'Local' -or (Get-LocalUser -SID $_.SID).Enabled })
        if ($enabledOther.Count -lt 1) { throw '켜진 다른 관리자 계정이 없어 끄지 않습니다.' }
      }
      $result.before = @{ name = $user.Name; enabled = [bool]$user.Enabled }
      Disable-LocalUser -SID $user.SID
      $result.after = @{ name = $user.Name; enabled = [bool](Get-LocalUser -SID $user.SID).Enabled }
    }
    'ACC-04' {
      $wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
      $hadPw = $null -ne (Reg $wl 'DefaultPassword')
      $result.before = @{ AutoAdminLogon = [string](Reg $wl 'AutoAdminLogon'); hadDefaultPassword = $hadPw }
      Set-ItemProperty -Path $wl -Name AutoAdminLogon -Value '0' -Type String
      if ($hadPw) { Remove-ItemProperty -Path $wl -Name DefaultPassword }
      $result.after = @{ AutoAdminLogon = [string](Reg $wl 'AutoAdminLogon'); hasDefaultPassword = ($null -ne (Reg $wl 'DefaultPassword')) }
    }
    'ACC-05' {
      $result.before = Reg $sys 'InactivityTimeoutSecs'
      Set-ItemProperty -Path $sys -Name InactivityTimeoutSecs -Value 600 -Type DWord
      $result.after = Reg $sys 'InactivityTimeoutSecs'
      $result.message = '다시 로그인하면 적용됩니다.'
    }
    'NET-01A' {
      $k = "$ts\WinStations\RDP-Tcp"
      $result.before = Reg $k 'UserAuthentication'
      Set-ItemProperty -Path $k -Name UserAuthentication -Value 1 -Type DWord
      $result.after = Reg $k 'UserAuthentication'
    }
    'NET-01B' {
      if ($env:SESSIONNAME -like 'RDP-*') { throw '지금 원격 데스크톱으로 접속 중이라 끄지 않습니다.' }
      $result.before = Reg $ts 'fDenyTSConnections'
      Set-ItemProperty -Path $ts -Name fDenyTSConnections -Value 1 -Type DWord
      $result.after = Reg $ts 'fDenyTSConnections'
    }
    'NET-03' {
      $result.before = (Get-SmbServerConfiguration).EnableSMB1Protocol
      Set-SmbServerConfiguration -EnableSMB1Protocol $false -Force
      $result.after = (Get-SmbServerConfiguration).EnableSMB1Protocol
    }
    'SHR-01' {
      $name = [string]$params.share
      if ($name -notmatch '^[^"\\/\[\]:|<>+=;,?*\x00-\x1f]{1,80}$' -or $name.EndsWith('$')) { throw '공유 이름이 올바르지 않습니다.' }
      $share = Get-SmbShare -Name $name
      if ($share.Special) { throw '시스템 공유는 바꾸지 않습니다.' }
      $result.before = @(Get-SmbShareAccess -Name $name | ForEach-Object { @{ account = [string]$_.AccountName; right = [string]$_.AccessRight; type = [string]$_.AccessControlType } })
      $everyone = (New-Object Security.Principal.SecurityIdentifier('S-1-1-0')).Translate([Security.Principal.NTAccount]).Value
      Revoke-SmbShareAccess -Name $name -AccountName $everyone -Force | Out-Null
      $result.after = @(Get-SmbShareAccess -Name $name | ForEach-Object { @{ account = [string]$_.AccountName; right = [string]$_.AccessRight; type = [string]$_.AccessControlType } })
    }
    'BAK-02' {
      $result.before = [int](Get-MpPreference).EnableControlledFolderAccess
      Set-MpPreference -EnableControlledFolderAccess Enabled
      $result.after = [int](Get-MpPreference).EnableControlledFolderAccess
    }
    default { throw "이 실행기에 없는 항목입니다: $Id" }
  }
  $result.ok = $true
} catch {
  $result.ok = $false
  $result.message = $_.Exception.Message
}
Save
