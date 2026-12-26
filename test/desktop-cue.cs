// Compiled alongside desktop-window.cs in the PowerShell test only. Submit
// to real layered HWNDs, but never show them, capture the desktop or send input.
public static class CueTest {
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h,int index);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    static void Require(bool condition, string message) {
        if (!condition) throw new Exception(message);
    }
    static int Ink(Bitmap b) {
        int pixels=0;
        for (int y=0;y<b.Height;y++) for (int x=0;x<b.Width;x++)
            if (b.GetPixel(x,y).A>240) pixels++;
        return pixels;
    }
    public static void Run() {
        var screen=new Rectangle(-1920,-120,1920,1080);
        var action=new DshWindow.Action { method="click",x=960,y=96,count=1 };
        Require(DshWindow.Cue.HasPointer(action) && DshWindow.Cue.Label(action)=="单击","wrong pointer action");
        Require(DshWindow.Cue.Press(action,48)==1 && DshWindow.Cue.Press(action,213)==0,"extra click pulse");
        action.count=2;
        Require(DshWindow.Cue.Press(action,213)==1 && DshWindow.Cue.Press(action,340)==0,"double click timing");
        Require(DshWindow.Cue.Fade(0)==255 && DshWindow.Cue.Fade(310)<160 &&
            DshWindow.Cue.Fade(DshWindow.Cue.FadeMs)==0,"fade timing");
        var shot=new DshWindow.Action { method="screenshot" };
        Require(!DshWindow.Cue.HasPointer(shot) &&
            !DshWindow.Cue.HasPointer(new DshWindow.Action {method="typeText"}),"phantom pointer");
        foreach (float s in new [] { 1f,1.25f,1.5f,2f }) {
            var strips=DshWindow.Cue.Edges(screen,s);
            for (int i=0;i<4;i++) {
                Rectangle tile=strips[i];
                Require(screen.Contains(tile) && !tile.Contains(-960,420),"incorrect negative screen origin");
                using (var layer=new DshWindow.Layer(tile,"")) {
                    using (var g=layer.Begin()) DshWindow.Cue.Edge(g,tile.Size,i,1);
                    int w=tile.Width,h=tile.Height;
                    Color outer=layer.Surface.GetPixel(i<2 ? w/2 : i==2 ? 0 : w-1,i>=2 ? h/2 : i==0 ? 0 : h-1);
                    Color inner=layer.Surface.GetPixel(i<2 ? w/2 : i==2 ? w-1 : 0,i>=2 ? h/2 : i==0 ? h-1 : 0);
                    Color mid=layer.Surface.GetPixel(w/2,h/2);
                    Require(outer.B>outer.R && outer.A>100 && outer.A<160 && mid.A<outer.A &&
                        mid.A>inner.A && inner.A<8,"gradient orientation or opacity");
                    using (var g=layer.Begin()) DshWindow.Cue.Edge(g,tile.Size,i,0);
                    Require(layer.Surface.GetPixel(w/2,h/2).A<mid.A,"edge did not breathe");
                }
            }
            Rectangle top=DshWindow.Cue.Banner(screen,screen,shot,s);
            Rectangle bottom=DshWindow.Cue.Banner(screen,screen,action,s);
            Require(screen.Contains(top) && screen.Contains(bottom) && top.Top<bottom.Top &&
                !bottom.Contains(-960,-24),"banner overlaps target");
            var drag=new DshWindow.Action { method="drag",x=960,y=90,toX=960,toY=990 };
            var corner=DshWindow.Cue.Banner(screen,screen,drag,s);
            Require(!corner.Contains(-960,870) && screen.Contains(corner),"drag crosses status");
            using (var layer=new DshWindow.Layer(top,"")) {
                using (var g=layer.Begin()) DshWindow.Cue.Status(g,s,"窗口截图",0.4f);
                var b=layer.Surface;
                Require(b.GetPixel(0,0).A==0 && b.GetPixel(b.Width/2,b.Height/2).A==255,"banner alpha");
                Require(layer.Submit(180) && !IsWindowVisible(layer.Handle),"hidden status submission failed");
            }
            int r=DshWindow.Cue.Pixels(s,DshWindow.Cue.Radius);
            IntPtr handle;
            using (var layer=new DshWindow.Layer(new Rectangle(-r,-r,2*r,2*r),"")) {
                handle=layer.Handle;
                int styles=GetWindowLongW(handle,-20);
                Require((styles & 0x080800a0)==0x080800a0,"overlay must be layered, click-through, non-activating and off taskbar");
                using (var g=layer.Begin()) DshWindow.Cue.Pointer(g,s,0,0);
                Bitmap b=layer.Surface;
                int open=Ink(b);
                Color glow=b.GetPixel(r/2,r);
                Require(open>200*s*s && b.GetPixel(0,0).A==0 && glow.B>glow.R &&
                    glow.A>0 && glow.A<200 && b.GetPixel(r,r).A>180,"cursor, hot spot or halo missing");
                using (var g=layer.Begin()) DshWindow.Cue.Pointer(g,s,1,0);
                Require(Ink(b)<open && b.GetPixel(r,r).A>180,"pressed cursor lost its hot spot");
                Require(layer.Submit(255) && layer.Submit(40) && !IsWindowVisible(handle),"hidden fade failed");
            }
            Require(!IsWindow(handle),"leaked overlay window");
        }
    }
}
