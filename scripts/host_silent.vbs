' Invisible wrapper for the login-startup host launch (no console flash).
Dim shell, here
Set shell = CreateObject("Wscript.Shell")
here = Replace(WScript.ScriptFullName, "\host_silent.vbs", "")
shell.Run """" & here & "\start_host.bat""", 0, False
