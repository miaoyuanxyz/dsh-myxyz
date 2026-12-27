' Hidden login supervisor for the DSH GitHub-only helper.
' - starts the console helper with window style 0 (no visible console);
' - stays as a tiny watchdog while DSH is closed;
' - while DSH is running, gives the DSH plugin time to restart the helper
'   first, and only starts it if it has been absent for 45 seconds.
Option Explicit
On Error Resume Next

Dim fso, shell, wmi, baseDir, helperExe, helperCmd, logDir, logFile
Dim helperPid, secondPid, missingSince, missingSeconds, hp
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
helperExe = fso.BuildPath(baseDir, "bin\GitHubProxyDsh.exe")
helperCmd = Chr(34) & helperExe & Chr(34) & " --dsh-proxy --dsh-persist --http-port 31890 --socks-port 31891"
logDir = fso.BuildPath(baseDir, "logs")
logFile = fso.BuildPath(logDir, "dsh-watchdog.log")
If Not fso.FileExists(helperExe) Then WScript.Quit 1

Set wmi = GetObject("winmgmts:\\.\root\cimv2")
If Err.Number <> 0 Or wmi Is Nothing Then
    ' WMI is unavailable. Start the helper once and let the helper's own
    ' manager handle WARP health; do not leave a broken watchdog running.
    Err.Clear
    shell.Run helperCmd, 0, False
    WScript.Quit 0
End If

If CountLaunchers() > 1 Then WScript.Quit 0
WriteLog "watchdog_started"

If FindHelperPid() = 0 And Not DshRunning() Then StartHelper

missingSince = Empty
Do
    WScript.Sleep 15000
    hp = FindHelperPid()
    If hp = 0 Then
        If IsEmpty(missingSince) Then missingSince = Now
        missingSeconds = DateDiff("s", missingSince, Now)
        If (Not DshRunning()) Or missingSeconds >= 45 Then
            ' Recheck after a short grace so the DSH plugin gets the first chance.
            WScript.Sleep 2000
            secondPid = FindHelperPid()
            If secondPid = 0 Then
                If (Not DshRunning()) Or DateDiff("s", missingSince, Now) >= 45 Then
                    StartHelper
                    missingSince = Empty
                End If
            ElseIf secondPid > 0 Then
                missingSince = Empty
            End If
        End If
    ElseIf hp > 0 Then
        missingSince = Empty
    End If
Loop

Function FindHelperPid()
    Dim procs, p, result
    result = 0
    Err.Clear
    Set procs = wmi.ExecQuery("SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name='GitHubProxyDsh.exe'")
    If Err.Number <> 0 Then
        Err.Clear
        FindHelperPid = -1
        Exit Function
    End If
    For Each p In procs
        If Not IsNull(p.ExecutablePath) Then
            If LCase(CStr(p.ExecutablePath)) = LCase(helperExe) Then
                result = CLng(p.ProcessId)
                Exit For
            End If
        End If
    Next
    FindHelperPid = result
End Function

Function CountLaunchers()
    Dim procs, p, count
    count = 0
    Err.Clear
    Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='wscript.exe'")
    If Err.Number <> 0 Then
        Err.Clear
        CountLaunchers = 1
        Exit Function
    End If
    For Each p In procs
        If Not IsNull(p.CommandLine) Then
            If InStr(1, CStr(p.CommandLine), "warm-launcher.vbs", vbTextCompare) > 0 Then count = count + 1
        End If
    Next
    CountLaunchers = count
End Function

Function DshRunning()
    Dim procs, p, result
    result = False
    Err.Clear
    Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='DeepSeek Harness.exe'")
    If Err.Number <> 0 Then
        ' If we cannot tell, stay conservative and let the DSH plugin manage.
        Err.Clear
        DshRunning = True
        Exit Function
    End If
    For Each p In procs
        If Not IsNull(p.CommandLine) Then
            If InStr(1, CStr(p.CommandLine), "--type=", vbTextCompare) = 0 Then
                result = True
                Exit For
            End If
        End If
    Next
    DshRunning = result
End Function

Sub StartHelper()
    Err.Clear
    shell.Run helperCmd, 0, False
    If Err.Number <> 0 Then
        WriteLog "start_helper_failed " & Err.Description
        Err.Clear
    Else
        WriteLog "started_helper"
    End If
End Sub

Sub WriteLog(text)
    Dim stream
    On Error Resume Next
    If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
    Set stream = fso.OpenTextFile(logFile, 8, True)
    stream.WriteLine Now & " " & text
    stream.Close
    Err.Clear
End Sub
