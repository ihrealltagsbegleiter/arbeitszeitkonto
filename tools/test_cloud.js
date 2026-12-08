// Funktionstest der Cloud-Schicht: Playwright + Supabase-Nachbau (Route-Interception).
// Aufruf (npm i playwright): node tools/test_cloud.js <repo-dir> <backup.json>
// Das Backup NIE ins Repo legen – es enthaelt Personal- und Gesundheitsdaten.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');

const REPO = process.argv[2], BACKUP = process.argv[3];
const SB = 'https://somleqyaaeuxeduhfixv.supabase.co';
const results = []; let failed = 0;
function ok(cond, name, extra) { results.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' – ' + extra : '')); if (!cond) failed++; }

// ---------- statischer Server ----------
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(REPO, p);
  if (!f.startsWith(REPO) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
  fs.createReadStream(f).pipe(res);
});

// ---------- Supabase-Nachbau ----------
const USERS = {
  'a@test.invalid': { id: 'uid-a', pw: 'Login-Pass-A1', member: true },
  'b@test.invalid': { id: 'uid-b', pw: 'Login-Pass-B2', member: true },
  'c@test.invalid': { id: 'uid-c', pw: 'Login-Pass-C3', member: false },
};
const DB = { vault: null, history: [], hid: 0, fail: { rpc: 0, auth401: 0 } };
const tokens = {};
function userFromReq(h) { const a = h['authorization'] || ''; const t = a.replace(/^Bearer /, ''); return tokens[t] || null; }
function json(route, status, body, headers) { return route.fulfill({ status, contentType: 'application/json', headers: Object.assign({ 'access-control-allow-origin': '*' }, headers || {}), body: body === undefined ? '' : JSON.stringify(body) }); }
function mkUser(email) { const u = USERS[email]; return { id: u.id, email, aud: 'authenticated', role: 'authenticated', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }; }
function session(email) {
  const t = 'tok-' + crypto.randomBytes(8).toString('hex'); tokens[t] = email;
  const now = Math.floor(Date.now() / 1000);
  return { access_token: t, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'r-' + t, user: mkUser(email) };
}
function update(fields, email) {
  const old = DB.vault;
  if (old.payload_ct) DB.history.unshift({ id: ++DB.hid, version: old.version, kdf_salt: old.kdf_salt, kdf_iter: old.kdf_iter, payload_iv: old.payload_iv, payload_ct: old.payload_ct, saved_at: old.updated_at, saved_by_email: old.updated_by_email, archived_at: new Date().toISOString() });
  DB.vault = Object.assign({}, old, fields, { version: old.version + 1, updated_at: new Date().toISOString(), updated_by_email: email });
  return DB.vault.version;
}
async function handle(route) {
  const req = route.request(), url = new URL(req.url()), h = req.headers(), m = req.method();
  if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  const p = url.pathname;
  if (p === '/auth/v1/token') {
    const b = JSON.parse(req.postData() || '{}');
    if (url.searchParams.get('grant_type') === 'refresh_token') { const email = tokens[b.refresh_token.slice(2)]; return email ? json(route, 200, session(email)) : json(route, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' }); }
    const u = USERS[b.email];
    if (!u || u.pw !== b.password) return json(route, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials', msg: 'Invalid login credentials' });
    return json(route, 200, session(b.email));
  }
  if (p === '/auth/v1/user') { const e = userFromReq(h); return e ? json(route, 200, mkUser(e)) : json(route, 401, { msg: 'invalid JWT' }); }
  if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  if (p === '/auth/v1/recover') return json(route, 200, {});
  const email = userFromReq(h);
  if (!email) return json(route, 401, { code: 'PGRST301', message: 'JWT expired' });
  const member = USERS[email].member;
  const wantsObj = (h['accept'] || '').includes('vnd.pgrst.object');
  const rows = (arr) => wantsObj ? (arr.length === 1 ? json(route, 200, arr[0]) : (arr.length === 0 ? json(route, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: 'The result contains 0 rows' }) : json(route, 406, {}))) : json(route, 200, arr);
  if (p.startsWith('/rest/v1/rpc/')) {
    const fn = p.slice(13), b = JSON.parse(req.postData() || '{}');
    if (DB.fail.auth401 > 0) { DB.fail.auth401--; return json(route, 401, { code: 'PGRST301', message: 'JWT expired' }); }
    if (DB.fail.rpc > 0 && fn === 'azk_save') { DB.fail.rpc--; return route.abort('failed'); }
    if (!member) return json(route, 403, { code: '42501', message: 'not_member' });
    if (fn === 'azk_head') return json(route, 200, DB.vault ? [{ version: DB.vault.version, updated_at: DB.vault.updated_at, updated_by_email: DB.vault.updated_by_email }] : []);
    if (fn === 'azk_save') { if (!DB.vault || DB.vault.version !== b.p_expected) return json(route, 400, { code: 'P0001', message: 'version_conflict' }); return json(route, 200, update({ payload_iv: b.p_iv, payload_ct: b.p_ct }, email)); }
    if (fn === 'azk_rekey') { if (DB.vault.version !== b.p_expected) return json(route, 400, { code: 'P0001', message: 'version_conflict' }); return json(route, 200, update({ kdf_salt: b.p_salt, kdf_iter: b.p_iter, verifier_iv: b.p_viv, verifier_ct: b.p_vct, payload_iv: b.p_iv, payload_ct: b.p_ct }, email)); }
    return json(route, 404, { message: 'no fn' });
  }
  if (p === '/rest/v1/azk_members') return rows(member ? [{ user_id: USERS[email].id }] : []);
  if (p === '/rest/v1/azk_vault') {
    if (m === 'GET') return rows(member && DB.vault ? [DB.vault] : []);
    if (m === 'POST') {
      if (!member) return json(route, 403, { code: '42501', message: 'new row violates row-level security policy' });
      if (DB.vault) return json(route, 409, { code: '23505', message: 'duplicate key value violates unique constraint "azk_vault_pkey"' });
      const b = JSON.parse(req.postData()); DB.vault = Object.assign({ payload_iv: null, payload_ct: null, enc: 'gzip+aes-256-gcm', updated_at: new Date().toISOString(), updated_by_email: email }, b);
      return route.fulfill({ status: 201, headers: { 'access-control-allow-origin': '*' }, body: '' });
    }
  }
  if (p === '/rest/v1/azk_vault_history') {
    if (!member) return rows([]);
    const idf = url.searchParams.get('id');
    if (idf) return rows(DB.history.filter(x => 'eq.' + x.id === idf));
    return rows(DB.history.slice(0, 100));
  }
  return json(route, 404, { message: 'unhandled ' + m + ' ' + p });
}

// ---------- Node-seitige Entschluesselung (Gegenprobe) ----------
function decryptVault(pw, v = DB.vault, iv = v.payload_iv, ct = v.payload_ct) {
  const key = crypto.pbkdf2Sync(pw, Buffer.from(v.kdf_salt, 'base64'), v.kdf_iter, 32, 'sha256');
  const raw = Buffer.from(ct, 'base64'), tag = raw.subarray(raw.length - 16), data = raw.subarray(0, raw.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64')); d.setAAD(Buffer.from('azk-payload-v1')); d.setAuthTag(tag);
  return JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(data), d.final()])).toString('utf8'));
}

