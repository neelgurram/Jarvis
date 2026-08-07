' Silent wrapper so the desktop shortcut never flashes a console window.
Dim shell, repo
Set shell = CreateObject("Wscript.Shell")
repo = Replace(WScript.ScriptFullName, "\scripts\launch_silent.vbs", "")
shell.Run """" & repo & "\JARVIS.bat""", 0, False
