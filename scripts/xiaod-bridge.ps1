# xiaod-bridge.ps1 - Long-lived Windows bridge for dsh-xiaod v1 (original).
# Protocol: JSON lines in/out. Serve mode: -Mode serve reads one JSON object
# per stdin line ({id, action, ...}) and writes one JSON object per line.
# One-shot mode: -Action <name> runs a single action and prints JSON.
# NOTE: this file MUST stay UTF-8 with BOM for Windows PowerShell 5.1.
param(
  [string]$Mode = "oneshot",
  [string]$Action = "",
  [string]$Target = "",
  [string]$ArgsText = "",
  [string]$Window = "",
  [string]$Text = "",
  [string]$Voice = ""
)
$ErrorActionPreference = "Stop"

function Emit($obj) { $obj | ConvertTo-Json -Compress -Depth 6 }

function Do-Windows($filter) {
  $wins = @()
  Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      if ($_.MainWindowTitle -ne "") {
        if (($filter -eq "") -or ($_.MainWindowTitle -like "*$filter*") -or ($_.ProcessName -like "*$filter*")) {
          $wins += [ordered]@{ pid = $_.Id; process = $_.ProcessName; title = $_.MainWindowTitle }
        }
      }
    } catch {}
  }
  return [ordered]@{ ok = $true; windows = $wins }
}

function Do-Open($target, $argsText) {
  if ($target -eq "") { return [ordered]@{ ok = $false; error = "target empty" } }
  try {
    $p = Start-Process -FilePath $target -ArgumentList $argsText -PassThru -ErrorAction Stop
    Start-Sleep -Milliseconds 800
    $title = ""
    try { $title = (Get-Process -Id $p.Id -ErrorAction Stop).MainWindowTitle } catch {}
    return [ordered]@{ ok = $true; pid = $p.Id; process = $p.ProcessName; title = $title; windowFound = ($title -ne "") }
  } catch { return [ordered]@{ ok = $false; error = $_.Exception.Message } }
}

function Do-Uia($req) {
  # Minimal UIA: activate a window by title/process fragment; tree/click/etc.
  # are reported as a structured placeholder until verified on real hardware.
  try {
    $proc = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like "*$($req.window)*" -or $_.ProcessName -like "*$($req.window)*" } | Select-Object -First 1
    if ($null -eq $proc) { return [ordered]@{ ok = $false; error = "window not found"; window = $req.window } }
    if ($req.action -eq "activate") {
      Add-Type -AssemblyName Microsoft.VisualBasic
      [Microsoft.VisualBasic.Interaction]::AppActivate($proc.Id) | Out-Null
      return [ordered]@{ ok = $true; window = $proc.MainWindowTitle }
    }
    return [ordered]@{ ok = $true; window = $proc.MainWindowTitle; count = 0; elements = @(); note = "uia action '$($req.action)' placeholder: verify on Windows hardware" }
  } catch { return [ordered]@{ ok = $false; error = $_.Exception.Message } }
}

function Do-Speak($text, $voice) {
  try {
    Add-Type -AssemblyName System.Speech
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    if ($voice -ne "") { try { $synth.SelectVoice($voice) } catch {} }
    $synth.Speak($text)
    return [ordered]@{ ok = $true; chars = $text.Length }
  } catch { return [ordered]@{ ok = $false; error = $_.Exception.Message } }
}

function Dispatch($req) {
  switch ($req.action) {
    "windows" { return Do-Windows ([string]$req.filter) }
    "open"    { return Do-Open ([string]$req.target) ([string]$req.args) }
    "uia"     { return Do-Uia $req }
    "speak"   { return Do-Speak ([string]$req.text) ([string]$req.voice) }
    "speak-stop" { return [ordered]@{ ok = $true } }
    "screenshot" { return [ordered]@{ ok = $false; error = "screenshot backend not implemented in bridge v1" } }
    default   { return [ordered]@{ ok = $false; error = "unknown action: $($req.action)" } }
  }
}

if ($Mode -eq "serve") {
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq "") { continue }
    try {
      $req = $line | ConvertFrom-Json
      $res = Dispatch $req
      $res["id"] = $req.id
      Emit $res
    } catch { Emit ([ordered]@{ ok = $false; error = $_.Exception.Message }) }
    [Console]::Out.Flush()
  }
} else {
  $req = [ordered]@{ action = $Action; target = $Target; args = $ArgsText; window = $Window; text = $Text; voice = $Voice; filter = "" }
  Emit (Dispatch $req)
}
