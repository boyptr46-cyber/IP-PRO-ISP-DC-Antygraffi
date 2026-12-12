Set fso = CreateObject("Scripting.FileSystemObject")
Set WshShell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = baseDir

' Instal npm sekali saja secara hidden jika node_modules belum ada
If Not fso.FileExists(baseDir & "\node_modules\express\package.json") Then
    WshShell.Run "cmd.exe /c npm install --no-audit --no-fund", 0, True
End If

' Jalankan server Node.js secara hidden CMD (0 = hidden)
WshShell.Run "cmd.exe /c node server.js", 0, False

' Buka dashboard di browser
WScript.Sleep 1600
WshShell.Run "http://localhost:3456", 1, False
