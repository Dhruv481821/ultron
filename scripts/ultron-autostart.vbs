' =========================================================================
' ULTRON Silent Background Auto-Start (Iron Man / JARVIS Mode)
' Launches ULTRON API + Web Server silently on Windows Login
' Waits until the server is ready, then opens the UI in default browser
' =========================================================================

Option Explicit

Dim WshShell, fso, projectDir, startupCmd, http, attempts

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

projectDir = "D:\VS_code\Projects\Ultron"

If fso.FolderExists(projectDir) Then
    ' 1. Start ULTRON (Fastify API on 3000 + Vite Web on 5173) in hidden background window
    startupCmd = "cmd.exe /c cd /d """ & projectDir & """ && npm run dev"
    WshShell.Run startupCmd, 0, False

    ' 2. Wait until the server is responsive (poll every 1.5s, up to 30s)
    attempts = 0
    Do While attempts < 20
        WScript.Sleep 1500
        attempts = attempts + 1
        On Error Resume Next
        Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
        If http Is Nothing Then Set http = CreateObject("MSXML2.XMLHTTP")
        http.Open "GET", "http://127.0.0.1:5173", False
        http.setTimeouts 1000, 1000, 1000, 1000
        http.Send
        If Err.Number = 0 Then
            If http.Status = 200 Then
                Set http = Nothing
                Exit Do
            End If
        End If
        Err.Clear
        On Error GoTo 0
        Set http = Nothing
    Loop

    ' 3. Open the ULTRON Voice & Code Studio Interface in default browser
    WshShell.Run "http://127.0.0.1:5173", 1, False
End If

Set WshShell = Nothing
Set fso = Nothing
