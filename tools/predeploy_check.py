#!/usr/bin/env python3
"""Pruefungen vor jedem Deploy. Muss '✅ All checks passed' ausgeben."""
import pathlib, re, subprocess, sys, tempfile, json, base64

ROOT = pathlib.Path(__file__).resolve().parent.parent
fails = []
def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: fails.append(msg)

idx = (ROOT / "index.html").read_text(encoding="utf-8")
src = (ROOT / "src/arbeitszeitkonto.html").read_text(encoding="utf-8")

# 1. Build aktuell?
import importlib.util
built = subprocess.run([sys.executable, str(ROOT / "tools/build.py")], capture_output=True, text=True, cwd=ROOT)
check(built.returncode == 0, "Build laeuft fehlerfrei")
check((ROOT / "index.html").read_text(encoding="utf-8") == idx, "index.html entspricht dem Build aus src/ (nicht von Hand veraendert)")

# 2. Struktur
check(idx.count('id="azk-main"') == 1, "genau ein Haupt-Skript als text/plain")
check(idx.count('id="azk-gate"') == 1, "Anmelde-Gate vorhanden")
check('src="vendor/supabase-2.120.0.js"' in idx and (ROOT / "vendor/supabase-2.120.0.js").exists(), "Supabase-Bibliothek lokal eingebunden")
check(not re.search(r'<script[^>]+src="https?://', idx), "keine externen Skripte (CDN)")
check(not re.search(r"fonts\.googleapis|fonts\.gstatic", idx), "keine Google-Fonts")

# 3. Div-Balance (HTML-Teil ohne Skripte)
html_only = re.sub(r"<script\b[^>]*>.*?</script>", "", idx, flags=re.S)
html_only = re.sub(r"<!--.*?-->", "", html_only, flags=re.S)
opens = len(re.findall(r"<div\b", html_only)); closes = len(re.findall(r"</div>", html_only))
check(opens == closes, f"Div-Balance depth=0 ({opens} auf / {closes} zu)")

# 4. JS-Syntax beider Skripte
scripts = re.findall(r"<script(?: type=\"text/plain\" id=\"azk-main\")?>(.*?)</script>", idx, flags=re.S)
ok_syntax = True
for i, code in enumerate(scripts):
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as f:
        f.write(code); name = f.name
    r = subprocess.run(["node", "--check", name], capture_output=True, text=True)
    if r.returncode != 0:
        ok_syntax = False; print(r.stderr[:800])
check(ok_syntax and len(scripts) >= 2, f"JS-Syntax ok ({len(scripts)} Inline-Skripte)")

# 5. Keine Personaldaten / Geheimnisse im ausgelieferten Code
check(re.search(r"const EMP_DATA=\[\];", idx) is not None, "EMP_DATA leer (keine eingebetteten Mitarbeiterdaten)")
check(not re.search(r'"krankhistorie"\s*:\s*\{\s*"', idx), "keine eingebettete Krankheitshistorie")
jwts = re.findall(r"eyJ[A-Za-z0-9_-]+\.(eyJ[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+", idx)
roles = []
for p in jwts:
    try: roles.append(json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4))).get("role"))
    except Exception: roles.append("?")
check("service_role" not in roles and "sb_secret_" not in idx, "kein Service-Role-/Secret-Key im Code")
check("sb_publishable_" in idx, "nur Publishable Key eingebunden")
for f in ROOT.rglob("*"):
    if f.is_file() and ".git" not in f.parts and f.suffix in (".json", ".azk", ".csv", ".xlsx"):
        fails.append(f"Datendatei im Repo: {f}"); print(f"  FAIL Datendatei im Repo: {f}")

print("\n✅ All checks passed" if not fails else f"\n❌ {len(fails)} Pruefung(en) fehlgeschlagen")
sys.exit(1 if fails else 0)
