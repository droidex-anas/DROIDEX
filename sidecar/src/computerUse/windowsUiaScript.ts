/*
 * What runs on Windows for each computer use call, in Windows PowerShell 5.1 and
 * the C# 5 it compiles. It is the same text every time: a call's own values come
 * in as JSON on stdin and are only ever data.
 *
 * Two limits of Windows show through:
 * - Only the foreground window gets keys and clicks. Where an app offers no UI
 *   Automation pattern, the script brings its window to the front and uses the
 *   real keyboard and pointer. It refuses when another window stays in front.
 * - UIPI keeps a normal process away from windows that run as administrator.
 *   Those calls answer PERM_DENIED.
 */

const HELPERS = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
function Fail($code,$message){
  $x=[InvalidOperationException]::new($message)
  $x.Data['code']=$code
  throw $x
}
function AppOf($h){
  try{[Diagnostics.Process]::GetProcessById([W]::Owner($h)).ProcessName.ToLowerInvariant()}catch{''}
}
function WindowsOf($app){[W]::Windows()|?{(AppOf $_) -eq $app}}
function Check($h,$app){
  if(![W]::IsWindow($h) -or ($app -and (AppOf $h) -ne $app)){Fail 'STALE_REF' 'That window is gone. Read the app again.'}
  if([W]::Denied($h)){Fail 'PERM_DENIED' 'the app runs as administrator and DROIDEX does not'}
}
function Box($x,$y,$w,$t){if($w -gt 0 -and $t -gt 0){@{x=[int]$x;y=[int]$y;width=[int]$w;height=[int]$t}}}
function Role($type){$type.ProgrammaticName.Substring(12).ToLowerInvariant()}
function Is($property,$value){[Windows.Automation.PropertyCondition]::new($property,$value)}
function Pat($el,$type){
  $p=$null
  if($el.TryGetCurrentPattern($type::Pattern,[ref]$p)){$p}
}
function Find($r){
  $h=[IntPtr][long]$r.hwnd
  Check $h $r.app
  $el=$A::FromHandle($h).FindFirst('Subtree',(Is $A::RuntimeIdProperty ([int[]]$r.runtimeId)))
  if(!$el -and $r.bounds){
    # An app can rebuild an element. Only its like, in the same place and app, stands in for it.
    $at=$A::FromPoint([Windows.Point]::new($r.bounds.x+$r.bounds.width/2,$r.bounds.y+$r.bounds.height/2))
    for($i=0;$at -and !$el -and $i -lt 6;$i++){
      $c=$at.Current
      if($c.ProcessId -eq [W]::Owner($h) -and $c.Name -eq $r.name -and (Role $c.ControlType) -eq $r.role){$el=$at}
      $at=$walk.GetParent($at)
    }
  }
  if(!$el){Fail 'STALE_REF' 'That element is gone. Read the app again.'}
  $el
}
`;

const READ_HELPERS = String.raw`
function Surface($el,$h,$kind){
  $types=@(switch($kind){'menubar'{$T::MenuBar}'menu'{$T::Menu}'popover'{$T::Pane,$T::Window,$T::ToolTip}default{$T::Window}})
  $near=@($A::RootElement.FindAll('Children',(Is $A::ProcessIdProperty ([W]::Owner($h)))))
  foreach($e in $near+@($types|%{$el.FindAll('Descendants',(Is $A::ControlTypeProperty $_))})){
    $c=$e.Current
    if($c.NativeWindowHandle -eq $h.ToInt64() -or $types -notcontains $c.ControlType){continue}
    $fits=switch($kind){
      'menubar'{$c.AutomationId -ne 'SystemMenuBar'}
      'menu'{$true}
      'popover'{$c.ClassName -match 'Popup|Flyout|ToolTip'}
      default{$c.ClassName -eq '#32770' -or (Pat $e ([Windows.Automation.WindowPattern])).Current.IsModal}
    }
    if($fits){return $e}
  }
  Fail 'NOT_FOUND' ('No '+$kind+' is open.')
}
function Ref($el,$role){
  $script:last++
  $id='e'+$script:last
  $b=$el.Cached.BoundingRectangle
  $refs[$id]=@{runtimeId=@($el.GetRuntimeId());hwnd=$hwnd;bounds=(Box $b.X $b.Y $b.Width $b.Height);role=$role;name=$el.Cached.Name}
  '@'+$q.snapshotId+':'+$id
}
function Node($el,$depth){
  $script:count++
  $c=$el.Cached
  $role=Role $c.ControlType
  $node=@{role=$role}
  if($c.Name){$node.name=$c.Name}
  if(!$c.IsPassword){
    $v=[string]$el.GetCachedPropertyValue($value)
    if($v){$node.value=$v.Substring(0,[Math]::Min(500,$v.Length))}
  }
  $states=@(
    if(!$c.IsEnabled){'disabled'}
    if($c.HasKeyboardFocus){'focused'}
    if($c.IsOffscreen){'offscreen'}
    if($el.GetCachedPropertyValue($toggle) -eq 'On'){'checked'}
    if($el.GetCachedPropertyValue($selected) -eq $true){'selected'}
    if($el.GetCachedPropertyValue($expanded) -eq 'Expanded'){'expanded'}
  )
  if($states){$node.states=$states}
  $acts=switch -regex ($role){
    '^(text|image|separator|thumb|tooltip|titlebar|scrollbar)$'{$false}
    '^(pane|group|custom|window)$'{$c.IsKeyboardFocusable -or $el.GetCachedPropertyValue($A::IsScrollPatternAvailableProperty) -eq $true}
    default{$true}
  }
  if($acts){$node.ref_id=Ref $el $role}
  $kids=[Collections.ArrayList]::new()
  try{
    $kid=$walk.GetFirstChild($el,$cache)
    while($kid){
      if($depth -ge 12 -or $script:count -ge 400){$node.subtree_truncated=$true;break}
      [void]$kids.Add((Node $kid ($depth+1)))
      $kid=$walk.GetNextSibling($kid,$cache)
    }
  }catch{$node.subtree_truncated=$true}
  if($node.subtree_truncated -and !$node.ref_id){$node.ref_id=Ref $el $role}
  if($kids.Count){$node.children=$kids}
  $node
}
`;

const ACT_HELPERS = String.raw`
function Mouse($el,$h,$down,$data){
  [Act]::Front($h)
  $s=Pat $el ([Windows.Automation.ScrollItemPattern])
  if($s){try{$s.ScrollIntoView()}catch{}}
  $b=$el.Current.BoundingRectangle
  if($b.IsEmpty){Fail 'NOT_VISIBLE' 'That element is not on the screen.'}
  [Act]::Mouse($h,[int]($b.X+$b.Width/2),[int]($b.Y+$b.Height/2),$down,$data)
}
function Focus($el,$h){
  [Act]::Front($h)
  try{$el.SetFocus()}catch{Mouse $el $h 2 0}
}
`;

const WINDOW_TYPES = String.raw`
public static class W{
  public struct Rect{public int L,T,R,B;}
  delegate bool Each(IntPtr h,IntPtr p);
  [DllImport("user32")]static extern bool EnumWindows(Each f,IntPtr p);
  [DllImport("user32")]static extern bool EnumChildWindows(IntPtr h,Each f,IntPtr p);
  [DllImport("user32")]static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")]public static extern bool IsWindow(IntPtr h);
  [DllImport("user32")]public static extern bool IsIconic(IntPtr h);
  [DllImport("user32",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
  [DllImport("user32",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder s,int n);
  [DllImport("user32")]static extern int GetWindowLong(IntPtr h,int i);
  [DllImport("user32")]public static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32")]public static extern uint GetWindowThreadProcessId(IntPtr h,out int p);
  [DllImport("user32")]public static extern IntPtr GetAncestor(IntPtr h,uint f);
  [DllImport("user32")]public static extern IntPtr GetForegroundWindow();
  [DllImport("user32",CharSet=CharSet.Unicode)]static extern uint RegisterWindowMessage(string s);
  [DllImport("user32",SetLastError=true)]static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
  [DllImport("user32")]public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint f);
  [DllImport("user32")]public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("dwmapi")]static extern int DwmGetWindowAttribute(IntPtr h,int a,out int v,int n);
  public static string Title(IntPtr h){var s=new StringBuilder(512);GetWindowText(h,s,512);return s.ToString();}
  public static string Class(IntPtr h){var s=new StringBuilder(256);GetClassName(h,s,256);return s.ToString();}
  public static IntPtr[] Windows(){
    var all=new List<IntPtr>();
    EnumWindows((h,p)=>{
      int hidden;
      if(IsWindowVisible(h)&&Title(h)!=""&&(GetWindowLong(h,-20)&0x80)==0&&Class(h)!="Progman"
        &&(DwmGetWindowAttribute(h,14,out hidden,4)!=0||hidden==0))all.Add(h);
      return true;},IntPtr.Zero);
    return all.ToArray();
  }
  // One process frames the windows of all Store apps. The app itself is the one inside.
  public static int Owner(IntPtr h){
    int frame;GetWindowThreadProcessId(h,out frame);
    int owner=frame;
    if(Class(h)=="ApplicationFrameWindow")EnumChildWindows(h,(c,p)=>{
      int o;GetWindowThreadProcessId(c,out o);
      if(o!=frame)owner=o;
      return o==frame;},IntPtr.Zero);
    return owner;
  }
  // UIPI drops this harmless message, as it would drop the input.
  public static bool Denied(IntPtr h){
    return !PostMessage(h,RegisterWindowMessage("DROIDEX"),IntPtr.Zero,IntPtr.Zero)&&Marshal.GetLastWin32Error()==5;
  }
  public static bool InFront(IntPtr h){return GetAncestor(h,3)==GetAncestor(GetForegroundWindow(),3);}
}
`;

const INPUT_TYPES = String.raw`
public static class Act{
  public struct Pt{public int X,Y;}
  public struct MouseIn{public int X,Y;public uint Data,Flags,Time;public IntPtr Extra;}
  public struct KeyIn{public ushort Vk,Scan;public uint Flags,Time;public IntPtr Extra;}
  [StructLayout(LayoutKind.Explicit)]public struct Either{[FieldOffset(0)]public MouseIn M;[FieldOffset(0)]public KeyIn K;}
  public struct Input{public uint Type;public Either E;}
  [DllImport("user32")]static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32")]static extern bool ShowWindow(IntPtr h,int c);
  [DllImport("user32")]static extern bool AttachThreadInput(uint a,uint b,bool on);
  [DllImport("kernel32")]static extern uint GetCurrentThreadId();
  [DllImport("user32")]static extern IntPtr WindowFromPoint(Pt p);
  [DllImport("user32")]static extern bool GetCursorPos(out Pt p);
  [DllImport("user32")]static extern bool SetCursorPos(int x,int y);
  [DllImport("user32")]static extern int GetSystemMetrics(int i);
  [DllImport("user32")]static extern uint MapVirtualKey(uint k,uint t);
  [DllImport("user32")]static extern uint SendInput(uint n,Input[] i,int size);
  static Exception Lost(string m){var e=new InvalidOperationException(m);e.Data["code"]="FOCUS_DENIED";return e;}
  static void Guard(IntPtr h){if(!W.InFront(h))throw Lost("Another window is in front, so the input stopped. Read the app again.");}
  public static void Front(IntPtr h){
    h=W.GetAncestor(h,2);
    if(W.Class(h)=="#32768")return;
    if(W.IsIconic(h))ShowWindow(h,9);
    if(W.InFront(h))return;
    int p;uint me=GetCurrentThreadId(),other=W.GetWindowThreadProcessId(W.GetForegroundWindow(),out p);
    AttachThreadInput(me,other,true);
    SetForegroundWindow(h);
    AttachThreadInput(me,other,false);
    for(int i=0;i<20&&!W.InFront(h);i++)Thread.Sleep(25);
    Guard(h);
  }
  static void Send(List<Input> i){
    if(SendInput((uint)i.Count,i.ToArray(),Marshal.SizeOf(typeof(Input)))!=i.Count)throw new UnauthorizedAccessException("Windows blocked the input");
  }
  static Input Key(int vk,int scan,uint flags){
    var i=new Input{Type=1};i.E.K=new KeyIn{Vk=(ushort)vk,Scan=(ushort)scan,Flags=flags};return i;
  }
  static Input Vk(int k,uint up){
    return Key(k,(int)MapVirtualKey((uint)k,0),up|((k>32&&k<47)||k==91?1u:0u));
  }
  public static void Keys(IntPtr h,int[] keys){
    Guard(h);
    var i=new List<Input>();
    foreach(int k in keys)i.Add(Vk(k,0));
    Array.Reverse(keys);
    foreach(int k in keys)i.Add(Vk(k,2));
    Send(i);
  }
  public static void Text(IntPtr h,string s){
    s=s.Replace("\r\n","\n");
    for(int at=0;at<s.Length;at+=100){
      Guard(h);
      var i=new List<Input>();
      foreach(char c in s.Substring(at,Math.Min(100,s.Length-at))){
        bool enter=c=='\n'||c=='\r';
        i.Add(enter?Vk(13,0):Key(0,c,4));
        i.Add(enter?Vk(13,2):Key(0,c,6));
      }
      Send(i);Thread.Sleep(15);
    }
  }
  public static void Mouse(IntPtr h,int x,int y,int down,int data){
    var at=new Pt{X=x,Y=y};
    var top=W.GetAncestor(WindowFromPoint(at),2);
    string c=W.Class(top);
    if(top!=W.GetAncestor(h,2)&&!(W.InFront(top)&&(c.Contains("Popup")||c=="ComboLBox")))throw Lost("Another window covers that element.");
    if(down<9&&GetSystemMetrics(23)!=0)down=10-down;
    var i=new List<Input>();
    foreach(int f in down<9?new[]{down,down*2}:new[]{down}){
      var m=new Input();m.E.M=new MouseIn{Flags=(uint)f,Data=unchecked((uint)data)};i.Add(m);
    }
    Pt old;GetCursorPos(out old);
    SetCursorPos(x,y);
    try{Send(i);Thread.Sleep(60);}finally{SetCursorPos(old.X,old.Y);}
  }
}
`;

const READ_ACTIONS = String.raw`
    'list-apps'{
      $seen=@{}
      foreach($w in [W]::Windows()){$seen[[W]::Owner($w)]=1}
      $data=@{apps=@(foreach($p in Get-Process -Id @($seen.Keys) -ErrorAction SilentlyContinue){
        $name=try{$p.MainModule.FileVersionInfo.FileDescription}catch{}
        if(!$name){$name=$p.ProcessName}
        @{name=$name;pid=$p.Id;bundle_id=$p.ProcessName.ToLowerInvariant();presentation='foreground'}
      })}
    }
    'list-windows'{
      $data=@(foreach($w in @(WindowsOf $q.app)){
        $r=[W+Rect]::new()
        [void][W]::GetWindowRect($w,[ref]$r)
        @{id='w-'+$w;title=[W]::Title($w);bounds=(Box $r.L $r.T ($r.R-$r.L) ($r.B-$r.T))}
      })
    }
    'snapshot'{
      $toggle=[Windows.Automation.TogglePattern]::ToggleStateProperty
      $selected=[Windows.Automation.SelectionItemPattern]::IsSelectedProperty
      $expanded=[Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty
      $cache=[Windows.Automation.CacheRequest]::new()
      foreach($p in 'Name','ControlType','BoundingRectangle','IsPassword','IsEnabled','HasKeyboardFocus','IsOffscreen','IsKeyboardFocusable','IsScrollPatternAvailable'){$cache.Add($A::($p+'Property'))}
      foreach($p in $value,$toggle,$selected,$expanded){$cache.Add($p)}
      $window=if(!$q.element){@{id='w-'+$h}}
      if(!$el){$el=$A::FromHandle($h)}
      if($q.surface){
        $el=Surface $el $h $q.surface
        $own=$el.Current.NativeWindowHandle
        if($own){$h=[IntPtr]$own}
      }
      $hwnd=$h.ToInt64()
      $refs=@{}
      $last=[int]$q.lastRef
      $count=0
      $tree=Node ($el.GetUpdatedCache($cache)) 0
      $data=@{snapshot_id=$q.snapshotId;app=(AppOf $h);window=$window;tree=$tree;refs=$refs}
    }
    'screenshot'{
      if([W]::IsIconic($h)){Fail 'NOT_VISIBLE' 'The window is minimized. Use launch to bring it back.'}
      $r=[W+Rect]::new()
      [void][W]::GetWindowRect($h,[ref]$r)
      $w=$r.R-$r.L
      $t=$r.B-$r.T
      $rgb=[Drawing.Imaging.PixelFormat]::Format24bppRgb
      $full=[Drawing.Bitmap]::new($w,$t,$rgb)
      $g=[Drawing.Graphics]::FromImage($full)
      $dc=$g.GetHdc()
      try{$drawn=[W]::PrintWindow($h,$dc,2)}finally{$g.ReleaseHdc($dc)}
      if(!$drawn){
        # The screen shows whatever covers the window, which may be another app.
        if(![W]::InFront($h)){Fail 'NOT_VISIBLE' 'The window cannot be captured while another covers it.'}
        $g.CopyFromScreen($r.L,$r.T,0,0,$full.Size)
      }
      $scale=[Math]::Min(1.0,1568/[Math]::Max($w,$t))
      $w=[Math]::Max(1,[int]($w*$scale))
      $t=[Math]::Max(1,[int]($t*$scale))
      $small=[Drawing.Bitmap]::new($w,$t,$rgb)
      $g=[Drawing.Graphics]::FromImage($small)
      $g.InterpolationMode='HighQualityBicubic'
      $g.DrawImage($full,0,0,$w,$t)
      $out=[IO.MemoryStream]::new()
      if($q.format -eq 'png'){$small.Save($out,[Drawing.Imaging.ImageFormat]::Png)}
      else{
        $jpeg=[Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|?{$_.MimeType -eq 'image/jpeg'}
        $with=[Drawing.Imaging.EncoderParameters]::new(1)
        $with.Param[0]=[Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality,[long]80)
        $small.Save($out,$jpeg,$with)
      }
      $data=@{data=[Convert]::ToBase64String($out.ToArray());width=$w;height=$t}
    }
`;

const ACT_ACTIONS = String.raw`
    'launch'{
      $open=@(WindowsOf $q.app)
      if($open){[Act]::Front($open[0])}
      elseif($q.target){
        $start=[Diagnostics.ProcessStartInfo]::new($q.target)
        $start.UseShellExecute=$true
        [void][Diagnostics.Process]::Start($start)
      }else{Fail 'NOT_FOUND' 'The app is not in the Start menu.'}
      $data=$unseen
    }
    'click'{
      if($p=Pat $el ([Windows.Automation.InvokePattern])){$p.Invoke()}
      elseif($p=Pat $el ([Windows.Automation.TogglePattern])){$p.Toggle()}
      elseif($p=Pat $el ([Windows.Automation.SelectionItemPattern])){$p.Select()}
      elseif($p=Pat $el ([Windows.Automation.ExpandCollapsePattern])){
        if($p.Current.ExpandCollapseState -eq 'Expanded'){$p.Collapse()}else{$p.Expand()}
      }else{Mouse $el $h 2 0;$data=$unseen}
    }
    'right-click'{Mouse $el $h 8 0;$data=$unseen}
    'select'{
      $list=Pat $el ([Windows.Automation.ExpandCollapsePattern])
      if($list){try{$list.Expand();Start-Sleep -Milliseconds 200}catch{}}
      $named=Is $A::NameProperty ([string]$q.text)
      $item=[Windows.Automation.AndCondition]::new($named,(Is $A::ControlTypeProperty $T::ListItem))
      $option=$el.FindFirst('Subtree',$named)
      if(!$option -and $list){$option=$A::FromHandle($h).FindFirst('Descendants',$item)}
      $p=if($option){Pat $option ([Windows.Automation.SelectionItemPattern])}
      $v=Pat $el ([Windows.Automation.ValuePattern])
      if($p){$p.Select()}
      elseif($v -and !$v.Current.IsReadOnly){$v.SetValue([string]$q.text)}
      else{$p='none'}
      if($list){try{$list.Collapse()}catch{}}
      if($p -eq 'none'){Fail 'NOT_FOUND' 'It has no such option.'}
    }
    'scroll'{
      $back=$q.direction -in 'up','left'
      $across=$q.direction -in 'left','right'
      $p=Pat $el ([Windows.Automation.ScrollPattern])
      if($p -and $(if($across){$p.Current.HorizontallyScrollable}else{$p.Current.VerticallyScrollable})){
        $by=if($back){'SmallDecrement'}else{'SmallIncrement'}
        for($i=0;$i -lt 3*$q.amount;$i++){if($across){$p.ScrollHorizontal($by)}else{$p.ScrollVertical($by)}}
      }else{
        $turn=120*$q.amount
        if($back -ne $across){Mouse $el $h $(if($across){4096}else{2048}) $turn}
        else{Mouse $el $h $(if($across){4096}else{2048}) (-$turn)}
        $data=$unseen
      }
    }
    'set-value'{
      $v=Pat $el ([Windows.Automation.ValuePattern])
      if($v){
        if($v.Current.IsReadOnly){Fail 'READ_ONLY' 'That field is read-only.'}
        $v.SetValue([string]$q.text)
      }else{
        Focus $el $h
        [Act]::Keys($h,@(17,65))
        if(([string]$q.text).Length -gt 0){[Act]::Text($h,[string]$q.text)}else{[Act]::Keys($h,@(46))}
        $data=$unseen
      }
    }
    'type'{Focus $el $h;[Act]::Text($h,[string]$q.text);$data=$unseen}
    'press'{[Act]::Front($h);[Act]::Keys($h,[int[]]$q.keys);$data=$unseen}
`;

// Windows allows 32,767 characters on a command line, and encoding makes each one
// here 2.7. So reading and acting are scripts of their own, and the indentation
// and the comments stay behind.
function script(helpers: string, types: string, actions: string): string {
  return String.raw`
${HELPERS}${helpers}
try{
  $q=[Console]::In.ReadToEnd()|ConvertFrom-Json
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing
  Add-Type -TypeDefinition @'
using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Text;using System.Threading;
${WINDOW_TYPES}${types}
'@
  [void][W]::SetProcessDpiAwarenessContext([IntPtr](-4))
  $A=[Windows.Automation.AutomationElement]
  $T=[Windows.Automation.ControlType]
  $walk=[Windows.Automation.TreeWalker]::ControlViewWalker
  $value=[Windows.Automation.ValuePattern]::ValueProperty
  $unseen=@{effect='not_observed'}
  $data=@{}
  if($q.element){
    $el=Find $q.element
    $h=[IntPtr][long]$q.element.hwnd
    if($q.op -ne 'snapshot' -and !$el.Current.IsEnabled){Fail 'DISABLED' 'That element is disabled.'}
  }elseif($q.windowId){
    $h=[IntPtr][long]$q.windowId.Substring(2)
    Check $h
  }elseif($q.op -in 'snapshot','press'){
    $h=@(WindowsOf $q.app)[0]
    if(!$h){Fail 'NOT_FOUND' 'The app has no open window.'}
    Check $h
  }
  switch($q.op){
${actions}
  }
  $answer=@{ok=$true;data=$data}
}catch{
  $e=$_.Exception.GetBaseException()
  $code=[string]$e.Data['code']
  if(!$code){$code=if($e.HResult -eq -2147024891 -or $e.NativeErrorCode -eq 5){'PERM_DENIED'}else{'FAILED'}}
  $answer=@{ok=$false;error=@{code=$code;message=$e.Message}}
}
$bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $answer -Depth 60 -Compress))
[Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)
`.replace(/^\s*(?:#|\/\/).*\n|^\s+/gm, '');
}

export const WINDOWS_READ_SCRIPT = script(READ_HELPERS, '', READ_ACTIONS);
export const WINDOWS_ACT_SCRIPT = script(ACT_HELPERS, INPUT_TYPES, ACT_ACTIONS);
