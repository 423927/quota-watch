using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
class QuotaLauncher {
 static string Quote(string s) {
  return "\"" + Regex.Replace(Regex.Replace(s, @"(\\*)""", "$1$1\\\""),@"(\\+)$","$1$1") + "\"";
 }
 static int Main(string[] args) {
  var folder=AppDomain.CurrentDomain.BaseDirectory;
  var bin=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"OpenAI","Codex","bin");
  var real=Directory.GetFiles(bin,"codex.exe",SearchOption.AllDirectories).OrderByDescending(File.GetLastWriteTimeUtc).FirstOrDefault();
  if(real==null){Console.Error.WriteLine("Codex executable unavailable");return 1;}
  var node=Path.GetFullPath(Path.Combine(folder,"..","runtime","node.exe"));
  if(!File.Exists(node))node=@"C:\Program Files\nodejs\node.exe";
  var shim=Path.Combine(folder,"desktop.cjs");
  var index=Array.IndexOf(args,"app-server");
  bool use=index>=0 && File.Exists(node) && File.Exists(shim) &&
   !args.Skip(index+1).Any(x=>new[]{"proxy","daemon","generate-ts","generate-json-schema","--help","--version","--print-startup-config"}.Contains(x)) &&
   !args.Any(x=>x.StartsWith("unix:")||x.StartsWith("ws:")||x.StartsWith("--listen=")&&x!="--listen=stdio://") &&
   (!args.Contains("--listen")||args.Contains("stdio://"));
  string cmd=String.Join(" ",args.Select(Quote));
  var info=new ProcessStartInfo(use?node:real,(use?Quote(shim)+" "+Quote(real)+" ":"")+cmd);
  info.UseShellExecute=false;
  info.EnvironmentVariables.Remove("CODEX_CLI_PATH");
  using(var child=Process.Start(info)){child.WaitForExit();return child.ExitCode;}
 }
}
