' =========================================================================
' ULTRON Silent Background Auto-Start (Iron Man / JARVIS Mode)
' Launches ULTRON API + Web Server silently on Windows Login
' Opens the ULTRON Voice HUD in the default browser
' =========================================================================

Option Explicit

Dim WshShell, fso, projectDir, startupCmd

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

projectDir = "D:\VS_code\Projects\Ultron"

If fso.FolderExists(projectDir) Then
    ' Start ULTRON in development mode silently (0 = hide command window, False = asynchronous)
    startupCmd = "cmd.exe /c cd /d """ & projectDir & """ && npm run dev"
    WshShell.Run startupCmd, 0, False

    ' Wait 6 seconds for Fastify API and Vite dev server to bind ports 3000 and 5173
    WScript.Sleep 6000

    ' Open the ULTRON Interface in default web browser
    WshShell.Run "http://127.0.0.1:5173", 1, False
End If

Set WshShell = Nothing
Set fso = Nothing
