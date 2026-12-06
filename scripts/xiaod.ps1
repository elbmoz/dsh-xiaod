<#
  xiaod.ps1 - 小D 的 Windows 桥：语音合成、语音识别、窗口枚举、启动应用、UI 自动化。
  由 dsh-xiaod 宿主以 powershell.exe -File 调用，参数走 UTF-8 JSON 文件，避免中文命令行转码问题。
  输出一律是单行 JSON（每条一行），宿主按行解析。
#>
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [string]$PayloadFile = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Json($value) {
  $line = $value | ConvertTo-Json -Compress -Depth 12
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

function Read-Payload {
  $payload = @{}
  if ($PayloadFile -ne '' -and (Test-Path -LiteralPath $PayloadFile)) {
    $raw = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8
    if ($raw -ne $null -and $raw.Trim() -ne '') {
      $payload = $raw | ConvertFrom-Json
    }
  }
  return $payload
}

function Get-Prop($obj, $name, $default) {
  if ($obj -eq $null) { return $default }
  $p = $obj.PSObject.Properties[$name]
  if ($p -eq $null -or $p.Value -eq $null) { return $default }
  return $p.Value
}

$payload = Read-Payload

try {
  switch ($Action) {

    'probe' {
      Add-Type -AssemblyName System.Speech
      $voices = @()
      $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
      foreach ($v in $synth.GetInstalledVoices()) {
        $voices += @{ name = $v.VoiceInfo.Name; culture = $v.VoiceInfo.Culture.Name; enabled = $v.Enabled }
      }
      $synth.Dispose()
      $recognizers = @()
      foreach ($r in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) {
        $recognizers += @{ name = $r.Name; culture = $r.Culture.Name }
      }
      Write-Json @{ ok = $true; voices = $voices; recognizers = $recognizers; ps = $PSVersionTable.PSVersion.ToString() }
    }

    'speak' {
      Add-Type -AssemblyName System.Speech
      $text = [string](Get-Prop $payload 'text' '')
      if ($text.Trim() -eq '') { Write-Json @{ ok = $false; error = 'text 为空' }; exit 0 }
      $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
      $voice = [string](Get-Prop $payload 'voice' '')
      if ($voice -ne '') {
        try { $synth.SelectVoice($voice) } catch { }
      }
      $rate = Get-Prop $payload 'rate' 0
      try { $synth.Rate = [int]$rate } catch { }
      $synth.Speak($text)
      $synth.Dispose()
      Write-Json @{ ok = $true; chars = $text.Length }
    }

    'listen' {
      Add-Type -AssemblyName System.Speech
      $locale = [string](Get-Prop $payload 'locale' 'zh-CN')
      $culture = [System.Globalization.CultureInfo]::new($locale)
      $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine $culture
      $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
      # 专用唤醒语法：固定词组比自由听写可靠得多，命中时 Grammar.Name 是 xiaod-wake。
      try {
        $choices = New-Object System.Speech.Recognition.Choices
        $choices.Add([string[]]@('小D', '小弟', '小迪', '小地', '小第', '小滴', '你好小D', '嗨小D', '嘿小D', '喂小D', '晓D'))
        $builder = New-Object System.Speech.Recognition.GrammarBuilder
        $builder.Append($choices)
        $wakeGrammar = New-Object System.Speech.Recognition.Grammar($builder)
        $wakeGrammar.Name = 'xiaod-wake'
        $engine.LoadGrammar($wakeGrammar)
      }
      catch { }
      $engine.EndSilenceTimeout = [TimeSpan]::FromSeconds(0.6)
      $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromSeconds(0.8)

      # 异步识别：能连续出结果，还能拿到 speech（听到有人说话）和 hypothesis（说到一半的文本），
      # 浮球上的实时气泡就靠这两类事件。事件由 Register-ObjectEvent 入队，主循环 Wait-Event 取。
      $null = Register-ObjectEvent -InputObject $engine -EventName SpeechDetected -SourceIdentifier 'xiaod-det'
      $null = Register-ObjectEvent -InputObject $engine -EventName SpeechHypothesized -SourceIdentifier 'xiaod-hyp'
      $null = Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier 'xiaod-rec'

      $wav = [string](Get-Prop $payload 'wav' '')
      if ($wav -ne '' -and (Test-Path -LiteralPath $wav)) {
        # 自测/调试用：从音频文件喂给识别器，不用真人对着麦克风
        $engine.SetInputToWaveFile($wav)
      }
      else {
        $engine.SetInputToDefaultAudioDevice()
      }
      $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple) | Out-Null
      Write-Json @{ type = 'ready'; culture = $culture.Name; mode = 'async' }

      $lastHyp = ''
      $lastHypAt = [DateTime]::MinValue
      $lastTick = Get-Date
      while ($true) {
        $ev = Wait-Event -Timeout 0.2
        if ($ev -ne $null) {
          $source = $ev.SourceIdentifier
          $eventArgs = $ev.SourceEventArgs
          try {
            if ($source -eq 'xiaod-det') {
              Write-Json @{ type = 'speech'; at = (Get-Date).ToString('o') }
            }
            elseif ($source -eq 'xiaod-hyp') {
              $text = [string]$eventArgs.Result.Text
              $now = Get-Date
              # 同一句的 partial 会连发几十次，只有文本变了或过了 400ms 才报一次
              if ($text -ne '' -and ($text -ne $lastHyp -or ($now - $lastHypAt).TotalMilliseconds -ge 400)) {
                $lastHyp = $text
                $lastHypAt = $now
                Write-Json @{ type = 'hypothesis'; text = $text; confidence = [math]::Round($eventArgs.Result.Confidence, 3) }
              }
            }
            elseif ($source -eq 'xiaod-rec') {
              $grammarName = ''
              try { if ($eventArgs.Result.Grammar -ne $null) { $grammarName = $eventArgs.Result.Grammar.Name } } catch { }
              Write-Json @{
                type = 'result'
                text = $eventArgs.Result.Text
                confidence = [math]::Round($eventArgs.Result.Confidence, 3)
                grammar = $grammarName
                at = (Get-Date).ToString('o')
              }
              $lastHyp = ''
            }
          }
          catch { }
          Remove-Event -EventIdentifier $ev.EventIdentifier
        }
        if (((Get-Date) - $lastTick).TotalSeconds -ge 5) {
          $lastTick = Get-Date
          Write-Json @{ type = 'tick'; at = $lastTick.ToString('o') }
        }
      }
    }

    'windows' {
      $filter = [string](Get-Prop $payload 'filter' '')
      $rows = @()
      # 受保护进程读 StartTime 会抛 Access is denied；$ErrorActionPreference='Stop' 下
      # 一条脏数据就能让整次查询失败，所以逐个 try/catch，排序也放到最后兜底。
      $procs = @()
      try { $procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -ne '' }) } catch { $procs = @() }
      foreach ($p in $procs) {
        try {
          if ($filter -ne '' -and $p.MainWindowTitle -notlike "*$filter*" -and $p.ProcessName -notlike "*$filter*") { continue }
          $started = ''
          try { $started = $p.StartTime.ToString('o') } catch { }
          $rows += @{
            pid = $p.Id
            process = $p.ProcessName
            title = $p.MainWindowTitle
            startedAt = $started
          }
        }
        catch { }
      }
      try {
        $rows = @($rows | Sort-Object -Property @{ Expression = { if ($_.startedAt -ne '') { $_.startedAt } else { '0000' } }; Descending = $true })
      }
      catch { }
      Write-Json @{ ok = $true; windows = @($rows | Select-Object -First 60) }
    }

    'open' {
      $target = [string](Get-Prop $payload 'target' '')
      if ($target.Trim() -eq '') { Write-Json @{ ok = $false; error = 'target 为空' }; exit 0 }
      $argumentList = [string](Get-Prop $payload 'args' '')
      $workdir = [string](Get-Prop $payload 'workdir' '')
      $startArgs = @{ FilePath = $target; PassThru = $true }
      if ($argumentList -ne '') { $startArgs['ArgumentList'] = $argumentList }
      if ($workdir -ne '' -and (Test-Path -LiteralPath $workdir)) { $startArgs['WorkingDirectory'] = $workdir }
      $proc = Start-Process @startArgs
      # Store 版应用（记事本等）会先起一个启动器进程再退出，所以既看启动器，也看同名进程的窗口。
      $processName = [System.IO.Path]::GetFileNameWithoutExtension($target)
      $title = ''
      $foundPid = 0
      $foundProcess = ''
      $deadline = (Get-Date).AddSeconds(12)
      while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 300
        if ($proc -ne $null) {
          try {
            $proc.Refresh()
            if ($proc.MainWindowHandle -ne 0) {
              $title = [string]$proc.MainWindowTitle
              $foundPid = $proc.Id
              $foundProcess = [string]$proc.ProcessName
              break
            }
          } catch { }
        }
        if ($processName -ne '') {
          $candidates = @(Get-Process -Name $processName -ErrorAction SilentlyContinue)
          foreach ($candidate in $candidates) {
            if ($candidate.MainWindowHandle -ne 0) {
              $title = [string]$candidate.MainWindowTitle
              $foundPid = $candidate.Id
              $foundProcess = [string]$candidate.ProcessName
              break
            }
          }
          if ($title -ne '') { break }
        }
      }
      if ($foundPid -eq 0 -and $proc -ne $null) {
        $foundPid = $proc.Id
        $foundProcess = [string]$proc.ProcessName
      }
      Write-Json @{
        ok = $true
        pid = [int]$foundPid
        process = [string]$foundProcess
        title = [string]$title
        windowFound = (-not [string]::IsNullOrWhiteSpace($title))
      }
    }

    'uia' {
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName UIAutomationTypes
      Add-Type -AssemblyName System.Windows.Forms

      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class XiaodWin32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
}
"@

      $windowQuery = [string](Get-Prop $payload 'window' '')
      $action = [string](Get-Prop $payload 'action' 'tree')

      function Get-WindowElement([string]$query) {
        $root = [System.Windows.Automation.AutomationElement]::RootElement
        $children = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        $fallback = $null
        foreach ($child in $children) {
          $name = $child.Current.Name
          $handle = $child.Current.NativeWindowHandle
          if ($name -ne '' -and $name -like "*$query*") { return $child }
          if ($fallback -eq $null) {
            try {
              $proc = Get-Process -Id $child.Current.ProcessId -ErrorAction SilentlyContinue
              if ($proc -ne $null -and $proc.ProcessName -like "*$query*") { $fallback = $child }
            } catch { }
          }
        }
        return $fallback
      }

      function Find-Elements($win, $name, $automationId, $controlType, $limit) {
        if ($win -eq $null) { return @() }
        $condition = [System.Windows.Automation.Condition]::TrueCondition
        if ($automationId -ne '') {
          $condition = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $automationId)
        }
        elseif ($name -ne '') {
          $condition = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty, $name)
        }
        $found = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
        $rows = @()
        $count = 0
        foreach ($element in $found) {
          if ($count -ge $limit) { break }
          if ($controlType -ne '' -and $element.Current.ControlType.ProgrammaticName -notlike "*$controlType*") { continue }
          $rect = $element.Current.BoundingRectangle
          $rows += @{
            name = $element.Current.Name
            automationId = $element.Current.AutomationId
            controlType = $element.Current.ControlType.ProgrammaticName
            enabled = $element.Current.IsEnabled
            offscreen = $element.Current.IsOffscreen
            x = [int]$rect.X
            y = [int]$rect.Y
            width = [int]$rect.Width
            height = [int]$rect.Height
          }
          $count++
        }
        return @($rows)
      }

      function Activate-Window($win) {
        if ($win -eq $null) { return }
        $handle = [IntPtr]$win.Current.NativeWindowHandle
        if ($handle -ne [IntPtr]::Zero) {
          [XiaodWin32]::ShowWindow($handle, 9) | Out-Null
          [XiaodWin32]::SetForegroundWindow($handle) | Out-Null
          Start-Sleep -Milliseconds 150
        }
      }

      $win = $null
      if ($windowQuery -ne '') { $win = Get-WindowElement $windowQuery }
      if ($windowQuery -ne '' -and $win -eq $null) {
        Write-Json @{ ok = $false; error = "没有找到窗口：$windowQuery" }
        exit 0
      }

      $name = [string](Get-Prop $payload 'name' '')
      $automationId = [string](Get-Prop $payload 'automationId' '')
      $controlType = [string](Get-Prop $payload 'controlType' '')
      $limit = [int](Get-Prop $payload 'limit' 30)
      $text = [string](Get-Prop $payload 'text' '')
      $keys = [string](Get-Prop $payload 'keys' '')

      function Get-TargetElement {
        $elements = Find-Elements $win $name $automationId $controlType 1
        if ($elements.Count -eq 0) { return $null }
        # Find-Elements returns plain rows; locate the live element again for actions.
        $condition = [System.Windows.Automation.Condition]::TrueCondition
        if ($automationId -ne '') {
          $condition = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $automationId)
        }
        elseif ($name -ne '') {
          $condition = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty, $name)
        }
        $found = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
        foreach ($element in $found) {
          if ($controlType -ne '' -and $element.Current.ControlType.ProgrammaticName -notlike "*$controlType*") { continue }
          return $element
        }
        return $null
      }

      switch ($action) {
        'tree' {
          $depth = [int](Get-Prop $payload 'depth' 2)
          $rows = Find-Elements $win $name $automationId $controlType $limit
          Write-Json @{ ok = $true; window = $win.Current.Name; elements = @($rows) }
        }
        'find' {
          $rows = Find-Elements $win $name $automationId $controlType $limit
          Write-Json @{ ok = $true; window = $win.Current.Name; count = @($rows).Count; elements = @($rows) }
        }
        'activate' {
          Activate-Window $win
          Write-Json @{ ok = $true; window = $win.Current.Name }
        }
        'click' {
          $element = Get-TargetElement
          if ($element -eq $null) { Write-Json @{ ok = $false; error = "没有找到控件：$name$automationId" }; exit 0 }
          Activate-Window $win
          $pattern = $null
          $clicked = $false
          if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke(); $clicked = $true
          }
          elseif ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
            $pattern.Toggle(); $clicked = $true
          }
          elseif ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
            $pattern.Select(); $clicked = $true
          }
          if (-not $clicked) {
            $rect = $element.Current.BoundingRectangle
            if ($rect.Width -le 0 -or $rect.Height -le 0) { Write-Json @{ ok = $false; error = '控件不可见，无法点击' }; exit 0 }
            $cx = [int]($rect.X + $rect.Width / 2)
            $cy = [int]($rect.Y + $rect.Height / 2)
            [XiaodWin32]::SetCursorPos($cx, $cy) | Out-Null
            Start-Sleep -Milliseconds 80
            [XiaodWin32]::mouse_event([XiaodWin32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
            [XiaodWin32]::mouse_event([XiaodWin32]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
            $clicked = $true
          }
          Start-Sleep -Milliseconds 200
          Write-Json @{ ok = $true; clicked = $clicked; name = $element.Current.Name; automationId = $element.Current.AutomationId }
        }
        'set_text' {
          $element = Get-TargetElement
          if ($element -eq $null) { Write-Json @{ ok = $false; error = "没有找到控件：$name$automationId" }; exit 0 }
          Activate-Window $win
          $valuePattern = $null
          if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
            $valuePattern.SetValue($text)
          }
          else {
            $element.SetFocus()
            Start-Sleep -Milliseconds 120
            [System.Windows.Forms.SendKeys]::SendWait('^a')
            Start-Sleep -Milliseconds 60
            Set-Clipboard -Value $text
            [System.Windows.Forms.SendKeys]::SendWait('^v')
          }
          Start-Sleep -Milliseconds 150
          Write-Json @{ ok = $true; name = $element.Current.Name; automationId = $element.Current.AutomationId; chars = $text.Length }
        }
        'keys' {
          Activate-Window $win
          if ($name -ne '' -or $automationId -ne '') {
            $element = Get-TargetElement
            if ($element -ne $null) { $element.SetFocus(); Start-Sleep -Milliseconds 100 }
          }
          [System.Windows.Forms.SendKeys]::SendWait($keys)
          Start-Sleep -Milliseconds 120
          Write-Json @{ ok = $true; keys = $keys }
        }
        'paste' {
          Activate-Window $win
          if ($name -ne '' -or $automationId -ne '') {
            $element = Get-TargetElement
            if ($element -ne $null) { $element.SetFocus(); Start-Sleep -Milliseconds 100 }
          }
          Set-Clipboard -Value $text
          [System.Windows.Forms.SendKeys]::SendWait('^v')
          Start-Sleep -Milliseconds 150
          Write-Json @{ ok = $true; chars = $text.Length }
        }
        default {
          Write-Json @{ ok = $false; error = "未知 uia action：$action" }
        }
      }
    }

    default {
      Write-Json @{ ok = $false; error = "未知 action：$Action" }
    }
  }
}
catch {
  Write-Json @{ ok = $false; error = $_.Exception.Message; action = $Action }
  exit 1
}
