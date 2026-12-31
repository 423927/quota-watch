using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Windows.Forms;
using System.Collections.Generic;
using System.Web.Script.Serialization;
class Check {
 static string root=AppDomain.CurrentDomain.BaseDirectory;
 static string dir=Path.Combine(root,"desktop");
 static string exe=Path.Combine(dir,"codex.exe");
 static bool configured(){return String.Equals(Environment.GetEnvironmentVariable("CODEX_CLI_PATH",EnvironmentVariableTarget.User),exe,StringComparison.OrdinalIgnoreCase);}
 static Process parent(int id){
  using(var p=new ManagementObject("Win32_Process.Handle='"+id+"'"))return Process.GetProcessById(Convert.ToInt32(p["ParentProcessId"]));
 }
 static bool live(string file){
  try{
   var stamp=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
   if(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-Convert.ToInt64(stamp["time"])>15000)return false;
   using(var launcher=parent(int.Parse(Path.GetFileNameWithoutExtension(file).Substring(5))))
   using(var host=parent(launcher.Id)){
    return String.Equals(launcher.ProcessName,"codex",StringComparison.OrdinalIgnoreCase)&&new[]{"ChatGPT","Codex"}.Contains(host.ProcessName,StringComparer.OrdinalIgnoreCase);
   }
  }catch{return false;}
 }
 [STAThread]static void Main(string[] args){
  if(args.Contains("--remove")){
   if(configured()&&MessageBox.Show("移除额度监控的桌面端启动设置？重新启动桌面端后生效。","取消接入",MessageBoxButtons.YesNo)==DialogResult.Yes)
    Environment.SetEnvironmentVariable("CODEX_CLI_PATH",null,EnvironmentVariableTarget.User);
   return;
  }
  string text=(configured()?"启动配置已写入":"启动配置未启用")+"\n"+(Directory.GetFiles(dir,"live-*.json").Any(live)?"桌面端已接入":"未检测到桌面端接入。请完整退出后重新打开桌面端，进入会话，稍等数秒再检查。");
  if(File.Exists(root+"paused"))text+="\n托盘监控已停用。";
  if(args.Contains("--text")){using(var w=new StreamWriter(Console.OpenStandardOutput(),new System.Text.UTF8Encoding(false)))w.WriteLine(text);}else MessageBox.Show(text,"额度监控");
 }
}
