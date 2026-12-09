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
#
# ★ 2026-12-04 加「真的换了服务」核对：
#   现场是「改了 client.js、跑了重启、ping 也通，但页面上还是旧样式」。
#   真相：前端由**独立的 node 服务进程**（resources/runtime/node.exe）在跑，它不一定跟着
#   FilmFlow.exe 一起死。没死透时，新实例会走 server.mjs 的「端口被占 → 只开个窗」分支，
#   于是 ping 立刻通、看起来重启成功，实际仍是老服务在响。
#   ⇒ 现在按端口找属主：先收掉它和漏网的 node，起完再核对属主确实换了，否则报错退出 5。
#
# ★ 2026-12-09 加 -Migrate：数据迁移只能在**片场停着**的时候动项目目录（实测运行时改目录
#   会把服务搞崩）。用法：
#     ffrestart.ps1 -Migrate "E:\...\migrate-xxx.mjs"
#   停完、端口空出来之后跑这个 node 脚本；它非 0 退出就不启动，避免半迁移状态下开机。

param([string]$Migrate = '')

$ErrorActionPreference = 'Stop'
$lock = Join-Path $env:LOCALAPPDATA 'FilmFlow\.restart.lock'
$exe = Join-Path $env:LOCALAPPDATA 'Programs\FilmFlow\FilmFlow.exe'

function Get-ServerPid {
    try {
        $c = Get-NetTCPConnection -LocalPort 3210 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($c) { return [int]$c.OwningProcess }
    } catch { }
    return 0
}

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

    # 部署前的闸：浏览器半边加载不了的话，重启只会把整个界面变成 "Failed to load plugins"。
    # 2026-12-09 踩过一次（client.js 多一个括号）⇒ 现在就查，不过就不停片场。
    $bundleCheck = Join-Path $PSScriptRoot 'check-client-bundle.mjs'
    if (Test-Path $bundleCheck) {
        & node $bundleCheck
        if ($LASTEXITCODE -ne 0) {
            Write-Host "✗ client.js 自检没过 —— 不重启（片场还在跑旧版，先修 client.js）"
            exit 8
        }
    }

    $oldPid = Get-ServerPid
    Write-Host "· 停片场…（当前 3210 属主 pid=$oldPid）"
    Get-Process FilmFlow -ErrorAction SilentlyContinue | Stop-Process -Force
    if ($oldPid) { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue }
    # 漏网的老服务（命令行里带 FilmFlow\resources\standalone 的 node）也收掉
    try {
        Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
            Where-Object { $_.CommandLine -and $_.CommandLine -match 'FilmFlow\\resources\\standalone' } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch { }
    for ($i = 0; $i -lt 24; $i++) {
        if (-not (Get-ServerPid)) { break }
        Start-Sleep -Milliseconds 500
    }
    if (Get-ServerPid) { Write-Host "✗ 3210 还被占着，停不掉"; exit 5 }

    if ($Migrate) {
        if (-not (Test-Path $Migrate)) { Write-Host "✗ 迁移脚本不存在：$Migrate"; exit 7 }
        Write-Host "· 片场已停，跑迁移：$Migrate"
        & node $Migrate
        if ($LASTEXITCODE -ne 0) {
            Write-Host "✗ 迁移失败（exit $LASTEXITCODE）—— 不启动片场，先修脚本"
            exit 7
        }
        Write-Host "· 迁移完成"
    }

    if (-not (Test-Path $exe)) { Write-Host "✗ 找不到 $exe"; exit 3 }
    Write-Host "· 起片场…"
    Start-Process $exe

    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        try {
            $r = Invoke-WebRequest 'http://127.0.0.1:3210/filmflow/ping' -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) {
                $newPid = Get-ServerPid
                if ($newPid -and $newPid -ne $oldPid) {
                    Write-Host "✓ 片场已起来（$($i + 1) 秒，服务 pid $oldPid → $newPid）"
                    break
                }
                if ($newPid -eq $oldPid) {
                    Write-Host "✗ 属主没变（还是 $newPid）：跑的是老服务，代码没生效"
                    exit 6
                }
            }
        } catch { }
        if ($i -eq 59) { Write-Host "⚠ 60 秒没等到 ping 通，看 %LOCALAPPDATA%\FilmFlow\logs\dsh.log"; exit 4 }
    }
} finally {
    if ($handle) { $handle.Dispose() }
    Remove-Item $lock -Force -ErrorAction SilentlyContinue
}
