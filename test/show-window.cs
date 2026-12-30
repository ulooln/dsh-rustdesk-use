// Dedicated minimized fixture. Only the test's own window can be restored.
// Closing the parent's input pipe ends the UI thread even on test failure.
using System;
using System.Windows.Forms;
using System.Threading;
using System.Runtime.InteropServices;
public class CuaShowSample : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    // Give one instance a window-specific identity, like an app whose
    // native CUA selector differs from the executable it shares with another.
    [StructLayout(LayoutKind.Sequential, Pack=4)]
    struct Key { public Guid fmt; public uint id; }
    [StructLayout(LayoutKind.Explicit, Size=24)]
    struct Value {
        [FieldOffset(0)] public ushort type;
        [FieldOffset(8)] public IntPtr text;
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Store {
        void GetCount(out uint count);
        void GetAt(uint index, out Key key);
        void GetValue(ref Key key, out Value val);
        void SetValue(ref Key key, ref Value val);
    }
    [DllImport("shell32.dll", PreserveSig=false)]
    static extern void SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, out Store store);
    static void SetId(IntPtr hwnd, string id) {
        Store store;
        var iid=typeof(Store).GUID;
        SHGetPropertyStoreForWindow(hwnd,ref iid,out store);
        var key=new Key { fmt=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), id=5 };
        var val=new Value { type=31, text=Marshal.StringToCoTaskMemUni(id) };
        try { store.SetValue(ref key,ref val); }
        finally { Marshal.FreeCoTaskMem(val.text); Marshal.ReleaseComObject(store); }
    }
    // This test surface only recognizes predefined messages addressed
    // to its own HWND. Consume them before WinForms tries to focus a control.
    bool probe, activated, moved, clicked, pressed, dragged, chord;
    int startHold, duration, buttonDown, buttonUp, keyDown, keyUp;
    int ctrlDown, ctrlUp, rightDown, rightMove, rightUp, middleDown, middleUp;
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    protected override void WndProc(ref Message m) {
        if (probe) {
            int xy=unchecked((int)m.LParam.ToInt64());
            int flags=unchecked((int)m.WParam.ToInt64()) & 31;
            if (m.Msg==0x201 && xy==(79 | (42<<16)) && flags==9) ctrlDown++;
            if (m.Msg==0x202 && xy==(79 | (42<<16)) && flags==8) ctrlUp++;
            if (m.Msg==0x204 && xy==(31 | (45<<16)) && flags==6) rightDown++;
            if (m.Msg==0x200 && xy==(113 | (65<<16)) && flags==6) rightMove++;
            if (m.Msg==0x205 && xy==(113 | (65<<16)) && flags==4) rightUp++;
            if (m.Msg==0x207 && xy==(34 | (47<<16)) && flags==16) middleDown++;
            if (m.Msg==0x208 && xy==(115 | (63<<16)) && flags==0) middleUp++;
            if (m.Msg>=0x204 && m.Msg<=0x209) return;
            if (m.Msg==0x200 && xy==(53 | (44<<16))) moved=true;
            if (m.Msg==0x202 && xy==(64 | (40<<16))) clicked=true;
            if (m.Msg==0x202 && xy==(97 | (66<<16))) dragged=true;
            if (m.Msg==0x201) {
                startHold=Environment.TickCount;
                if (xy==(72 | (50<<16))) buttonDown++;
            }
            if (m.Msg==0x202) {
                duration=Math.Max(duration,Environment.TickCount-startHold);
                if (xy==(105 | (72<<16))) buttonUp++;
            }
            if (m.WParam.ToInt64()==0x78) {
                if (m.Msg==0x100) keyDown++;
                if (m.Msg==0x101) keyUp++;
            }
            if (m.Msg==0x100 && m.WParam.ToInt64()==0x77) { // F8
                if (ModifierKeys==Keys.Control) chord=true;
                if (ModifierKeys==Keys.None) pressed=true;
            }
            if ((m.Msg>=0x200 && m.Msg<=0x203) || m.Msg==0x100 || m.Msg==0x101) return;
        }
        base.WndProc(ref m);
    }
    void StartProbe() {
        var start=PointToScreen(System.Drawing.Point.Empty);
        activated=false;
        probe=true;
        Console.WriteLine((start.X-Left)+","+(start.Y-Top));
    }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint query);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h,int index);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(System.Drawing.Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr root,IntPtr after,string type,string title);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    // Only look up the known layer caption in the animator launched for this test.
    void ReportBanner(int expectedPid) {
        IntPtr layer=IntPtr.Zero;
        while ((layer=FindWindowEx(IntPtr.Zero,layer,null,"dsh 正在使用电脑"))!=IntPtr.Zero) {
            int pid;
            GetWindowThreadProcessId(layer,out pid);
            if (pid!=expectedPid || !IsWindowVisible(layer)) continue;
            Rect r;
            if (GetWindowRect(layer,out r)) {
                var site=new System.Drawing.Point((r.left+r.right)/2,(r.top+r.bottom)/2);
                var underneath=GetAncestor(WindowFromPoint(site),2);
                int underneathPid;
                GetWindowThreadProcessId(underneath,out underneathPid);
                bool overFixture=Bounds.Contains(site);
                bool through=underneath!=IntPtr.Zero && underneathPid!=expectedPid && (!overFixture || underneath==Handle);
                Console.WriteLine(through ? (overFixture ? "pass" : "pass-background") :
                    "covered, overFixture="+overFixture+", overlayHit="+(underneathPid==expectedPid)+", active="+(ActiveForm==this));
                return;
            }
        }
        Console.WriteLine("absent");
    }
    void ReportPointer() {
        // Only inspect the non-activating overlay anchored to this fixture.
        var layer=GetWindow(Handle,3);
        const int styles=0x08000000 | 0x80000 | 0x80 | 0x20;
        Rect box;
        if (layer!=IntPtr.Zero && IsWindowVisible(layer) && (GetWindowLongW(layer,-20)&styles)==styles &&
            GetWindowRect(layer,out box) && box.right-box.left==box.bottom-box.top && box.right-box.left>=96) {
            Console.WriteLine(((box.left+box.right)/2-Left)+","+((box.top+box.bottom)/2-Top));
        } else Console.WriteLine("absent");
    }
    void ReportProbe() {
        Console.WriteLine(String.Join(",",moved,clicked,dragged,pressed,chord,activated));
    }
    // Background button messages can reach the control even when WinForms
    // declines Click because the hardware cursor is elsewhere. Report actual
    // in-bounds delivery, including duplicates, separately from that event.
    sealed class MessageButton : Button {
        internal int moves, downs, ups, ctrlClicks;
        protected override void WndProc(ref Message m) {
            if (m.Msg>=0x200 && m.Msg<=0x202) {
                int xy=unchecked((int)m.LParam.ToInt64());
                if (ClientRectangle.Contains((short)xy,(short)(xy>>16))) {
                    if (m.Msg==0x200) moves++;
                    if (m.Msg==0x201) {
                        downs++;
                        if ((m.WParam.ToInt64()&8)!=0) ctrlClicks++;
                    }
                    if (m.Msg==0x202) ups++;
                }
            }
            base.WndProc(ref m);
        }
    }
    // Opt-in scroll test. Observe only this form's UI thread, never consume
    // another application's input. Restore the cursor only if still at our point.
    sealed class WheelProbe : IMessageFilter {
        readonly System.Drawing.Point before=Cursor.Position;
        internal readonly System.Drawing.Point target;
        internal int horizontal, vertical;
        internal WheelProbe(Form owner) {
            target=new System.Drawing.Point(owner.Left+84,owner.Top+81);
        }
        public bool PreFilterMessage(ref Message m) {
            if (m.Msg!=0x20A && m.Msg!=0x20E) return false;
            int delta=unchecked((short)(m.WParam.ToInt64()>>16));
            if (m.Msg==0x20A) vertical+=delta;
            else horizontal+=delta;
            return true;
        }
        internal void Finish() {
            Application.RemoveMessageFilter(this);
            var p=Cursor.Position;
            if (Math.Abs(p.X-target.X)<=1 && Math.Abs(p.Y-target.Y)<=1) Cursor.Position=before;
            Console.WriteLine(String.Join(",",horizontal,vertical));
        }
    }
    [STAThread] static void Main(string[] args) {
        if (args.Length==2) SetProcessDpiAwarenessContext(new IntPtr(-4));
        var form = new CuaShowSample { Text="DSH CUA restore test", Width=335, Height=190,
            StartPosition=FormStartPosition.Manual, Left=16, Top=60, ShowInTaskbar=true, WindowState=FormWindowState.Minimized };
        var box = new TextBox { Name="editor", AccessibleName="Memo", Text="hello world", Top=5, Width=260 };
        var button = new MessageButton { Text="Count", Top=38, Width=120 };
        var check = new CheckBox { Text="Test option", Top=70, Width=160 };
        var label = new Label { Text="Ready", Top=104, Width=260 };
        button.Click += delegate { label.Text="Invoked"; };
        form.Activated += delegate { form.activated=true; };
        form.Shown += delegate {
            if (args.Length>=1) SetId(form.Handle,args[0]);
            Console.WriteLine(form.Handle.ToInt64());
            new Thread(delegate() {
                // Keep the restore check independent of WinForms setting focus
                // on the first editable control when it becomes visible.
                var command=Console.ReadLine();
                if (command=="probe") {
                    form.Invoke(new System.Action(form.StartProbe));
                    while ((command=Console.ReadLine())!=null) {
                        if (command=="report") form.Invoke(new System.Action(form.ReportProbe));
                        else if (command=="pointer") form.Invoke(new System.Action(form.ReportPointer));
                        else if (command=="gestures") form.Invoke(new System.Action(delegate {
                            Console.WriteLine(String.Join(",",form.ctrlDown,form.ctrlUp,form.rightDown,
                                form.rightMove,form.rightUp,form.middleDown,form.middleUp,form.activated));
                        }));
                        else if (command=="events") form.Invoke(new System.Action(delegate {
                            Console.WriteLine(String.Join(",",form.duration,form.buttonDown,form.buttonUp,
                                form.keyDown,form.keyUp,form.activated ? 1 : 0));
                        }));
                        else break;
                    }
                } else if (command=="controls") {
                    form.Invoke(new System.Action(delegate {
                        form.Controls.AddRange(new Control[] {box, button, check, label});
                    }));
                    Console.WriteLine("ready");
                    while ((command=Console.ReadLine())=="messages" || command=="arm" || command=="ctrl" || command=="dialogs") {
                        if (command=="dialogs") {
                            form.Invoke(new System.Action(delegate {
                                var open=new Button { Text="Open dialog", Top=38, Left=130, Width=120 };
                                open.Click += delegate {
                                    var popup=new CuaShowSample { Text="Review", Width=235, Height=110, ShowInTaskbar=false };
                                    var change=new Button { Text="Change", Width=90 };
                                    var close=new Button { Text="Dismiss", Left=100, Width=90 };
                                    change.Click += delegate { popup.Text="Reviewed"; };
                                    close.Click += delegate { popup.BeginInvoke(new System.Action(popup.Close)); };
                                    popup.Controls.AddRange(new Control[] {change,close});
                                    popup.Show(form);
                                };
                                form.Controls.Add(open);
                            }));
                            Console.WriteLine("ready");
                            continue;
                        }
                        if (command=="ctrl") {
                            form.Invoke(new System.Action(delegate { Console.WriteLine(button.ctrlClicks); }));
                            continue;
                        }
                        form.Invoke(new System.Action(delegate {
                            if (command=="arm") {
                                button.moves=button.downs=button.ups=0;
                                form.activated=false;
                            }
                            Console.WriteLine(String.Join(",",button.moves,button.downs,button.ups,label.Text,form.activated));
                        }));
                    }
                    if (command=="wheel") {
                        WheelProbe wheel=null;
                        form.Invoke(new System.Action(delegate {
                            // Fit the complete status banner inside this test target
                            // even at 200% DPI. A click through it must reach this form.
                            form.Size=new System.Drawing.Size(720,420);
                            form.Activate();
                            wheel=new WheelProbe(form);
                            Application.AddMessageFilter(wheel);
                            Console.WriteLine(Form.ActiveForm==form ? "active" : "inactive");
                        }));
                        while ((command=Console.ReadLine())!=null && command!="finish") {
                            if (command=="pointer") form.Invoke(new System.Action(form.ReportPointer));
                            else if (command.StartsWith("banner ")) {
                                int pid=Int32.Parse(command.Substring(7));
                                form.Invoke(new System.Action(delegate { form.ReportBanner(pid); }));
                            } else if (command=="hit") form.Invoke(new System.Action(delegate {
                                Console.WriteLine(GetAncestor(WindowFromPoint(wheel.target),2)==form.Handle ? "pass" : "covered");
                            }));
                        }
                        form.Invoke(new System.Action(wheel.Finish));
                        Console.ReadLine();
                    }
                    if (command=="rename") {
                        form.Invoke(new System.Action(delegate {
                            SetId(form.Handle,"Dsh.Cua.New."+Guid.NewGuid().ToString("N"));
                        }));
                        Console.WriteLine("ready");
                        Console.ReadLine();
                    }
                }
                form.BeginInvoke(new System.Action(form.Close));
            }) { IsBackground=true }.Start();
        };
        Application.Run(form);
    }
}
