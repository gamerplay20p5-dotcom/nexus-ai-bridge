' Inicia o Nexus Host sem abrir nenhuma janela (nem o Windows Terminal, que o Windows 11 abre ao iniciar um powershell).
' WScript.Shell.Run com estilo 0 cria o console já oculto; o host e seus filhos herdam esse console oculto.
Set sh = CreateObject("WScript.Shell")
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Environment("Process")("NEXUS_WAIT") = "1"
sh.Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & here & "\start-host.ps1""", 0, True
