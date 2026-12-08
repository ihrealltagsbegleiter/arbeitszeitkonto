# Arbeitszeitkonto (Cloud) – Ihre Alltagsbegleiter

https://ihrealltagsbegleiter.github.io/arbeitszeitkonto/

Die Einzeldatei-App „Arbeitszeitkonto“ mit Anmeldung und Ende-zu-Ende-verschlüsselter Speicherung in Supabase (Projekt `Arbeitszeitkonto`, Region Frankfurt, `somleqyaaeuxeduhfixv`).

## Sicherheitsmodell

| Ebene | Schutz |
|---|---|
| Login | Persönliches Supabase-Konto je Nutzerin (E-Mail + Passwort) |
| Freischaltung | Nur Konten in `azk_members` lesen/schreiben (Row Level Security) |
| Verschlüsselung | Team-Passwort → PBKDF2-SHA256 (600.000 Runden) → AES-256-GCM, im Browser. Supabase speichert nur Chiffretext. |
| Gleichzeitiges Arbeiten | Versionsnummer: Wer auf einem veralteten Stand speichert, wird abgewiesen statt zu überschreiben. Alle 20 s Prüfung auf neue Stände. |
| Verlauf | Vorstände in `azk_vault_history` (höchstens alle 15 min, max. 500), ebenfalls verschlüsselt |
| Browser | Klartext liegt nur während der Sitzung im Browser-Speicher; beim Sperren, Abmelden, Schließen und nach 30 min Inaktivität wird er gelöscht. |

**Team-Passwort verloren = Cloud-Daten unlesbar.** Weiterhin regelmäßig JSON-Backups ziehen.

## Nutzerinnen verwalten (Supabase-Dashboard)

1. *Authentication → Users → Add user → Create new user*: E-Mail + Startpasswort, „Auto Confirm User“ an.
2. *SQL Editor*:
   ```sql
   insert into azk_members(user_id, email)
   select id, email from auth.users where email = 'name@ihre-alltagsbegleiter.de';
   ```
3. Team-Passwort persönlich übergeben (nicht per E-Mail).

Entziehen: `delete from azk_members where email = '…';` – danach in der App *Team-Passwort* ändern.

## Einmalige Einstellungen im Dashboard

- *Authentication → Sign In / Providers*: „Allow new users to sign up“ **aus**.
- *Authentication → URL Configuration*: Site URL `https://ihrealltagsbegleiter.github.io/arbeitszeitkonto/` (für „Passwort vergessen“).

## Neue App-Version einspielen

```bash
cp arbeitszeitkonto_X_Y_Z.html src/arbeitszeitkonto.html
python3 tools/build.py && python3 tools/predeploy_check.py   # muss "✅ All checks passed" zeigen
node tools/test_cloud.js "$PWD" /pfad/zum/backup.json         # Backup nie ins Repo!
```

`index.html` nie von Hand ändern – sie wird aus `src/` gebaut. Der frühere `.azk`-Viewer liegt unter `viewer.html`.
