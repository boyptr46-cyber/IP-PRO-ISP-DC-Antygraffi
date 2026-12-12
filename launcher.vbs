Set fso = CreateObject("Scripting.FileSystemObject")
Set WshShell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = baseDir

' Jalankan Node.js server secara tersembunyi (WindowStyle = 0 / Hidden CMD)
WshShell.Run "cmd.exe /c node server.js", 0, False

' Tunggu sebentar agar server siap lalu buka dashboard di browser default
WScript.Sleep 1600
WshShell.Run "http://localhost:3456", 1, False
