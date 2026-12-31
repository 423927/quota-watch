$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
function Build-Program([string]$Name, [string[]]$Files, [string]$Target='winexe') {
    & $compiler /nologo /codepage:65001 /optimize+ "/target:$Target" "/out:$Name" /r:System.Web.Extensions.dll /r:System.Management.dll /r:Microsoft.CSharp.dll @Files
    if ($LASTEXITCODE) { throw "编译失败 $Name" }
}
Push-Location -LiteralPath $PSScriptRoot
try {
    Build-Program '额度监控.exe' @('Watch.cs','CompactBar.cs')
    Build-Program '检查接入.exe' @('desktop\Check.cs')
    Build-Program 'desktop\codex.exe' @('desktop\Launcher.cs') 'exe'
} finally {
    Pop-Location
}
