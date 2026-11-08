' =========================================================================
' ULTRON Silent Background Auto-Start (Iron Man / JARVIS Mode)
' Launches ULTRON API + Background Voice Daemon silently on Windows Login
' Runs 100% in background like Lively Wallpaper (NO browser opened)
' =========================================================================

Option Explicit

Dim WshShell, fso, projectDir, startupCmd, pythonwCmd, http, attempts, pythonwExe

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

projectDir = "D:\VS_code\Projects\Ultron"

If fso.FolderExists(projectDir) Then
    WshShell.CurrentDirectory = projectDir

    ' 1. Start ULTRON Core Services in hidden background window
    startupCmd = "cmd.exe /c cd /d """ & projectDir & """ && npm run dev"
    WshShell.Run startupCmd, 0, False

    ' 2. Wait until the Fastify API server is responsive (poll up to 25 attempts)
    attempts = 0
    Do While attempts < 25
        WScript.Sleep 1500
        attempts = attempts + 1
        On Error Resume Next
        Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
        If http Is Nothing Then Set http = CreateObject("MSXML2.XMLHTTP")
        http.Open "GET", "http://127.0.0.1:3000/health", False
        http.setTimeouts 1000, 1000, 1000, 1000
        http.Send
        If Err.Number = 0 Then
            ' Any status code < 500 means server is actively running
            If http.Status >= 200 And http.Status < 500 Then
                Set http = Nothing
                Exit Do
            End If
        End If
        Err.Clear
        On Error GoTo 0
        Set http = Nothing
    Loop

    ' 3. Locate pythonw.exe (windowless Python)
    If fso.FileExists("C:\Python314\pythonw.exe") Then
        pythonwExe = "C:\Python314\pythonw.exe"
    ElseIf fso.FileExists(WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Python\Python313\pythonw.exe") Then
        pythonwExe = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Python\Python313\pythonw.exe"
    Else
        pythonwExe = "pythonw.exe"
    End If

    ' 4. Launch ULTRON Background Voice Daemon silently (0 = Hidden, no console)
    pythonwCmd = """" & pythonwExe & """ """ & projectDir & "\scripts\ultron_daemon.py"""
    WshShell.Run pythonwCmd, 0, False

    ' (NOTE: No browser window is opened. ULTRON runs silently in the background
    ' like Lively Wallpaper, continuously listening for 'Ultron' via microphone.)
End If

Set WshShell = Nothing
Set fso = Nothing
