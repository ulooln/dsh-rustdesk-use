// Dedicated minimized fixture. Only the test's own window can be restored.
// Closing the parent's input pipe ends the UI thread even on test failure.
using System;
using System.Windows.Forms;
using System.Threading;
public class CuaShowSample : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    [STAThread] static void Main() {
        var form = new CuaShowSample { Text="DSH CUA restore test", Width=250, Height=100,
            StartPosition=FormStartPosition.Manual, Left=16, Top=60, ShowInTaskbar=true, WindowState=FormWindowState.Minimized };
        form.Shown += delegate {
            Console.WriteLine(form.Handle.ToInt64());
            new Thread(delegate() {
                Console.ReadLine();
                form.BeginInvoke(new System.Action(form.Close));
            }) { IsBackground=true }.Start();
        };
        Application.Run(form);
    }
}
