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
 static string nodePath(){
  var bundled=Path.Combine(root,"runtime","node.exe");
  return File.Exists(bundled)?bundled:@"C:\Program Files\nodejs\node.exe";
 }
 static bool enabled(){return File.Exists(root+"enable-actions");}
 static void options(ContextMenuStrip menu){
  var actions=new ToolStripMenuItem("启用会话操作");
  var desktop=new ToolStripMenuItem("接入桌面端");
  var target=EnvironmentVariableTarget.User;
  var launcher=Path.Combine(root,"desktop","codex.exe");
  Func<string> current=()=>Environment.GetEnvironmentVariable("CODEX_CLI_PATH",target);
  Func<bool> linked=()=>String.Equals(current(),launcher,StringComparison.OrdinalIgnoreCase);
  menu.Opening+=(s,e)=>{
   actions.Checked=enabled();
   desktop.Checked=linked();
   nowItem.Enabled=enabled()&&!manualBusy;
   afterItem.Enabled=enabled()&&!manualBusy&&!afterBusy;
  };
  actions.Click+=(s,e)=>{
   try{
    if(enabled()){
     File.Delete(root+"enable-actions");
     MessageBox.Show("已关闭会话操作。已提交的请求无法撤回。","额度监控");
    }else{
     if(!File.Exists(nodePath())||!File.Exists(root+"compact.cjs")||!File.Exists(root+"node_modules\\ws\\index.js")){
      MessageBox.Show("缺少运行文件，请完整解压便携包后再试。","额度监控");return;
     }
     if(MessageBox.Show("开启后会读取本机会话记录。5 小时额度剩余不超过 5% 或每周不超过 1% 时，可能中断多个项目的任务和对应终端。闲置会话也可能自动压缩。\n\n压缩会消耗额度，摘要可能丢失细节。确认启用吗？","启用会话操作",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
     File.WriteAllText(root+"enable-actions","");
    }
    next=DateTime.MinValue;
   }catch(Exception ex){MessageBox.Show(ex.Message,"无法切换会话操作");}
  };
  desktop.Click+=(s,e)=>{
   try{
    bool remove=linked();
    if(!remove&&!String.IsNullOrEmpty(current())){
     MessageBox.Show("CODEX_CLI_PATH 已指向其他程序，保留原设置。","桌面端接入");return;
    }
    if(!remove&&(!File.Exists(launcher)||!File.Exists(nodePath())||!File.Exists(root+"desktop\\desktop.cjs"))){
     MessageBox.Show("缺少启动程序，请先完整解压便携包。","桌面端接入");return;
    }
    string prompt=remove?"移除此工具设置的用户变量 CODEX_CLI_PATH 吗？":
     "这会将用户变量 CODEX_CLI_PATH 指向以下启动程序，接入桌面端正在使用的会话。\n\n"+launcher+"\n\n启动程序会在本机转发对话和工具参数。移动或删除目录前请先取消接入。确认继续吗？";
    if(MessageBox.Show(prompt,"桌面端接入",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
    if(remove?!linked():!String.IsNullOrEmpty(current()))return;
    Environment.SetEnvironmentVariable("CODEX_CLI_PATH",remove?null:launcher,target);
    MessageBox.Show((remove?"已移除设置。":"已写入设置。")+"请完整退出并重开桌面端。","桌面端接入");
   }catch(Exception ex){MessageBox.Show(ex.Message,"无法更改接入设置");}
  };
  menu.Items.Add(actions);
  menu.Items.Add(desktop);
  menu.Items.Add("检查桌面端接入",null,(s,e)=>{
   try{Process.Start(new ProcessStartInfo(root+"检查接入.exe"){UseShellExecute=false});}
   catch{MessageBox.Show("请确认检查接入.exe 位于程序目录。","额度监控");}
  });
 }
 static void scan(bool delayLow){
   if(!enabled())return;
  if(worker!=null&&!worker.HasExited&&delayLow==false)return;
  try{
   if(worker!=null)worker.Dispose();
   worker=Process.Start(new ProcessStartInfo(nodePath(),"compact.cjs"){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true});
  }catch{worker=null;tray.ShowBalloonTip(5000,"额度监控","无法启动压缩程序，请检查 Node.js。",ToolTipIcon.Error);}
 }
 static ToolStripItem nowItem,afterItem;
 static bool manualBusy,afterBusy;
 static DateTime drainNext;
 static async void compact(string mode){
  if(!enabled()){
    if(mode!="--drain")tray.ShowBalloonTip(5000,"额度监控","仅监控额度。右击托盘图标，选择“启用会话操作”。",ToolTipIcon.Info);
    return;
   }
   bool immediate=mode=="--now";
  if(manualBusy||(!immediate&&afterBusy))return;
  if(immediate)manualBusy=true;else afterBusy=true;
  nowItem.Enabled=!manualBusy;afterItem.Enabled=false;
  try{
   var si=new ProcessStartInfo(nodePath(),"manual.cjs "+mode){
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
  // 让同一个 Node.js 客户端处理协议，避免控制台编码给第一条 JSON 消息添加字节序标记。
  var info=new ProcessStartInfo(nodePath(),"limits.cjs"){
   UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root,
   RedirectStandardOutput=true,RedirectStandardError=true,
   StandardOutputEncoding=System.Text.Encoding.UTF8
  };
  using(var proc=Process.Start(info)){
   proc.BeginErrorReadLine();
   var result=proc.StandardOutput.ReadToEndAsync();
   if(!proc.WaitForExit(20000)){
    try{proc.Kill();}catch{}
    throw new TimeoutException();
   }
   if(proc.ExitCode!=0||!result.Wait(1000))throw new IOException();
   return json.DeserializeObject(result.Result);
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
   options(menu);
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
     if(enabled()&&Directory.Exists(root+"queue")&&Directory.GetFiles(root+"queue","*.after").Length>0)compact("--drain");
    }};
   try{File.Delete(root+"paused");}
   catch{MessageBox.Show("请将完整压缩包解压到有写入权限的个人文件夹。","额度监控");tray.Dispose();bar.Dispose();return;}
   timer.Start();Application.Run();bar.Dispose();tray.Dispose();
  }
 }
}
