// Compiled by the visible Windows desktop helper in the paired user's session.
// The only input is one validated JSON action. No global hooks or cursor changes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public static class DshWindow {
    public class Action {
        public string method, appId, windowId, snapshotId, key, text, button;
        public int width, height, x, y, toX, toY, lines, count;
    }

    [StructLayout(LayoutKind.Sequential)] struct Rect {
        public int left, top, right, bottom;
    }
    delegate bool Callback(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder buf, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(IntPtr h, int kind, out int value, int size, out int needed);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int x,y,data;
        public uint flags,time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Key {
        public ushort code, scan;
        public uint flags,time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] struct Union {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Key key;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input {
        public uint type;
        public Union value;
    }
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] events, int size);

    static void Check(bool ok, string message) {
        if (!ok) throw new InvalidOperationException(message);
    }
    // Node keeps stdin open for the duration of this action. Closing it on
    // disconnect lets a drag release its button in finally before we exit.
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buffer, uint size,
        IntPtr read, out uint available, IntPtr remaining);
    public static bool Connected() {
        uint available;
        return PeekNamedPipe(GetStdHandle(-10),IntPtr.Zero,0,IntPtr.Zero,out available,IntPtr.Zero) && available==0;
    }
    static void Unlocked() {
        Check(Connected(), "配对已断开。");
        int active, size;
        Check(Environment.UserInteractive && GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()),
            6, out active, 4, out size) && active != 0, "桌面已锁定或切换，请解锁后重试。");
    }
    static Rectangle Bounds(IntPtr h) {
        Rect r;
        Check(GetWindowRect(h, out r) && r.right>r.left && r.bottom>r.top, "窗口尺寸无效。");
        return Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom);
    }
    class Target {
        public IntPtr hwnd;
        public string appId, name, path, windowId;
    }

    // Query only. WindowsPrincipal.IsInRole can require a duplicable primary
    // token. Read enabled group SIDs directly so a filtered admin's deny-only
    // SID is not mistaken for an elevated desktop application.
    const uint TokenQuery = 0x0008;
    const uint Enabled = 0x00000004;
    const int TokenGroups = 2, TokenElevation = 20;
    [StructLayout(LayoutKind.Sequential)] struct Group {
        public IntPtr sid;
        public uint attributes;
    }
    [StructLayout(LayoutKind.Sequential)] struct Groups {
        public uint count;
        public Group first;
    }
    [DllImport("advapi32.dll",SetLastError=true)]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int length, out int required);
    static readonly SecurityIdentifier admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null);

    public static bool StandardOwner(IntPtr process, SecurityIdentifier user) {
        IntPtr token;
        Check(OpenProcessToken(process,TokenQuery,out token),"无法读取窗口所属进程的身份。");
        try {
            using (var owner = new WindowsIdentity(token)) {
                if (!user.Equals(owner.User)) return false;
            }
            int size;
            GetTokenInformation(token,TokenGroups,IntPtr.Zero,0,out size);
            int start = Marshal.OffsetOf(typeof(Groups),"first").ToInt32();
            int stride = Marshal.SizeOf(typeof(Group));
            Check(size>=start && size<=1024*1024,"无法查询窗口账户的组信息。");
            IntPtr buf = Marshal.AllocHGlobal(size);
            try {
                int used;
                Check(GetTokenInformation(token,TokenElevation,buf,sizeof(int),out used) && used==4,"无法核对进程提升状态。");
                if (Marshal.ReadInt32(buf)!=0) return false;
                Check(GetTokenInformation(token,TokenGroups,buf,size,out used) && used>=start && used<=size,
                    "无法读取窗口账户的组信息。");
                int count = Marshal.ReadInt32(buf);
                Check(count>=0 && count<=(used-start)/stride,"窗口账户的组信息无效。");
                for (int i=0;i<count;i++) {
                    var g = (Group)Marshal.PtrToStructure(IntPtr.Add(buf,start+i*stride),typeof(Group));
                    if ((g.attributes & Enabled)!=0 && admins.Equals(new SecurityIdentifier(g.sid))) return false;
                }
                return true;
            } finally { Marshal.FreeHGlobal(buf); }
        } finally { CloseHandle(token); }
    }

    // Never read titles, capture content or send input during discovery.
    static Target Identify(IntPtr h, out bool failed) {
        failed = false;
        int pid, cloaked;
        if (!IsWindowVisible(h) || GetWindowThreadProcessId(h,out pid)==0 ||
            DwmGetWindowAttribute(h,14,out cloaked,4)!=0 || cloaked!=0) return null;
        try {
            using (var p = Process.GetProcessById(pid))
            using (var self = Process.GetCurrentProcess())
            using (var me = WindowsIdentity.GetCurrent()) {
                if (p.SessionId!=self.SessionId || pid==self.Id || !StandardOwner(p.Handle,me.User)) return null;
                string path = p.MainModule.FileName;
                if (String.IsNullOrEmpty(path) || path.Length>512 || !Path.IsPathRooted(path)) return null;
                string id;
                using (var hash = SHA256.Create()) {
                    id = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(path)),0,12).Replace("-","").ToLowerInvariant();
                }
                return new Target { hwnd=h, appId=id, path=path, name=Path.GetFileName(path),
                    windowId=pid+":"+p.StartTime.ToUniversalTime().Ticks+":"+h.ToInt64() };
            }
        } catch {
            failed = true;
            return null;
        }
    }

    static object Discover(Action a) {
        var apps = new List<object>();
        var windows = new List<object>();
        var seen = new HashSet<string>();
        bool listing = a.method=="getApps";
        int failures = 0;
        bool enumerated = EnumWindows(delegate(IntPtr h, IntPtr unused) {
            bool failed;
            var t = Identify(h,out failed);
            if (failed) failures++;
            if (t==null) return true;
            if (listing) {
                if (seen.Add(t.appId)) apps.Add(new { t.appId, t.name, t.path });
            } else if (t.appId==a.appId) {
                var title = new StringBuilder(256);
                GetWindowText(h,title,title.Capacity);
                windows.Add(new { t.windowId, title=title.ToString(), foreground=h==GetForegroundWindow(), minimized=IsIconic(h) });
            }
            return apps.Count<100 && windows.Count<100;
        }, IntPtr.Zero);
        Unlocked();
        Check(enumerated || apps.Count>=100 || windows.Count>=100,"Windows 未能枚举桌面窗口。");
        if (listing && apps.Count==0 && failures>0)
            throw new InvalidOperationException("没有可用的普通权限窗口。有 " + failures + " 个窗口无法核对所属账户或权限，请在同一账户打开普通应用后重试。");
        if (listing) return new { state="ok", apps };
        return new { state="ok", windows };
    }

    static void Verify(Action a, IntPtr hwnd) {
        Unlocked();
        bool failed;
        var target = Identify(hwnd,out failed);
        Check(!failed,"无法核对目标窗口的所属账户或权限。");
        Check(target!=null && target.appId==a.appId && target.windowId==a.windowId, "目标窗口已变化，请重新选择。");
        Check(!IsIconic(hwnd), "请先还原目标窗口。");
    }
    static void Focus(IntPtr hwnd, Rectangle bounds) {
        Unlocked();
        Check(GetForegroundWindow()==hwnd && Bounds(hwnd)==bounds && !IsIconic(hwnd),
            "目标窗口不在前台或位置已变化，请激活后重新截图。");
    }

    // Pure drawing in device pixels. The same painters are used by the
    // non-activating windows and the off-screen Windows regression tests.
    internal static class Cue {
        static readonly Color blue = Color.FromArgb(51,156,255);
        public static float Ease(float t) {
            t=Math.Max(0,Math.Min(1,t));
            return t*t*(3-2*t);
        }
        public const int TravelMs=110, FadeMs=410;
        public static float Press(Action a, float ms) {
            if (a.method=="drag") return 1-Ease(ms/140);
            if (a.method!="click") return 0;
            if (a.count==2 && ms>=165) ms-=165;
            return Ease(ms/48)*(1-Ease((ms-48)/115));
        }
        public static byte Fade(float ms) {
            return (byte)(255*(1-Ease(2*ms/FadeMs-1)));
        }
        public static float Breath(long ms) {
            return (float)(0.5-0.5*Math.Cos(ms*Math.PI*2/900));
        }
        public static int Pixels(float scale, int value) { return (int)Math.Round(value*scale); }
        public static Rectangle[] Edges(Rectangle screen, float scale) {
            int n=Math.Min(Math.Min(screen.Width,screen.Height)/2,Pixels(scale,24));
            return new [] {
                new Rectangle(screen.Left,screen.Top,screen.Width,n),
                new Rectangle(screen.Left,screen.Bottom-n,screen.Width,n),
                new Rectangle(screen.Left,screen.Top,n,screen.Height),
                new Rectangle(screen.Right-n,screen.Top,n,screen.Height)
            };
        }
        public static void Edge(Graphics g, Size size, int side, float breath) {
            // Each strip fades inwards. Overlap at corners combines the two
            // soft edges without allocating a desktop-sized back buffer.
            bool vertical=side<2;
            int length=vertical ? size.Height : size.Width;
            float d=0.67f+0.33f*breath;
            float start=side%2==0 ? 0 : length;
            float end=start+(side%2==0 ? length : -length);
            var from=vertical ? new PointF(0,start) : new PointF(start,0);
            var to=vertical ? new PointF(0,end) : new PointF(end,0);
            using (var brush=new LinearGradientBrush(from,to,blue,Color.Transparent)) {
                brush.InterpolationColors=new ColorBlend {
                    Positions=new [] { 0f,0.18f*d,0.58f*d,d*0.999f,1f },
                    Colors=new [] { Color.FromArgb(148,blue),Color.FromArgb(92,blue),
                        Color.FromArgb(31,blue),Color.FromArgb(0,blue),Color.FromArgb(0,blue) }
                };
                g.FillRectangle(brush,0,0,size.Width,size.Height);
            }
        }

        public static string Label(Action a) {
            switch (a.method) {
                case "screenshot": return "窗口截图";
                case "activate": return "激活窗口";
                case "pressKey": return "按键";
                case "typeText": return "输入文字";
                case "mouseMove": return "移动指针";
                case "click": return a.count==2 ? "双击" : a.button=="right" ? "右键单击" :
                    a.button=="middle" ? "中键单击" : "单击";
                case "scroll": return a.lines>0 ? "向下滚动" : "向上滚动";
                case "drag": return "拖动";
                default: return "";
            }
        }
        public static bool HasPointer(Action a) {
            return a.method=="mouseMove" || a.method=="click" || a.method=="drag" || a.method=="scroll";
        }
        public static Rectangle Banner(Rectangle screen, Rectangle window, Action a, float scale) {
            int w=Pixels(scale,272), h=Pixels(scale,76);
            int inset=Math.Min(Pixels(scale,32),Math.Max(0,(screen.Height-h)/4));
            var box=new Rectangle(screen.Left+(screen.Width-w)/2,screen.Top+inset,w,h);
            if (HasPointer(a)) {
                // Leave the input site (including a drag across the label) clear.
                var path=new Rectangle(window.Left+a.x,window.Top+a.y,1,1);
                if (a.method=="drag") path=Rectangle.Union(path,new Rectangle(window.Left+a.toX,window.Top+a.toY,1,1));
                path.Inflate(Pixels(scale,18),Pixels(scale,18));
                if (path.IntersectsWith(box)) {
                    box.Y=screen.Bottom-h-inset;
                    if (path.IntersectsWith(box)) {
                        // A long vertical drag can pass through both centres.
                        box.X=window.Left+a.toX<screen.Left+screen.Width/2
                            ? screen.Right-w : screen.Left;
                    }
                }
            }
            return box;
        }
        static GraphicsPath Rounded(float x, float y, float w, float h, float radius) {
            var path=new GraphicsPath();
            float d=radius*2;
            path.AddArc(x,y,d,d,180,90);
            path.AddArc(x+w-d,y,d,d,270,90);
            path.AddArc(x+w-d,y+h-d,d,d,0,90);
            path.AddArc(x,y+h-d,d,d,90,90);
            path.CloseFigure();
            return path;
        }
        public static void Status(Graphics g, float scale, string label, float phase) {
            g.ScaleTransform(scale,scale);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            using (var box=Rounded(16,16,240,44,9))
            using (var tint=new LinearGradientBrush(new Point(0,15),new Point(0,61),
                Color.FromArgb(0,128,215),Color.FromArgb(0,100,180)))
            using (var rim=new Pen(Color.FromArgb(168,187,232,255),1.3f))
            using (var font=new Font("Microsoft YaHei UI",14f,FontStyle.Regular,GraphicsUnit.Pixel))
            using (var family=font.FontFamily) {
                for (int i=14;i>=2;i-=2) {
                    using (var pen=new Pen(Color.FromArgb(4+(14-i)*2,125,208,255),i*2))
                        g.DrawPath(pen,box);
                }
                g.FillPath(tint,box);
                g.DrawPath(rim,box);
                var center=new PointF(-20+phase*255,38);
                var ink=Color.FromArgb(199,233,255);
                using (var shine=new LinearGradientBrush(new PointF(center.X-65,38),new PointF(center.X+65,38),ink,ink))
                using (var fmt=new StringFormat { Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center,
                    FormatFlags=StringFormatFlags.NoWrap }) {
                    shine.WrapMode=WrapMode.TileFlipX;
                    shine.InterpolationColors=new ColorBlend {
                        Positions=new [] { 0f,0.22f,0.5f,0.78f,1f },
                        Colors=new [] { ink,ink,Color.White,ink,ink }
                    };
                    using (var text=new GraphicsPath()) {
                        text.AddString("dsh 正在使用电脑",family,0,14,new PointF(92,37),fmt);
                        g.FillPath(shine,text);
                        text.Reset();
                        text.AddString(label,family,(int)FontStyle.Bold,14,new PointF(208,37),fmt);
                        g.FillPath(Brushes.White,text);
                    }
                    g.FillEllipse(Brushes.White,163,36.5f,3,3);
                }
            }
        }
        public const int Radius=48;
        public static void Pointer(Graphics g, float scale, float press, float tilt) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.TranslateTransform(Pixels(scale,Radius),Pixels(scale,Radius));
            g.ScaleTransform(scale,scale);
            g.RotateTransform(tilt);
            // The tip is the hot spot, including during the press animation.
            using (var cloud=new GraphicsPath()) {
                cloud.AddEllipse(-33,-32,82,82);
                using (var fog=new PathGradientBrush(cloud)) {
                    fog.CenterColor=Color.FromArgb(174+(int)(press*65),blue);
                    fog.SurroundColors=new [] { Color.FromArgb(0,blue) };
                    fog.SetSigmaBellShape(1);
                    g.FillPath(fog,cloud);
                }
            }
            float zoom=1-0.15f*press;
            g.ScaleTransform(zoom,zoom);
            using (var arrow=new GraphicsPath())
            using (var body=new SolidBrush(Color.FromArgb(19,24,32)))
            using (var outline=new Pen(Color.White,2.2f) { LineJoin=LineJoin.Round })
            using (var shade=new Pen(Color.FromArgb(85,0,67,147),4.2f) { LineJoin=LineJoin.Round }) {
                arrow.AddBezier(0,4,-1,0,1,-1,4,0);
                arrow.AddLine(4,0,25,7.4f);
                arrow.AddBezier(25,7.4f,28,8.6f,28,11,25,12.5f);
                arrow.AddLine(25,12.5f,15,17);
                arrow.AddLine(15,17,10.7f,26.5f);
                arrow.AddBezier(10.7f,26.5f,9.5f,29.5f,6.8f,29.5f,5.9f,26);
                arrow.CloseFigure();
                g.DrawPath(shade,arrow);
                g.FillPath(body,arrow);
                g.DrawPath(outline,arrow);
            }
        }
    }

    // UpdateLayeredWindow consumes a premultiplied, top-down BGRA surface.
    // Own the device context, its selected bitmap and the window together.
    [StructLayout(LayoutKind.Sequential)] struct Dib {
        public int size,width,height;
        public short planes,bits;
        public int compression,bytes,xppm,yppm,colors,important;
    }
    [StructLayout(LayoutKind.Sequential,Pack=1)] struct Blend {
        public byte op,flags,opacity,alpha;
    }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point p, int flags);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor,int kind,out uint x,out uint y);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref Point at,
        ref Size size, IntPtr src, ref Point from, int key, ref Blend blend, int flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, int flags);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc,ref Dib info,int colors,out IntPtr pixels,IntPtr section,int offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);

    internal sealed class Layer : NativeWindow, IDisposable {
        IntPtr dc,bitmap,previous;
        bool shown;
        public readonly Bitmap Surface;
        public Point At;
        public Layer(Rectangle bounds, string caption) {
            At=bounds.Location;
            try {
                dc=CreateCompatibleDC(IntPtr.Zero);
                Check(dc!=IntPtr.Zero,"无法创建设备上下文。");
                var info=new Dib { size=Marshal.SizeOf(typeof(Dib)),width=bounds.Width,height=-bounds.Height,planes=1,bits=32 };
                IntPtr pixels;
                bitmap=CreateDIBSection(dc,ref info,0,out pixels,IntPtr.Zero,0);
                Check(bitmap!=IntPtr.Zero && pixels!=IntPtr.Zero,"无法创建操作提示图层。");
                previous=SelectObject(dc,bitmap);
                Check(previous!=IntPtr.Zero,"无法选择操作提示图层。");
                Surface=new Bitmap(bounds.Width,bounds.Height,bounds.Width*4,PixelFormat.Format32bppPArgb,pixels);
                CreateHandle(new CreateParams {
                    Caption=caption,Style=unchecked((int)0x80000000), // WS_POPUP, initially hidden
                    ExStyle=0x08000000 | 0x80000 | 0x80 | 0x20 // NOACTIVATE, LAYERED, TOOLWINDOW, TRANSPARENT
                });
            } catch { Dispose(); throw; }
        }
        protected override void WndProc(ref Message m) {
            if (m.Msg==0x84) { m.Result=new IntPtr(-1); return; } // HTTRANSPARENT
            if (m.Msg==0x21) { m.Result=new IntPtr(3); return; } // MA_NOACTIVATE
            base.WndProc(ref m);
        }
        public Graphics Begin() {
            var g=Graphics.FromImage(Surface);
            try { g.Clear(Color.Transparent); return g; }
            catch { g.Dispose(); throw; }
        }
        public bool Submit(byte alpha) {
            var blend=new Blend { opacity=alpha,alpha=1 };
            Size size=Surface.Size;
            Point origin=Point.Empty;
            return UpdateLayeredWindow(Handle,IntPtr.Zero,ref At,ref size,dc,ref origin,0,ref blend,2);
        }
        public void Present(byte alpha) {
            Check(Submit(alpha),"无法绘制操作提示。");
            if (shown) return;
            // Show the already painted layer without activation or a blank flash.
            Check(SetWindowPos(Handle,new IntPtr(-1),0,0,0,0,0x53),"无法显示操作提示。");
            shown=true;
        }
        public void Dispose() {
            if (Handle!=IntPtr.Zero) DestroyHandle();
            if (Surface!=null) Surface.Dispose();
            if (previous!=IntPtr.Zero) SelectObject(dc,previous);
            if (bitmap!=IntPtr.Zero) DeleteObject(bitmap);
            if (dc!=IntPtr.Zero) DeleteDC(dc);
            dc=bitmap=previous=IntPtr.Zero;
        }
    }

    // One operation owns every layer. The animated preview never moves the
    // real mouse; only Move can do that after the usual target checks.
    sealed class Indicator : IDisposable {
        readonly List<Layer> edges=new List<Layer>();
        readonly Layer banner, pointer;
        readonly float scale;
        readonly string label;
        readonly Stopwatch clock=new Stopwatch();
        readonly Action action;
        readonly Rectangle bounds;
        long lastFrame=-50;
        Point? site;
        public Indicator(Action a, IntPtr h, Rectangle window) {
            action=a;
            bounds=window;
            label=Cue.Label(a);
            var target=new Point(bounds.Left+a.x,bounds.Top+a.y);
            var screen=Cue.HasPointer(a) && bounds.Contains(target)
                ? Screen.FromPoint(target).Bounds : Screen.FromHandle(h).Bounds;
            uint dpi, vertical;
            IntPtr monitor=MonitorFromPoint(new Point(screen.Left,screen.Top),2);
            if (GetDpiForMonitor(monitor,0,out dpi,out vertical)!=0 || dpi==0) dpi=GetDpiForWindow(h);
            scale=Math.Max(1,Math.Min(5,dpi/96f));
            try {
                foreach (var strip in Cue.Edges(screen,scale)) edges.Add(new Layer(strip,""));
                banner=new Layer(Cue.Banner(screen,window,a,scale),"dsh 正在使用电脑 · "+label);
                if (Cue.HasPointer(a)) {
                    int size=Cue.Pixels(scale,Cue.Radius)*2;
                    pointer=new Layer(new Rectangle(0,0,size,size),"");
                }
                clock.Start();
                Frame(255);
            } catch { Dispose(); throw; }
        }
        void Frame(byte opacity) {
            long ms=clock.ElapsedMilliseconds;
            if (ms-lastFrame<25 && opacity==255) return;
            lastFrame=ms;
            opacity=(byte)(opacity*(0.56f+0.44f*Cue.Ease(ms/90f)));
            float beat=Cue.Breath(ms);
            for (int i=0;i<edges.Count;i++) {
                var edge=edges[i];
                using (var g=edge.Begin()) Cue.Edge(g,edge.Surface.Size,i,beat);
                edge.Present((byte)(opacity*(0.76f+0.24f*beat)));
            }
            using (var g=banner.Begin()) Cue.Status(g,scale,label,(ms%530)/530f);
            banner.Present(opacity);
        }
        void PaintAt(Point p, float press, float tilt, byte opacity) {
            int r=pointer.Surface.Width/2;
            pointer.At=new Point(p.X-r,p.Y-r);
            using (var g=pointer.Begin()) Cue.Pointer(g,scale,press,tilt);
            pointer.Present(opacity);
        }
        public void Approach(IntPtr h) {
            if (pointer==null) return;
            Point from=Cursor.Position, to=new Point(bounds.Left+action.x,bounds.Top+action.y);
            if (!bounds.Contains(from) || !bounds.Contains(to) || GetAncestor(WindowFromPoint(from),2)!=h ||
                GetAncestor(WindowFromPoint(to),2)!=h) return;
            int dx=to.X-from.X, dy=to.Y-from.Y;
            if (Math.Abs(dx)+Math.Abs(dy)<Cue.Pixels(scale,16)) return;
            var travel=Stopwatch.StartNew();
            while (travel.ElapsedMilliseconds<Cue.TravelMs) {
                Focus(h,bounds);
                Check(Cursor.Position==from,"鼠标位置已改变，已停止操作。");
                float t=Cue.Ease((float)travel.ElapsedMilliseconds/Cue.TravelMs);
                var p=new Point(from.X+(int)Math.Round(dx*t),from.Y+(int)Math.Round(dy*t));
                float arc=4*t*(1-t);
                Frame(255);
                PaintAt(p,0,Math.Sign(dx)*arc*9,(byte)(130+125*t));
                Thread.Sleep(12);
            }
        }
        public void Pulse(Point p) {
            Frame(255);
            PaintAt(p,action.method=="drag" ? 1 : 0,0,255);
            site=p;
            Application.DoEvents();
        }
        public void Fade(IntPtr h) {
            // Avoid reporting a failed input if its target closed or the
            // display changed during the purely decorative tail.
            try {
                var tail=Stopwatch.StartNew();
                while (tail.ElapsedMilliseconds<Cue.FadeMs) {
                    Focus(h,bounds);
                    if (site.HasValue && Cursor.Position!=site.Value) break;
                    float ms=tail.ElapsedMilliseconds;
                    byte opacity=Cue.Fade(ms);
                    Frame(opacity);
                    if (site.HasValue) PaintAt(site.Value,Cue.Press(action,ms),0,opacity);
                    Application.DoEvents();
                    Thread.Sleep(15);
                }
            } catch (InvalidOperationException) { }
              catch (ExternalException) { }
        }
        public void Dispose() {
            if (pointer!=null) pointer.Dispose();
            if (banner!=null) banner.Dispose();
            foreach (var edge in edges) edge.Dispose();
        }
    }

    static object Capture(Action a, IntPtr hwnd, Rectangle bounds) {
        int width=bounds.Width, height=bounds.Height;
        Check(width<=16384 && height<=16384 && (long)width*height<=16777216, "窗口太大，请缩小后再截图。");
        using (var bitmap = new Bitmap(width,height,PixelFormat.Format24bppRgb))
        using (var stream = new MemoryStream()) {
            using (var g = Graphics.FromImage(bitmap)) {
                IntPtr dc = g.GetHdc();
                try { Check(PrintWindow(hwnd,dc,2), "应用不支持窗口截图。"); }
                finally { g.ReleaseHdc(dc); }
            }
            Verify(a,hwnd);
            Check(Bounds(hwnd)==bounds, "窗口已移动或调整大小，请重新截图。");
            bitmap.Save(stream,ImageFormat.Png);
            Check(stream.Length<=16*1024*1024, "截图超过 16 MiB，请缩小窗口。");
            if (hwnd==GetForegroundWindow()) using (var cue = new Indicator(a,hwnd,bounds)) cue.Fade(hwnd);
            return new { state="ok",width,height,png=Convert.ToBase64String(stream.ToArray()) };
        }
    }

    static Input Keyboard(ushort key, ushort scan, uint flags) {
        return new Input { type=1, value=new Union { key=new Key { code=key,scan=scan,flags=flags } } };
    }
    static Input Pointer(uint flags, int data=0) {
        return new Input { value=new Union { mouse=new Mouse { flags=flags,data=data } } };
    }
    static void Send(params Input[] events) {
        Check(SendInput((uint)events.Length,events,Marshal.SizeOf(typeof(Input)))==events.Length,
            "Windows 未完整接受键鼠操作，请先检查窗口。");
    }
    static void Move(IntPtr h, Rectangle r, int x, int y, Indicator cue) {
        Focus(h,r);
        Point p = new Point(r.Left+x,r.Top+y);
        Check(x>=0 && x<r.Width && y>=0 && y<r.Height && GetAncestor(WindowFromPoint(p),2)==h,
            "鼠标位置被遮挡或超出目标窗口。");
        Check(SetCursorPos(p.X,p.Y) && Cursor.Position==p && GetAncestor(WindowFromPoint(p),2)==h,
            "无法定位目标窗口中的鼠标。");
        cue.Pulse(p);
        Focus(h,r);
        Check(Cursor.Position==p && GetAncestor(WindowFromPoint(p),2)==h, "鼠标位置已改变，已停止操作。");
    }
    static void KeyboardAction(Action a, IntPtr h, Rectangle bounds) {
        if (a.method=="typeText") {
            foreach (char c in a.text) {
                Focus(h,bounds);
                Send(Keyboard(0,c,4),Keyboard(0,c,6));
            }
            return;
        }
        var keys = new List<ushort>();
        foreach (string k in a.key.Split('+')) {
            string name = k=="ctrl" ? "ControlKey" : k=="shift" ? "ShiftKey" : k=="alt" ? "Menu" :
                k=="backspace" ? "Back" : k.Length==1 && Char.IsDigit(k[0]) ? "D"+k : k;
            keys.Add((ushort)(Keys)Enum.Parse(typeof(Keys),name,true));
        }
        var events = new List<Input>();
        foreach (ushort k in keys) events.Add(Keyboard(k,0,0));
        keys.Reverse();
        foreach (ushort k in keys) events.Add(Keyboard(k,0,2));
        Focus(h,bounds);
        Send(events.ToArray());
    }

    static void Operate(Action a, IntPtr h, Rectangle bounds, Indicator cue) {
        Focus(h,bounds);
        foreach (int k in new [] {1,2,4,16,17,18,91,92})
            Check(GetAsyncKeyState(k)>=0,"请先松开键盘修饰键和鼠标按键。");
        if (a.method=="pressKey" || a.method=="typeText") {
            KeyboardAction(a,h,bounds);
            return;
        }
        Check(bounds.Width==a.width && bounds.Height==a.height,"窗口大小已变化，请重新截图。");
        Move(h,bounds,a.x,a.y,cue);
        if (a.method=="click") {
            uint button = a.button=="right" ? 8u : a.button=="middle" ? 32u : 2u;
            for (int i=0;i<a.count;i++) {
                Move(h,bounds,a.x,a.y,cue);
                Send(Pointer(button),Pointer(button*2));
            }
        } else if (a.method=="scroll") {
            Send(Pointer(0x0800,-120*a.lines));
        } else if (a.method=="drag") {
            Send(Pointer(2));
            try {
                for (int i=1;i<=20;i++) {
                    Move(h,bounds,a.x+(a.toX-a.x)*i/20,a.y+(a.toY-a.y)*i/20,cue);
                    Thread.Sleep(15);
                }
            } finally { Send(Pointer(4)); }
        } else Check(a.method=="mouseMove","不支持的鼠标操作。");
    }

    static object Execute(Action a) {
        Unlocked();
        if (a.method=="getApps" || a.method=="getWindows") return Discover(a);
        IntPtr h = new IntPtr(Int64.Parse(a.windowId.Split(':')[2]));
        Verify(a,h);
        if (a.method=="screenshot") return Capture(a,h,Bounds(h));
        if (a.method=="activate" && GetForegroundWindow()!=h) {
            SetForegroundWindow(h);
            Thread.Sleep(120);
        }
        var bounds = Bounds(h);
        Focus(h,bounds);
        using (var cue = new Indicator(a,h,bounds)) {
            Verify(a,h);
            if (a.method!="activate") {
                cue.Approach(h);
                Operate(a,h,bounds,cue);
            }
            cue.Fade(h);
        }
        return new { state="ok" };
    }

    public static string Run(string json) {
        var codec = new JavaScriptSerializer { MaxJsonLength=24*1024*1024 };
        try {
            IntPtr old = SetThreadDpiAwarenessContext(new IntPtr(-4));
            Check(old!=IntPtr.Zero,"请使用支持每显示器 DPI 的 Windows 10/11。");
            try { return codec.Serialize(Execute(codec.Deserialize<Action>(json))); }
            finally { SetThreadDpiAwarenessContext(old); }
        } catch (InvalidOperationException e) {
            return codec.Serialize(new { state="error",message=e.Message });
        } catch {
            return codec.Serialize(new { state="error",message="Windows 窗口操作未完成，请检查目标窗口。" });
        }
    }
}
