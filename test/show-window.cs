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
    [STAThread] static void Main(string[] args) {
        var form = new CuaShowSample { Text="DSH CUA restore test", Width=335, Height=190,
            StartPosition=FormStartPosition.Manual, Left=16, Top=60, ShowInTaskbar=true, WindowState=FormWindowState.Minimized };
        var box = new TextBox { Name="editor", AccessibleName="Memo", Text="hello world", Top=5, Width=260 };
        var button = new Button { Text="Count", Top=38, Width=120 };
        var check = new CheckBox { Text="Test option", Top=70, Width=160 };
        var label = new Label { Text="Ready", Top=104, Width=260 };
        button.Click += delegate { label.Text="Invoked"; };
        form.Shown += delegate {
            if (args.Length==1) SetId(form.Handle,args[0]);
            Console.WriteLine(form.Handle.ToInt64());
            new Thread(delegate() {
                // Keep the restore check independent of WinForms setting focus
                // on the first editable control when it becomes visible.
                if (Console.ReadLine()=="controls") {
                    form.Invoke(new System.Action(delegate {
                        form.Controls.AddRange(new Control[] {box, button, check, label});
                    }));
                    Console.WriteLine("ready");
                    if (Console.ReadLine()=="rename") {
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
