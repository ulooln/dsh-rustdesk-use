// Dedicated minimized fixture. Only the test's own window can be restored.
// Closing the parent's input pipe ends the UI thread even on test failure.
using System;
using System.Windows.Forms;
using System.Threading;
public class CuaShowSample : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    [STAThread] static void Main() {
        var form = new CuaShowSample { Text="DSH CUA restore test", Width=335, Height=190,
            StartPosition=FormStartPosition.Manual, Left=16, Top=60, ShowInTaskbar=true, WindowState=FormWindowState.Minimized };
        var box = new TextBox { Name="editor", AccessibleName="Memo", Text="hello world", Top=5, Width=260 };
        var button = new Button { Text="Count", Top=38, Width=120 };
        var check = new CheckBox { Text="Test option", Top=70, Width=160 };
        var label = new Label { Text="Ready", Top=104, Width=260 };
        button.Click += delegate { label.Text="Invoked"; };
        form.Shown += delegate {
            Console.WriteLine(form.Handle.ToInt64());
            new Thread(delegate() {
                // Keep the restore check independent of WinForms setting focus
                // on the first editable control when it becomes visible.
                if (Console.ReadLine()=="controls") {
                    form.Invoke(new System.Action(delegate {
                        form.Controls.AddRange(new Control[] {box, button, check, label});
                    }));
                    Console.WriteLine("ready");
                    Console.ReadLine();
                }
                form.BeginInvoke(new System.Action(form.Close));
            }) { IsBackground=true }.Start();
        };
        Application.Run(form);
    }
}
