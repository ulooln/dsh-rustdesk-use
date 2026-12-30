// Compiled by the visible Windows desktop helper in the paired user's session.
// Window actions and display-only animation messages run in separate workers.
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
        public string method, appId, windowId, snapshotId, key, text, button, owner;
        public int width, height, x, y, toX, toY, lines, deltaLinesX, deltaLinesY, count;
        public bool useSystemInput,point,held,trackWindows;
        public int holdMs,ticket;
        public string expectedAumid, direction;
    }

    [StructLayout(LayoutKind.Sequential)] struct Rect {
        public int left, top, right, bottom;
    }
    delegate bool Callback(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder buf, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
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
        public string appId, name, path, windowId, aumid;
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

    // Read the current token on every desktop check, even on a warm STA.
    // TokenIntegrityLevel returns TOKEN_MANDATORY_LABEL (SID_AND_ATTRIBUTES).
    public static string IntegritySid(IntPtr token) {
        const int TokenIntegrityLevel = 25;
        int length, used;
        GetTokenInformation(token,TokenIntegrityLevel,IntPtr.Zero,0,out length);
        Check(length>=IntPtr.Size && length<=4096,"无法读取完整性级别。");
        IntPtr data=Marshal.AllocHGlobal(length);
        try {
            Check(GetTokenInformation(token,TokenIntegrityLevel,data,length,out used) &&
                used>=IntPtr.Size && used<=length,"无法核对完整性级别。");
            return new SecurityIdentifier(Marshal.ReadIntPtr(data)).Value;
        } finally { Marshal.FreeHGlobal(data); }
    }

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

    // CUA 0.3.0-rc.5 identifies each window by its explicit AppUserModelID,
    // then the packaged process identity, then the executable path. These IDs
    // are selectors only. Never use them as proof of ownership or permission.
    [StructLayout(LayoutKind.Sequential, Pack=4)]
    struct PropertyKey { public Guid format; public uint id; }
    [StructLayout(LayoutKind.Explicit, Size=24)]
    struct PropVariant {
        [FieldOffset(0)] public ushort type;
        [FieldOffset(8)] public IntPtr text;
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    }
    [DllImport("shell32.dll")]
    static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int GetApplicationUserModelId(IntPtr process, ref uint size, StringBuilder id);

    static string AppModelId(IntPtr hwnd, IntPtr process) {
        IPropertyStore store;
        Guid iid=typeof(IPropertyStore).GUID;
        if (SHGetPropertyStoreForWindow(hwnd,ref iid,out store)==0 && store!=null) {
            try {
                var key=new PropertyKey { format=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), id=5 };
                PropVariant value;
                if (store.GetValue(ref key,out value)==0) {
                    try {
                        if (value.type==31 && value.text!=IntPtr.Zero) { // VT_LPWSTR
                            string id=Marshal.PtrToStringUni(value.text);
                            if (!String.IsNullOrWhiteSpace(id)) return id;
                        }
                    } finally { PropVariantClear(ref value); }
                }
            } finally { Marshal.ReleaseComObject(store); }
        }
        var buffer=new StringBuilder(512);
        uint size=(uint)buffer.Capacity;
        return GetApplicationUserModelId(process,ref size,buffer)==0 && size>1 ? buffer.ToString() : null;
    }

    // Never read titles, capture content or send input during discovery.
    static string AppHash(string value) {
        using (var hash=SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(value)),0,12).Replace("-","").ToLowerInvariant();
    }
    static Target Identify(IntPtr h, out bool failed, bool nativeIdentity, string expected, bool binding=false) {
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
                string id=AppHash(path);
                // Native app IDs pin both selector and executable. Preserve
                // path-only IDs for getApps and earlier paired clients.
                bool scoped=binding || (expected!=null && expected!=id);
                string aumid=nativeIdentity || scoped ? AppModelId(h,p.Handle) : null;
                if (scoped) id=AppHash("native\0"+(aumid ?? path)+"\0"+path);
                return new Target { hwnd=h, appId=id, path=path, name=Path.GetFileName(path),
                    windowId=pid+":"+p.StartTime.ToUniversalTime().Ticks+":"+h.ToInt64(),
                    aumid=aumid };
            }
        } catch {
            failed = true;
            return null;
        }
    }

    static string AppIcon(string path) {
        if (path.Length<3 || path[1]!=':' || path[2]!='\\') return null;
        try {
            if (new DriveInfo(path.Substring(0,3)).DriveType!=DriveType.Fixed) return null;
            using (var icon=Icon.ExtractAssociatedIcon(path))
            using (var bitmap=icon.ToBitmap())
            using (var image=new Bitmap(bitmap,32,32))
            using (var output=new MemoryStream()) {
                image.Save(output,ImageFormat.Png);
                return "data:image/png;base64,"+Convert.ToBase64String(output.ToArray());
            }
        } catch (Exception) { return null; }
    }

    static object Discover(Action a) {
        var apps = new List<object>();
        var windows = new List<object>();
        var seen = new HashSet<string>();
        bool listing = a.method=="getApps", binding=a.method=="appBindings";
        // Helper-only baseline. Remember even hidden/cloaked handles without
        // reading their titles. Restoring an old window is not opening one.
        var existing=a.trackWindows ? new List<string>() : null;
        IntPtr source=a.method=="getWindows" && a.windowId!=null
            ? new IntPtr(Int64.Parse(a.windowId.Split(':')[2])) : IntPtr.Zero;
        int failures = 0;
        bool enumerated = EnumWindows(delegate(IntPtr h, IntPtr unused) {
            if (existing!=null) existing.Add(h.ToInt64().ToString());
            bool failed;
            var t = Identify(h,out failed,false,a.appId,binding);
            if (failed) failures++;
            if (t==null) return true;
            if (binding) {
                apps.Add(new { t.appId, t.path, t.windowId, selector=t.aumid ?? t.path });
            } else if (listing) {
                if (seen.Add(t.appId)) apps.Add(new { t.appId, t.name, t.path,icon=AppIcon(t.path) });
            } else if (t.appId==a.appId) {
                var title = new StringBuilder(1025);
                GetWindowText(h,title,title.Capacity);
                bool minimized = IsIconic(h);
                Rect outer=new Rect();
                bool measured=!minimized && GetWindowRect(h,out outer);
                // Identify already excludes invisible and DWM-cloaked windows.
                windows.Add(new { t.windowId, appName=t.name, title=title.ToString(),
                    owned=source!=IntPtr.Zero && GetWindow(h,4)==source, // GW_OWNER
                    outerSize=measured ? new {width=outer.right-outer.left,height=outer.bottom-outer.top} : null,
                    bounds=ScreenRect(VisibleFrame(h)), isOnScreen=!minimized, onCurrentSpace=(bool?)null,
                    foreground=h==GetForegroundWindow(), minimized });
            }
            return apps.Count<100 && windows.Count<100;
        }, IntPtr.Zero);
        Unlocked();
        Check(enumerated || apps.Count>=100 || windows.Count>=100,"Windows 未能枚举桌面窗口。");
        if (listing && apps.Count==0 && failures>0)
            throw new InvalidOperationException("没有可用的普通权限窗口。有 " + failures + " 个窗口无法核对所属账户或权限，请在同一账户打开普通应用后重试。");
        if (listing || binding) return new { state="ok", apps };
        // Absence from EnumWindows alone is never evidence of closure.
        return new { state="ok", windows, existing, closed=source!=IntPtr.Zero && !IsWindow(source) };
    }

    static Target Verify(Action a, IntPtr hwnd, bool allowMinimized=false) {
        Unlocked();
        bool failed;
        var target = Identify(hwnd,out failed,a.method=="inspectTreeTarget" || a.method=="prepareShow" ||
            a.method=="inspectMessageTarget" || a.method=="windowKey" || a.method=="screenshot",a.appId);
        Check(!failed,"无法核对目标窗口的所属账户或权限。");
        Check(target!=null && target.appId==a.appId && target.windowId==a.windowId, "目标窗口已变化，请重新选择。");
        Check(allowMinimized || !IsIconic(hwnd), "请先使用 show 还原目标窗口。");
        return target;
    }
    // Only show accepts minimized windows. Never relax the normal input checks.
    static object Show(Action a, IntPtr hwnd) {
        Target target = Verify(a,hwnd,true);
        IntPtr before = GetForegroundWindow();
        bool minimized = IsIconic(hwnd);
        if (a.method=="prepareShow" && minimized)
            return new { state="ok", target.path, target.aumid, minimized=true, wasForeground=before==hwnd };
        if (a.method=="show" && minimized) {
            // SW_SHOWNOACTIVATE restores the prior position without requesting focus.
            Check(ShowWindowAsync(hwnd,4), "Windows 未接受窗口还原请求。");
        }
        for (int i=0; i<60 && IsIconic(hwnd); ++i) {
            Thread.Sleep(25);
            Verify(a,hwnd,true);
        }
        Check(!IsIconic(hwnd), "还原后窗口仍处于最小化状态。请重新 getWindows 检查。");
        Verify(a,hwnd);
        IntPtr after = GetForegroundWindow();
        return new { state="ok", windowId=a.windowId, restored=minimized, minimized=false, bounds=ScreenRect(VisibleFrame(hwnd)),
            wasForeground=before==hwnd, foreground=after==hwnd, foregroundChanged=before!=after, provider="win32" };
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
        public static float DragTilt(Point from,Point to,float scale) {
            return Math.Max(-9f,Math.Min(9f,(to.X-from.X)*0.45f/scale));
        }
        public static float Breath(long ms) {
            return (float)(0.5-0.5*Math.Cos(ms*Math.PI*2/900));
        }
        public static int Pixels(float scale, int value) { return (int)Math.Round(value*scale); }
        public static Rectangle[] Edges(Rectangle screen, float scale) {
            int n=Math.Min(Math.Min(screen.Width,screen.Height)/3,Pixels(scale,12));
            return new [] {
                new Rectangle(screen.Left,screen.Top,screen.Width,n),
                new Rectangle(screen.Left,screen.Bottom-n,screen.Width,n),
                new Rectangle(screen.Left,screen.Top+n,n,screen.Height-2*n),
                new Rectangle(screen.Right-n,screen.Top+n,n,screen.Height-2*n)
            };
        }
        public static void Border(Graphics g, Rectangle frame, Rectangle strip, float scale, int radius) {
            g.TranslateTransform(frame.Left-strip.Left,frame.Top-strip.Top);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            float w=frame.Width,h=frame.Height;
            radius=Math.Min(radius,Math.Min(frame.Width,frame.Height)/2);
            using (var edge=Rounded(0,0,w,h,radius)) {
                g.SetClip(edge);
                for (int i=11;i>0;i-=2) {
                    using (var pen=new Pen(Color.FromArgb((12-i)*3,45,139,255),2*i*scale))
                        g.DrawPath(pen,edge);
                }
                using (var outline=new Pen(Color.FromArgb(235,30,120,255),4*scale))
                    g.DrawPath(outline,edge);
            }
        }

        public static string Label(Action a) {
            switch (a.method) {
                case "screenshot": return "窗口截图";
                case "getAccessibilityTree": return "读取辅助功能树";
                case "waitForText": return "等待文字";
                case "waitForElement": return "等待控件";
                case "waitForElementGone": return "等待控件消失";
                case "waitForIdle": return "等待界面稳定";
                case "waitForChange": return "等待界面变化";
                case "listActions": return "查询控件动作";
                case "getActionSchema": return "查询动作参数";
                case "invoke": return "触发控件";
                case "setValue": return "设置控件值";
                case "selectText": return "选择文字";
                case "performAction": return "操作控件";
                case "show": return "还原窗口";
                case "activate": return "激活窗口";
                case "pressKey": return "按键";
                case "paste": return "粘贴";
                case "sendKeyEvent": return a.direction=="down" ? "按下按键" : "释放按键";
                case "toggleMouse": return a.direction=="down" ? "按下鼠标" : "释放鼠标";
                case "typeText": return "输入文字";
                case "mouseMove": return "移动指针";
                case "click": return a.count==2 ? "双击" : a.button=="right" ? "右键单击" :
                    a.button=="middle" ? "中键单击" : "单击";
                case "scroll":
                    if (a.deltaLinesX!=0 && a.deltaLinesY!=0) return "双向滚动";
                    if (a.deltaLinesX!=0) return a.deltaLinesX>0 ? "向左滚动" : "向右滚动";
                    return a.lines>0 || a.deltaLinesY<0 ? "向下滚动" : "向上滚动";
                case "drag": return a.button=="right" ? "右键拖动" : a.button=="middle" ? "中键拖动" : "拖动";
                default: return "";
            }
        }
        public static bool HasPointer(Action a) {
            return a.point || a.method=="mouseMove" || a.method=="click" || a.method=="drag" || a.method=="scroll";
        }
        public static Rectangle Banner(Rectangle screen, Rectangle window, Action a, float scale) {
            int w=Pixels(scale,272), h=Pixels(scale,76);
            if (screen.Width<w || screen.Height<h) return Rectangle.Empty;
            int inset=Math.Min(Pixels(scale,8),Math.Max(0,(screen.Height-h)/4));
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
            if (radius<=0) { path.AddRectangle(new RectangleF(x,y,w,h)); return path; }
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
        public static void Glow(Graphics g, float scale, float press, float tilt) {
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
        }
        public static void Arrow(Graphics g, float scale, float press, float tilt) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.TranslateTransform(Pixels(scale,Radius)-0.45f,Pixels(scale,Radius)-0.45f);
            g.RotateTransform(tilt);
            // Rounded black silhouette and white keyline, about 19 x 20 at 96 dpi.
            float zoom=scale*0.64f*(1-0.15f*press);
            g.ScaleTransform(zoom,zoom);
            using (var arrow=new GraphicsPath())
            using (var body=new SolidBrush(Color.Black))
            using (var outline=new Pen(Color.White,1.8f) { LineJoin=LineJoin.Round })
            using (var fringe=new Pen(Color.FromArgb(43,Color.White),4.2f) { LineJoin=LineJoin.Round }) {
                arrow.AddBezier(0,4,-1,0,1,-1,4,0);
                arrow.AddLine(4,0,25,7.4f);
                arrow.AddBezier(25,7.4f,28,8.6f,28,11,25,12.5f);
                arrow.AddLine(25,12.5f,16.85f,18.55f);
                arrow.AddLine(16.85f,18.55f,11.7f,25.3f);
                arrow.AddBezier(11.7f,25.3f,10.6f,28.3f,7.9f,28.3f,7.0f,25.2f);
                arrow.CloseFigure();
                var state=g.Save();
                g.TranslateTransform(0,1.5f);
                using (var soft=new Pen(Color.FromArgb(13,Color.Black),7f) { LineJoin=LineJoin.Round })
                using (var near=new Pen(Color.FromArgb(26,Color.Black),4.2f) { LineJoin=LineJoin.Round }) {
                    g.DrawPath(soft,arrow);
                    g.DrawPath(near,arrow);
                }
                g.Restore(state);
                g.DrawPath(fringe,arrow);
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
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint command);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h,int index);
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
        // Place immediately above the target, not above windows covering it.
        // Do not exclude from capture: the remote user observes via RustDesk.
        public void Above(IntPtr target,byte alpha,bool changed) {
            if (changed) Check(Submit(alpha),"无法绘制虚拟指针。");
            bool top=(GetWindowLongW(target,-20)&8)!=0;
            if (((GetWindowLongW(Handle,-20)&8)!=0)!=top)
                Check(SetWindowPos(Handle,new IntPtr(top ? -1 : -2),0,0,0,0,0x213),"无法设置指针层级。");
            IntPtr above=GetWindow(target,3); // GW_HWNDPREV
            if (shown && above==Handle) return;
            if (!top && above!=IntPtr.Zero && (GetWindowLongW(above,-20)&8)!=0) above=IntPtr.Zero;
            if (top && above==IntPtr.Zero) above=new IntPtr(-1);
            Check(SetWindowPos(Handle,above,0,0,0,0,0x253 | (above==Handle ? 4 : 0)),"无法显示虚拟指针。");
            shown=true;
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

    // Adapted from DeepSeek Harness cua-animations, Presence.cs, Win32.cs and
    // WindowFeedback.cs (MIT, Copyright (c) 2026 DeepSeek, see THIRD_PARTY.md).
    // Keep the C# 5 implementation compatible with Windows PowerShell 5.1.
    internal sealed class Presence {
        internal const long FadeMs=1000, GlowMs=60000, RunningDurationMs=10000;
        readonly Dictionary<string,long> owners=new Dictionary<string,long>();
        bool shown;
        long? fadeEnd;
        long hintEnd;
        internal void Hold(string owner,long now) {
            hintEnd=now+RunningDurationMs;
            owners[owner]=now+GlowMs;
        }
        internal void Release(string owner) { owners.Remove(owner); }
        internal void Renew(string owner,long now) {
            if (owners.ContainsKey(owner)) owners[owner]=now+GlowMs;
        }
        // Renewals extend the turn, but only a new action restores brightness.
        internal double HintAt(long now) {
            return 1-0.45*Cue.Ease((now-hintEnd)/(float)FadeMs);
        }
        internal double At(long now,bool fades) {
            List<string> expired=null;
            foreach (var pair in owners) if (pair.Value<=now) {
                if (expired==null) expired=new List<string>();
                expired.Add(pair.Key);
            }
            if (expired!=null) foreach (var owner in expired) owners.Remove(owner);
            if (owners.Count!=0) {
                shown=true;
                fadeEnd=null;
                return 1;
            }
            if (shown && fades) fadeEnd=now+FadeMs;
            shown=false;
            if (!fades || !fadeEnd.HasValue || now>=fadeEnd.Value) {
                fadeEnd=null;
                return 0;
            }
            return (fadeEnd.Value-now)/(double)FadeMs;
        }
    }

    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attr,out Rect value,int size);
    static object ScreenRect(Rectangle r) {
        return new { x=r.Left, y=r.Top, width=Math.Max(0,r.Width), height=Math.Max(0,r.Height) };
    }
    static Rectangle VisibleFrame(IntPtr h) {
        Rect r;
        if (DwmGetWindowAttribute(h,9,out r,16)!=0 && !GetWindowRect(h,out r)) return Rectangle.Empty;
        return Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom);
    }

    // PointerMotion.cs and WindowFeedback.cs, adapted from DeepSeek Harness
    // (MIT, see THIRD_PARTY.md). The tip stays in outer-window pixels, even
    // across monitor changes. The virtual path never moves or masks a cursor.
    internal sealed class PointerTrack {
        internal struct Sample {
            internal Point tip;
            internal float tilt,press,ripple;
            internal bool SamePose(Sample other) {
                return tip==other.tip && tilt==other.tilt && press==other.press && ripple==other.ripple;
            }
        }
        internal Action Last;
        Point from,at,end;
        long began,gripUntil;
        int travel;
        bool held;
        internal long Contact;
        internal static float Ease(float u) {
            // Invert cubic-bezier(.2,0,.2,1) for the head trajectory.
            u=Math.Max(0,Math.Min(1,u));
            float s=u;
            for (int i=0;i<8;i++)
                s=Math.Max(0,Math.Min(1,s-(s*(.6f+s*(s-.6f))-u)/Math.Max(.08f,.6f-1.2f*s+3*s*s)));
            return s*s*(3-2*s);
        }
        static Point Mix(Point p,Point q,float t) {
            return new Point(p.X+(int)Math.Round((q.X-p.X)*t),p.Y+(int)Math.Round((q.Y-p.Y)*t));
        }
        internal void Start(Action a,long now) {
            var target=new Point(a.x,a.y);
            bool resume=Last!=null && Last.owner==a.owner && Last.windowId==a.windowId &&
                Last.width==a.width && Last.height==a.height;
            from=resume ? At(now).tip : target;
            at=target;
            end=a.method=="drag" ? new Point(a.toX,a.toY) : target;
            double dx=from.X-at.X,dy=from.Y-at.Y;
            double distance=Math.Sqrt(dx*dx+dy*dy);
            travel=distance<0.5 ? 0 : (int)(400*Math.Min(1.65,.45+.55*Math.Sqrt(distance/320)));
            began=now;
            if (!resume) gripUntil=0;
            held=now<gripUntil;
            if (a.method=="toggleMouse") gripUntil=a.direction=="down" ? now+15000 : 0;
            else if (a.method!="mouseMove" || !a.held) { held=false;gripUntil=0; }
            Contact=now+travel+(a.method=="drag" ? 180 : IsClick(a) ? 54 : 0);
            Last=a;
        }
        static bool IsClick(Action a) {
            return a.method=="click" || a.method=="invoke" || a.method=="performAction";
        }
        internal Sample At(long now) {
            float ms=now-began-travel;
            float t=travel==0 ? 1 : Ease((now-began)/(float)travel);
            var f=new Sample { tip=Mix(from,at,t),tilt=Cue.DragTilt(from,at,1)*4*t*(1-t),ripple=-1 };
            if (ms<0) { f.press=held ? 1 : 0; return f; }
            if (Last.method=="drag") {
                float slide=Ease((ms-180)/300);
                f.tip=Mix(at,end,slide);
                f.tilt=Cue.DragTilt(at,end,1)*4*slide*(1-slide);
                f.press=Cue.Ease(ms/54)*(1-Cue.Ease((ms-480)/135));
                f.ripple=(ms-54)/240;
            } else if (IsClick(Last)) {
                int duration=Math.Max(0,Math.Min(5000,Last.holdMs));
                if (Last.count==2 && ms>=210+duration) ms-=210+duration;
                f.press=Cue.Ease(ms/54)*(1-Cue.Ease((ms-54-duration)/115));
                f.ripple=(ms-54)/245;
            } else if (Last.method=="toggleMouse") {
                f.press=now<gripUntil ? Cue.Ease(ms/54) : held ? 1-Cue.Ease(ms/115) : 0;
                if (Last.direction=="down") f.ripple=ms/245;
            } else f.press=now<gripUntil ? 1 : 0;
            if (f.ripple>=1) f.ripple=-1;
            return f;
        }
        internal static void Paint(Graphics g,Sample f,float scale) {
            var save=g.Save();
            Cue.Glow(g,scale,f.press,f.tilt);
            g.Restore(save);
            if (f.ripple>=0 && f.ripple<1) {
                int c=Cue.Pixels(scale,Cue.Radius);
                float radius=scale*(6+21*Cue.Ease(f.ripple));
                using (var pen=new Pen(Color.FromArgb((int)(215*(1-f.ripple)),39,151,255),2*scale)) {
                    g.SmoothingMode=SmoothingMode.AntiAlias;
                    g.DrawEllipse(pen,c-radius,c-radius,2*radius,2*radius);
                }
            }
            Cue.Arrow(g,scale,f.press,f.tilt);
        }
    }

    internal sealed class VirtualPointer : IDisposable {
        readonly PointerTrack track=new PointerTrack();
        Layer layer;
        int ticket;
        bool painted;
        Rectangle clip;
        byte alpha;
        PointerTrack.Sample pose;
        internal bool Moving(long now) {
            return now<track.Contact+600+track.Last.holdMs*Math.Max(1,track.Last.count);
        }
        internal string Owner { get { return track.Last==null ? null : track.Last.owner; } }
        internal Presence Lit=new Presence();
        internal void Start(Action a,long now) {
            Ready();
            ticket=a.ticket;
            track.Start(a,now);
            painted=false;
            Lit.Hold(a.owner,now);
        }
        void Ready() {
            if (ticket==0) return;
            Console.WriteLine(ticket);
            ticket=0;
        }
        public void Dispose() {
            if (layer!=null) { layer.Dispose();layer=null; }
            Ready();
        }
        internal bool Render(IntPtr hwnd,Rectangle visible,long now) {
            var a=track.Last;
            double opacity=Lit.At(now,true);
            if (opacity<=0 || a==null) return false;
            var bounds=Bounds(hwnd);
            if (a.width!=bounds.Width || a.height!=bounds.Height) return false;
            var f=track.At(now);
            var tip=new Point(bounds.Left+f.tip.X,bounds.Top+f.tip.Y);
            if (!visible.Contains(tip)) return false;
            uint dpi,other;
            if (GetDpiForMonitor(MonitorFromPoint(tip,2),0,out dpi,out other)!=0 || dpi==0) dpi=GetDpiForWindow(hwnd);
            float scale=Math.Max(1,Math.Min(5,dpi/96f));
            int radius=Cue.Pixels(scale,Cue.Radius);
            var box=new Rectangle(tip.X-radius,tip.Y-radius,2*radius,2*radius);
            if (layer==null || layer.Surface.Size!=box.Size) {
                if (layer!=null) layer.Dispose();
                layer=new Layer(box,"");
                painted=false;
            }
            // Idle turns keep the existing DIB. Repaint only when a gesture,
            // monitor change or moving window changes the pixels or clipping.
            visible.Offset(-box.X,-box.Y);
            bool redraw=!painted || !pose.SamePose(f) || visible!=clip;
            if (redraw) {
                using (var g=layer.Begin()) {
                    g.SetClip(visible);
                    PointerTrack.Paint(g,f,scale);
                }
                painted=true;
                pose=f;
                clip=visible;
            }
            byte next=(byte)(255*opacity);
            bool changed=redraw || layer.At!=box.Location || alpha!=next;
            layer.At=box.Location;
            layer.Above(hwnd,next,changed);
            alpha=next;
            if (now>=track.Contact) Ready();
            return true;
        }
    }

    // The painter receives only window identities and display hints. It has
    // no keyboard or mouse dispatcher, no text content and no screenshot data.
    sealed class WindowFeedback : IDisposable {
        readonly List<Layer> edges=new List<Layer>();
        Rectangle frame;
        int radius;
        float scale;
        internal readonly IntPtr hwnd;
        internal readonly Presence Lit=new Presence();
        internal Action Action;
        VirtualPointer pointer;
        internal bool Moving(long now) { return pointer!=null && pointer.Moving(now); }
        internal void DropPointer() {
            if (pointer!=null) { pointer.Dispose();pointer=null; }
        }
        internal void Control(Action a,long now) {
            if (a.method=="unpoint") {
                if (pointer!=null && pointer.Owner==a.owner) DropPointer();
                return;
            }
            if (a.method=="clear") Lit.Release(a.owner);
            else Lit.Renew(a.owner,now);
            if (pointer==null || pointer.Owner!=a.owner) return;
            if (a.method=="clear") pointer.Lit.Release(a.owner);
            else pointer.Lit.Renew(a.owner,now);
        }
        internal void Accept(Action a,long now) {
            if (pointer!=null && (pointer.Owner!=a.owner || a.appId!=Action.appId)) DropPointer();
            Action=a;
            Lit.Hold(a.owner,now);
            if (a.point) {
                if (pointer==null) pointer=new VirtualPointer();
                pointer.Start(a,now);
            } else if (pointer!=null) pointer.Lit.Renew(a.owner,now);
        }
        public WindowFeedback(Action a) {
            hwnd=new IntPtr(Int64.Parse(a.windowId.Split(':')[2]));
            bool failed;
            var target=Identify(hwnd,out failed,false,a.appId);
            Check(target!=null && target.windowId==a.windowId && target.appId==a.appId,"窗口已变化。");
            Action=a;
        }
        public void Dispose() { DropPointer();CloseChrome(); }
        void CloseChrome() {
            foreach (var edge in edges) edge.Dispose();
            edges.Clear();
        }
        public bool Render(long now) {
            int pid,cloaked,active,size;
            if (GetWindowThreadProcessId(hwnd,out pid)==0 || !IsWindowVisible(hwnd) || IsIconic(hwnd)
                || DwmGetWindowAttribute(hwnd,14,out cloaked,4)!=0 || cloaked!=0
                || !GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()),6,out active,4,out size) || active==0) return false;
            if (!Action.windowId.StartsWith(pid+":",StringComparison.Ordinal)) return false;
            var r=VisibleFrame(hwnd);
            if (r.Width<8 || r.Height<8 || r.Width>32768 || r.Height>32768 ||
                !SystemInformation.VirtualScreen.IntersectsWith(r)) return false;
            bool visible=GetForegroundWindow()==hwnd;
            var alpha=Lit.At(now,visible || pointer!=null);
            if (alpha<=0) return false;
            if (pointer!=null) {
                try { if (!pointer.Render(hwnd,r,now)) DropPointer(); }
                catch { DropPointer(); }
            }
            if (!visible) { if (edges.Count!=0) CloseChrome(); return true; }
            uint dpi=GetDpiForWindow(hwnd);
            float s=Math.Max(1,Math.Min(5,dpi/96f));
            int corner=0,preference;
            if (!IsZoomed(hwnd) && Screen.FromHandle(hwnd).Bounds!=r &&
                DwmGetWindowAttribute(hwnd,33,out preference,4)==0 && preference!=1)
                corner=Cue.Pixels(s,preference==3?4:8);
            if (frame.Size!=r.Size || scale!=s || radius!=corner || edges.Count==0) {
                CloseChrome();
                bool failed;
                var target=Identify(hwnd,out failed,false,Action.appId);
                if (target==null || target.windowId!=Action.windowId || target.appId!=Action.appId) return false;
                scale=s;
                radius=corner;
                foreach (var strip in Cue.Edges(r,s)) {
                    var layer=new Layer(strip,"");
                    edges.Add(layer);
                    using (var g=layer.Begin()) Cue.Border(g,r,strip,s,radius);
                }
            }
            var tiles=Cue.Edges(r,s);
            var strength=(byte)(alpha*(210+45*Cue.Breath(now)));
            for(int i=0;i<edges.Count;i++) {
                edges[i].At=tiles[i].Location;
                edges[i].Present(strength);
            }
            frame=r;
            return true;
        }
    }

    // One non-activating, click-through banner follows the last target in
    // this pairing. It outlives focus changes, not the turn or input desktop.
    sealed class TurnBanner : IDisposable {
        readonly Presence lit=new Presence();
        Layer layer;
        Action last,site;
        IntPtr hwnd;
        Rectangle previous;
        string label;
        byte opacity;
        long paintedAt;
        internal bool Active { get { return last!=null; } }
        internal void Accept(Action a,IntPtr target,long now) {
            if (last!=null && last.owner!=a.owner) lit.Release(last.owner);
            if (last==null || last.owner!=a.owner || last.windowId!=a.windowId) site=null;
            if (a.point) site=a;
            last=a;
            hwnd=target;
            lit.Hold(a.owner,now);
        }
        internal void Control(Action a,long now) {
            if (last==null || a.owner!=last.owner) return;
            if (a.method=="renew") lit.Renew(a.owner,now);
            if (a.method=="clear") lit.Release(a.owner);
            if (a.method=="unpoint") site=null;
        }
        public void Dispose() {
            if (layer!=null) layer.Dispose();
            layer=null;
            last=site=null;
        }
        internal void Render(long now) {
            if (last==null) return;
            double alpha=lit.At(now,true);
            int active,size,pid;
            if (alpha<=0 || !GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()),6,out active,4,out size)
                || active==0) { Dispose();return; }
            bool valid=GetWindowThreadProcessId(hwnd,out pid)!=0 &&
                last.windowId.StartsWith(pid+":",StringComparison.Ordinal) && IsWindowVisible(hwnd) && !IsIconic(hwnd);
            var screen=Screen.FromHandle(hwnd);
            var work=screen.WorkingArea;
            bool front=valid && GetForegroundWindow()==hwnd;
            float scale=Math.Max(1,Math.Min(5,(valid ? GetDpiForWindow(hwnd) : 96u)/96f));
            var window=valid ? Bounds(hwnd) : work;
            var area=front ? Rectangle.Intersect(work,VisibleFrame(hwnd)) : work;
            var target=site ?? last;
            var box=Cue.Banner(area,window,target,scale);
            if (box.IsEmpty) box=Cue.Banner(work,window,target,scale);
            if (box.IsEmpty) { Dispose();return; }
            double bright=lit.HintAt(now);
            byte next=(byte)(alpha*bright*255);
            string text=bright<0.56 ? "等待操作" : Cue.Label(last);
            if (layer!=null && box==previous && next==opacity && text==label &&
                (bright<0.56 || now-paintedAt<33)) return;
            if (layer==null || previous.Size!=box.Size) {
                if (layer!=null) layer.Dispose();
                layer=new Layer(box,"dsh 正在使用电脑");
            }
            layer.At=box.Location;
            using (var g=layer.Begin()) Cue.Status(g,scale,text,(now%1800)/1800f);
            layer.Present(next);
            opacity=next;
            label=text;
            paintedAt=now;
            previous=box;
        }
    }

    // A single STA owns all of the transparent layers for one pairing.
    // EOF tears down every surface even if the host lost its final clear.
    public static void Animate() {
        IntPtr old=SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (old==IntPtr.Zero) return;
        var stream=new Queue<Action>();
        var codec=new JavaScriptSerializer();
        var reader=new Thread(delegate() {
            try {
                string line;
                while ((line=Console.ReadLine())!=null) {
                    var a=codec.Deserialize<Action>(line);
                    lock(stream) {
                        if (stream.Count>=128) break;
                        stream.Enqueue(a);
                        Monitor.Pulse(stream);
                    }
                }
            } catch (Exception) { }
            finally { lock(stream) { stream.Enqueue(null); Monitor.Pulse(stream); } }
        });
        reader.IsBackground=true;
        reader.Start();
        var clock=Stopwatch.StartNew();
        var surfaces=new Dictionary<string,WindowFeedback>();
        var banner=new TurnBanner();
        bool moving=false;
        try {
            while (true) {
                Action[] batch;
                lock(stream) {
                    if (stream.Count==0) Monitor.Wait(stream,surfaces.Count==0 && !banner.Active ? 1000 : moving ? 16 : 32);
                    batch=stream.ToArray();
                    stream.Clear();
                }
                long now=clock.ElapsedMilliseconds;
                foreach (var a in batch) {
                    if (a==null) return;
                    if (a.method=="clear" || a.method=="renew" || a.method=="unpoint") {
                        banner.Control(a,now);
                        foreach (var surface in surfaces.Values) surface.Control(a,now);
                        continue;
                    }
                    try {
                        WindowFeedback current;
                        if (!surfaces.TryGetValue(a.windowId,out current)) {
                            if (surfaces.Count>=32) continue;
                            current=new WindowFeedback(a);
                            surfaces.Add(a.windowId,current);
                        }
                        // Keep the last verified position during read-only work,
                        // including observations of another window in this turn.
                        foreach (var surface in surfaces.Values)
                            if (surface!=current && (a.point || surface.Action.owner!=a.owner)) surface.DropPointer();
                        current.Accept(a,now);
                        banner.Accept(a,current.hwnd,now);
                    } catch (Exception) { }
                }
                moving=false;
                foreach (string id in new List<string>(surfaces.Keys)) {
                    var surface=surfaces[id];
                    try {
                        if (surface.Render(now)) {
                            moving|=surface.Moving(now);
                            continue;
                        }
                    } catch (Exception) { }
                    surface.Dispose();
                    surfaces.Remove(id);
                }
                try { banner.Render(now); } catch { banner.Dispose(); }
                Application.DoEvents();
            }
        } finally {
            banner.Dispose();
            foreach (var surface in surfaces.Values) surface.Dispose();
            SetThreadDpiAwarenessContext(old);
        }
    }

    static object Capture(Action a, IntPtr hwnd, Rectangle bounds, string aumid) {
        int width=bounds.Width, height=bounds.Height;
        Check(width<=16384 && height<=16384 && (long)width*height<=16777216, "窗口太大，请缩小后再截图。");
        using (var bitmap = new Bitmap(width,height,PixelFormat.Format24bppRgb))
        using (var stream = new MemoryStream()) {
            using (var g = Graphics.FromImage(bitmap)) {
                IntPtr dc = g.GetHdc();
                try { Check(PrintWindow(hwnd,dc,2), "应用不支持窗口截图。"); }
                finally { g.ReleaseHdc(dc); }
            }
            Check(Verify(a,hwnd).aumid==aumid && Bounds(hwnd)==bounds, "窗口已变化，请重新截图。");
            bitmap.Save(stream,ImageFormat.Png);
            Check(stream.Length<=16*1024*1024, "截图超过 16 MiB，请缩小窗口。");
            return new { state="ok",width,height,bounds=ScreenRect(bounds),aumid,png=Convert.ToBase64String(stream.ToArray()) };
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
    static void Move(IntPtr h, Rectangle r, int x, int y) {
        Focus(h,r);
        Point p = new Point(r.Left+x,r.Top+y);
        Check(x>=0 && x<r.Width && y>=0 && y<r.Height && GetAncestor(WindowFromPoint(p),2)==h,
            "鼠标位置被遮挡或超出目标窗口。");
        Check(SetCursorPos(p.X,p.Y) && Cursor.Position==p && GetAncestor(WindowFromPoint(p),2)==h,
            "无法定位目标窗口中的鼠标。");
        Focus(h,r);
        Check(Cursor.Position==p && GetAncestor(WindowFromPoint(p),2)==h, "鼠标位置已改变，已停止操作。");
    }
    // Adapted from DSH CUA Windows Input.cs (MIT, Copyright (c) 2026 DeepSeek).
    // Its SetFocus can activate a background window. Keep the existing recipient
    // instead, and limit each chord to this verified window and its UI thread.
    [StructLayout(LayoutKind.Sequential)] struct GuiInfo {
        public int size,flags;
        public IntPtr active,focus,capture,menuOwner,moveSize,caret;
        public Rect caretBounds;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiInfo info);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint message, IntPtr key, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] static extern uint MapVirtualKeyExW(uint key, uint mode, IntPtr layout);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern bool GetKeyboardState([Out] byte[] state);
    [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] state);

    static bool SameRecipient(IntPtr h, IntPtr to, uint thread, int pid) {
        int owner;
        return (to==h || IsChild(h,to)) && GetWindowThreadProcessId(to,out owner)==thread && owner==pid;
    }
    static bool PostKey(IntPtr recipient, ushort key, bool down, IntPtr layout) {
        uint scan=MapVirtualKeyExW(key,4,layout);
        uint data=1 | ((scan & 255)<<16);
        if ((scan & 0xff00)==0xe000) data|=1u<<24;
        if (!down) data|=0xc0000000;
        return PostMessageW(recipient,down?0x100u:0x101u,new IntPtr(key),new IntPtr(unchecked((int)data)));
    }
    // The provider attaches input queues and calls SetFocus in sendKeyEvent.
    // Keep its posted event order but pin the existing recipient until key-up.
    // This dedicated pipe outlives a tool call, never the pairing or deadline.
    public static void KeyEvents() {
        var codec=new JavaScriptSerializer();
        var keys=new List<ushort>();
        IntPtr h=IntPtr.Zero, to=IntPtr.Zero, layout=IntPtr.Zero;
        uint thread=0;
        int pid=0;
        var clock=Stopwatch.StartNew();
        try {
            for (;;) {
                int remaining=18000-(int)clock.ElapsedMilliseconds;
                var read=System.Threading.Tasks.Task.Factory.StartNew<string>(()=>Console.ReadLine());
                if (remaining<=0 || !read.Wait(remaining) || read.Result==null) break;
                var a=codec.Deserialize<Action>(read.Result);
                Check(a.method=="windowKey" && !a.useSystemInput,"route");
                IntPtr hwnd=new IntPtr(Int64.Parse(a.windowId.Split(':')[2]));
                var target=Verify(a,hwnd);
                Check(target.aumid==a.expectedAumid,"identity");
                if (h==IntPtr.Zero) {
                    h=hwnd;
                    thread=GetWindowThreadProcessId(h,out pid);
                    var info=new GuiInfo { size=Marshal.SizeOf(typeof(GuiInfo)) };
                    Check(thread!=0 && GetGUIThreadInfo(thread,ref info),"recipient");
                    to=info.focus==IntPtr.Zero ? h : info.focus;
                    layout=GetKeyboardLayout(thread);
                }
                Check(h==hwnd && SameRecipient(h,to,thread,pid),"changed");
                var code=KeySequence(a.key);
                Check(code.Count==1 && (a.direction=="down" || a.direction=="up"),"key");
                ushort key=code[0];
                bool down=a.direction=="down";
                Check(keys.Contains(key)!=down,"held");
                var before=GetForegroundWindow();
                bool chord=keys.Contains(16) || keys.Contains(17) || keys.Contains(18) || (key>=16 && key<=18);
                bool attached=false;
                var worker=GetCurrentThreadId();
                byte[] saved=null;
                try {
                    if (chord) {
                        attached=AttachThreadInput(worker,thread,true);
                        Check(attached,"attach");
                        var state=new byte[256];
                        Check(GetKeyboardState(state),"state");
                        saved=(byte[])state.Clone();
                        foreach (ushort held in keys) state[held]|=128;
                        if (down) state[key]|=128; else state[key]&=127;
                        Check(SetKeyboardState(state),"modifiers");
                    }
                    Check(PostKey(to,key,down,layout),"post");
                    if (down) keys.Add(key); else keys.Remove(key);
                    if (chord) Thread.Sleep(25);
                } finally {
                    if (saved!=null) SetKeyboardState(saved);
                    if (attached) AttachThreadInput(worker,thread,false);
                }
                Console.WriteLine(codec.Serialize(new { dispatched=true,foregroundChanged=before!=GetForegroundWindow() }));
                if (keys.Count==0) return;
            }
        } catch { /* The host treats EOF as an unconfirmed event. */ }
        finally {
            for (int i=keys.Count-1;i>=0;i--)
                if (SameRecipient(h,to,thread,pid)) PostKey(to,keys[i],false,layout);
        }
    }

    static object WindowKey(Action a, IntPtr h, Target target) {
        Check(!a.useSystemInput && target.aumid==a.expectedAumid,"目标应用已变化，请重新选择窗口。");
        var keys=KeySequence(a.key);
        var before=GetForegroundWindow();
        int pid;
        uint thread=GetWindowThreadProcessId(h,out pid);
        var info=new GuiInfo { size=Marshal.SizeOf(typeof(GuiInfo)) };
        Check(thread!=0 && GetGUIThreadInfo(thread,ref info),"无法核对目标窗口的键盘接收控件。");
        IntPtr to=info.focus==IntPtr.Zero ? h : info.focus;
        Check(SameRecipient(h,to,thread,pid),"键盘焦点属于另一窗口，请重新核对目标。");
        var layout=GetKeyboardLayout(thread);
        var worker=GetCurrentThreadId();
        bool chord=keys.Count>1, attached=false, released=true;
        byte[] original=null, state=null;
        int sent=0;
        try {
            if (chord) {
                foreach (int k in new [] {1,2,4,16,17,18,91,92})
                    Check(GetAsyncKeyState(k)>=0,"请先松开键盘修饰键和鼠标按键。");
                // Modifier state is local to the receiving queue. No system
                // input, activation, global hotkeys or lasting held keys.
                attached=AttachThreadInput(worker,thread,true);
                Check(attached,"此窗口不支持后台组合键。");
                state=new byte[256];
                Check(GetKeyboardState(state),"无法核对组合键状态。");
                original=(byte[])state.Clone();
            }
            Check(Verify(a,h).aumid==a.expectedAumid,"目标应用已变化，请重新选择窗口。");
            foreach (ushort key in keys) {
                Check(SameRecipient(h,to,thread,pid),"键盘接收控件已变化。");
                if (chord) {
                    state[key]|=128;
                    Check(SetKeyboardState(state),"无法准备后台组合键。");
                }
                Check(PostKey(to,key,true,layout),"目标控件未接受后台按键。");
                ++sent;
                if (chord) Thread.Sleep(25);
            }
        } finally {
            while (sent>0) {
                ushort key=keys[--sent];
                if (chord) {
                    state[key]=original[key];
                    released&=SetKeyboardState(state);
                }
                released&=SameRecipient(h,to,thread,pid) && PostKey(to,key,false,layout);
            }
            if (original!=null) released&=SetKeyboardState(original);
            if (attached) released&=AttachThreadInput(worker,thread,false);
        }
        Check(released,"未能确认后台按键释放，请核对窗口状态。");
        return new { state="ok", dispatched=true, foregroundChanged=before!=GetForegroundWindow() };
    }

    static List<ushort> KeySequence(string value) {
        var keys = new List<ushort>();
        foreach (string k in value.Split('+')) {
            string name = k=="ctrl" ? "ControlKey" : k=="shift" ? "ShiftKey" : k=="alt" ? "Menu" :
                k=="backspace" ? "Back" : k.Length==1 && Char.IsDigit(k[0]) ? "D"+k : k;
            keys.Add((ushort)(Keys)Enum.Parse(typeof(Keys),name,true));
        }
        return keys;
    }
    static void KeyboardAction(Action a, IntPtr h, Rectangle bounds) {
        if (a.method=="typeText") {
            foreach (char c in a.text) {
                Focus(h,bounds);
                Send(Keyboard(0,c,4),Keyboard(0,c,6));
            }
            return;
        }
        var keys=KeySequence(a.key);
        var events = new List<Input>();
        foreach (ushort k in keys) events.Add(Keyboard(k,0,0));
        keys.Reverse();
        foreach (ushort k in keys) events.Add(Keyboard(k,0,2));
        Focus(h,bounds);
        Send(events.ToArray());
    }

    static void Operate(Action a, IntPtr h, Rectangle bounds) {
        Focus(h,bounds);
        foreach (int k in new [] {1,2,4,16,17,18,91,92})
            Check(GetAsyncKeyState(k)>=0,"请先松开键盘修饰键和鼠标按键。");
        if (a.method=="pressKey" || a.method=="typeText") {
            KeyboardAction(a,h,bounds);
            return;
        }
        Check(bounds.Width==a.width && bounds.Height==a.height,"窗口大小已变化，请重新截图。");
        Move(h,bounds,a.x,a.y);
        if (a.method=="click") {
            uint button = a.button=="right" ? 8u : a.button=="middle" ? 32u : 2u;
            for (int i=0;i<a.count;i++) {
                if (i>0) {
                    Thread.Sleep((int)Math.Min(76u,GetDoubleClickTime()/4));
                    Focus(h,bounds);
                    Point site=new Point(bounds.Left+a.x,bounds.Top+a.y);
                    Check(Cursor.Position==site && GetAncestor(WindowFromPoint(site),2)==h,
                        "鼠标位置已改变，已停止操作。");
                }
                Send(Pointer(button),Pointer(button*2));
            }
        } else if (a.method=="scroll") {
            Send(Pointer(0x0800,-120*a.lines));
        } else if (a.method=="drag") {
            Send(Pointer(2));
            try {
                for (int i=1;i<=20;i++) {
                    Move(h,bounds,a.x+(a.toX-a.x)*i/20,a.y+(a.toY-a.y)*i/20);
                    Thread.Sleep(15);
                }
            } finally { Send(Pointer(4)); }
        } else Check(a.method=="mouseMove","不支持的鼠标操作。");
    }

    // Native CUA gates its own requests. The direct Win32 path
    // cannot classify keyboard-only idle time, so use all session input here.
    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public uint size, time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);

    public static string GapDecision(uint now, uint last, long elapsed, int quiet, int limit) {
        uint idle=unchecked(now-last);
        if (idle>Int32.MaxValue) idle=0; // future timestamp: do not infer an idle session
        if (idle<quiet) return elapsed>=limit ? "user_active" : "wait";
        return elapsed-limit>idle-quiet ? "input_gap_timeout" : "ok";
    }

    static object WaitForInputGap(bool activate) {
        int quiet=activate?1000:500, limit=activate?4000:1000;
        var clock=Stopwatch.StartNew();
        var info=new LastInput { size=(uint)Marshal.SizeOf(typeof(LastInput)) };
        while (true) {
            if (!GetLastInputInfo(ref info))
                return new { state="blocked",reason="input_unavailable",executed=false,message="无法核对桌面输入状态，已停止操作。" };
            long elapsed=clock.ElapsedMilliseconds;
            string decision=GapDecision(unchecked((uint)Environment.TickCount),info.time,elapsed,quiet,limit);
            if (decision=="ok") return null;
            if (decision!="wait")
                return new { state="blocked",reason=decision,executed=false,message="未确认用户已暂停输入，请稍后重新观察窗口。" };
            Thread.Sleep((int)Math.Min(50,limit-elapsed));
        }
    }

    // Foreground changes can settle after the provider returns. Only observe
    // during this interval. Never issue another activation or synthesize input.
    static object ConfirmActivation(Action a, IntPtr h, bool changed) {
        var timer=Stopwatch.StartNew();
        int checks=0;
        while (true) {
            checks++;
            Unlocked();
            Verify(a,h);
            if (GetForegroundWindow()==h) {
                Focus(h,Bounds(h));
                return new { state="ok",dispatched=true,foregroundChanged=changed,
                    activation=new {stage="confirmed",checks,elapsedMs=timer.ElapsedMilliseconds} };
            }
            if (timer.ElapsedMilliseconds>=500 || checks>=11) break;
            Thread.Sleep(50);
        }
        return new {state="error",reason="activation_unconfirmed",dispatched=true,
            activation=new {stage="confirm",checks,elapsedMs=timer.ElapsedMilliseconds},
            message="激活请求已派发，复核时目标窗口仍不在前台。请手动切换后重新观察。"};
    }

    static object Execute(Action a) {
        Unlocked();
        if (a.method=="getApps" || a.method=="getWindows" || a.method=="appBindings") return Discover(a);
        IntPtr h = new IntPtr(Int64.Parse(a.windowId.Split(':')[2]));
        if (a.method=="show" || a.method=="prepareShow" || a.method=="confirmShow") return Show(a,h);
        var verified = Verify(a,h);
        if (a.method=="inspectTreeTarget") return new { state="ok", verified.path, verified.aumid };
        if (a.method=="screenshot") return Capture(a,h,Bounds(h),verified.aumid);
        if (a.method=="windowKey") return WindowKey(a,h,verified);
        if (a.method=="inspectMessageTarget") {
            // PrintWindow uses the outer rectangle. Native CUA can omit the
            // invisible DWM resize border. Return both in physical pixels.
            if (a.useSystemInput) {
                if (GetForegroundWindow()!=h)
                    return new {state="error",reason="foreground_required",executed=false,message="目标窗口不在前台，未发送系统输入。请先核对前台窗口。"};
                Focus(h,Bounds(h));
                foreach (int key in new [] {1,2,4,16,17,18,91,92})
                    if (GetAsyncKeyState(key)<0)
                        return new {state="blocked",reason="input_held",executed=false,message="请先松开键盘修饰键和鼠标按键。"};
            }
            var outer=Bounds(h);
            var visible=VisibleFrame(h);
            Point tip=a.useSystemInput ? Cursor.Position : Point.Empty;
            var cursor=a.useSystemInput && outer.Contains(tip) && GetAncestor(WindowFromPoint(tip),2)==h
                ? new { x=tip.X-outer.Left,y=tip.Y-outer.Top } : null;
            return new { state="ok",verified.path,verified.aumid,cursor,
                outer=new { x=outer.Left,y=outer.Top,width=outer.Width,height=outer.Height },
                visible=new { x=visible.Left,y=visible.Top,width=visible.Width,height=visible.Height } };
        }
        if (a.method=="confirmActivation") return ConfirmActivation(a,h,false);
        Check(a.method=="activate" || a.useSystemInput,"未明确请求系统键鼠，已停止输入。");
        var blocked=WaitForInputGap(a.method=="activate");
        if (blocked!=null) return blocked;
        Unlocked();
        Verify(a,h);
        IntPtr previousFocus=GetForegroundWindow();
        if (a.method=="activate") {
            if (previousFocus!=h && !SetForegroundWindow(h))
                return new {state="error",reason="foreground_denied",dispatched=false,
                    activation=new {stage="request",checks=0,elapsedMs=0},
                    message="Windows 拒绝切换前台。请手动切到目标窗口后重新观察。"};
            return ConfirmActivation(a,h,previousFocus!=h);
        }
        var bounds = Bounds(h);
        Focus(h,bounds);
        Verify(a,h);
        Operate(a,h,bounds);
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
            return codec.Serialize(new { state="error",reason="window_check",message=e.Message });
        } catch {
            return codec.Serialize(new { state="error",reason="window_operation",message="Windows 窗口操作未完成，请检查目标窗口。" });
        }
    }
}
