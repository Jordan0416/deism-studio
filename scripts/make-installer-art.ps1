# Draws the installer artwork (build/installerSidebar.bmp 164x314 and
# build/installerHeader.bmp 150x57) with the same flat "D." mark and colours as
# the app. Run once after changing the brand: powershell -File scripts/make-installer-art.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'build'

$bg = [System.Drawing.ColorTranslator]::FromHtml('#0d1015')
$tile = [System.Drawing.ColorTranslator]::FromHtml('#151920')
$rim = [System.Drawing.ColorTranslator]::FromHtml('#2a3039')
$ink = [System.Drawing.ColorTranslator]::FromHtml('#f3f4f6')
$muted = [System.Drawing.ColorTranslator]::FromHtml('#8a93a6')
$dot = [System.Drawing.ColorTranslator]::FromHtml('#3ec6e0')

function New-RoundRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure(); return $p
}

# The mark on the shared 32-unit grid, placed at (ox, oy) with size s.
function Draw-Mark($g, [single]$ox, [single]$oy, [single]$s) {
  $k = $s / 32
  $tilePath = New-RoundRect ($ox + 0.5 * $k) ($oy + 0.5 * $k) (31 * $k) (31 * $k) (7 * $k)
  $g.FillPath((New-Object System.Drawing.SolidBrush $tile), $tilePath)
  $g.DrawPath((New-Object System.Drawing.Pen $rim, ([Math]::Max(1, $k))), $tilePath)
  $d = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d.FillMode = [System.Drawing.Drawing2D.FillMode]::Alternate
  # outer D: stem 7..15, bowl radius 8 around (15,16)
  $d.StartFigure(); $d.AddLine($ox + 7 * $k, $oy + 24 * $k, $ox + 7 * $k, $oy + 8 * $k); $d.AddLine($ox + 7 * $k, $oy + 8 * $k, $ox + 15 * $k, $oy + 8 * $k)
  $d.AddArc($ox + 7 * $k, $oy + 8 * $k, 16 * $k, 16 * $k, 270, 180); $d.CloseFigure()
  # counter: 11.5..15, bowl radius 4.1
  $d.StartFigure(); $d.AddLine($ox + 11.5 * $k, $oy + 20.1 * $k, $ox + 11.5 * $k, $oy + 11.9 * $k); $d.AddLine($ox + 11.5 * $k, $oy + 11.9 * $k, $ox + 15 * $k, $oy + 11.9 * $k)
  $d.AddArc($ox + 10.9 * $k, $oy + 11.9 * $k, 8.2 * $k, 8.2 * $k, 270, 180); $d.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush $ink), $d)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush $dot), $ox + (25.6 - 1.75) * $k, $oy + (22.3 - 1.75) * $k, 3.5 * $k, 3.5 * $k)
}

function Save-Bmp($bmp, $path) {
  # NSIS needs a plain 24-bit BMP.
  $c = New-Object System.Drawing.Bitmap $bmp.Width, $bmp.Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($c); $g.DrawImage($bmp, 0, 0, $bmp.Width, $bmp.Height); $g.Dispose()
  $c.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp); $c.Dispose()
}

function New-Canvas([int]$w, [int]$h) {
  $b = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  return @($b, $g)
}

# ---- Sidebar 164x314 (Welcome / Finish pages)
$b, $g = New-Canvas 164 314
$g.Clear($bg)
# a thin accent rule and a faint grid of dots, kept quiet
$g.FillRectangle((New-Object System.Drawing.SolidBrush $dot), 24, 40, 18, 2)
$faint = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(22, 255, 255, 255))
for ($y = 230; $y -lt 314; $y += 12) { for ($x = 12; $x -lt 164; $x += 12) { $g.FillEllipse($faint, $x, $y, 2, 2) } }
Draw-Mark $g 24 62 56
$fTitle = New-Object System.Drawing.Font 'Segoe UI Semibold', 17, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$fSub = New-Object System.Drawing.Font 'Segoe UI', 11, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('Deism', $fTitle, (New-Object System.Drawing.SolidBrush $ink), 21, 132)
$g.DrawString('Studio', $fTitle, (New-Object System.Drawing.SolidBrush $muted), 21, 153)
$g.DrawString("Sound, games and`nyour PC, in one place.", $fSub, (New-Object System.Drawing.SolidBrush $muted), 23, 188)
$g.Dispose()
Save-Bmp $b (Join-Path $out 'installerSidebar.bmp'); $b.Save((Join-Path $out 'installerSidebar.preview.png')); $b.Dispose()

# ---- Header 150x57 (inner pages: folder, progress). Drawn on light grey to match the page header.
$b, $g = New-Canvas 150 57
$g.Clear([System.Drawing.Color]::White)
Draw-Mark $g 106 11 35
$g.Dispose()
Save-Bmp $b (Join-Path $out 'installerHeader.bmp'); $b.Save((Join-Path $out 'installerHeader.preview.png')); $b.Dispose()
Write-Output 'wrote build/installerSidebar.bmp and build/installerHeader.bmp'
