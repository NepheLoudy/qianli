' qianli dashboard hidden launcher (kept for compatibility; open-console.bat calls autostart.bat directly)
' Keep pure ASCII to avoid CP936/UTF-8 parsing issues under WSH.
CreateObject("WScript.Shell").Run """D:\dev\qianli\dashboard\autostart.bat""", 0, False
