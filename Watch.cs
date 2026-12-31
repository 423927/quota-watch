using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Drawing;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Linq;
class Watch {
 static string root=AppDomain.CurrentDomain.BaseDirectory;
 static NotifyIcon tray;
 static string status="正在查询账号额度";
 static bool busy;
 static Process worker;
 static string lastResult(){
  try{
   dynamic data=json.DeserializeObject(File.ReadAllText(root+"last.json"));
   return Convert.ToDateTime(data["time"]).ToLocalTime().ToString("MM-dd HH:mm:ss")+"  "+data["message"];
  }catch{return "暂无压缩记录";}
 }
 static bool enabled(){return File.Exists(root+"enable-actions");}
 static void scan(bool delayLow){
   if(!enabled())return;
  if(worker!=null&&!worker.HasExited&&delayLow==false)return;
  try{
   if(worker!=null)worker.Dispose();
   worker=Process.Start(new ProcessStartInfo(@"C:\Program Files\nodejs\node.exe","compact.cjs"){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true});
  }catch{worker=null;tray.ShowBalloonTip(5000,"额度监控","无法启动压缩程序，请检查 Node.js。",ToolTipIcon.Error);}
 }
 static ToolStripItem nowItem,afterItem;
 static bool manualBusy,afterBusy;
 static DateTime drainNext;
 static async void compact(string mode){
  if(!enabled()){
    if(mode!="--drain")tray.ShowBalloonTip(5000,"额度监控","仅监控额度。启用会话操作前请阅读说明。",ToolTipIcon.Info);
    return;
   }
   bool immediate=mode=="--now";
  if(manualBusy||(!immediate&&afterBusy))return;
  if(immediate)manualBusy=true;else afterBusy=true;
  nowItem.Enabled=!manualBusy;afterItem.Enabled=false;
  try{
   var si=new ProcessStartInfo(@"C:\Program Files\nodejs\node.exe","manual.cjs "+mode){
    WorkingDirectory=root,CreateNoWindow=true,UseShellExecute=false,
    RedirectStandardOutput=true,StandardOutputEncoding=System.Text.Encoding.UTF8
   };
   using(var proc=Process.Start(si)){
    string message=(await proc.StandardOutput.ReadToEndAsync()).Trim();
    if(message.Length>0 && !(mode=="--drain"&&message.StartsWith("已有压缩")))
     tray.ShowBalloonTip(8000,"一键压缩",message,ToolTipIcon.Info);
   }
  }catch{tray.ShowBalloonTip(6000,"一键压缩","无法运行压缩程序。",ToolTipIcon.Error);}
  finally{if(immediate)manualBusy=false;else afterBusy=false;nowItem.Enabled=!manualBusy;afterItem.Enabled=!manualBusy&&!afterBusy;}
 }
 static DateTime next;
 static JavaScriptSerializer json=new JavaScriptSerializer();
 static dynamic read(){
  var bin=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"OpenAI","Codex","bin");
  var exe=Directory.GetFiles(bin,"codex.exe",SearchOption.AllDirectories).OrderByDescending(File.GetLastWriteTimeUtc).First();
  var si=new ProcessStartInfo(exe,"app-server"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,WorkingDirectory=root};
  using(var proc=Process.Start(si)){
   try{
    proc.BeginErrorReadLine();
    proc.StandardInput.WriteLine("{\"method\":\"initialize\",\"id\":1,\"params\":{\"clientInfo\":{\"name\":\"quota_watch\",\"version\":\"1.0\"}}}");
    var sw=Stopwatch.StartNew();
    while(sw.ElapsedMilliseconds<18000){
     var line=proc.StandardOutput.ReadLineAsync();
     if(!line.Wait(18000-(int)sw.ElapsedMilliseconds)||line.Result==null)break;
     dynamic r=json.DeserializeObject(line.Result);
     if(!r.ContainsKey("id"))continue;
     if(r.ContainsKey("error"))break;
     if(r["id"]==1){
      proc.StandardInput.WriteLine("{\"method\":\"initialized\"}");
      proc.StandardInput.WriteLine("{\"method\":\"account/rateLimits/read\",\"id\":2}");
     }else if(r["id"]==2){
      dynamic b=r["result"];
      return b.ContainsKey("rateLimitsByLimitId") && b["rateLimitsByLimitId"]!=null ? b["rateLimitsByLimitId"]["codex"]:b["rateLimits"];
     }
    }
    throw new IOException();
   }finally{proc.StandardInput.Close();if(!proc.WaitForExit(1000))proc.Kill();}
  }
 }
 static async void refresh(){
  if(busy)return;
  busy=true;
  int delay=60;
  try{
   dynamic data=await Task.Run<object>(()=>(object)read());
   var rows=new List<object>();var lines=new List<string>();var keys=new List<string>();
   int min=101;
   long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
   foreach(string field in new[]{"primary","secondary"}){
    dynamic w=data[field];
    if(w==null||w["usedPercent"]==null)continue;
    int mins=Convert.ToInt32(w["windowDurationMins"]);
    if(mins!=300 && mins!=10080)continue;
    long reset=Convert.ToInt64(w["resetsAt"]);
    if(reset>0 && reset<=now)continue;
    int left=Math.Max(0,100-(int)Math.Floor(Convert.ToDouble(w["usedPercent"])));
    string name=mins==300?"5 小时":"每周";
    string time=reset>0?DateTimeOffset.FromUnixTimeSeconds(reset).LocalDateTime.ToString("MM-dd HH:mm"):"未知";
    lines.Add(name+"剩余 "+left+"%   重置 "+time);
    rows.Add(new {mins,left,reset});
    min=Math.Min(min,left);
    if(left<=(mins==10080?1:5))keys.Add(mins+"-"+((reset+30)/60));
   }
   if(rows.Count==0)throw new IOException();
   status=(enabled()?"已启用会话操作\n":"仅监控额度\n")+String.Join("\n",lines)+"\n更新于 "+DateTime.Now.ToString("HH:mm:ss");
   tray.Text="账号额度 · 最低剩余 "+min+"%";
   tray.Icon=keys.Count>0?SystemIcons.Error:min<=10?SystemIcons.Warning:SystemIcons.Information;
   string file=root+"status.json";
   File.WriteAllText(file+".tmp",json.Serialize(new {now,rows}));
   if(File.Exists(file))File.Replace(file+".tmp",file,null);else File.Move(file+".tmp",file);
   string history=root+"alert.txt";
   string[] old=File.Exists(history)?File.ReadAllLines(history):new string[0];
   if(keys.Except(old).Any())tray.ShowBalloonTip(10000,"账号额度已达到暂停阈值",status,ToolTipIcon.Warning);
   File.WriteAllLines(history,keys);
   delay=min<=10?30:60;
   if(enabled()){Directory.CreateDirectory(root+"queue");scan(keys.Count>0);}
  }catch{
   delay=20;status="暂时无法读取账号额度，20 秒后重试";
   tray.Text=status;tray.Icon=SystemIcons.Question;
   try{File.Delete(root+"status.json");}catch{}
  }finally{next=DateTime.UtcNow.AddSeconds(delay);busy=false;}
 }
 [STAThread] static void Main(){
  CompactBar.InitDpi();
  bool first;
  using(var mutex=new Mutex(true,@"Local\QuotaWatchTrayV1",out first)){
   if(!first)return;
   var menu=new ContextMenuStrip();
   menu.Items.Add("查看额度",null,(s,e)=>MessageBox.Show(status,"账号额度"));
   nowItem=menu.Items.Add("一键压缩（立即停止活跃任务）",null,(s,e)=>compact("--now"));
   afterItem=menu.Items.Add("任务完成后自动压缩",null,(s,e)=>compact("--after"));
   var bar=new CompactBar(compact,()=>manualBusy);
   var controls=new ToolStripMenuItem("悬浮工具条");
   var toggle=new ToolStripMenuItem("显示工具条"){CheckOnClick=true,Checked=bar.ActiveBar};
   toggle.CheckedChanged+=(s,e)=>bar.ActiveBar=toggle.Checked;
   controls.DropDownItems.Add(toggle);
   controls.DropDownItems.Add("放大",null,(s,e)=>bar.Zoom(10));
   controls.DropDownItems.Add("缩小",null,(s,e)=>bar.Zoom(-10));
   controls.DropDownItems.Add("重置位置与大小",null,(s,e)=>{bar.ResetBar();toggle.Checked=true;});
   menu.Items.Add(controls);
   menu.Items.Add("最近压缩状态",null,(s,e)=>MessageBox.Show(lastResult(),"最近压缩状态"));
   menu.Items.Add("立即刷新",null,(s,e)=>refresh());
   menu.Items.Add("退出监控",null,(s,e)=>{File.WriteAllText(root+"paused","");Application.Exit();});
   tray=new NotifyIcon{Text=status,Icon=SystemIcons.Information,ContextMenuStrip=menu,Visible=true};
   tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left)MessageBox.Show(status,"账号额度");};
   var timer=new System.Windows.Forms.Timer{Interval=1000};
   timer.Tick+=(s,e)=>{if(DateTime.UtcNow>=next)refresh();
    if(!manualBusy&&DateTime.UtcNow>=drainNext){
     drainNext=DateTime.UtcNow.AddSeconds(6);
     if(Directory.Exists(root+"queue")&&Directory.GetFiles(root+"queue","*.after").Length>0)compact("--drain");
    }};
   File.Delete(root+"paused");
   timer.Start();Application.Run();bar.Dispose();tray.Dispose();
  }
 }
}