(async () => {
  await new Promise(r => server.listen(8765, r));
  const BASE = 'http://localhost:8765/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const pageErrors = [];
  async function newUser() {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await ctx.route(SB + '/**', handle);
    const page = await ctx.newPage();
    page.on('pageerror', e => pageErrors.push(e.message));
    page._dialogs = [];
    page.on('dialog', async d => { page._dialogs.push(d.type() + ':' + d.message().slice(0, 80)); if (d.type() === 'prompt') await d.accept(page._promptAnswer || ''); else await d.accept(); });
    return { ctx, page };
  }
  const visible = (page, name) => page.locator(`#azk-gate [data-panel="${name}"]`).isVisible();
  const errText = (page, name) => page.locator(`#azk-gate [data-panel="${name}"] [data-err]`).textContent();
  async function login(page, email, pw) { await page.fill('#azk-email', email); await page.fill('#azk-pw', pw); await page.click('#azk-gate [data-panel="login"] button[type=submit]'); }
  async function unlock(page, pw) { await page.fill('#azk-team', pw); await page.click('#azk-gate [data-panel="unlock"] button[type=submit]'); }
  const waitStatus = (page, st, t = 15000) => page.waitForFunction(s => document.getElementById('azk-bar').getAttribute('data-st') === s, st, { timeout: t });
  const TEAM = 'Team-Passwort-2026!', TEAM2 = 'Neues-Team-Passwort-27';

  // 1 Anmeldung + Ersteinrichtung
  const A = await newUser(); await A.page.goto(BASE);
  await A.page.waitForSelector('#azk-gate [data-panel="login"]', { state: 'visible' });
  ok(await A.page.evaluate(() => typeof S === 'undefined'), 'App-Code laeuft vor Anmeldung nicht (keine Daten im Speicher)');
  await login(A.page, 'a@test.invalid', 'falsch'); await A.page.waitForTimeout(400);
  ok((await errText(A.page, 'login')).includes('E-Mail oder Passwort falsch'), 'Falsches Login-Passwort wird abgewiesen');
  await login(A.page, 'a@test.invalid', USERS['a@test.invalid'].pw);
  await A.page.waitForSelector('#azk-gate [data-panel="setup"]', { state: 'visible' });
  ok(true, 'Leere Cloud -> Ersteinrichtung');
  await A.page.fill('#azk-new1', 'kurz'); await A.page.fill('#azk-new2', 'kurz'); await A.page.click('#azk-gate [data-panel="setup"] button[type=submit]');
  ok((await errText(A.page, 'setup')).includes('Mindestens 12'), 'Zu kurzes Team-Passwort abgewiesen');
  await A.page.fill('#azk-new1', TEAM); await A.page.fill('#azk-new2', TEAM + 'x'); await A.page.click('#azk-gate [data-panel="setup"] button[type=submit]');
  ok((await errText(A.page, 'setup')).includes('nicht'), 'Abweichende Wiederholung abgewiesen');
  await A.page.fill('#azk-new2', TEAM); await A.page.click('#azk-gate [data-panel="setup"] button[type=submit]');
  await A.page.waitForFunction(() => typeof S !== 'undefined', null, { timeout: 15000 });
  ok(DB.vault && DB.vault.version === 0 && !DB.vault.payload_ct && DB.vault.kdf_iter === 600000, 'Tresor angelegt (v0, ohne Nutzdaten, 600k PBKDF2)');

  // 2 Import echtes Backup
  await A.page.evaluate(() => go('einstellungen'));
  await A.page.setInputFiles('#import-file', BACKUP);
  await A.page.waitForFunction(() => window.__azkCloud.version === 1, null, { timeout: 20000 });
  const backup = JSON.parse(fs.readFileSync(BACKUP, 'utf8'));
  ok(await A.page.evaluate(() => S.employees.length) === backup.employees.length, 'Import uebernimmt alle aktiven Mitarbeiter', String(backup.employees.length));
  ok(DB.vault.version === 1, 'Import automatisch in Cloud gespeichert (v1)');
  const ctRaw = Buffer.from(DB.vault.payload_ct, 'base64').toString('latin1');
  ok(!ctRaw.includes(backup.employees[0].name.split(',')[0]) && !DB.vault.payload_ct.includes('krank'), 'Cloud enthaelt keinen Klartext (Namen/Krankdaten)');
  let dec = decryptVault(TEAM); let st = JSON.parse(dec.state);
  ok(st.employees.length === backup.employees.length && Object.keys(st.krankhistorie).length === Object.keys(backup.krankhistorie).length && st.log.length === backup.log.length, 'Gegenprobe: Node entschluesselt identischen Stand (Mitarbeiter, Krankhistorie, Protokoll)');
  ok(DB.vault.payload_ct.length < 300000, 'Kompression wirkt', Math.round(DB.vault.payload_ct.length / 1024) + ' KB Chiffretext statt ' + Math.round(fs.statSync(BACKUP).size / 1024) + ' KB JSON');

  // 3 Neu laden, falsches/richtiges Team-Passwort
  await A.page.reload(); await A.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  ok(await A.page.evaluate(() => localStorage.getItem('azk_data_v1') === null), 'Nach Neuladen kein Klartext im Browser-Speicher');
  await unlock(A.page, 'Falsches-Passwort-123'); await A.page.waitForTimeout(1500);
  ok((await errText(A.page, 'unlock')).includes('falsch'), 'Falsches Team-Passwort abgewiesen');
  await unlock(A.page, TEAM); await A.page.waitForFunction(() => typeof S !== 'undefined' && S.employees.length > 0, null, { timeout: 15000 });
  ok(await A.page.evaluate(() => S.employees.length) === backup.employees.length, 'Entsperren laedt Cloud-Stand');

  // 4 Nutzerin B sieht dieselben Daten und speichert
  const B = await newUser(); await B.page.goto(BASE); await B.page.waitForSelector('#azk-gate [data-panel="login"]', { state: 'visible' });
  await login(B.page, 'b@test.invalid', USERS['b@test.invalid'].pw); await B.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  await unlock(B.page, TEAM); await B.page.waitForFunction(() => typeof S !== 'undefined' && S.employees.length > 0, null, { timeout: 15000 });
  ok(await B.page.evaluate(() => S.employees.length) === backup.employees.length, 'Zweite Nutzerin sieht denselben Stand');
  await B.page.evaluate(() => { S.comments['TEST-B|2026-12'] = 'von B'; saveState(); });
  await waitStatus(B.page, 'ok'); await B.page.waitForFunction(() => window.__azkCloud.version === 2);
  ok(DB.vault.version === 2 && DB.vault.updated_by_email === 'b@test.invalid', 'B speichert v2');

  // 5 A bemerkt Aenderung per Abfrage -> schreibgeschuetzt
  await A.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await A.page.waitForSelector('#azk-banner', { state: 'visible', timeout: 25000 });
  ok((await A.page.textContent('#azk-banner')).includes('b@test.invalid'), 'A erhaelt Hinweis: B hat gespeichert');
  const blocked = await A.page.evaluate(() => saveState());
  ok(blocked === false && DB.vault.version === 2, 'A kann im veralteten Stand nicht speichern');

  // 6 Gleichzeitige Aenderung -> Versionskonflikt beim Hochladen
  await A.page.click('#azk-banner button.azk-pri'); await A.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  await unlock(A.page, TEAM); await A.page.waitForFunction(() => typeof S !== 'undefined' && S.employees.length > 0);
  ok(await A.page.evaluate(() => S.comments['TEST-B|2026-12']) === 'von B', 'Nach Neuladen hat A die Aenderung von B');
  await A.page.evaluate(() => { S.comments['TEST-A|2026-12'] = 'von A'; saveState(); }); await waitStatus(A.page, 'ok'); await A.page.waitForFunction(() => window.__azkCloud.version === 3);
  await B.page.evaluate(() => { S.comments['TEST-B2|2026-12'] = 'B zwei'; saveState(); });
  await waitStatus(B.page, 'conflict');
  ok(DB.vault.version === 3 && !JSON.parse(decryptVault(TEAM).state).comments['TEST-B2|2026-12'], 'Konflikt: B ueberschreibt A nicht');
  ok((await B.page.textContent('#azk-banner')).includes('NICHT gespeichert'), 'B erhaelt Konflikt-Hinweis');
  const [dlB] = await Promise.all([B.page.waitForEvent('download'), B.page.click('#azk-banner button:not(.azk-pri)')]);
  const dlBdata = JSON.parse(fs.readFileSync(await dlB.path(), 'utf8'));
  ok(dlBdata.comments['TEST-B2|2026-12'] === 'B zwei' && dlBdata.version === 1, 'B kann eigenen Stand als importierbares Backup sichern');

  // 7 Netzwerkausfall -> bleibt lokal -> wird beim naechsten Entsperren hochgeladen
  DB.fail.rpc = 99;
  await A.page.evaluate(() => { S.comments['OFFLINE|2026-12'] = 'offline'; saveState(); });
  await waitStatus(A.page, 'error');
  ok(await A.page.evaluate(() => !!localStorage.getItem('azk_cloud_pending_v1')), 'Bei Netzwerkfehler: Status rot, Aenderung als ausstehend markiert');
  await A.page.reload(); await A.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  DB.fail.rpc = 0;
  await unlock(A.page, TEAM); await A.page.waitForFunction(() => window.__azkCloud.version === 4, null, { timeout: 15000 });
  ok(JSON.parse(decryptVault(TEAM).state).comments['OFFLINE|2026-12'] === 'offline', 'Ausstehende Aenderung nach Neustart hochgeladen');
  ok(await A.page.evaluate(() => !localStorage.getItem('azk_cloud_pending_v1')), 'Ausstehend-Markierung danach geloescht');

  // 8 Ausstehend + inzwischen fremde Speicherung -> Auswahl mit Download
  DB.fail.rpc = 99;
  await A.page.evaluate(() => { S.comments['LOKAL|2026-12'] = 'lokal'; saveState(); }); await waitStatus(A.page, 'error');
  await A.page.reload(); await A.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  DB.fail.rpc = 0;
  await B.page.evaluate(() => { localStorage.removeItem('azk_cloud_pending_v1'); });
  await B.page.reload(); await B.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  await unlock(B.page, TEAM); await B.page.waitForFunction(() => typeof S !== 'undefined' && S.employees.length > 0);
  await B.page.evaluate(() => { S.comments['B3|2026-12'] = 'b3'; saveState(); }); await B.page.waitForFunction(() => window.__azkCloud.version === 5);
  await unlock(A.page, TEAM);
  await A.page.waitForSelector('#azk-gate [data-panel="localconflict"]', { state: 'visible', timeout: 15000 });
  ok(true, 'Lokale ausstehende Aenderung + neuere Cloud -> Konfliktdialog');
  const [dlA] = await Promise.all([A.page.waitForEvent('download'), A.page.click('[data-act="dl-local"]')]);
  ok(JSON.parse(fs.readFileSync(await dlA.path(), 'utf8')).comments['LOKAL|2026-12'] === 'lokal', 'Lokaler Stand herunterladbar');
  await A.page.click('[data-act="use-cloud"]'); await A.page.waitForFunction(() => typeof S !== 'undefined' && S.employees.length > 0);
  ok(await A.page.evaluate(() => S.comments['B3|2026-12'] === 'b3' && !S.comments['LOKAL|2026-12']) && DB.vault.version === 5, 'Weiter mit Cloud-Stand ohne Ueberschreiben');

  // 9 Sitzung abgelaufen -> Neuanmeldung, Aenderung bleibt erhalten
  DB.fail.auth401 = 1;
  await A.page.evaluate(() => { S.comments['REAUTH|2026-12'] = 'reauth'; saveState(); });
  await A.page.waitForSelector('#azk-gate [data-panel="login"]', { state: 'visible', timeout: 10000 });
  await login(A.page, 'a@test.invalid', USERS['a@test.invalid'].pw);
  await A.page.waitForFunction(() => window.__azkCloud.version === 6, null, { timeout: 15000 });
  ok(JSON.parse(decryptVault(TEAM).state).comments['REAUTH|2026-12'] === 'reauth', 'Nach abgelaufener Sitzung: Neuanmeldung speichert die Aenderung');

  // 10 Verlauf
  await A.page.click('#azk-bar [data-act="menu"]'); await A.page.click('#azk-bar [data-act="history"]');
  await A.page.waitForSelector('#azk-gate [data-panel="history"] .azk-hist div');
  const histRows = await A.page.locator('#azk-gate .azk-hist div').count();
  ok(histRows === DB.history.length && histRows >= 5, 'Verlauf listet fruehere Staende', histRows + ' Eintraege');
  const [dlH] = await Promise.all([A.page.waitForEvent('download'), A.page.locator('#azk-gate .azk-hist button').last().click()]);
  ok(JSON.parse(fs.readFileSync(await dlH.path(), 'utf8')).employees.length === backup.employees.length, 'Verlaufsstand als Backup herunterladbar und lesbar');
  await A.page.click('#azk-gate [data-panel="history"] [data-act="close"]');

  // 11 Team-Passwort aendern
  await A.page.click('#azk-bar [data-act="rekey"]');
  await A.page.fill('#azk-rk0', 'falsch-falsch-falsch'); await A.page.fill('#azk-rk1', TEAM2); await A.page.fill('#azk-rk2', TEAM2);
  await A.page.click('#azk-gate [data-panel="rekey"] button[type=submit]'); await A.page.waitForTimeout(2500);
  ok((await errText(A.page, 'rekey')).includes('falsch'), 'Rekey: falsches aktuelles Passwort abgewiesen');
  await A.page.fill('#azk-rk0', TEAM); await A.page.click('#azk-gate [data-panel="rekey"] button[type=submit]');
  await A.page.waitForFunction(() => window.__azkCloud.version === 7, null, { timeout: 15000 });
  ok(decryptVault(TEAM2).state && (() => { try { decryptVault(TEAM); return false; } catch (e) { return true; } })(), 'Rekey: neuer Schluessel gilt, alter entschluesselt nicht mehr');
  await B.page.reload(); await B.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  await unlock(B.page, TEAM); await B.page.waitForTimeout(2000);
  ok((await errText(B.page, 'unlock')).includes('falsch'), 'B: altes Team-Passwort funktioniert nicht mehr');
  await unlock(B.page, TEAM2); await B.page.waitForFunction(() => typeof S !== 'undefined' && S.employees.length > 0, null, { timeout: 15000 });
  ok(true, 'B: neues Team-Passwort funktioniert');
  B.page._promptAnswer = TEAM;
  await B.page.click('#azk-bar [data-act="menu"]'); await B.page.click('#azk-bar [data-act="history"]');
  await B.page.waitForSelector('#azk-gate .azk-hist div');
  const [dlOld] = await Promise.all([B.page.waitForEvent('download'), B.page.locator('#azk-gate .azk-hist button').last().click()]);
  ok(JSON.parse(fs.readFileSync(await dlOld.path(), 'utf8')).employees.length > 0, 'Alter Verlaufsstand mit altem Passwort lesbar');
  await B.page.click('#azk-gate [data-panel="history"] [data-act="close"]');

  // 12 Sperren und Abmelden
  await A.page.click('#azk-bar [data-act="lock"]'); await A.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible' });
  ok(await A.page.evaluate(() => ['azk_data_v1', 'azk_data_v1_backup_prev', 'azk_log_archive_v1'].every(k => localStorage.getItem(k) === null)), 'Sperren entfernt Klartext aus dem Browser');
  await A.page.click('#azk-gate [data-panel="unlock"] [data-act="logout"]'); await A.page.waitForSelector('#azk-gate [data-panel="login"]', { state: 'visible' });
  ok(await A.page.evaluate(() => localStorage.getItem('azk-cloud-auth') === null), 'Abmelden entfernt die Sitzung');

  // 13 Nicht freigeschaltetes Konto
  const Cc = await newUser(); await Cc.page.goto(BASE); await Cc.page.waitForSelector('#azk-gate [data-panel="login"]', { state: 'visible' });
  await login(Cc.page, 'c@test.invalid', USERS['c@test.invalid'].pw);
  await Cc.page.waitForSelector('#azk-gate [data-panel="notmember"]', { state: 'visible' });
  ok(await Cc.page.evaluate(() => typeof S === 'undefined'), 'Nicht freigeschaltetes Konto erhaelt keinen Zugriff');

  // 14 Alle Daten zuruecksetzen (teamweit)
  await B.page.evaluate(() => resetAllData());
  await B.page.waitForSelector('#azk-gate [data-panel="unlock"]', { state: 'visible', timeout: 15000 });
  ok(JSON.parse(JSON.stringify(decryptVault(TEAM2))).state === null && DB.history.length > 0, 'Zuruecksetzen leert Cloud-Stand, Verlauf bleibt');

  // 15 Regulaere App-Funktionen ohne JS-Fehler
  await unlock(B.page, TEAM2); await B.page.waitForFunction(() => typeof S !== 'undefined');
  await B.page.setInputFiles('#import-file', BACKUP); await B.page.waitForFunction(() => S.employees.length > 0);
  for (const v of ['dashboard', 'buchen', 'korrektur', 'mitarbeiter', 'protokoll', 'einstellungen']) { try { await B.page.evaluate(x => go(x), v); } catch (e) { } }
  await B.page.waitForTimeout(500);
  ok(pageErrors.length === 0, 'Keine JavaScript-Fehler im gesamten Test', pageErrors.slice(0, 3).join(' | '));
  results.push('Dialoge A: ' + A.page._dialogs.length + ', B: ' + B.page._dialogs.length);

  await browser.close(); server.close();
  console.log(results.join('\n'));
  console.log(failed ? `\n${failed} FEHLGESCHLAGEN` : `\nALLE ${results.length - 1} TESTS BESTANDEN`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(results.join('\n')); console.error('ABBRUCH:', e.message); process.exit(2); });
