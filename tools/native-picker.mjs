import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';

const fail=(message,code,status=500)=>Object.assign(Error(message),{code,status});
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const cancelled=()=>fail('Original-file selection was cancelled. No files were attached.','LOCAL_PICKER_CANCELLED',499);
export function assertPickerActive(signal){if(signal?.aborted)throw cancelled();}

// Common Item Dialog interface order follows the Windows SDK IFileDialog vtable.
// Folder selection uses FOS_PICKFOLDERS and real filesystem paths, not the old
// SHBrowseForFolder tree dialog used by Windows PowerShell's WinForms wrapper.
const nativeSource=String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class VantaOriginalPicker {
 [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface IFileDialog {
  [PreserveSig] int Show(IntPtr owner);
  void SetFileTypes(uint count, IntPtr filters); void SetFileTypeIndex(uint index); void GetFileTypeIndex(out uint index);
  void Advise(IntPtr events, out uint cookie); void Unadvise(uint cookie);
  void SetOptions(uint options); void GetOptions(out uint options);
  void SetDefaultFolder(IShellItem item); void SetFolder(IShellItem item); void GetFolder(out IShellItem item); void GetCurrentSelection(out IShellItem item);
  void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
  void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title); void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
  void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text); void GetResult(out IShellItem item);
  void AddPlace(IShellItem item, uint location); void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
  void Close(int result); void SetClientGuid(ref Guid guid); void ClearClientData(); void SetFilter(IntPtr filter);
 }
 [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface IShellItem {
  void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
  void GetParent(out IShellItem parent); void GetDisplayName(uint type, out IntPtr name);
  void GetAttributes(uint mask, out uint attributes); void Compare(IShellItem other, uint hint, out int order);
 }
 delegate bool EnumCallback(IntPtr handle, IntPtr data);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback callback, IntPtr data);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr handle, StringBuilder name, int max);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int width, int height, uint flags);
 [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint threadId);
 [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
 [DllImport("user32.dll",SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,uint length,out uint needed);
 static string ObjectName(IntPtr handle) { uint needed;StringBuilder value=new StringBuilder(512);if(handle==IntPtr.Zero||!GetUserObjectInformation(handle,2,value,1024,out needed))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());return value.ToString(); }
 public static string[] DesktopContext() {
  IntPtr input=OpenInputDesktop(0,false,1);try { return new string[]{ObjectName(GetProcessWindowStation()),ObjectName(GetThreadDesktop(GetCurrentThreadId())),ObjectName(input)}; } finally { if(input!=IntPtr.Zero)CloseDesktop(input); }
 }
 public static void AssertInteractiveDesktop() {
  string[] context=DesktopContext();if(!String.Equals(context[0],"WinSta0",StringComparison.OrdinalIgnoreCase)||!String.Equals(context[1],context[2],StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("The Windows picker is not on the active interactive desktop. Unlock this Windows session or enter the original full path in Vanta.");
 }
 public static void Focus(IntPtr handle) { SetWindowPos(handle,new IntPtr(-1),0,0,0,0,0x43); SetForegroundWindow(handle); }
 public static IntPtr VisibleDialog(IntPtr owner) {
  uint current=(uint)System.Diagnostics.Process.GetCurrentProcess().Id; IntPtr found=IntPtr.Zero;
  EnumWindows(delegate(IntPtr handle,IntPtr unused) {
   uint processId; GetWindowThreadProcessId(handle,out processId);
   if(handle!=owner && processId==current && IsWindowVisible(handle)) {
    StringBuilder name=new StringBuilder(128); GetClassName(handle,name,name.Capacity);
    if(name.ToString()=="#32770") { found=handle; return false; }
   }
   return true;
  },IntPtr.Zero); return found;
 }
 static IFileDialog FolderDialog() {
  return (IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")));
 }
 public static void ValidateFolderDialog() {
  IFileDialog dialog=FolderDialog();try { uint options;dialog.GetOptions(out options);dialog.SetOptions(options|0x20|0x40|0x800|0x8|0x2000000); } finally { Marshal.FinalReleaseComObject(dialog); }
 }
 public static string ChooseFolder(IntPtr owner) {
  IFileDialog dialog=FolderDialog(); IShellItem item=null; IntPtr result=IntPtr.Zero;
  try {
   uint options;dialog.GetOptions(out options);dialog.SetOptions(options|0x20|0x40|0x800|0x8|0x2000000);
   dialog.SetTitle("Choose original folder for Vanta"); dialog.SetOkButtonLabel("Use this folder");
   int status=dialog.Show(owner);if(status==unchecked((int)0x800704C7))return null;if(status<0)Marshal.ThrowExceptionForHR(status);
   dialog.GetResult(out item);item.GetDisplayName(0x80058000,out result);return Marshal.PtrToStringUni(result);
  } finally { if(result!=IntPtr.Zero)Marshal.FreeCoTaskMem(result);if(item!=null)Marshal.FinalReleaseComObject(item);Marshal.FinalReleaseComObject(dialog); }
 }
}`;

export function nativePickerScript({kind='files',names=[],validateOnly=false}={}){
 if(!['files','folder'].includes(kind))throw fail('Choose files or a folder.','LOCAL_PICKER_INPUT',400);
 const encoded=Buffer.from(JSON.stringify(names.slice(0,16)),'utf8').toString('base64');
 return `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing;
$source=@'
${nativeSource}
'@;
Add-Type -TypeDefinition $source;
${validateOnly?"[VantaOriginalPicker]::ValidateFolderDialog(); [Console]::WriteLine('validated'); exit 0;":''}
$owner=New-Object System.Windows.Forms.Form; $owner.Text='Vanta original-file selection'; $owner.ShowInTaskbar=$true; $owner.TopMost=$true; $owner.StartPosition='CenterScreen'; $owner.ClientSize=New-Object System.Drawing.Size(420,100); $owner.FormBorderStyle='FixedSingle'; $owner.MaximizeBox=$false; $owner.MinimizeBox=$false;
$instructions=New-Object System.Windows.Forms.Label; $instructions.Text='Choose originals in the file dialog. Nothing is attached until you confirm. Use Cancel in the dialog to return to Vanta.'; $instructions.AutoSize=$false; $instructions.Location=New-Object System.Drawing.Point(20,20); $instructions.Size=New-Object System.Drawing.Size(380,70); $owner.Controls.Add($instructions);
$timer=New-Object System.Windows.Forms.Timer; $timer.Interval=100; $timer.Add_Tick({$visible=[VantaOriginalPicker]::VisibleDialog($owner.Handle); if($visible -ne [IntPtr]::Zero){[VantaOriginalPicker]::AssertInteractiveDesktop(); [VantaOriginalPicker]::Focus($visible); $desktop=[VantaOriginalPicker]::DesktopContext(); [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{event='ready';windowHandle=$visible.ToInt64();ownerHandle=$owner.Handle.ToInt64();windowStation=$desktop[0];desktop=$desktop[1];inputDesktop=$desktop[2]})); [Console]::Out.Flush(); $timer.Stop()}});
$picker=$null;
try {
 [VantaOriginalPicker]::AssertInteractiveDesktop(); $owner.Show(); [void]$owner.Activate(); [VantaOriginalPicker]::Focus($owner.Handle); $timer.Start();
 ${kind==='folder'?"$chosen=[VantaOriginalPicker]::ChooseFolder($owner.Handle); $paths=if($null -eq $chosen){@()}else{@($chosen)};":`$names=@(ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))); $picker=New-Object System.Windows.Forms.OpenFileDialog; $picker.Title='Choose original files for Vanta'; $picker.Multiselect=$true; $picker.CheckFileExists=$true; $picker.RestoreDirectory=$true; $picker.Filter='All files (*.*)|*.*'; if($names.Count){$prefill=($names | ForEach-Object {'"'+$_+'"'}) -join ' '; if($prefill.Length -lt 4096){$picker.FileName=$prefill}}; $paths=if($picker.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK){@($picker.FileNames)}else{@()};`}
 [Console]::WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject @{event='result';paths=@($paths)})); [Console]::Out.Flush();
} finally { $timer.Stop();$timer.Dispose();if($null -ne $picker){$picker.Dispose()};$owner.Close();$owner.Dispose() }
`;
}

export function createNativePicker({spawnImpl=spawn,platform=process.platform,timeoutMs=300000,startupTimeoutMs=15000,stopTimeoutMs=3000}={}){
 for(const value of [timeoutMs,startupTimeoutMs,stopTimeoutMs])if(!Number.isSafeInteger(value)||value<1)throw new TypeError('Picker deadlines must be positive integers.');
 let active=null;const cancelledIds=new Map(),cancelRetentionMs=Math.max(600000,timeoutMs+startupTimeoutMs+stopTimeoutMs);
 function rememberCancellation(requestId){const now=Date.now();for(const [id,until] of cancelledIds)if(until<=now)cancelledIds.delete(id);cancelledIds.set(requestId,now+cancelRetentionMs);}
 function status(){return active?{active:true,requestId:active.requestId,kind:active.kind,stage:active.stage,startedAt:active.startedAt}:{active:false};}
 function stop(record,error){
  if(record.closed)return;
  if(!record.stopping){record.stopping=true;record.stage='cancelling';record.reject(error);}
  try{record.child?.kill();}catch(killError){record.stopError=killError;}
 }
 async function cancel(requestId){
  if(typeof requestId!=='string'||!UUID.test(requestId))throw fail('A valid picker request ID is required.','LOCAL_PICKER_INPUT',400);
  rememberCancellation(requestId);
  const record=active;
  if(!record||record.requestId!==requestId)return {requestId,closed:true,cancelled:false};
  stop(record,cancelled());
  let timer;try{await Promise.race([record.closedPromise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('The native picker has not confirmed that it closed. No new picker was opened.','LOCAL_PICKER_STOP_FAILED',503)),stopTimeoutMs);})]);}finally{clearTimeout(timer);}
  return {requestId,closed:true,cancelled:true};
 }
 async function pick({kind='files',names=[],signal,requestId=randomUUID()}={}){
  if(platform!=='win32')throw fail('The native picker is available on Windows. Enter the original full path instead.','LOCAL_PICKER_UNAVAILABLE',501);
  if(!['files','folder'].includes(kind)||typeof requestId!=='string'||!UUID.test(requestId)||!Array.isArray(names)||names.some(name=>typeof name!=='string'||name.length>255||/[\x00-\x1f]/.test(name)))throw fail('Choose files or a folder with a valid picker request ID.','LOCAL_PICKER_INPUT',400);
  if(signal?.aborted||(cancelledIds.get(requestId)||0)>Date.now())throw cancelled();
  if(active)throw fail('Another Vanta original-file picker is already open. Finish or cancel it before opening another.','LOCAL_PICKER_BUSY',409);
  const record={requestId,kind,stage:'opening',startedAt:new Date().toISOString(),child:null,closed:false,stopping:false};
  record.closedPromise=new Promise(resolve=>record.resolveClosed=resolve);active=record;
  return await new Promise((resolve,reject)=>{
   let settled=false,stdout='',stderr='',result=null,total=0,startupTimer,deadlineTimer;
   record.reject=error=>{if(!settled){settled=true;reject(error);}};
   const onAbort=()=>stop(record,cancelled());
   const cleanup=()=>{clearTimeout(startupTimer);clearTimeout(deadlineTimer);signal?.removeEventListener('abort',onAbort);record.closed=true;if(active===record)active=null;record.resolveClosed();};
   const failOutput=message=>stop(record,fail(message,'LOCAL_PICKER_PROTOCOL',502));
   function parseLine(line){
    if(!line.trim())return;let event;try{event=JSON.parse(line);}catch{failOutput('Windows returned an unreadable picker response. No files were attached.');return;}
    if(event.event==='ready'){if(!record.stopping){record.stage='choosing';record.windowHandle=event.windowHandle;record.ownerHandle=event.ownerHandle;record.desktop=event.desktop;clearTimeout(startupTimer);}return;}
    if(event.event==='result'&&!result&&Array.isArray(event.paths)&&event.paths.every(value=>typeof value==='string'&&path.isAbsolute(value)&&!/[\x00-\x1f]/.test(value))){result=event.paths;return;}
    failOutput('Windows returned an incomplete picker response. No files were attached.');
   }
   try{record.child=spawnImpl('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',nativePickerScript({kind,names})],{windowsHide:true,stdio:['ignore','pipe','pipe']});}
   catch(error){cleanup();record.reject(fail('Could not open the Windows picker: '+error.message,'LOCAL_PICKER_START_FAILED',503));return;}
   const child=record.child;
   child.stdout.on('data',chunk=>{if(record.stopping)return;total+=chunk.length;if(total>512*1024){failOutput('Windows returned an oversized picker response. No files were attached.');return;}stdout+=String(chunk);const lines=stdout.split(/\r?\n/);stdout=lines.pop();for(const line of lines)parseLine(line);});
   child.stderr.on('data',chunk=>{stderr=(stderr+String(chunk)).slice(-4000);});
   child.once('error',error=>{record.reject(fail('Could not open the Windows picker: '+error.message,'LOCAL_PICKER_START_FAILED',503));});
   child.once('close',(code,exitSignal)=>{
    if(stdout.trim()&&!record.stopping)parseLine(stdout);
    cleanup();
    if(record.stopping||settled)return;
    if(signal?.aborted){record.reject(cancelled());return;}
    if(code!==0){record.reject(fail('The Windows picker exited without selecting files'+(stderr.trim()?': '+stderr.trim():exitSignal?' ('+exitSignal+')':'.'),'LOCAL_PICKER_FAILED',502));return;}
    if(!result){record.reject(fail('The Windows picker did not return a completed selection. No files were attached.','LOCAL_PICKER_PROTOCOL',502));return;}
    settled=true;resolve(result);
   });
   signal?.addEventListener('abort',onAbort,{once:true});
   startupTimer=setTimeout(()=>stop(record,fail('The Windows picker did not become visible. No files were attached. Try again or paste the original full path.','LOCAL_PICKER_STARTUP',503)),startupTimeoutMs);
   deadlineTimer=setTimeout(()=>stop(record,fail('The original-file picker timed out. No files were attached. Choose the originals again or paste their full path.','LOCAL_PICKER_TIMEOUT',408)),timeoutMs);
   if(signal?.aborted)onAbort();
  });
 }
 return Object.freeze({pick,cancel,status});
}
const shared=createNativePicker();
export const pickNativeOriginals=options=>shared.pick(options);
export const cancelNativePicker=requestId=>shared.cancel(requestId);
export const nativePickerStatus=()=>shared.status();
