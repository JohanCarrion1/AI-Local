$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location $PSScriptRoot
$version = [regex]::Match((Get-Content ../android/app/build.gradle -Raw),"versionName '([^']+)'").Groups[1].Value
if (!$version) {throw "Missing version"}
Add-Type -AssemblyName System.Drawing
$img = [Drawing.Bitmap]::new(108,108)
$g = [Drawing.Graphics]::FromImage($img)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([Drawing.ColorTranslator]::FromHtml('#0B342C'))
$pen = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#24E5AA'),12)
$pen.StartCap = $pen.EndCap = 'Round'
$g.DrawLine($pen,28,80,28,28)
$g.DrawLine($pen,80,80,80,28)
$pen.Color = [Drawing.ColorTranslator]::FromHtml('#BEFF95')
$g.DrawLine($pen,28,28,80,80)
$g.FillEllipse([Drawing.Brushes]::White,74,22,12,12)
$icon = [Drawing.Icon]::FromHandle($img.GetHicon())
$f = [IO.File]::Create("$PWD/nexo.ico")
$icon.Save($f)
$f.Dispose()
New-Item bundle/ui -ItemType Directory -Force | Out-Null
Copy-Item ../android/app/src/main/assets/* bundle/ui -Recurse
Copy-Item desktop.js bundle/ui
$index = Get-Content bundle/ui/index.html -Raw -Encoding utf8
$index.Replace('<script src="markdown.js">','<script src="desktop.js"></script><script src="markdown.js">') | Set-Content bundle/ui/index.html -Encoding utf8
# Ship the official CPU build and its DLLs. Verify GitHub's SHA before extraction.
$release = Invoke-RestMethod 'https://api.github.com/repos/ggml-org/llama.cpp/releases/latest'
$asset = $release.assets | Where-Object { $_.name -match '-bin-win-cpu-x64\.zip$' } | Select-Object -First 1
if (!$asset -or !$asset.digest) { throw 'Missing llama.cpp win-cpu-x64 release or checksum' }
Invoke-WebRequest $asset.browser_download_url -OutFile cpu.zip
if ("sha256:$((Get-FileHash cpu.zip).Hash)" -ne $asset.digest) {throw 'Invalid llama.cpp SHA256'}
Expand-Archive cpu.zip bundle/engine
if (!(Get-ChildItem bundle/engine -Recurse -Filter llama-server.exe)) {throw 'Missing llama-server'}
Invoke-WebRequest "https://raw.githubusercontent.com/ggml-org/llama.cpp/$($release.tag_name)/LICENSE" -OutFile bundle/engine/LICENSE-llama.cpp.txt
"$($asset.name) $($asset.digest)" | Set-Content bundle/engine/source.txt
Compress-Archive -Path bundle/* -DestinationPath bundle.zip -Force
dotnet publish Nexo.csproj -c Release -r win-x64 --self-contained true -p:Version=$version -o ../dist
$exe = "$PWD/../dist/Nexo-$version.exe"
Move-Item ../dist/Nexo.exe $exe -Force
$proc = Start-Process $exe -ArgumentList '--smoke' -PassThru
if (!$proc.WaitForExit(90000)) { $proc.Kill(); throw 'Desktop smoke test timed out' }
if ($proc.ExitCode -ne 0) { Get-Content "$env:TEMP/nexo-smoke.log" -ErrorAction SilentlyContinue; throw "Desktop smoke test failed $($proc.ExitCode)" }
Get-FileHash $exe
