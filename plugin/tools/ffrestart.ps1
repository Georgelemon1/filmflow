# 重启片场（两个会话共用的安全入口）
#
# 为什么要它：2026-12-02 用户看到「片场已退出 · 后台服务异常退出（code 4294967295）」，
# 那个 -1 就是进程被 TerminateProcess 强杀的码。两个会话都会"改完就重启"，
# 一旦同时动手，先起的那个会被后一个 kill 掉，用户屏幕上就是莫名其妙的崩溃弹窗。
#
# 用法（两边都用这个，不要直接 Stop-Process）：
#   powershell -ExecutionPolicy Bypass -File plugins/dsh-filmflow/tools/ffrestart.ps1
#
# 行为：抢锁（拿不到就等，最多 90 秒）→ 停 → 起 → 等 /filmflow/ping 通 → 放锁。

$ErrorActionPreference = 'Stop'
$lock = Join-Path $env:LOCALAPPDATA 'FilmFlow\.restart.lock'
$exe = Join-Path $env:LOCALAPPDATA 'Programs\FilmFlow\FilmFlow.exe'

$handle = $null
for ($i = 0; $i -lt 90; $i++) {
    try {
        $handle = [System.IO.File]::Open($lock, 'CreateNew', 'Write', 'None')
        break
    } catch {
        # 锁文件超过 120 秒没动 = 上一个重启的会话死了，接管
        if (Test-Path $lock) {
            $age = (Get-Date) - (Get-Item $lock).LastWriteTime
            if ($age.TotalSeconds -gt 120) {
                Remove-Item $lock -Force -ErrorAction SilentlyContinue
                Write-Host "· 接管控件（锁已 ${age}s 没动）"
                continue
            }
        }
        if ($i -eq 0) { Write-Host "· 另一个会话正在重启片场，等它…" }
        Start-Sleep -Seconds 1
    }
}
if (-not $handle) { Write-Host "✗ 等不到重启锁：$lock"; exit 2 }

try {
    $who = try { $env:DSH_SESSION_ID } catch { '' }
    $handle.SetLength(0)
    $bytes = [Text.Encoding]::UTF8.GetBytes("pid=$PID session=$who at=$(Get-Date -Format o)")
    $handle.Write($bytes, 0, $bytes.Length)
    $handle.Flush()

    Write-Host "· 停片场…"
    Get-Process FilmFlow -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 3

    if (-not (Test-Path $exe)) { Write-Host "✗ 找不到 $exe"; exit 3 }
    Write-Host "· 起片场…"
    Start-Process $exe

    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        try {
            $r = Invoke-WebRequest 'http://127.0.0.1:3210/filmflow/ping' -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) { Write-Host "✓ 片场已起来（$($i + 1) 秒）"; break }
        } catch { }
        if ($i -eq 59) { Write-Host "⚠ 60 秒没等到 ping 通，看 %LOCALAPPDATA%\FilmFlow\logs\dsh.log"; exit 4 }
    }
} finally {
    if ($handle) { $handle.Dispose() }
    Remove-Item $lock -Force -ErrorAction SilentlyContinue
}
