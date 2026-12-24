// Compiled by the visible Windows desktop helper in the paired user's session.
// The only input is one validated JSON action. No global hooks or cursor changes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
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

    // The glow and blue pointer are transient, click-through, non-activating
    // overlays. Their lifetime is bounded by this one operation and process.
    sealed class Indicator : Form {
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get {
                var p = base.CreateParams;
                p.ExStyle |= 0x08000000 | 0x80000 | 0x80 | 0x20; // NOACTIVATE, LAYERED, TOOLWINDOW, TRANSPARENT
                return p;
            }
        }
        public Indicator(Rectangle bounds) {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            BackColor = TransparencyKey = Color.Magenta;
            Bounds = bounds;
            Show();
            Refresh();
        }
        protected override void OnPaint(PaintEventArgs e) {
            PaintCue(e.Graphics,ClientSize,PointToClient(Cursor.Position));
        }
        public void Fade(IntPtr h) {
            for (int i=0;i<12 && Connected() && h==GetForegroundWindow();i++) {
                if (i>=6) Opacity = (12-i)/6.0;
                Thread.Sleep(35);
            }
        }
        public void Pulse() {
            Refresh();
            Application.DoEvents();
        }
    }

    // Separately paintable for off-screen regression tests.
    public static void PaintCue(Graphics g, Size size, Point cursor) {
        var colors = new [] {0xAAEDFF,0x4ABFFF,0x2186FF,0x2D6DEF,0x384FDA};
        for (int i=0;i<colors.Length && Math.Min(size.Width,size.Height)>i*2+1;i++) {
            using (var pen = new Pen(Color.FromArgb(255,Color.FromArgb(colors[i]))))
                g.DrawRectangle(pen,i,i,size.Width-i*2-1,size.Height-i*2-1);
        }
        if (!new Rectangle(Point.Empty,size).Contains(cursor)) return;
        int x=cursor.X, y=cursor.Y;
        using (var rim = new Pen(Color.White,3))
        using (var blue = new Pen(Color.FromArgb(34,121,255),2)) {
            g.DrawEllipse(rim,x-16,y-16,32,32);
            g.DrawEllipse(blue,x-16,y-16,32,32);
            int dx = x+44<size.Width ? 1 : -1;
            int dy = y+48<size.Height ? 1 : -1;
            var arrow = new [] { new Point(x+dx*14,y+dy*14),new Point(x+dx*22,y+dy*39),
                new Point(x+dx*27,y+dy*29),new Point(x+dx*39,y+dy*24) };
            g.DrawPolygon(rim,arrow);
            g.FillPolygon(blue.Brush,arrow);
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
            if (hwnd==GetForegroundWindow()) using (var cue = new Indicator(bounds)) cue.Fade(hwnd);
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
        cue.Pulse();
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
        using (var cue = new Indicator(bounds)) {
            Verify(a,h);
            if (a.method!="activate") Operate(a,h,bounds,cue);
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
