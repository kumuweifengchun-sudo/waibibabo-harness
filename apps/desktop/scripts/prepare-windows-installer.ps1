<# Compile the x86 DWM helper and raster assets embedded in the NSIS installer. #>
[CmdletBinding()]
param([string]$OutputDirectory, [switch]$TestProgress, [switch]$CompileProgressOnly)
$ErrorActionPreference = 'Stop'
$installerRoot = Join-Path $PSScriptRoot '../installer'
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot '../.desktop-build/targets/win-x64/installer-ui' }
$output = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force $output | Out-Null
$source = Join-Path $installerRoot 'window-frame.cpp'
$library = Join-Path $output 'window-frame.dll'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) { throw 'Windows installer preparation requires Visual Studio C++ Build Tools and a Windows SDK.' }
$visualStudio = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $visualStudio) { throw 'Visual Studio C++ Build Tools are missing.' }
$vcvars = Join-Path $visualStudio 'VC/Auxiliary/Build/vcvars32.bat'
$compileScript = Join-Path $output 'compile-frame.cmd'
$compileLines = @('@echo off', ('call "{0}" >nul' -f $vcvars), 'if errorlevel 1 exit /b %errorlevel%', ('cl /nologo /LD /MT /O1 /W4 /WX /EHsc "{0}" /Fo"{1}" /link /OUT:"{2}" /IMPLIB:"{3}" user32.lib gdi32.lib comdlg32.lib comctl32.lib dwmapi.lib gdiplus.lib ole32.lib shell32.lib uuid.lib advapi32.lib' -f $source, (Join-Path $output 'window-frame.obj'), $library, (Join-Path $output 'window-frame.lib')))
[IO.File]::WriteAllLines($compileScript, $compileLines, [Text.Encoding]::Default)
& $env:ComSpec /d /c $compileScript
if ($LASTEXITCODE -ne 0) { throw 'Native installer helper compilation failed.' }
if ($TestProgress -or $CompileProgressOnly) {
    $cleanupSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../tests/windows-uninstall-data.cpp'))
    # UAC installer detection demands elevation from unmanifested executables named after installation.
    $cleanupExecutable = Join-Path $output 'data-cleanup-test.exe'
    $cleanupScript = Join-Path $output 'compile-data-cleanup-test.cmd'
    [IO.File]::WriteAllLines($cleanupScript, @('@echo off', ('call "{0}" >nul' -f $vcvars), 'if errorlevel 1 exit /b %errorlevel%', ('cl /nologo /MT /W4 /WX /EHsc "{0}" /Fo"{1}" /Fe"{2}" /link "{3}" shell32.lib ole32.lib uuid.lib advapi32.lib' -f $cleanupSource, (Join-Path $output 'data-cleanup-test.obj'), $cleanupExecutable, (Join-Path $output 'window-frame.lib'))), [Text.Encoding]::Default)
    & $env:ComSpec /d /c $cleanupScript
    if ($LASTEXITCODE -ne 0) { throw 'Uninstall data test compilation failed.' }
    if ($TestProgress) {
        & $cleanupExecutable (Join-Path $output ('cleanup-' + [Guid]::NewGuid().ToString('N')))
        if ($LASTEXITCODE -ne 0) { throw 'Uninstall data regression failed.' }
    }
    $testSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../tests/windows-installer-progress.cpp'))
    $testExecutable = Join-Path $output 'progress-test.exe'
    $testScript = Join-Path $output 'compile-progress-test.cmd'
    [IO.File]::WriteAllLines($testScript, @('@echo off', ('call "{0}" >nul' -f $vcvars), 'if errorlevel 1 exit /b %errorlevel%', ('cl /nologo /MT /W4 /WX /EHsc "{0}" /Fo"{1}" /Fe"{2}"' -f $testSource, (Join-Path $output 'progress-test.obj'), $testExecutable)), [Text.Encoding]::Default)
    & $env:ComSpec /d /c $testScript
    if ($LASTEXITCODE -ne 0) { throw 'Progress test compilation failed.' }
    if ($TestProgress) {
        & $testExecutable
        if ($LASTEXITCODE -ne 0) { throw 'Progress timeline regression failed.' }
    }
    $presentationSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../tests/windows-installer-presentation.cpp'))
    $presentationExecutable = Join-Path $output 'presentation-test.exe'
    $presentationScript = Join-Path $output 'compile-presentation-test.cmd'
    [IO.File]::WriteAllLines($presentationScript, @('@echo off', ('call "{0}" >nul' -f $vcvars), 'if errorlevel 1 exit /b %errorlevel%', ('cl /nologo /MT /W4 /WX /EHsc "{0}" /Fo"{1}" /Fe"{2}" /link "{3}" user32.lib' -f $presentationSource, (Join-Path $output 'presentation-test.obj'), $presentationExecutable, (Join-Path $output 'window-frame.lib'))), [Text.Encoding]::Default)
    & $env:ComSpec /d /c $presentationScript
    if ($LASTEXITCODE -ne 0) { throw 'Installer presentation test compilation failed.' }
    if ($TestProgress) {
        & $presentationExecutable
        if ($LASTEXITCODE -ne 0) { throw 'Installer presentation regression failed.' }
    }
    $renderSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../tests/windows-installer-render.cpp'))
    $renderExecutable = Join-Path $output 'render-test.exe'
    $renderScript = Join-Path $output 'compile-render-test.cmd'
    [IO.File]::WriteAllLines($renderScript, @('@echo off', ('call "{0}" >nul' -f $vcvars), 'if errorlevel 1 exit /b %errorlevel%', ('cl /nologo /MT /W4 /WX /EHsc "{0}" /Fo"{1}" /Fe"{2}" /link "{3}" user32.lib gdi32.lib' -f $renderSource, (Join-Path $output 'render-test.obj'), $renderExecutable, (Join-Path $output 'window-frame.lib'))), [Text.Encoding]::Default)
    & $env:ComSpec /d /c $renderScript
    if ($LASTEXITCODE -ne 0) { throw 'Installer render test compilation failed.' }
    $reportSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../tests/windows-installer-extract-report.cpp'))
    $reportExecutable = Join-Path $output 'extract-report-test.exe'
    $reportScript = Join-Path $output 'compile-extract-report-test.cmd'
    [IO.File]::WriteAllLines($reportScript, @('@echo off', ('call "{0}" >nul' -f $vcvars), 'if errorlevel 1 exit /b %errorlevel%', ('cl /nologo /MT /W4 /WX /EHsc "{0}" /Fo"{1}" /Fe"{2}" /link "{3}" user32.lib shell32.lib' -f $reportSource, (Join-Path $output 'extract-report-test.obj'), $reportExecutable, (Join-Path $output 'window-frame.lib'))), [Text.Encoding]::Default)
    & $env:ComSpec /d /c $reportScript
    if ($LASTEXITCODE -ne 0) { throw 'Extraction report test compilation failed.' }
    if ($TestProgress) {
        & $reportExecutable
        if ($LASTEXITCODE -ne 0) { throw 'Extraction report regression failed.' }
    }
}
Add-Type -AssemblyName System.Drawing
$product = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../../packages/llm/llm/src/waibibabo-product.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$image = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot '../../../packages/bundle/waibibabo/src/client/assets/icon.png'))
try {
    foreach ($asset in @('brand', 'brand-2x', 'brand-dark', 'brand-dark-2x', 'uninstaller-sidebar')) {
        $scale = if ($asset -like '*-2x') { 2 } else { 1 }
        $sidebar = $asset -eq 'uninstaller-sidebar'
        $width = if ($sidebar) { 164 } else { 600 * $scale }
        $height = if ($sidebar) { 314 } else { 196 * $scale }
        $bitmap = [Drawing.Bitmap]::new($width, $height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
        try {
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                $dark = $asset -like '*dark*'
                $background = if ($dark) { [Drawing.Color]::FromArgb(21, 21, 23) } else { [Drawing.Color]::White }
                $graphics.Clear($background)
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $edge = 120 * $scale
                $top = if ($sidebar) { 54 } else { 16 * $scale }
                $graphics.DrawImage($image, [int](($width - $edge) / 2), $top, $edge, $edge)
                $fontSize = if ($sidebar) { 16 } else { 24 * $scale }
                $font = [Drawing.Font]::new('Segoe UI', $fontSize, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
                $foreground = if ($dark) { [Drawing.Color]::White } else { [Drawing.Color]::FromArgb(21, 21, 23) }
                $brush = [Drawing.SolidBrush]::new($foreground)
                $format = [Drawing.StringFormat]::new()
                try {
                    $format.Alignment = [Drawing.StringAlignment]::Center
                    $format.LineAlignment = [Drawing.StringAlignment]::Center
                    $textTop = if ($sidebar) { 190 } else { 150 * $scale }
                    $textHeight = if ($sidebar) { 60 } else { 40 * $scale }
                    $bounds = [Drawing.RectangleF]::new(8 * $scale, $textTop, $width - 16 * $scale, $textHeight)
                    $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
                    $graphics.DrawString($product.name, $font, $brush, $bounds, $format)
                } finally { $format.Dispose(); $brush.Dispose(); $font.Dispose() }
            } finally { $graphics.Dispose() }
            $bitmap.Save((Join-Path $output "$asset.bmp"), [Drawing.Imaging.ImageFormat]::Bmp)
        } finally { $bitmap.Dispose() }
    }
} finally { $image.Dispose() }
Write-Output "Prepared native installer resources: $output"
