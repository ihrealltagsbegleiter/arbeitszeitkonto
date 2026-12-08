#!/usr/bin/env python3
"""Baut index.html aus der Einzeldatei-App (src/arbeitszeitkonto.html) und der Cloud-Schicht (src/cloud.html).

Neue App-Version einspielen:  neue HTML nach src/arbeitszeitkonto.html kopieren, dann
    python3 tools/build.py && python3 tools/predeploy_check.py
"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
app = (ROOT / "src/arbeitszeitkonto.html").read_text(encoding="utf-8")
cloud = (ROOT / "src/cloud.html").read_text(encoding="utf-8")

# Das Haupt-Skript beginnt mit der einzigen Zeile, die nur "<script>" enthaelt (andere Vorkommen
# stehen in JS-Strings fuer Druckfenster), und endet mit dem letzten </script>.
starts = [m.start() for m in re.finditer(r"^<script>$", app, flags=re.M)]
if len(starts) != 1:
    sys.exit(f"Erwartet genau ein <script>-Tag in der App, gefunden: {len(starts)}")
start = starts[0]
end = app.rfind("</script>")
body = app[start + len("<script>"):end]
if re.search(r"</script", body, flags=re.I):
    sys.exit("Haupt-Skript enthaelt '</script' - Einbettung als text/plain waere unsicher")

out = (app[:start]
       + cloud
       + '\n<script type="text/plain" id="azk-main">'
       + body
       + "</script>"
       + app[end + len("</script>"):])
out = out.replace("<title>Arbeitszeitkonto — Ihre Alltagsbegleiter</title>",
                  "<title>Arbeitszeitkonto (Cloud) — Ihre Alltagsbegleiter</title>", 1)
(ROOT / "index.html").write_text(out, encoding="utf-8")
print(f"index.html geschrieben: {len(out.encode('utf-8'))} Bytes")
