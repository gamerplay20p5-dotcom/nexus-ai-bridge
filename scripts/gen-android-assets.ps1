# Gera icones adaptativos/legados e splash do app Android (glifo proprio do Nexus, sem logos de terceiros).
# Idempotente: sobrescreve os PNGs em apps/android/android/app/src/main/res.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$res = Join-Path $root 'apps\android\android\app\src\main\res'
$bg = [Drawing.ColorTranslator]::FromHtml('#0e1118')

# Glifo em coordenadas de uma tela 512x512 (mesma geometria do icone do PWA).
$rings = @(
  @{ x = 256; y = 158; c = '#b8a9ff' },
  @{ x = 164; y = 318; c = '#ff8f7a' },
  @{ x = 348; y = 318; c = '#5fd4c4' }
)
$glyphBox = @{ x0 = 74; y0 = 68; x1 = 438; y1 = 408 }   # bounding box do glifo na tela 512

function Draw-Glyph([Drawing.Graphics]$g, [double]$cx, [double]$cy, [double]$size) {
  # $size = largura em px que o bounding box do glifo deve ocupar, centrado em ($cx,$cy)
  $bw = $glyphBox.x1 - $glyphBox.x0
  $s = $size / $bw
  $gcx = ($glyphBox.x0 + $glyphBox.x1) / 2
  $gcy = ($glyphBox.y0 + $glyphBox.y1) / 2
  $map = { param($x, $y) @(($cx + ($x - $gcx) * $s), ($cy + ($y - $gcy) * $s)) }
  $dot = [Drawing.ColorTranslator]::FromHtml('#e6e8f0')
  $p = & $map 256 260
  $r = 26 * $s
  $g.FillEllipse((New-Object Drawing.SolidBrush $dot), $p[0] - $r, $p[1] - $r, 2 * $r, 2 * $r)
  foreach ($ring in $rings) {
    $p = & $map $ring.x $ring.y
    $ro = 90 * $s; $ri = 45 * $s
    $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($ring.c))), $p[0] - $ro, $p[1] - $ro, 2 * $ro, 2 * $ro)
    $g.FillEllipse((New-Object Drawing.SolidBrush $bg), $p[0] - $ri, $p[1] - $ri, 2 * $ri, 2 * $ri)
  }
}

function New-Canvas([int]$w, [int]$h) {
  $bmp = New-Object Drawing.Bitmap $w, $h, ([Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([Drawing.Color]::Transparent)
  return @{ bmp = $bmp; g = $g }
}

function Save-Png($cv, [string]$path) {
  $cv.g.Dispose()
  $cv.bmp.Save($path, [Drawing.Imaging.ImageFormat]::Png)
  $cv.bmp.Dispose()
}

# ---- icones por densidade
$dens = @{ mdpi = 1.0; hdpi = 1.5; xhdpi = 2.0; xxhdpi = 3.0; xxxhdpi = 4.0 }
foreach ($d in $dens.Keys) {
  $k = $dens[$d]
  $dir = Join-Path $res "mipmap-$d"
  $legacy = [int](48 * $k)
  $adaptive = [int](108 * $k)

  # camada de frente do adaptive icon: transparente, glifo dentro da zona segura (~60% de 108dp)
  $cv = New-Canvas $adaptive $adaptive
  Draw-Glyph $cv.g ($adaptive / 2) ($adaptive / 2) ($adaptive * 0.46)
  Save-Png $cv (Join-Path $dir 'ic_launcher_foreground.png')

  # icone legado quadrado arredondado
  $cv = New-Canvas $legacy $legacy
  $rad = $legacy * 0.22
  $path = New-Object Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, 2 * $rad, 2 * $rad, 180, 90); $path.AddArc($legacy - 2 * $rad, 0, 2 * $rad, 2 * $rad, 270, 90)
  $path.AddArc($legacy - 2 * $rad, $legacy - 2 * $rad, 2 * $rad, 2 * $rad, 0, 90); $path.AddArc(0, $legacy - 2 * $rad, 2 * $rad, 2 * $rad, 90, 90)
  $path.CloseFigure()
  $cv.g.FillPath((New-Object Drawing.SolidBrush $bg), $path)
  Draw-Glyph $cv.g ($legacy / 2) ($legacy / 2) ($legacy * 0.72)
  Save-Png $cv (Join-Path $dir 'ic_launcher.png')

  # icone legado redondo
  $cv = New-Canvas $legacy $legacy
  $cv.g.FillEllipse((New-Object Drawing.SolidBrush $bg), 0, 0, $legacy, $legacy)
  Draw-Glyph $cv.g ($legacy / 2) ($legacy / 2) ($legacy * 0.62)
  Save-Png $cv (Join-Path $dir 'ic_launcher_round.png')
}

# ---- splash (fundo grafite + glifo centralizado), mesmas dimensoes dos arquivos existentes
Get-ChildItem $res -Recurse -Filter splash.png | ForEach-Object {
  $img = [Drawing.Image]::FromFile($_.FullName); $w = $img.Width; $h = $img.Height; $img.Dispose()
  $cv = New-Canvas $w $h
  $cv.g.Clear($bg)
  Draw-Glyph $cv.g ($w / 2) ($h / 2) ([Math]::Min($w, $h) * 0.34)
  Save-Png $cv $_.FullName
}

# ---- cor de fundo do adaptive icon
[IO.File]::WriteAllText((Join-Path $res 'values\ic_launcher_background.xml'), @'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0E1118</color>
</resources>
'@, (New-Object Text.UTF8Encoding $false))
Write-Host 'Assets Android gerados.'
