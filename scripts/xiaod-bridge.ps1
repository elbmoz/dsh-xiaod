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

function Get-RecognizerInfo {
  $list = @()
  try {
    Add-Type -AssemblyName System.Speech
    foreach ($r in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) {
      $list += [ordered]@{ name = $r.Name; culture = $r.Culture.Name; description = $r.Description }
    }
  } catch {}
  return $list
}

function New-Recognizer {
  # Prefer a zh-CN recognizer; fall back to any zh recognizer, then default.
  Add-Type -AssemblyName System.Speech
  $installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  $pick = $installed | Where-Object { $_.Culture.Name -eq "zh-CN" } | Select-Object -First 1
  if ($null -eq $pick) { $pick = $installed | Where-Object { $_.Culture.Name -like "zh*" } | Select-Object -First 1 }
  if ($null -ne $pick) { return (New-Object System.Speech.Recognition.SpeechRecognitionEngine($pick)) }
  return (New-Object System.Speech.Recognition.SpeechRecognitionEngine)
}

function Do-Probe {
  $recognizers = Get-RecognizerInfo
  $zh = $recognizers | Where-Object { $_.culture -like "zh*" } | Select-Object -First 1
  $voices = @()
  try {
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    foreach ($v in $synth.GetInstalledVoices()) { $voices += $v.VoiceInfo.Name }
    $synth.Dispose()
  } catch {}
  return [ordered]@{
    ok = ($null -ne $zh -or $recognizers.Count -gt 0)
    recognizer = if ($null -ne $zh) { $zh.name } else { "" }
    recognizerCulture = if ($null -ne $zh) { $zh.culture } else { "" }
    recognizers = $recognizers
    hasRecognizer = ($recognizers.Count -gt 0)
    hasZhRecognizer = ($null -ne $zh)
    voices = $voices
    hasVoice = ($voices.Count -gt 0)
  }
}

function Do-Listen {
  # Long-running wake/command listener. Emits one JSON object per line:
  # ready / speech / hypothesis / result / error / tick.
  try {
    $engine = New-Recognizer
    $recName = ""
    $recCulture = ""
    try { $recName = $engine.RecognizerInfo.Name; $recCulture = $engine.RecognizerInfo.Culture.Name } catch {}
    $voiceName = ""
    try {
      $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
      $voiceName = $synth.Voice.Name
      $synth.Dispose()
    } catch {}

    $engine.SetInputToDefaultAudioDevice()

    # Dedicated wake grammar: only the wake phrases, so a hit is unambiguous.
    $choices = New-Object System.Speech.Recognition.Choices
    foreach ($w in @("小D", "小弟", "小迪", "小地", "小第", "小滴", "你好小D")) { $choices.Add($w) }
    $gb = New-Object System.Speech.Recognition.GrammarBuilder
    $gb.Append($choices)
    $gb.Culture = $engine.RecognizerInfo.Culture
    $wakeGrammar = New-Object System.Speech.Recognition.Grammar($gb)
    $wakeGrammar.Name = "xiaod-wake"
    $wakeGrammar.Priority = 1
    $engine.LoadGrammar($wakeGrammar)
    $dictation = New-Object System.Speech.Recognition.DictationGrammar
    $dictation.Name = "xiaod-dictation"
    $engine.LoadGrammar($dictation)

    Register-ObjectEvent -InputObject $engine -EventName SpeechDetected -SourceIdentifier xiaod-speech | Out-Null
    Register-ObjectEvent -InputObject $engine -EventName SpeechHypothesisRecognized -SourceIdentifier xiaod-hypothesis | Out-Null
    Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier xiaod-result | Out-Null
    Register-ObjectEvent -InputObject $engine -EventName SpeechRecognitionRejected -SourceIdentifier xiaod-rejected | Out-Null

    Emit ([ordered]@{ type = "ready"; recognizer = $recName; culture = $recCulture; voice = $voiceName })
    [Console]::Out.Flush()
    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)

    while ($true) {
      $ev = Wait-Event -Timeout 5
      if ($null -eq $ev) {
        Emit ([ordered]@{ type = "tick" })
        [Console]::Out.Flush()
        continue
      }
      try {
        $result = $ev.SourceEventArgs.Result
        switch ($ev.SourceIdentifier) {
          "xiaod-speech" { Emit ([ordered]@{ type = "speech" }) }
          "xiaod-hypothesis" {
            if ($null -ne $result) { Emit ([ordered]@{ type = "hypothesis"; text = $result.Text; confidence = $result.Confidence }) }
          }
          "xiaod-result" {
            if ($null -ne $result) {
              $gname = ""
              try { $gname = $result.Grammar.Name } catch {}
              Emit ([ordered]@{ type = "result"; text = $result.Text; confidence = $result.Confidence; grammar = $gname })
            }
          }
          "xiaod-rejected" {
            if ($null -ne $result) { Emit ([ordered]@{ type = "hypothesis"; text = $result.Text; confidence = $result.Confidence; rejected = $true }) }
          }
        }
        [Console]::Out.Flush()
      } catch {
        Emit ([ordered]@{ type = "error"; error = $_.Exception.Message })
        [Console]::Out.Flush()
      } finally {
        Remove-Event -EventIdentifier $ev.EventIdentifier -ErrorAction SilentlyContinue
      }
    }
  } catch {
    Emit ([ordered]@{ type = "error"; error = $_.Exception.Message })
    [Console]::Out.Flush()
  }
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
    "probe"   { return Do-Probe }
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
} elseif ($Action -eq "listen") {
  # Long-running: runs the event loop and streams JSON lines until killed.
  Do-Listen
} else {
  $req = [ordered]@{ action = $Action; target = $Target; args = $ArgsText; window = $Window; text = $Text; voice = $Voice; filter = "" }
  Emit (Dispatch $req)
}
