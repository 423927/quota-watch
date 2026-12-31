using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Web.Script.Serialization;

sealed class CompactBar : Form {
 [StructLayout(LayoutKind.Sequential)] struct Rect {public int left,top,right,bottom;}
 [StructLayout(LayoutKind.Sequential,Pack=1)] struct Blend {public byte op,flags,alpha,format;}
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int id);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int key,out Rect r,int size);
 [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h,IntPtr dest,ref Point pt,ref Size size,IntPtr src,ref Point origin,int color,ref Blend blend,int flags);
 [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
 [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
 [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
 [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
 public static void InitDpi(){try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}}
 protected override bool ShowWithoutActivation {get{return true;}}
 protected override CreateParams CreateParams {get{var cp=base.CreateParams;cp.ExStyle|=0x08080080;return cp;}}
 protected override void WndProc(ref Message m){
  if(m.Msg==0x21){m.Result=new IntPtr(3);return;}
  base.WndProc(ref m);
 }
 public sealed class Settings {public double dx,dy;public int zoom=100;public bool enabled=true;}
 static readonly string file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"toolbar.json");
 readonly JavaScriptSerializer json=new JavaScriptSerializer();
 Settings cfg=new Settings();
 readonly Action<string> run;
 readonly Func<bool> isBusy;
 readonly Timer timer=new Timer();
 readonly ToolTip tip=new ToolTip{InitialDelay=420,ReshowDelay=80,ShowAlways=true};
 IntPtr target;
 Rectangle area;
 float scale=1;
 int hot=-1,pressed=-1;
 bool moving,busy;
 Point down,start,pos;
 Size size;
 public bool ActiveBar {get{return cfg.enabled;}set{cfg.enabled=value;Save();Follow();}}
 void Save(){try{File.WriteAllText(file,json.Serialize(cfg));}catch{}}
 public void ResetBar(){cfg=new Settings();Save();target=IntPtr.Zero;Follow();}
 public void Zoom(int delta){
  int old=cfg.zoom;cfg.zoom=Math.Max(70,Math.Min(180,cfg.zoom+delta));
  if(!area.IsEmpty){
   var p=BarOrigin(area,scale,old);var next=BarOrigin(area,scale,cfg.zoom);
   cfg.dx+=(p.X-next.X)/scale+80*(old-cfg.zoom)/100.0;
   cfg.dy+=(p.Y-next.Y)/scale+20*(old-cfg.zoom)/100.0;
  }
  Save();target=IntPtr.Zero;Follow();
 }
 public CompactBar(Action<string> action,Func<bool> pending){
  run=action;isBusy=pending;
  try{cfg=json.Deserialize<Settings>(File.ReadAllText(file))??new Settings();}catch{}
  cfg.zoom=Math.Max(70,Math.Min(180,cfg.zoom));
  FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;
  StartPosition=FormStartPosition.Manual;AutoScaleMode=AutoScaleMode.None;
  Text="会话压缩";Cursor=Cursors.Hand;
  timer.Interval=40;timer.Tick+=(s,e)=>Follow();timer.Start();
 }
 protected override void Dispose(bool disposing){if(disposing){timer.Dispose();tip.Dispose();}base.Dispose(disposing);}
 static bool IsDesktop(IntPtr h){
  try{
   int id;GetWindowThreadProcessId(h,out id);
   using(var p=Process.GetProcessById(id)){
    if(!String.Equals(p.ProcessName,"ChatGPT",StringComparison.OrdinalIgnoreCase)&&!String.Equals(p.ProcessName,"Codex",StringComparison.OrdinalIgnoreCase))return false;
    return p.MainModule.FileName.IndexOf("OpenAI.Codex",StringComparison.OrdinalIgnoreCase)>=0;
   }
  }catch{return false;}
 }
 static int Round(double n){return (int)Math.Round(n);}
 internal static Point BarOrigin(Rectangle r,float dpi,int zoom){
  // 以左侧栏底部为基准，两个按钮与额度圆环的中心等距。
  double pitch=40.0*zoom/100;
  return new Point(r.Left+Round((223.2-2.5*pitch)*dpi),r.Bottom-Round((71.2+pitch/2)*dpi));
 }
 Point Clamp(Point p){
  return new Point(Math.Max(area.Left,Math.Min(area.Right-size.Width,p.X)),Math.Max(area.Top,Math.Min(area.Bottom-size.Height,p.Y)));
 }
 IntPtr previous;bool match;
 string lastState;
 void State(string value){
  if(value==lastState)return;
  lastState=value;
  try{File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"toolbar-status.json"),
   json.Serialize(new{state=value,time=DateTimeOffset.UtcNow.ToUnixTimeSeconds(),width=size.Width,height=size.Height,left=pos.X-area.Left,fromBottom=area.Bottom-pos.Y}));}catch{}
 }
 void Follow(){

  var h=GetForegroundWindow();
  if(h!=previous){previous=h;match=h!=IntPtr.Zero&&IsDesktop(h);}
  if(!cfg.enabled||!match||IsIconic(h)){timer.Interval=160;State(cfg.enabled?"background":"disabled");if(Visible)Hide();target=IntPtr.Zero;pressed=-1;moving=false;hot=-1;Cursor=Cursors.Hand;return;}
  timer.Interval=32;
  Rect r;
  if(DwmGetWindowAttribute(h,9,out r,16)!=0&&!GetWindowRect(h,out r))return;
  var bounds=Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom);
  float dpi=Math.Max(1f,GetDpiForWindow(h)/96f);
  if(bounds.Width<270*dpi||bounds.Height<190*dpi){State("small");Hide();target=IntPtr.Zero;return;}
  var newBusy=isBusy();
  if(target==h&&bounds==area&&busy==newBusy&&scale==dpi&&Visible)return;
  target=h;area=bounds;scale=dpi;busy=newBusy;
  size=new Size(Round(80*dpi*cfg.zoom/100.0),Round(40*dpi*cfg.zoom/100.0));
  var anchor=BarOrigin(area,scale,cfg.zoom);
  pos=Clamp(new Point(anchor.X+Round(cfg.dx*scale),anchor.Y+Round(cfg.dy*scale)));
  if(!Visible){Bounds=new Rectangle(pos,size);Show();}
  Draw();
 }
 public static Bitmap Art(Size size,int hot,int pressed,bool busy){
  var b=new Bitmap(size.Width,size.Height,PixelFormat.Format32bppPArgb);
  using(var g=Graphics.FromImage(b)){
   g.SmoothingMode=SmoothingMode.AntiAlias;
   g.ScaleTransform(size.Width/64f,size.Height/32f);
   using(var hit=new SolidBrush(Color.FromArgb(2,23,26,30)))g.FillRectangle(hit,0,0,64,32);
   for(int i=0;i<2;i++){
    var state=g.Save();g.TranslateTransform(i*32,0);
    if(hot==i&&!busy)using(var bg=new SolidBrush(Color.FromArgb(pressed==i?65:36,192,198,205)))g.FillEllipse(bg,2,2,28,28);
    var color=busy?Color.FromArgb(125,150,156,162):hot==i?Color.FromArgb(233,236,240):Color.FromArgb(157,162,168);
    using(var p=new Pen(color,1.65f)){
     p.StartCap=p.EndCap=LineCap.Round;p.LineJoin=LineJoin.Round;
     if(i==0){
      for(int n=0;n<4;n++){
       g.DrawLines(p,new[]{new PointF(8,13),new PointF(13,13),new PointF(13,8)});
       g.DrawLine(p,8,8,13,13);
       g.TranslateTransform(32,0);g.RotateTransform(90);
      }
     }else{
      g.DrawArc(p,7.8f,7.8f,16.4f,16.4f,78,296);
      g.DrawLines(p,new[]{new PointF(16,11),new PointF(16,16),new PointF(18.8f,17.6f)});
      g.DrawLines(p,new[]{new PointF(18,22),new PointF(20.5f,24.5f),new PointF(25.2f,19.3f)});
     }
    }
    g.Restore(state);
   }
  }
  return b;
 }
 void Draw(){
  if(!Visible||size.IsEmpty)return;
  using(var img=Art(size,hot,pressed,busy)){
   var dc=CreateCompatibleDC(IntPtr.Zero);var bitmap=img.GetHbitmap(Color.FromArgb(0));var old=SelectObject(dc,bitmap);
   try{var origin=Point.Empty;var blend=new Blend{alpha=255,format=1};State(UpdateLayeredWindow(Handle,IntPtr.Zero,ref pos,ref size,dc,ref origin,0,ref blend,2)?"visible":"render-error");}
   finally{SelectObject(dc,old);DeleteObject(bitmap);DeleteDC(dc);}
  }
 }
 int Hit(Point p){return !new Rectangle(Point.Empty,size).Contains(p)?-1:p.X<size.Width/2?0:1;}
 protected override void OnMouseDown(MouseEventArgs e){
  if(e.Button!=MouseButtons.Left)return;
  down=Cursor.Position;start=pos;pressed=Hit(e.Location);moving=false;Capture=true;Draw();
 }
 protected override void OnMouseMove(MouseEventArgs e){
  int i=Hit(e.Location);
  if(pressed>=0&&Capture){
   var pt=Cursor.Position;int x=pt.X-down.X,y=pt.Y-down.Y;
   if(Math.Abs(x)+Math.Abs(y)>5*scale)moving=true;
   if(moving){tip.Hide(this);Cursor=Cursors.SizeAll;pos=Clamp(new Point(start.X+x,start.Y+y));Draw();return;}
  }
  if(i==hot)return;hot=i;
  tip.SetToolTip(this,busy?"正在处理…":i==0?"立即停止最近活跃任务并压缩 · 拖动调整位置":"任务完成后自动压缩 · 拖动调整位置");
  Draw();
 }
 protected override void OnMouseLeave(EventArgs e){hot=-1;Draw();}
 protected override void OnMouseUp(MouseEventArgs e){
  if(e.Button!=MouseButtons.Left||pressed<0)return;
  bool fire=!moving&&pressed==Hit(e.Location)&&!isBusy()&&GetForegroundWindow()==target;
  int i=pressed;
  if(moving){
   var anchor=BarOrigin(area,scale,cfg.zoom);cfg.dx=(pos.X-anchor.X)/scale;cfg.dy=(pos.Y-anchor.Y)/scale;Save();
  }
  moving=false;pressed=-1;Capture=false;Cursor=Cursors.Hand;Draw();
  if(fire)run(i==0?"--now":"--after");
 }
}
