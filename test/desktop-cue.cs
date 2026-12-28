// Compiled alongside desktop-window.cs in the PowerShell test only. Submit
// to real layered HWNDs, but never show them, capture the desktop or send input.
public static class CueTest {
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h,int index);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool DestroyCursor(IntPtr cursor);
    static void Require(bool condition, string message) {
        if (!condition) throw new Exception(message);
    }
    static int Ink(Bitmap b) {
        int pixels=0;
        for (int y=0;y<b.Height;y++) for (int x=0;x<b.Width;x++)
            if (b.GetPixel(x,y).A>240) pixels++;
        return pixels;
    }
    // Neither this guard nor its recovery path may touch the real cursor.
    sealed class Trace : DshWindow.IPointer {
        public string log="";
        public bool valid=true;
        public bool keep=true;
        public bool StillMasked() { return keep; }
        public void Prepare(Point tip,float scale,float press,float tilt) {
            Require(tip.X==-70 && tip.Y==150 && scale==1.5f && press==1 && tilt==-5,"bad shared frame");
            log+="prepare ";
        }
        public bool Show() { log+=valid ? "draw " : "fallback "; return valid; }
        public void Dispose() { log+="remove "; }
    }
    static void Handoff(string mode,string expected) {
        var trace=new Trace {valid=mode!="partial",keep=mode!="custom"};
        var id=Guid.NewGuid().ToString();
        using (var client=new DshWindow.CursorSession(id))
        using (var guard=new DshWindow.CursorSession(id))
        using (var disconnected=new ManualResetEvent(false)) {
            Exception failure=null;
            var worker=new Thread(delegate() {
                try {
                    guard.Guard(trace,delegate {
                        if (mode=="cancel") disconnected.Set();
                        return mode!="invisible";
                    },delegate(bool show) {
                        trace.log+=show ? "restore " : "hide ";
                        return show ? mode!="retry" : mode!="denied";
                    },()=>!disconnected.WaitOne(0),mode=="timeout" ? 80 : 2500);
                } catch (Exception e) { failure=e; }
            });
            worker.IsBackground=true;
            worker.Start();
            bool sent=false;
            try {
                Require(client.Begin(),"renderer unavailable");
                sent=client.Present(new Point(-70,150),1.5f,1,-5);
                if (mode=="disconnect") disconnected.Set();
                if (mode=="disconnect" || mode=="timeout" || mode=="custom") Require(worker.Join(1600),"guard leaked");
            } finally {
                client.Release(delegate { trace.log+="backup "; return true; });
            }
            Require(worker.Join(1600),"guard did not finish");
            if (failure!=null) throw failure;
            Require(sent==(mode!="denied" && mode!="invisible" && mode!="cancel" && mode!="partial"),"unexpected first frame result");
            Require(trace.log.Trim()==expected,mode+" handoff: "+trace.log);
        }
    }
    static void CheckVirtualPointer() {
        var track=new DshWindow.PointerTrack();
        var move=new DshWindow.Action {owner="turn",windowId="win",method="mouseMove",x=24,y=30,width=400,height=200};
        track.Start(move,0);
        Require(track.At(5000).tip==new Point(24,30),"idle pointer must stay at the last tip");
        var click=new DshWindow.Action {owner="turn",windowId="win",method="click",x=344,y=30,width=400,height=200,count=2};
        track.Start(click,5000);
        Require(track.At(5000).tip.X==24 && track.At(5140).tip.X>24 && track.At(5140).tip.X<344,"discontinuous move");
        Require(track.At(5400).tip.X==344 && track.At(5454).press==1 && track.At(5664).press==1,"double press");
        var drag=new DshWindow.Action {owner="turn",windowId="win",method="drag",x=344,y=30,toX=24,toY=100,width=400,height=200};
        track.Start(drag,6000);
        var middle=track.At(6280);
        Require(middle.tip.Y>30 && middle.tip.Y<100 && middle.press==1 && middle.tilt<0,"drag travel");
        Require(track.At(6700).tip==new Point(24,100) && track.At(6700).press==0,"drag release");
        track.Start(new DshWindow.Action {owner="turn",windowId="win",method="toggleMouse",direction="down",x=24,y=100,width=400,height=200},7000);
        move.held=true;
        track.Start(move,7200);
        Require(track.At(7300).press==1 && track.At(22500).press==0,"held drag and watchdog");
        click.owner="other";
        track.Start(click,24000);
        Require(track.At(24000).tip.X==344,"new caller inherited the previous location");
        foreach(float scale in new [] {1f,1.25f,1.5f,2f}) {
            int r=DshWindow.Cue.Pixels(scale,DshWindow.Cue.Radius);
            using (var b=new Bitmap(2*r,2*r)) {
                using (var g=Graphics.FromImage(b)) DshWindow.PointerTrack.Paint(g,middle,scale,false);
                Require(Ink(b)>20 && b.GetPixel(r-8,r).A>0,"virtual cursor must include its arrow and glow");
                using (var g=Graphics.FromImage(b)) {
                    g.Clear(Color.Transparent);
                    DshWindow.PointerTrack.Paint(g,middle,scale,true);
                }
                Require(Ink(b)==0,"native system hold must not paint a second arrow");
            }
        }
    }
    public static void Run() {
        CheckVirtualPointer();
        foreach (var mode in new [] {"normal","disconnect","timeout","custom"})
            Handoff(mode,"prepare hide draw remove restore");
        Handoff("denied","prepare hide remove");
        Handoff("partial","prepare hide fallback remove restore");
        Handoff("invisible","prepare remove");
        Handoff("cancel","prepare remove");
        Handoff("retry","prepare hide draw remove restore restore restore restore backup");
        IntPtr blank=DshWindow.CursorMask.Blank();
        try {
            Require(DshWindow.CursorMask.Transparent(blank),"transparent shape check");
            Require(!DshWindow.CursorMask.Transparent(Cursors.Arrow.Handle),"visible arrow classified as transparent");
        } finally { if (blank!=IntPtr.Zero) DestroyCursor(blank); }
        Require(DshWindow.Cue.Travel(0,0,1)==0 && DshWindow.Cue.Travel(5,0,1)>0 &&
            DshWindow.Cue.Travel(4,0,1)==DshWindow.Cue.Travel(8,0,2),"short motion timing");
        foreach(string op in new [] {"click","drag","mouseMove","scroll"}) {
            var mouse=new DshWindow.Action {method=op};
            int end=DshWindow.Cue.ReleaseMs(mouse);
            Require(DshWindow.Cue.GlowOpacity(mouse,0)==255 &&
                DshWindow.Cue.GlowOpacity(mouse,end-20)>0 &&
                DshWindow.Cue.GlowOpacity(mouse,end)==0,"halo must end before pointer recovery");
        }
        Require(DshWindow.Cue.DragTilt(Point.Empty,new Point(100,5),1)==9 &&
            DshWindow.Cue.DragTilt(Point.Empty,new Point(-12,5),2)<0,"drag direction");
        var lit=new DshWindow.Presence();
        lit.Hold("first",0);
        Require(lit.At(0,true)==1 && lit.At(12000,true)==1 && lit.HintAt(12000)==0,"hold between actions");
        lit.Hold("first",12000);
        Require(lit.HintAt(13000)==0,"hint replayed on another action");
        lit.Hold("second",13000);
        lit.Release("first");
        Require(lit.At(25000,true)==1,"another session cleared the border");
        lit.Renew("second",50000);
        Require(lit.At(75000,true)==1,"lost a long active turn");
        lit.Release("second");
        Require(lit.At(75001,true)==1 && lit.At(75501,true)==0.5,"turn end fade");
        lit.Hold("next",75600);
        Require(lit.At(75600,true)==1 && lit.At(136000,false)==0,"resume or idle safety");
        var screen=new Rectangle(-1920,-120,1920,1080);
        var action=new DshWindow.Action { method="click",x=960,y=96,count=1 };
        Require(DshWindow.Cue.HasPointer(action) && DshWindow.Cue.Label(action)=="单击","wrong pointer action");
        Require(DshWindow.Cue.Press(action,48)==1 && DshWindow.Cue.Press(action,213)==0,"extra click pulse");
        Require(DshWindow.Cue.Press(action,48+DshWindow.Cue.ReleaseMs(action))==0 &&
            DshWindow.Cue.Fade(DshWindow.Cue.ReleaseMs(action))==255,"arrow should hand off before glow fades");
        action.count=2;
        Require(DshWindow.Cue.Press(action,213)==0,"second click must not be replayed after input");
        Require(DshWindow.Cue.Fade(0)==255 && DshWindow.Cue.Fade(310)<160 &&
            DshWindow.Cue.Fade(DshWindow.Cue.FadeMs)==0,"fade timing");
        var shot=new DshWindow.Action { method="screenshot" };
        Require(!DshWindow.Cue.HasPointer(shot) &&
            !DshWindow.Cue.HasPointer(new DshWindow.Action {method="typeText"}),"phantom pointer");
        foreach (float s in new [] { 1f,1.25f,1.5f,2f }) {
            var frame=new Rectangle(-1680,-75,1120,780);
            var strips=DshWindow.Cue.Edges(frame,s);
            for (int i=0;i<4;i++) {
                Rectangle tile=strips[i];
                Require(frame.Contains(tile) && !tile.Contains(-960,420),"border escaped the target window");
                using (var layer=new DshWindow.Layer(tile,"")) {
                    using (var g=layer.Begin()) DshWindow.Cue.Border(g,frame,tile,s,(int)(8*s));
                    int w=tile.Width,h=tile.Height;
                    Color outer=layer.Surface.GetPixel(i<2 ? w/2 : i==2 ? 0 : w-1,i>=2 ? h/2 : i==0 ? 0 : h-1);
                    Color inner=layer.Surface.GetPixel(i<2 ? w/2 : i==2 ? w-1 : 0,i>=2 ? h/2 : i==0 ? h-1 : 0);
                    Require(outer.B>outer.R && outer.A>150 && inner.A<10,"window border orientation");
                    if(i==0)Require(layer.Surface.GetPixel(0,0).A==0,"rounded corner painted outside window");
                }
            }
            Require(frame.Contains(DshWindow.Cue.Banner(frame,frame,shot,s)),"hint escaped the target window");
            Require(DshWindow.Cue.Banner(new Rectangle(8,8,80,60),frame,shot,s).IsEmpty,"tiny window");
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
                using (var g=layer.Begin()) DshWindow.Cue.Glow(g,s,0,0);
                Require(Ink(layer.Surface)==0,"fallback must not paint a second arrow");
                Color glow=layer.Surface.GetPixel(r/2,r);
                using (var g=layer.Begin()) DshWindow.Cue.Arrow(g,s,0,0);
                Bitmap b=layer.Surface;
                int open=Ink(b);
                Require(open>112*s*s && open<300*s*s && b.GetPixel(0,0).A==0 && glow.B>glow.R &&
                    glow.A>0 && glow.A<200 && b.GetPixel(r,r).A>180,"cursor, hot spot or halo missing");
                using (var g=layer.Begin()) DshWindow.Cue.Arrow(g,s,1,0);
                Require(Ink(b)<open && b.GetPixel(r,r).A>180,"pressed cursor lost its hot spot");
                Require(layer.Submit(255) && layer.Submit(40) && !IsWindowVisible(handle),"hidden fade failed");
            }
            Require(!IsWindow(handle),"leaked overlay window");
        }
    }
}
