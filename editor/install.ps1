$ErrorActionPreference = 'Stop'
$here = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $here
$quickls = Join-Path $here '.mercury\bin\quickls.exe'
if (-not (Test-Path $quickls)) { & cmd.exe /d /c build.cmd | Out-Null }
$extensions = Join-Path $env:USERPROFILE '.vscode\extensions'
$user = Join-Path $env:APPDATA 'Code\User'
New-Item -ItemType Directory -Force -Path $extensions, $user | Out-Null
Get-ChildItem -Path $extensions -Filter 'quicksilver.quicksilver-*' -ErrorAction SilentlyContinue | ForEach-Object { cmd.exe /d /c rmdir "$($_.FullName)" }
$version = (Get-Content (Join-Path $here 'editor\vscode\package.json') -Raw | ConvertFrom-Json).version
cmd.exe /d /c mklink /J "$(Join-Path $extensions "quicksilver.quicksilver-$version")" "$(Join-Path $here 'editor\vscode')" | Out-Null
$program = ($quickls -replace '\\', '\\')
$task = '    { "label": "quickls --check", "type": "process", "command": "' + $program + '", "args": ["--check", "${file}"], "options": { "cwd": "${fileWorkspaceFolder}" }, "problemMatcher": ["$quick", "$quick-file"], "presentation": { "reveal": "never", "echo": false, "showReuseMessage": false, "clear": true }, "runOptions": { "instancePolicy": "terminateOldest" } }'
$tasks = Join-Path $user 'tasks.json'
if (-not (Test-Path $tasks)) {
    Set-Content -Path $tasks -Encoding UTF8 -Value "{`n  `"version`": `"2.0.0`",`n  `"tasks`": [`n$task`n  ]`n}"
} else {
    $lines = @(Get-Content -Path $tasks | Where-Object { $_ -notmatch '"label": "quickls --check"' })
    $out = New-Object System.Collections.Generic.List[string]
    $state = 0
    foreach ($line in $lines) {
        if ($state -eq 1 -and $line.Trim() -ne '') {
            $out.Add($(if ($line -match '^\s*\]') { $task } else { "$task," }))
            $state = 2
        }
        $out.Add($line)
        if ($state -eq 0 -and $line -match '"tasks"\s*:\s*\[\s*$') { $state = 1 }
    }
    if ($state -ne 2) {
        [Console]::Error.WriteLine("put this task first in the `"tasks`" list of ${tasks}:`n$task")
        exit 1
    }
    Set-Content -Path $tasks -Encoding UTF8 -Value $out
}
Write-Output 'Quicksilver is in VS Code: open it again, and a .qk file is coloured and checked by quick each time you save it.'
