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
$tag = 'b13735'
$release = [pscustomobject]@{tag_name=$tag}
$asset = [pscustomobject]@{
  name="llama-$tag-bin-win-cpu-x64.zip"
  browser_download_url="https://github.com/ggml-org/llama.cpp/releases/download/$tag/llama-$tag-bin-win-cpu-x64.zip"
  digest='sha256:00c6c040dd4937e81dd1a0c9960a2e7c26d6b72eb80c0c69d4c42e1f679c21fc'
}
try { Invoke-WebRequest $asset.browser_download_url -OutFile cpu.zip }
catch { Write-Warning "Release unavailable, building from pinned source"; $asset=$null }
if ($asset) {
  Write-Host "Engine $($asset.name) $($asset.digest)"
  if ("sha256:$((Get-FileHash cpu.zip).Hash)" -ne $asset.digest) {throw 'Invalid llama.cpp SHA256'}
  Expand-Archive cpu.zip bundle/engine
  Invoke-WebRequest "https://raw.githubusercontent.com/ggml-org/llama.cpp/$($release.tag_name)/LICENSE" -OutFile bundle/engine/LICENSE-llama.cpp.txt
  "$($asset.name) $($asset.digest)" | Set-Content bundle/engine/source.txt
} else {
  $pin = '9581154a2250cc9e6948e4c2a2fc4b4e19d1a57e'
  Write-Host "Building the Android-pinned llama.cpp source $pin"
  $src = Join-Path $env:RUNNER_TEMP 'llama'
  $out = Join-Path $env:RUNNER_TEMP 'compiled'
  git init $src
  git -C $src fetch --depth 1 https://github.com/ggml-org/llama.cpp.git $pin
  git -C $src checkout --detach FETCH_HEAD
  cmake -S $src -B $out -A x64 -DGGML_NATIVE=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=ON -DLLAMA_CURL=OFF -DLLAMA_OPENSSL=OFF -DGGML_OPENMP=OFF -DLLAMA_BUILD_UI=OFF
  cmake --build $out --config Release --target llama-server --parallel 4
  Copy-Item "$out/bin/Release" bundle/engine -Recurse
  Copy-Item "$src/LICENSE" bundle/engine/LICENSE-llama.cpp.txt
}
if (!(Get-ChildItem bundle/engine -Recurse -Filter llama-server.exe)) {throw 'Missing llama-server'}
Compress-Archive -Path bundle/* -DestinationPath bundle.zip -Force
dotnet publish Nexo.csproj -c Release -r win-x64 --self-contained true -p:Version=$version -o ../dist
$exe = "$PWD/../dist/Nexo-$version.exe"
Move-Item ../dist/Nexo.exe $exe -Force
python ../android/tests/download_fixtures.py "$env:RUNNER_TEMP/fixtures" qwen05
$env:NEXO_TEST_GGUF = "$env:RUNNER_TEMP/fixtures/qwen05-0.gguf"
$proc = Start-Process $exe -ArgumentList '--smoke' -PassThru
if (!$proc.WaitForExit(180000)) { $proc.Kill(); throw 'Desktop smoke test timed out' }
if ($proc.ExitCode -ne 0) { Get-Content "$env:TEMP/nexo-smoke.log" -ErrorAction SilentlyContinue; throw "Desktop smoke test failed $($proc.ExitCode)" }
Get-FileHash $exe
