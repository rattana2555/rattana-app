/**
 * Rattana แจ้งสินค้าขาด → LINE  (OOSApp — ต่อท้าย auto.gs)  v1.26
 * อยู่ในโปรเจกต์ Apps Script ที่ผูกกับชีทส่ง (E-Slip / UID / Keep Send / FlexMessage)
 *
 * - แอปเรียกผ่าน doPost เดิม (ต้องเพิ่มบรรทัดแยกทางไว้บนสุดของ doPost — ดูไฟล์ webhook)
 * - คิวเก็บใน "ชีทไฟล์แยก" (สร้างเองตอน oosSetup · id ใน Script Property OOS_QUEUE_ID)
 *   เพราะชีทส่งมีสูตรหนัก เพิ่มแท็บ/เขียนทีละแถวแล้วช้าเป็นนาที
 * - UID อ่านจากชีทส่ง · ประวัติที่ส่งแล้วเก็บในชีทคิวที่เดียว (ไม่ลง Keep Send)
 * - ตั้งเวลาส่ง: trigger oosTick ทุก 10 นาที → ถึงเวลารอบไหน (เช่น 13:00 / 18:00) ส่งรอบนั้นวันละครั้ง
 * - ส่ง push ไปที่ User ID ของแต่ละร้าน (แท็บ UID: User ID / รหัสร้านค้า) ร้านมีหลาย UID = ส่งทุกตัว
 * - ใช้ CHANNEL_ACCESS_TOKEN (ไฟล์ webhook) และ rtnForwardCards_ (ไฟล์ E-Slip) ตัวเดิม
 *
 * ครั้งแรก: เลือกฟังก์ชัน oosSetup → Run → อนุญาตสิทธิ์ → ดู Log จะได้ "รหัสแอป" ไปใส่ในแอป
 */

var OOS_VERSION = '1.30';
var OOS_TZ = 'Asia/Bangkok';
var OOS_QUEUE = 'คิวส่งแอป';
var OOS_HEAD = ['id', 'วันส่ง', 'รหัสร้านค้า', 'ชื่อร้านค้า', 'คลัง', 'บิล', 'เซลล์ผู้ดูแล',
  'สินค้าขาด', 'สินค้าเพิ่ม', 'สถานะ', 'UID ที่ส่ง', 'เวลาส่ง', 'รอบ', 'ผลลัพธ์',
  'บันทึกโดย', 'อัปเดต', 'hash', 'ออเดอร์', 'ส่งก่อนหน้า'];   // ออเดอร์ = billIdORD… จาก DI_REMARK ใบจอง (ออเดอร์ ROO)
// ส่งก่อนหน้า (v1.22) = รายการที่ร้านได้รับครั้งก่อน {"s":สินค้าขาด,"a":สินค้าเพิ่ม} → ส่งใหม่เฉพาะรายการที่เปลี่ยน
var OOS_C = {}; OOS_HEAD.forEach(function (h, i) { OOS_C[h] = i; });
var OOS_ST = { WAIT: 'รอส่ง', SENT: 'ส่งแล้ว', NOUID: 'ไม่มี UID', FAIL: 'ล้มเหลว', CANCEL: 'ยกเลิก' };
var OOS_MAX_MS = 5 * 60 * 1000;   // กันชน 6 นาทีของ Apps Script

/* ───────────── ทางเข้าจาก doPost ───────────── */
function oosRoute_(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return null; }
  if (!body || body.app !== 'oos') return null;              // ไม่ใช่แอป → ให้ webhook LINE ทำงานต่อ
  var out;
  try {
    if (body.action === 'login') out = oosLogin_(body.credential);   // v1.18: ล็อกอิน Google แล้วได้รหัสแอปเอง ไม่ต้องพิมพ์
    else {
      var key = oosKey_();
      if (!key || String(body.key || '') !== key) throw new Error('รหัสแอปไม่ถูกต้อง');
      out = oosHandle_(body);
    }
    out.ok = true;
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  out.v = OOS_VERSION;
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** v1.18: แลก Google ID token (ตอนกดเข้าสู่ระบบในแอป) → รหัสแอป · ต้องเป็นอีเมลที่ Status = active ในชีทผู้ใช้กลาง
 *  token ตรวจกับ Google (aud = client ของแอป · อีเมลยืนยันแล้ว · ยังไม่หมดอายุ) — รหัสแอปไม่ต้องฝังในหน้าเว็บ */
var OOS_CLIENT_ID = '615875645128-gasjjvkt6lu8g449cbnhl40k1pu25r0b.apps.googleusercontent.com';
var OOS_USERS_ID = '1M6HdISsLN684qRWyQ73CA4AmUzmYtZaOlffDJXZZIXQ', OOS_USERS_TAB = 'Rattana Users for apps';
function oosLogin_(cred) {
  if (!cred) throw new Error('ไม่มีข้อมูลเข้าสู่ระบบ');
  var r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('ยืนยันตัวตนไม่ผ่าน — ออกจากระบบแล้วเข้าใหม่');
  var t = JSON.parse(r.getContentText());
  if (t.aud !== OOS_CLIENT_ID || String(t.email_verified) !== 'true') throw new Error('ยืนยันตัวตนไม่ผ่าน');
  var email = String(t.email || '').trim().toLowerCase();
  // v1.25: ชื่อแท็บผู้ใช้อาจไม่ตรงเป๊ะ (เว้นวรรค/ตัวพิมพ์) — หาแท็บตามชื่อแบบหลวม ๆ ไม่เจอ = แท็บแรกที่มีหัว "E-mail"
  var ssU = SpreadsheetApp.openById(OOS_USERS_ID), norm = function (x) { return String(x).replace(/\s+/g, ' ').trim().toLowerCase(); };
  var shU = ssU.getSheetByName(OOS_USERS_TAB) || ssU.getSheets().filter(function (sh) { return norm(sh.getName()) === norm(OOS_USERS_TAB); })[0];
  if (!shU) shU = ssU.getSheets().filter(function (sh) {
    var top = sh.getRange(1, 1, Math.min(10, Math.max(1, sh.getLastRow())), Math.max(1, sh.getLastColumn())).getDisplayValues();
    return top.some(function (r) { return r.some(function (c) { return String(c).trim() === 'E-mail'; }); });
  })[0];
  if (!shU) throw new Error('ไม่พบแท็บผู้ใช้ในชีท Rattana Users');
  var v = shU.getDataRange().getDisplayValues();
  var hr = -1, ie = -1, is = -1;
  for (var i = 0; i < Math.min(v.length, 10) && hr < 0; i++) {
    var h = v[i].map(function (x) { return String(x).trim(); });
    if (h.indexOf('E-mail') >= 0) { hr = i; ie = h.indexOf('E-mail'); is = h.indexOf('Status'); }
  }
  if (hr < 0) throw new Error('อ่านชีทผู้ใช้ไม่ได้');
  var ok = v.slice(hr + 1).some(function (row) {
    return String(row[ie]).trim().toLowerCase() === email && (is < 0 || String(row[is]).trim().toLowerCase() === 'active');
  });
  if (!ok) throw new Error('อีเมลนี้ไม่มีสิทธิ์ใช้แอป');
  return { key: oosKey_(), email: email };
}

function oosHandle_(b) {
  switch (b.action) {
    case 'state': return oosState_(b);
    case 'save': return oosSave_(b);
    case 'cancel': return oosSetStatus_(b.ids || [], OOS_ST.CANCEL);
    case 'requeue': return oosSetStatus_(b.ids || [], OOS_ST.WAIT);
    case 'sendNow': return oosSendPending_({ ids: b.ids || null, round: 'กดส่งเอง' + (b.by ? ' (' + b.by + ')' : '') });
    case 'sendNoBill': return oosSendNoBill_(b);   // v1.29 ใบจองไม่มีบิล กดส่งเองทีละใบ
    case 'setSchedule': return oosSetSchedule_(b);
    case 'testSend': return oosTestSend_(b);
    case 'xlsx': return oosXlsx_(b.file);
    case 'autoPreview': return oosAutoQueue_(true);   // ดูว่ารอบหน้าจะเข้าคิวร้านไหน (ไม่บันทึก ไม่ส่ง)
    case 'xlsxMeta': return oosXlsxMeta_(b.file, b.pack);
    case 'xlsxPart': return oosXlsxPart_(b.ck, b.from, b.to);   // ck = คีย์แคช (ห้ามใช้ชื่อ key — ชนกับรหัสแอป)
    default: throw new Error('ไม่รู้จักคำสั่ง ' + b.action);
  }
}

/* ───────────── ตั้งค่า / trigger ───────────── */
function oosProps_() { return PropertiesService.getScriptProperties(); }

function oosSetup() {
  var p = oosProps_();
  if (!p.getProperty('OOS_KEY')) p.setProperty('OOS_KEY', Utilities.getUuid().replace(/-/g, '').slice(0, 12));
  if (!p.getProperty('OOS_TIMES')) p.setProperty('OOS_TIMES', '13:00,18:00');
  if (!p.getProperty('OOS_ENABLED')) p.setProperty('OOS_ENABLED', '1');
  Logger.log('รหัสแอป (ใส่ในหน้า ⚙️ ของแอป) = ' + p.getProperty('OOS_KEY'));
  var sh = oosQueueSheet_();
  Logger.log('ชีทคิว = ' + sh.getParent().getUrl());
  var x = oosXlsxFile_();   // ขอสิทธิ์ Drive ไปด้วย
  Logger.log('ไฟล์ต้นฉบับ = ' + x.getName() + ' (แก้ล่าสุด ' + x.getLastUpdated() + ')');
  oosInstallTrigger_();
  Logger.log('เวลาส่ง = ' + p.getProperty('OOS_TIMES') + ' · เปิดอยู่ = ' + p.getProperty('OOS_ENABLED') + ' · ติดตั้งตัวตั้งเวลาแล้ว');
}

function oosInstallTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'oosTick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('oosTick').timeBased().everyMinutes(10).create();
}

function oosTriggerOk_() {
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'oosTick'; });
}

/* ───────────── ตั้งค่า (v1.17: เก็บในแท็บ "ตั้งค่า" ของชีทคิว — ไฟล์เดียวกับประวัติส่ง) ─────────────
 * แก้จากแอป (หน้า ⏰) หรือแก้ในชีทตรง ๆ ก็ได้ — ระบบอ่านจากชีททุกครั้ง
 * แถวบน: เวลาส่ง / ส่งอัตโนมัติ / เตรียมรายการเอง / บิลที่ส่ง · ใต้หัว "ร้านที่ไม่ส่ง LINE" = รายการร้าน (รหัส, ชื่อ, เพิ่มเมื่อ)
 * ยังไม่มีแท็บ = สร้างจากค่าเดิมใน Script Properties ให้เอง */
var OOS_CFG_TAB = 'ตั้งค่า', OOS_CFG_EXCL = 'ร้านที่ไม่ส่ง LINE (รหัสร้าน)', oosCfgCache_ = null;
var OOS_DAY_TH = { today: 'วันนี้', tomorrow: 'พรุ่งนี้' };
function oosNormTimes_(arr) {
  return arr.map(function (s) { return String(s).trim(); })
    .filter(function (s) { return /^\d{1,2}[:.]\d{2}$/.test(s); })
    .map(function (s) { var a = s.split(/[:.]/); return ('0' + a[0]).slice(-2) + ':' + a[1]; })
    .filter(function (s, i, a) { return a.indexOf(s) === i; }).sort();
}
function oosCfgSheet_() { return oosQueueSheet_().getParent().getSheetByName(OOS_CFG_TAB); }
function oosCfg_() {
  if (oosCfgCache_) return oosCfgCache_;
  var sh = oosCfgSheet_();
  if (!sh) {   // ครั้งแรก — ย้ายค่าจาก Script Properties ลงชีท
    var p = oosProps_(), ex = p.getProperty('OOS_EXCLUDE');
    var c0 = {
      times: oosNormTimes_(String(p.getProperty('OOS_TIMES') || '13:00,18:00').split(',')),
      enabled: p.getProperty('OOS_ENABLED') === '1', auto: p.getProperty('OOS_AUTO') !== '0', nbAuto: p.getProperty('OOS_NB_AUTO') !== '0',
      days: String(p.getProperty('OOS_DAYS') || 'today,tomorrow').split(','),
      exclude: String(ex == null ? '7500000000' : ex).split(',').filter(String).map(function (id) {
        return { id: id, name: id === '7500000000' ? 'ร้าน หน้าร้าน' : '', at: '' };
      })
    };
    oosCfgWrite_(c0, 'ย้ายจากค่าเดิม');
    return oosCfgCache_ = c0;
  }
  var v = sh.getDataRange().getDisplayValues(), c = { times: [], enabled: true, auto: true, nbAuto: true, days: [], exclude: [] }, inEx = false;
  v.forEach(function (r) {
    var k = String(r[0]).trim(), val = String(r[1]).trim();
    if (!k) return;
    if (k === OOS_CFG_EXCL) { inEx = true; return; }
    if (inEx) { var id = k.replace(/\D/g, ''); if (id) c.exclude.push({ id: id, name: val, at: String(r[2] || '') }); return; }
    if (k === 'เวลาส่ง') c.times = oosNormTimes_(val.split(/[,\s]+/));
    else if (k === 'ส่งอัตโนมัติ') c.enabled = !oosIsOff_(val);
    else if (k === 'เตรียมรายการเอง') c.auto = !oosIsOff_(val);
    else if (k === OOS_NB_ROW) c.nbAuto = !oosIsOff_(val);   // v1.30
    else if (k === 'รหัสแอป') c.key = val.replace(/\s/g, '');
    else if (k === 'บิลที่ส่ง') c.days = (/วันนี้|today/i.test(val) ? ['today'] : []).concat(/พรุ่งนี้|tomorrow/i.test(val) ? ['tomorrow'] : []);
  });
  if (!c.times.length) c.times = ['13:00', '18:00'];
  if (!c.days.length) c.days = ['today', 'tomorrow'];
  return oosCfgCache_ = c;
}
function oosCfgWrite_(c, by) {
  var ss = oosQueueSheet_().getParent(), sh = ss.getSheetByName(OOS_CFG_TAB) || ss.insertSheet(OOS_CFG_TAB);
  var rows = [
    ['ตั้งค่า', 'ค่า', 'หมายเหตุ'],
    ['เวลาส่ง', c.times.join(', '), 'เช่น 13:00, 18:30'],
    ['ส่งอัตโนมัติ', c.enabled ? 'เปิด' : 'ปิด', 'ปิด = ไม่ส่งตามเวลา'],
    ['เตรียมรายการเอง', c.auto ? 'เปิด' : 'ปิด', 'เปิด = ดึง Check Out.xlsx แล้วส่งทุกร้านที่มี UID เอง'],
    [OOS_NB_ROW, c.nbAuto === false ? 'ปิด' : 'เปิด', 'รอบสุดท้ายของวัน: ใบจองที่จัดรถส่งวันนี้แต่ไม่มีบิล ส่ง LINE ให้ร้านที่มี UID'],
    ['บิลที่ส่ง', c.days.map(function (d) { return OOS_DAY_TH[d] || d; }).join(', '), 'วันนี้ / พรุ่งนี้'],
    ['รหัสแอป', c.key || oosProps_().getProperty('OOS_KEY') || '', 'เปลี่ยนได้ — เครื่องที่ใช้รหัสเก่าต้องออกจากระบบแล้วเข้าใหม่'],
    ['บันทึกล่าสุด', oosNow_(), String(by || '')],
    ['', '', ''],
    [OOS_CFG_EXCL, 'ชื่อร้าน', 'เพิ่มเมื่อ']
  ].concat(c.exclude.map(function (e) { return [e.id, e.name || '', e.at || '']; }));
  sh.clearContents();
  sh.getRange(1, 1, Math.max(rows.length, 1), 3).setNumberFormat('@').setValues(rows);
  sh.getRange(1, 1, 1, 3).setFontWeight('bold');
  for (var ri = 0; ri < rows.length; ri++) if (rows[ri][0] === OOS_CFG_EXCL) { sh.getRange(ri + 1, 1, 1, 3).setFontWeight('bold'); break; }
  sh.setColumnWidth(1, 230); sh.setColumnWidth(2, 260); sh.setColumnWidth(3, 330);
  oosCfgCache_ = c;
  try { CacheService.getScriptCache().remove('oos_key'); } catch (e) { }
}
/** ค่า เปิด/ปิด ในชีท — ⚠ ห้ามใช้ /ปิด/ หาในข้อความ เพราะคำว่า "เปิด" มี "ปิด" อยู่ข้างใน (บั๊ก v1.17–1.19) */
function oosIsOff_(v) { return /^(ปิด|off|false|0|no|ไม่)$/i.test(String(v).trim()); }
function oosTimes_() { return oosCfg_().times; }
/** v1.19: รหัสแอป — อ่านจากแท็บ "ตั้งค่า" (แถว รหัสแอป) · ว่าง/ไม่มีแถว = ค่าเดิมใน Script Properties
 *  ⚠ ชีทนี้อย่าแชร์ให้คนนอก — ใครเห็นรหัสก็เรียกหลังบ้านได้ */
function oosKey_() {
  var cache = CacheService.getScriptCache(), k = cache.get('oos_key');   // จำไว้ 1 นาที — ไม่ต้องเปิดชีททุกคำขอ
  if (k) return k;
  try { k = oosCfg_().key || ''; } catch (e) { k = ''; }
  k = k || oosProps_().getProperty('OOS_KEY') || '';
  if (k) cache.put('oos_key', k, 60);
  return k;
}
/** ร้านที่ไม่ส่ง (รหัส) */
function oosExclude_() { return oosCfg_().exclude.map(function (e) { return e.id; }); }
/** บิลวันไหนที่ส่งอัตโนมัติ: today / tomorrow */
function oosDays_() { return oosCfg_().days; }

function oosSetSchedule_(b) {
  var c = JSON.parse(JSON.stringify(oosCfg_()));
  if (b.times) {
    c.times = oosNormTimes_(b.times || []);
    if (!c.times.length) throw new Error('ต้องมีเวลาส่งอย่างน้อย 1 รอบ');
  }
  if (b.enabled != null) c.enabled = !!b.enabled;
  if (b.auto != null) c.auto = !!b.auto;
  if (b.nbAuto != null) c.nbAuto = !!b.nbAuto;
  if (b.days) {
    c.days = (b.days || []).map(String).filter(function (x) { return x === 'today' || x === 'tomorrow'; });
    if (!c.days.length) throw new Error('ต้องเลือกบิลอย่างน้อย 1 วัน');
  }
  if (b.exclude) {   // [รหัส] หรือ [{id, name}] — เก็บชื่อ/เวลาเพิ่มเดิมไว้
    var old = {}; c.exclude.forEach(function (e) { old[e.id] = e; });
    var names = b.excludeNames || {}, now = oosNow_(), seen = {};
    c.exclude = (b.exclude || []).map(function (x) {
      var id = String(x && x.id || x).replace(/\D/g, ''); if (!id || seen[id]) return null; seen[id] = 1;
      var o = old[id] || {};
      return { id: id, name: String((x && x.name) || names[id] || o.name || ''), at: o.at || (now + (b.by ? ' · ' + b.by : '')) };
    }).filter(Boolean);
  }
  oosCfgWrite_(c, b.by);
  var p = oosProps_();   // สำรองไว้ใน Script Properties ด้วย
  p.setProperty('OOS_TIMES', c.times.join(',')); p.setProperty('OOS_ENABLED', c.enabled ? '1' : '0');
  p.setProperty('OOS_AUTO', c.auto ? '1' : '0'); p.setProperty('OOS_DAYS', c.days.join(','));
  p.setProperty('OOS_NB_AUTO', c.nbAuto === false ? '0' : '1');
  p.setProperty('OOS_EXCLUDE', c.exclude.map(function (e) { return e.id; }).join(','));
  if (!oosTriggerOk_()) oosInstallTrigger_();
  return oosState_({});
}

/** trigger ทุก 10 นาที — ถึงเวลารอบไหนแล้วยังไม่ได้ส่งวันนี้ ก็ส่งรอบนั้น (ไม่ไล่ส่งย้อนเกิน 2 ชม.) */
function oosTick() {
  var p = oosProps_();
  if (!oosCfg_().enabled) return;
  var now = new Date();
  var today = Utilities.formatDate(now, OOS_TZ, 'yyyy-MM-dd');
  var hm = Utilities.formatDate(now, OOS_TZ, 'HH:mm');
  var nowMin = oosMin_(hm);
  var slots = oosTimes_();
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i], sm = oosMin_(s);
    if (nowMin < sm || nowMin - sm > 120) continue;
    var doneKey = 'OOS_DONE_' + today + '_' + s;
    if (p.getProperty(doneKey)) continue;
    // v1.13: เตรียมรายการเองจาก Check Out.xlsx ก่อนส่ง (ไม่ต้องมีคนเปิดแอปกดบันทึก) · ปิดได้ด้วย OOS_AUTO=0
    var auto = null;
    if (oosCfg_().auto) {
      try { auto = oosAutoQueue_(false); } catch (e) { auto = { error: String(e && e.message || e) }; }
    }
    var r = oosSendPending_({ round: 'รอบ ' + s });
    if (auto) { r.auto = auto; p.setProperty('OOS_LAST', JSON.stringify(r)); }
    // v1.30: รอบสุดท้ายของวัน → ใบจองไม่มีบิลที่จัดรถส่งวันนี้ ส่ง LINE ให้เอง (ปิดได้ที่แถว "ส่งใบจองไม่มีบิล")
    if (!r.timedOut && i === slots.length - 1 && oosCfg_().nbAuto !== false) {
      try { r.nobill = oosAutoNoBill_({ round: 'รอบ ' + s }); } catch (e) { r.nobill = { error: String(e && e.message || e) }; }
      p.setProperty('OOS_LAST', JSON.stringify(r));
    }
    if (!r.timedOut) p.setProperty(doneKey, hm);
    oosCleanDoneKeys_(today);
    return;
  }
}

function oosMin_(hm) { var a = hm.split(':'); return (+a[0]) * 60 + (+a[1]); }

function oosCleanDoneKeys_(today) {
  var p = oosProps_(), all = p.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('OOS_DONE_') === 0 && k.slice(9, 19) < today) p.deleteProperty(k);
  });
}

/* ───────────── ชีทคิว (ไฟล์แยก) ───────────── */
var oosQueueSh_ = null;
function oosQueueSheet_() {
  if (oosQueueSh_) return oosQueueSh_;
  var p = oosProps_(), id = p.getProperty('OOS_QUEUE_ID'), ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('Rattana แจ้งสินค้าขาด – คิวส่ง LINE');
    p.setProperty('OOS_QUEUE_ID', ss.getId());
  }
  var sh = ss.getSheetByName(OOS_QUEUE);
  if (!sh) { sh = ss.getSheets()[0]; sh.setName(OOS_QUEUE); }
  if (String(sh.getRange(1, 1).getValue()) !== 'id') {
    sh.getRange('A:Q').setNumberFormat('@');   // เก็บเป็นข้อความทั้งหมด กัน Sheets แปลงวันที่/รหัสร้าน
    sh.getRange(1, 1, 1, OOS_HEAD.length).setValues([OOS_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  if (String(sh.getRange(1, OOS_HEAD.length).getValue()) !== OOS_HEAD[OOS_HEAD.length - 1]) {   // ชีทรุ่นเก่ายังไม่มีคอลัมน์ใหม่
    sh.getRange(1, OOS_HEAD.length).setValue(OOS_HEAD[OOS_HEAD.length - 1]).setFontWeight('bold');
    sh.getRange(1, OOS_HEAD.length, sh.getMaxRows(), 1).setNumberFormat('@');
  }
  oosQueueSh_ = sh;
  return sh;
}

function oosReadQueue_() {
  var sh = oosQueueSheet_();
  var n = sh.getLastRow() - 1;
  if (n < 1) return { sh: sh, rows: [] };
  var vals = sh.getRange(2, 1, n, OOS_HEAD.length).getDisplayValues();
  return { sh: sh, rows: vals.map(function (r, i) { return { row: i + 2, v: r }; }) };
}

function oosRowObj_(r) {
  var o = { row: r.row };
  OOS_HEAD.forEach(function (h, i) { o[h] = r.v[i]; });
  return {
    id: o.id, date: o['วันส่ง'], cusId: o['รหัสร้านค้า'], cusName: o['ชื่อร้านค้า'], wh: o['คลัง'],
    bills: o['บิล'], sale: o['เซลล์ผู้ดูแล'], short: o['สินค้าขาด'], add: o['สินค้าเพิ่ม'],
    status: o['สถานะ'], uids: o['UID ที่ส่ง'], sentAt: o['เวลาส่ง'], round: o['รอบ'],
    result: o['ผลลัพธ์'], by: o['บันทึกโดย'], updated: o['อัปเดต'], orders: o['ออเดอร์'], prev: o['ส่งก่อนหน้า']
  };
}

function oosNow_() { return Utilities.formatDate(new Date(), OOS_TZ, 'yyyy-MM-dd HH:mm:ss'); }
function oosToday_() { return Utilities.formatDate(new Date(), OOS_TZ, 'yyyy-MM-dd'); }

function oosHash_(it) {
  var raw = [it.bills, it.sale, it.short, it.add, it.orders || ''].join('|');
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, raw, Utilities.Charset.UTF_8));
}

/** บันทึกเข้าคิว — คีย์ = วันส่ง|รหัสร้าน · ส่งแล้วและเนื้อหาเหมือนเดิม = ไม่ส่งซ้ำ · เนื้อหาเปลี่ยน = กลับเป็นรอส่ง */
function oosSave_(b) {
  var date = String(b.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('วันส่งไม่ถูกต้อง');
  var items = b.items || [];
  if (!items.length) throw new Error('ไม่มีร้านที่จะบันทึก');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var q = oosReadQueue_(), sh = q.sh, idx = {};
    q.rows.forEach(function (r) { idx[r.v[0]] = r; });
    var sentBy = oosSentByCus_(q.rows);   // v1.21: ร้านที่ส่งแล้ว → กันส่งซ้ำตามเลขบิล
    var now = oosNow_(), by = String(b.by || ''), added = 0, changed = 0, same = 0, kept = 0, appends = [], excl = oosExclude_();
    items.forEach(function (it) {
      var cusId = String(it.cusId || '').trim();
      if (!cusId || excl.indexOf(cusId) >= 0) return;
      var id = date + '|' + cusId;
      var h = oosHash_(it);
      var rowVals = [id, date, cusId, String(it.cusName || ''), String(it.wh || ''), String(it.bills || ''),
        String(it.sale || ''), String(it.short || '-'), String(it.add || '-')];
      var ex = idx[id];
      if (!ex) {
        // v1.21: วันที่บิลถูกแก้ (คีย์วันที่เปลี่ยน) แต่เลขบิลเดิมเคยส่งแล้ว + สินค้าตรงกัน = ไม่ส่งซ้ำ · สินค้าไม่ตรง = ส่งใหม่
        var prev = oosSentByBill_(sentBy[cusId], it.bills);
        if (prev && oosSameItems_(prev.canon, it)) { same++; return; }
        // v1.22: เลขบิลเคยส่งแล้วแต่สินค้าเปลี่ยน → จำของที่ส่งไปแล้ว ไว้ส่งเฉพาะรายการที่เปลี่ยน
        appends.push(rowVals.concat([OOS_ST.WAIT, '', '', '', '', by, now, h, String(it.orders || ''),
          prev ? JSON.stringify({ s: prev.short, a: prev.add }) : '']));
        added++;
        return;
      }
      var st = ex.v[OOS_C['สถานะ']];
      if (b.auto) {   // อัตโนมัติ: ไม่ทับร้านที่มีคนกดยกเลิก · เทียบเฉพาะรายการสินค้า (ไม่สนลำดับ/บิลที่เพิ่ม) กันส่งซ้ำ
        if (st === OOS_ST.CANCEL) { kept++; return; }
        if (oosSameItems_(oosCanon_(ex.v[OOS_C['สินค้าขาด']], ex.v[OOS_C['สินค้าเพิ่ม']]), it)) { same++; return; }
      }
      if (ex.v[OOS_C.hash] === h && st !== OOS_ST.CANCEL) { same++; return; }
      // v1.27: ส่งแล้ว + สินค้าเหมือนเดิม (ต่างแค่เลขออเดอร์/บิล/เซลล์) = ไม่ดึงกลับเป็นรอส่ง
      if (st === OOS_ST.SENT && oosSameItems_(oosCanon_(ex.v[OOS_C['สินค้าขาด']], ex.v[OOS_C['สินค้าเพิ่ม']]), it)) { same++; return; }
      // v1.22: ส่งไปแล้ว → จำรายการที่ส่ง (ส่งก่อนหน้า) · ยังไม่ได้ส่ง → คงค่าเดิมไว้ (ของที่ร้านได้รับจริงครั้งล่าสุด)
      var prevSent = st === OOS_ST.SENT ? JSON.stringify({ s: ex.v[OOS_C['สินค้าขาด']], a: ex.v[OOS_C['สินค้าเพิ่ม']] }) : (ex.v[OOS_C['ส่งก่อนหน้า']] || '');
      var full = rowVals.concat([OOS_ST.WAIT, ex.v[OOS_C['UID ที่ส่ง']], ex.v[OOS_C['เวลาส่ง']],
        ex.v[OOS_C['รอบ']], st === OOS_ST.SENT ? 'แก้ไขหลังส่ง — รอส่งเฉพาะที่เปลี่ยน' : '', by, now, h, String(it.orders || ''), prevSent]);
      sh.getRange(ex.row, 1, 1, OOS_HEAD.length).setValues([full]);
      changed++;
    });
    if (appends.length) {
      var start = sh.getLastRow() + 1;
      sh.getRange(start, 1, appends.length, OOS_HEAD.length).setNumberFormat('@').setValues(appends);
    }
    return { added: added, changed: changed, same: same, kept: kept };
  } finally { lock.releaseLock(); }
}

/** v1.23: รายการเหมือนเดิม — เทียบทั้งแบบใหม่ (แยกของแถม) และแบบเดิม (short0/add0 = ซื้อ+แถมรวม) กันส่งซ้ำร้านที่ได้ข้อความแบบเดิมไปแล้ว */
function oosSameItems_(canon, it) {
  return canon === oosCanon_(it.short, it.add) || (it.short0 != null && canon === oosCanon_(it.short0, it.add0));
}
/** รายการสินค้าแบบไม่สนลำดับบรรทัด — "🔴A 1\n🔴B 2" กับ "🔴B 2\n🔴A 1" = เหมือนกัน */
function oosCanon_(short, add) {
  var f = function (t) { return String(t || '-').split('\n').map(function (x) { return x.trim(); }).filter(String).sort().join('\n'); };
  return f(short) + '||' + f(add);
}

/** v1.21: เลขบิลจากช่อง "บิล" (คั่นด้วย , หรือเว้นวรรค) */
function oosBillList_(t) {
  return String(t || '').split(/[,\s]+/).map(function (x) { return x.trim(); }).filter(function (x) { return x && x !== '-'; });
}
/** v1.21: รหัสร้าน → แถวที่ส่งแล้ว [{bills, canon, at}] */
function oosSentByCus_(rows) {
  var m = {};
  rows.forEach(function (r) {
    if (r.v[OOS_C['สถานะ']] !== OOS_ST.SENT) return;
    var c = String(r.v[OOS_C['รหัสร้านค้า']] || '').trim();
    (m[c] = m[c] || []).push({ bills: oosBillList_(r.v[OOS_C['บิล']]), short: r.v[OOS_C['สินค้าขาด']], add: r.v[OOS_C['สินค้าเพิ่ม']],
      canon: oosCanon_(r.v[OOS_C['สินค้าขาด']], r.v[OOS_C['สินค้าเพิ่ม']]), at: r.row });
  });
  return m;
}
/** v1.21: แถวที่ส่งแล้วล่าสุด (แถวล่างสุด) ที่มีเลขบิลซ้ำกับรอบนี้อย่างน้อย 1 ใบ · ไม่มี = null */
function oosSentByBill_(list, bills) {
  var mine = oosBillList_(bills), best = null;
  if (!list || !mine.length) return null;
  list.forEach(function (p) {
    if (!p.bills.some(function (b) { return mine.indexOf(b) >= 0; })) return;
    if (!best || p.at > best.at) best = p;
  });
  return best;
}

function oosSetStatus_(ids, status) {
  if (!ids.length) throw new Error('ไม่ได้เลือกรายการ');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var q = oosReadQueue_(), set = {}, n = 0, now = oosNow_();
    ids.forEach(function (id) { set[id] = 1; });
    q.rows.forEach(function (r) {
      if (!set[r.v[0]]) return;
      q.sh.getRange(r.row, OOS_C['สถานะ'] + 1).setValue(status);
      q.sh.getRange(r.row, OOS_C['อัปเดต'] + 1).setValue(now);
      n++;
    });
    return { updated: n };
  } finally { lock.releaseLock(); }
}

/* ───────────── UID ───────────── */
function oosUidMap_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('UID');
  var map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  var vals = sh.getRange(1, 1, sh.getLastRow(), Math.max(3, sh.getLastColumn())).getDisplayValues();
  var head = vals[0].map(function (s) { return String(s).trim(); });
  var cU = head.indexOf('User ID'), cC = head.indexOf('รหัสร้านค้า');
  if (cU < 0) cU = 0;
  if (cC < 0) cC = 1;
  for (var i = 1; i < vals.length; i++) {
    var uid = String(vals[i][cU] || '').trim(), cus = String(vals[i][cC] || '').trim();
    if (!/^U[0-9a-f]{32}$/i.test(uid) || !cus) continue;
    (map[cus] = map[cus] || []);
    if (map[cus].indexOf(uid) < 0) map[cus].push(uid);
  }
  return map;
}

/* ───────────── สถานะให้แอป ───────────── */
function oosState_(b) {
  var p = oosProps_();
  var from = String(b.from || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    from = Utilities.formatDate(new Date(Date.now() - 7 * 864e5), OOS_TZ, 'yyyy-MM-dd');
  }
  var queue = oosReadQueue_().rows.map(oosRowObj_).filter(function (o) { return o.date >= from; });
  var uidMap = oosUidMap_(), uidCount = {};
  Object.keys(uidMap).forEach(function (k) { uidCount[k] = uidMap[k].length; });
  var last = null;
  try { last = JSON.parse(p.getProperty('OOS_LAST') || 'null'); } catch (e) {}
  var today = oosToday_(), done = {};
  oosTimes_().forEach(function (s) { done[s] = p.getProperty('OOS_DONE_' + today + '_' + s) || ''; });
  return {
    times: oosTimes_(), enabled: oosCfg_().enabled, auto: oosCfg_().auto, nbAuto: oosCfg_().nbAuto !== false, days: oosDays_(), exclude: oosExclude_(), excludeInfo: oosCfg_().exclude, cfgUrl: oosQueueSheet_().getParent().getUrl() + '#gid=' + (oosCfgSheet_() ? oosCfgSheet_().getSheetId() : ''), triggerOk: oosTriggerOk_(),
    last: last, doneToday: done, queue: queue, uidCount: uidCount, now: oosNow_(),
    queueUrl: oosQueueSheet_().getParent().getUrl()
  };
}

/* ───────────── ส่ง ───────────── */
/**
 * ส่งรายการที่ยังไม่ได้ส่ง (รอส่ง / ไม่มี UID / ล้มเหลว) ที่วันส่ง >= วันนี้
 * opt.ids = ส่งเฉพาะ id ที่เลือก (ไม่สนวันส่ง)
 */
function oosSendPending_(opt) {
  opt = opt || {};
  var t0 = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { busy: true, sent: 0 };
  var res = { sent: 0, failed: 0, noUid: 0, skipped: 0, timedOut: false, round: opt.round || '' };
  try {
    var q = oosReadQueue_(), sh = q.sh, today = oosToday_(), uidMap = oosUidMap_();
    var only = null;
    if (opt.ids && opt.ids.length) { only = {}; opt.ids.forEach(function (id) { only[id] = 1; }); }
    for (var i = 0; i < q.rows.length; i++) {
      var r = q.rows[i], o = oosRowObj_(r);
      if (only) { if (!only[o.id]) continue; }
      else if (o.date < today) continue;
      if (o.status === OOS_ST.SENT || o.status === OOS_ST.CANCEL) { if (!only || o.status === OOS_ST.CANCEL) continue; }
      if (Date.now() - t0 > OOS_MAX_MS) { res.timedOut = true; break; }

      var uids = uidMap[o.cusId] || [];
      var now = oosNow_(), status, result;
      var od = oosDeltaObj_(o);   // v1.22: เคยส่งแล้ว → ส่งเฉพาะรายการที่เปลี่ยน
      if (od && od.empty) {
        status = OOS_ST.SENT; result = 'ไม่มีรายการใหม่หรือเปลี่ยน — ไม่ต้องส่งซ้ำ'; res.skipped++;
        sh.getRange(r.row, OOS_C['สถานะ'] + 1, 1, 5).setValues([[status, o.uids, o.sentAt, opt.round || '', result]]);
        sh.getRange(r.row, OOS_C['อัปเดต'] + 1).setValue(now);
        continue;
      }
      if (!uids.length) {
        status = OOS_ST.NOUID; result = 'ไม่พบ User ID ของร้านในแท็บ UID'; res.noUid++;
      } else {
        var okN = 0, errs = [];
        uids.forEach(function (uid) {
          var rr = oosPush_(uid, od || o);
          if (rr.ok) okN++; else errs.push(uid.slice(0, 8) + '…: ' + rr.error);
        });
        if (okN) {
          status = OOS_ST.SENT; result = 'ส่งสำเร็จ ' + okN + '/' + uids.length + (errs.length ? ' · ' + errs.join(' | ') : '');
          res.sent++;
        } else {
          status = OOS_ST.FAIL; result = errs.join(' | ').slice(0, 450); res.failed++;
        }
      }
      sh.getRange(r.row, OOS_C['สถานะ'] + 1, 1, 5).setValues([[status, uids.join(' '),
        status === OOS_ST.SENT ? now : o.sentAt, opt.round || '', result]]);
      sh.getRange(r.row, OOS_C['อัปเดต'] + 1).setValue(now);
    }
  } finally { lock.releaseLock(); }
  res.at = oosNow_();
  oosProps_().setProperty('OOS_LAST', JSON.stringify(res));
  return res;
}

/**
 * v1.29: ใบจองไม่มีบิล (ใบจองที่ไม่มีบิลไหนอ้างถึง) — หลังบ้านกดส่งเองทีละใบจากแอป ไม่มีรอบอัตโนมัติ
 * แถวคิวแยก id = วันส่ง|รหัสร้าน|เลขใบจอง (ไม่ชนแถวบิลปกติ วันส่ง|รหัสร้าน) · ใบจองนี้ส่งแล้ว = ไม่ส่งซ้ำ
 */
var OOS_NB_ROW = 'ส่งใบจองไม่มีบิล', oosLastCompute_ = null;
var OOS_KD_SHEET = '1OvXga8M0XuUEMYqWPj_AIcBHTEI_vA_WXXNJpqUk0aQ';   // ไฟล์จัดรถ (แอปจัดคิวรถ) แท็บ Keepdata
/** v1.30: เลขใบจอง → วันที่จัดรถส่ง (ล่าสุด) จากไฟล์จัดรถ · = loadKeepdata ของแอป v1.74 */
function oosKeepdataMap_() {
  var res = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + OOS_KD_SHEET + '/gviz/tq?tqx=out:csv&headers=1&sheet=Keepdata',
    { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  if (res.getResponseCode() !== 200) throw new Error('อ่านไฟล์จัดรถไม่ได้ (' + res.getResponseCode() + ')');
  var v = Utilities.parseCsv(res.getContentText()), h = (v[0] || []).map(function (x) { return String(x).trim(); });
  var cR = h.indexOf('เลขบิล'), cD = h.indexOf('วันที่ส่ง');
  if (cR < 0 || cD < 0) throw new Error('ไฟล์จัดรถไม่มีคอลัมน์ เลขบิล / วันที่ส่ง');
  var map = {};
  v.slice(1).forEach(function (r) {
    var ref = oosNorm_(r[cR]), m = String(r[cD] || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!ref || !m) return;
    var d = m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
    if (!map[ref] || d > map[ref]) map[ref] = d;   // จัดหลายวัน = เอาวันล่าสุด
  });
  return map;
}
/** v1.30: รอบสุดท้าย — ใบจองไม่มีบิล + จัดรถส่งวันนี้ (ไฟล์จัดรถ) → ส่ง LINE ร้านที่มี UID ผ่าน oosSendNoBill_ (ส่งแล้วไม่ส่งซ้ำ) */
function oosAutoNoBill_(opt) {
  opt = opt || {};
  var t0 = Date.now(), today = oosToday_();
  var c = oosLastCompute_;
  if (!c || !c.noBill) { var pk = oosOrderPack_(oosXlsxFile_(OOS_ORDER_FILE).getBlob()); c = oosCompute_(pk.bk, pk.ds, pk.is); }
  var kd = oosKeepdataMap_(), excl = oosExclude_(), uidMap = oosUidMap_();
  var out = { date: today, found: 0, sent: 0, already: 0, noUid: 0, failed: 0, refs: [] };
  c.noBill.forEach(function (nb) {
    if (kd[nb.ref] !== today || excl.indexOf(nb.cusId) >= 0) return;
    out.found++;
    if (!(uidMap[nb.cusId] || []).length) { out.noUid++; return; }
    if (Date.now() - t0 > OOS_MAX_MS) { out.timedOut = true; return; }
    var short = nb.prodK.filter(function (p) { return nb.prods[p] > 0; }).sort(function (a, b) { return a.localeCompare(b, 'th'); })
      .map(function (p) { return '🔴' + p + ' ' + oosQtyText_(c.units, p, nb.prods[p]); }).join('\n');
    if (!short) return;
    try {
      var r = oosSendNoBill_({ by: 'อัตโนมัติ', round: opt.round || '', item: { ref: nb.ref, date: today, cusId: nb.cusId, cusName: nb.cusName, wh: nb.wh, sale: nb.sale, orders: nb.orders.join(', '), short: short } });
      if (r.already) out.already++; else if (r.noUid) out.noUid++; else if (r.sent) { out.sent++; out.refs.push(nb.ref); } else out.failed++;
    } catch (e) { out.failed++; }
  });
  out.ms = Date.now() - t0;
  return out;
}
function oosSendNoBill_(b) {
  var it = b.item || {};
  var ref = String(it.ref || '').trim(), date = String(it.date || '').trim(), cusId = String(it.cusId || '').trim();
  if (!/^[A-Z]{2}\d+\/\d+$/.test(ref)) throw new Error('เลขใบจองไม่ถูกต้อง');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('วันส่งไม่ถูกต้อง');
  if (!cusId) throw new Error('ไม่มีรหัสร้าน');
  var short = String(it.short || '').trim();
  if (!short || short === '-') throw new Error('ใบจองนี้ไม่มีรายการสินค้า');
  if (oosExclude_().indexOf(cusId) >= 0) throw new Error('ร้านนี้อยู่ในรายการไม่ส่ง LINE');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var q = oosReadQueue_(), sh = q.sh, id = date + '|' + cusId + '|' + ref, ex = null;
    q.rows.forEach(function (r) { var p = String(r.v[0]).split('|'); if (p.length === 3 && p[1] === cusId && p[2] === ref) ex = r; });
    if (ex && ex.v[OOS_C['สถานะ']] === OOS_ST.SENT) return { already: true, sentAt: ex.v[OOS_C['เวลาส่ง']] };
    var uids = oosUidMap_()[cusId] || [];
    if (!uids.length) return { noUid: true };
    var o = {
      cusId: cusId, cusName: String(it.cusName || ''), date: date, bills: ref, sale: String(it.sale || ''), short: short, add: '-', orders: String(it.orders || ''),
      billLabel: 'เลขที่ใบจอง', shortNote: '* รายการตามใบจองนี้ไม่ได้จัดส่งในรอบนี้'
    };
    var okN = 0, errs = [];
    uids.forEach(function (uid) { var rr = oosPush_(uid, o); if (rr.ok) okN++; else errs.push(uid.slice(0, 8) + '…: ' + rr.error); });
    var now = oosNow_(), status = okN ? OOS_ST.SENT : OOS_ST.FAIL;
    var result = okN ? 'ใบจองไม่มีบิล · ส่งสำเร็จ ' + okN + '/' + uids.length + (errs.length ? ' · ' + errs.join(' | ') : '') : errs.join(' | ').slice(0, 450);
    var vals = [id, date, cusId, o.cusName, String(it.wh || ''), ref, o.sale, short, '-', status, uids.join(' '), okN ? now : '',
      'ใบจองไม่มีบิล' + (b.round ? ' · ' + b.round : ''), result, String(b.by || ''), now, '', o.orders, ''];
    if (ex) sh.getRange(ex.row, 1, 1, OOS_HEAD.length).setValues([vals]);
    else sh.getRange(sh.getLastRow() + 1, 1, 1, OOS_HEAD.length).setNumberFormat('@').setValues([vals]);
    return { sent: okN ? 1 : 0, failed: okN ? 0 : 1, uids: uids.length, okN: okN, error: okN ? '' : result, at: now };
  } finally { lock.releaseLock(); }
}

function oosThaiDate_(iso) {
  var a = String(iso).split('-');
  return a.length === 3 ? (+a[2]) + '/' + (+a[1]) + '/' + a[0] : iso;
}

function oosPush_(uid, o) {
  var msg = { type: 'flex', altText: ((o.update ? 'อัปเดตสินค้าขาด · ร้าน ' : 'แจ้งสินค้าขาด · ร้าน ') + o.cusName).slice(0, 380), contents: oosFlex_(o) };
  var payload = { to: uid, messages: [msg] };
  try {
    var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + CHANNEL_ACCESS_TOKEN },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    if (code === 200) {
      try { rtnForwardCards_(uid, payload.messages, res); } catch (e) {}
      return { ok: true };
    }
    var m = res.getContentText();
    try { m = JSON.parse(m).message || m; } catch (e) {}
    return { ok: false, error: code + ' ' + String(m).slice(0, 150) };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err).slice(0, 150) };
  }
}

function oosTestSend_(b) {
  var uid = String(b.uid || '').trim();
  if (!/^U[0-9a-f]{32}$/i.test(uid)) throw new Error('User ID ไม่ถูกต้อง');
  var it = b.item || {};
  var r = oosPush_(uid, {
    cusId: it.cusId || '0000000000', cusName: it.cusName || 'ร้านทดสอบ', date: it.date || oosToday_(),
    bills: it.bills || 'DC000000/00000', sale: it.sale || '-', short: it.short || '🔴ทดสอบ 1 ลังx12(CS)', add: it.add || '-', orders: it.orders || ''
  });
  if (!r.ok) throw new Error(r.error);
  return { sent: 1 };
}

/* ───────────── ไฟล์ Excel ต้นฉบับ (Power Query จาก SQL) ───────────── */
var OOS_XLSX_FOLDER = '1CFKu6FnpGxa35bYf6s-hUbK_apTmeunp';   // โฟลเดอร์ "Order scanner"
var OOS_XLSX_NAME = 'สินค้าขาด ส่งไลน์.xlsx';
// ไฟล์ที่แอปขอได้ (กันขออ่านไฟล์อื่นในโฟลเดอร์) — Check Out.xlsx = BVBK ใบจอง + DSDC บิล (task RefreshExcelSQL รีเฟรชทุก 1 ชม.)
var OOS_XLSX_ALLOW = [OOS_XLSX_NAME, 'Check Out.xlsx'];

function oosXlsxFile_(name) {
  name = name || OOS_XLSX_NAME;
  if (OOS_XLSX_ALLOW.indexOf(name) < 0) throw new Error('ไม่อนุญาตให้อ่านไฟล์ ' + name);
  var it = DriveApp.getFolderById(OOS_XLSX_FOLDER).getFilesByName(name), best = null;
  while (it.hasNext()) {
    var f = it.next();
    if (!best || f.getLastUpdated() > best.getLastUpdated()) best = f;
  }
  if (!best) throw new Error('ไม่พบไฟล์ ' + name + ' ในโฟลเดอร์ Order scanner');
  return best;
}

/**
 * ส่งไฟล์เป็นท่อน — Check Out.xlsx ~2.9MB (base64 ~3.9MB) ส่งก้อนเดียว/หลายก้อนใหญ่ Google ตอบ 404 เป็นช่วง ๆ
 * v1.12 pack: แกะ xlsx ในหลังบ้าน (Utilities.unzip + อ่าน XML) เอาเฉพาะ 11 คอลัมน์ที่แอปใช้ ของแท็บ BVBK + DSDC
 *   → JSON → gzip → base64 (~0.8MB เล็กลง ~5 เท่า) · แอปไม่ต้องแกะ Excel เอง
 * xlsxMeta: ทำครั้งเดียวต่อไฟล์เวอร์ชัน → แบ่งท่อนละ 90,000 ตัว (CacheService รับ ≤100KB/ค่า) เก็บ 6 ชม.
 *           คีย์ = id ไฟล์ + เวลาแก้ล่าสุด → ไฟล์ไม่เปลี่ยน = ใช้แคชเดิม · oosTick อุ่นแคชไว้ก่อนทุก 10 นาที
 * xlsxPart: ส่งท่อน [from, to) จากแคช
 */
var OOS_PART = 90000;
var OOS_ORDER_FILE = 'Check Out.xlsx';
var OOS_ORDER_COLS = ['DI_DATE', 'DI_REF', 'AR_CODE', 'AR_NAME', 'SLMN_NAME', 'WL_CODE', 'SKU_NAME', 'TRD_UTQNAME', 'TRD_QTY', 'TRD_Q_FREE', 'DI_REMARK'];
var OOS_IS_COLS = ['SKU_NAME', 'TRD_UTQNAME', 'TRD_QTY', 'TRD_Q_FREE', 'DI_REMARK', 'TRD_REFER_REF'];   // v1.24 แท็บ IS (ใบลดหนี้)
var OOS_IS_SHORT = 'สินค้าขาดจากสต็อก';
function oosXlsxMeta_(name, pack) {
  pack = !!pack && name === OOS_ORDER_FILE;
  var f = oosXlsxFile_(name);
  var upd = f.getLastUpdated();
  var key = (pack ? 'q_' : 'x_') + f.getId().slice(-12) + '_' + upd.getTime();
  var cache = CacheService.getScriptCache();
  var n = +(cache.get(key + '_n') || 0);
  if (!n) {
    var b64 = pack
      ? Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(oosOrderPack_(f.getBlob())), 'application/json', 'o.json')).getBytes())
      : Utilities.base64Encode(f.getBlob().getBytes());
    n = Math.ceil(b64.length / OOS_PART);
    var all = {};
    for (var i = 0; i < n; i++) all[key + '_' + i] = b64.slice(i * OOS_PART, (i + 1) * OOS_PART);
    var ks = Object.keys(all);
    for (var j = 0; j < ks.length; j += 20) {          // putAll ทีละ 20 ท่อน
      var sub = {}; ks.slice(j, j + 20).forEach(function (k) { sub[k] = all[k]; });
      cache.putAll(sub, 21600);
    }
    cache.put(key + '_n', String(n), 21600);
  }
  return { name: f.getName(), updated: Utilities.formatDate(upd, OOS_TZ, 'yyyy-MM-dd HH:mm:ss'), key: key, n: n, pack: pack };
}
function oosXlsxPart_(key, from, to) {
  if (!/^[xpq]_[\w-]+_\d+$/.test(String(key || ''))) throw new Error('คีย์ไม่ถูกต้อง');
  from = Math.max(0, +from || 0); to = Math.max(from, +to || 0);
  var ks = []; for (var i = from; i < to; i++) ks.push(key + '_' + i);
  var got = CacheService.getScriptCache().getAll(ks);
  var parts = ks.map(function (k) { return got[k]; });
  if (parts.some(function (p) { return p == null; })) throw new Error('แคชหมดอายุ — โหลดใหม่');
  return { from: from, data: parts.join('') };
}

/** ข้อความใน XML ของ xlsx → ตัวจริง (entity + _xHHHH_ แบบ Excel เช่น _x000D_) */
function oosXmlText_(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (m, d) { return String.fromCharCode(+d); })
    .replace(/&amp;/g, '&')
    .replace(/_x([0-9A-Fa-f]{4})_/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
}
/** แกะ Check Out.xlsx → { bk: [[หัว...], [แถว...]], ds: [...] } เฉพาะ OOS_ORDER_COLS (ค่าเป็นข้อความทั้งหมด เหมือน SheetJS raw) */
function oosOrderPack_(blob) {
  var by = {};
  Utilities.unzip(blob.setContentType('application/zip')).forEach(function (b) { by[b.getName()] = b; });
  var txt = function (p) { if (!by[p]) throw new Error('ไฟล์ Excel ไม่ครบ (' + p + ')'); return by[p].getDataAsString('UTF-8'); };
  var rel = {};
  txt('xl/_rels/workbook.xml.rels').replace(/<Relationship\b[^>]*>/g, function (t) {
    var id = (t.match(/\bId="([^"]+)"/) || [])[1], tg = (t.match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && tg) rel[id] = tg.charAt(0) === '/' ? tg.slice(1) : 'xl/' + tg;
    return t;
  });
  var sheetPath = {};
  txt('xl/workbook.xml').replace(/<sheet\b[^>]*>/g, function (t) {
    var nm = (t.match(/\bname="([^"]+)"/) || [])[1], id = (t.match(/\br:id="([^"]+)"/) || [])[1];
    if (nm && id) sheetPath[oosXmlText_(nm)] = rel[id];
    return t;
  });
  var S = [];
  if (by['xl/sharedStrings.xml']) {
    var ss = txt('xl/sharedStrings.xml'), re = /<si>([\s\S]*?)<\/si>/g, m;
    while ((m = re.exec(ss))) {
      var t = '', r2 = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, mm;
      while ((mm = r2.exec(m[1]))) t += mm[1];
      S.push(oosXmlText_(t));
    }
  }
  var sheet = function (name, COLS, optional) {
    COLS = COLS || OOS_ORDER_COLS;
    if (!sheetPath[name]) { if (optional) return null; throw new Error('ไม่พบแท็บ ' + name + ' ใน ' + OOS_ORDER_FILE); }
    var x = txt(sheetPath[name]), rows = [], want = null;
    var rre = /<row\b[^>]*>([\s\S]*?)<\/row>/g, rm;
    while ((rm = rre.exec(x))) {
      var cells = {}, cre = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, cm;
      while ((cm = cre.exec(rm[1]))) {
        var a = cm[1], col = (a.match(/\br="([A-Z]+)/) || [])[1];
        if (!col) continue;
        var inner = cm[2] || '', tt = (a.match(/\bt="(\w+)"/) || [])[1], v;
        if (tt === 'inlineStr') v = oosXmlText_((inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/) || [])[1] || '');
        else {
          var vv = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          v = vv == null ? '' : tt === 's' ? (S[+vv] || '') : oosXmlText_(vv);
        }
        cells[col] = v;
      }
      if (!want) {   // แถวแรก = หัวคอลัมน์
        want = COLS.map(function (k) {
          for (var c in cells) if (String(cells[c]).replace(/\s+/g, ' ').trim().toUpperCase() === k) return c;
          throw new Error('ไม่พบคอลัมน์ ' + k + ' ในแท็บ ' + name);
        });
        rows.push(COLS.slice());
        continue;
      }
      rows.push(want.map(function (c) { return cells[c] == null ? '' : cells[c]; }));
    }
    return rows;
  };
  var is = null;
  try { is = sheet('IS', OOS_IS_COLS, true); } catch (e) { is = null; }   // IS ไม่มี/หัวคอลัมน์ไม่ครบ = ไม่หัก
  return { bk: sheet('BVBK'), ds: sheet('DSDC'), is: is };
}

/** ส่งไฟล์ .xlsx ทั้งไฟล์ (base64) ให้แอปแกะเองด้วย SheetJS — ตัวเก่า (ไฟล์เล็ก) */
function oosXlsx_(name) {
  var f = oosXlsxFile_(name);
  return {
    name: f.getName(),
    updated: Utilities.formatDate(f.getLastUpdated(), OOS_TZ, 'yyyy-MM-dd HH:mm:ss'),
    b64: Utilities.base64Encode(f.getBlob().getBytes())
  };
}

/* ───────────── v1.13 ส่งอัตโนมัติทั้งหมด (หลังบ้านเตรียมรายการเอง) ─────────────
 * ถึงรอบส่ง → อ่าน Check Out.xlsx (BVBK ใบจอง + DSDC บิล) → เทียบแบบเดียวกับแอป (computeFromOrder / buildStores)
 * → v1.15: บิล "วันนี้ + พรุ่งนี้" (วันละคิวแยก · คีย์ วันส่ง|ร้าน) → เอาเฉพาะร้านที่มี UID และไม่ใช่ "บิลหลายวัน" → บันทึกเข้าคิว → ส่ง
 *   บิลวันก่อนหน้าไม่ส่ง (user สั่ง 2 ต.ค. 2569)
 * ร้านที่ส่งแล้วรายการเหมือนเดิม = ไม่ส่งซ้ำ · รายการเปลี่ยน = ส่งใหม่ · ร้านที่กดยกเลิก = ไม่แตะ
 * ⚠ ตรรกะต้องตรงกับแอป (rattana-oos-line.html: computeFromOrder / buildStores / qtyText) — แก้ที่หนึ่งต้องแก้อีกที่ */
function oosAutoQueue_(dry) {
  var t0 = Date.now();
  var pk = oosOrderPack_(oosXlsxFile_(OOS_ORDER_FILE).getBlob());
  var c = oosLastCompute_ = oosCompute_(pk.bk, pk.ds, pk.is);
  var today = oosToday_(), tmr = Utilities.formatDate(new Date(Date.now() + 864e5), OOS_TZ, 'yyyy-MM-dd');
  var has = {}; c.rows.forEach(function (r) { has[r.date] = 1; });
  var want = oosDays_(), excl = oosExclude_();
  var dates = [want.indexOf('today') >= 0 ? today : '', want.indexOf('tomorrow') >= 0 ? tmr : ''].filter(function (d) { return d && has[d]; });
  var out = { date: dates.join(','), total: 0, stores: 0, multi: 0, noUid: 0, added: 0, changed: 0, same: 0, kept: 0, days: [] };
  if (!dates.length) { out.note = 'ไม่มีบิลของวันนี้/พรุ่งนี้'; out.ms = Date.now() - t0; return out; }
  var uidMap = oosUidMap_();
  dates.forEach(function (date) {
    var all = oosBuildStores_(c.rows.filter(function (r) { return r.date === date; }), c.units);
    var pick = all.filter(function (s) { return (uidMap[s.cusId] || []).length && !s.multi && excl.indexOf(s.cusId) < 0; });
    var d = {
      date: date, total: all.length, stores: pick.length,
      multi: all.filter(function (s) { return s.multi; }).length,
      noUid: all.filter(function (s) { return !(uidMap[s.cusId] || []).length; }).length
    };
    if (dry) d.items = pick;
    else if (pick.length) {
      var r = oosSave_({ date: date, items: pick, by: 'อัตโนมัติ', auto: true });
      d.added = r.added; d.changed = r.changed; d.same = r.same; d.kept = r.kept;
    }
    ['total', 'stores', 'multi', 'noUid', 'added', 'changed', 'same', 'kept'].forEach(function (k) { out[k] += d[k] || 0; });
    out.days.push(d);
  });
  out.ms = Date.now() - t0;
  return out;
}
function oosNorm_(s) { return String(s == null ? '' : s).replace(/[​-‍﻿]/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim(); }
function oosNum_(s) { var n = parseFloat(String(s == null ? '' : s).replace(/,/g, '')); return isNaN(n) ? 0 : n; }
function oosUnitFactor_(u) { var m = String(u).match(/x(\d+)\(/); return m ? +m[1] : 1; }
function oosToIso_(s) {
  s = String(s || '').trim();
  var m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/), y;
  if (m) { y = +m[3]; if (y > 2400) y -= 543; return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2); }
  m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) { y = +m[1]; if (y > 2400) y -= 543; return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2); }
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 864e5).toISOString().slice(0, 10);
  return '';
}
/** = computeFromOrder ของแอป: จับกลุ่มใบจอง↔บิล (DI_REMARK ของบิลอ้าง BK/BV) → ส่วนต่างเป็นชิ้น (EA) ต่อสินค้า */
/** v1.27: เลขออเดอร์ ROO จาก DI_REMARK — แบบเดิม "billIdORD1791601606585-1" · ตั้งแต่ 12/10 "billId29965-1" / "billId34030-1,87836-1" · ตัดเลขท้าย -1 */
function oosOrderNos_(rm) {
  var m = String(rm || '').match(/billId\s*([0-9A-Za-z,\-\s]+?)(?:[\r\n]|$)/);
  var ids = m ? m[1].split(',').map(function (x) { return x.trim().replace(/-\d+$/, ''); }).filter(function (x) { return /^(ORD)?\d{3,}$/.test(x); }) : [];
  return ids.length ? ids : (String(rm || '').match(/ORD\d+/g) || []);
}
function oosCompute_(bkTab, dsTab, isTab) {
  var idx = function (head, k) {
    var i = head.map(function (h) { return oosNorm_(h).toUpperCase(); }).indexOf(k);
    if (i < 0) throw new Error('ไม่พบคอลัมน์ ' + k);
    return i;
  };
  var cols = function (t) {
    var o = {};
    ['DI_DATE', 'DI_REF', 'AR_CODE', 'AR_NAME', 'SLMN_NAME', 'WL_CODE', 'SKU_NAME', 'TRD_UTQNAME', 'TRD_QTY', 'TRD_Q_FREE', 'DI_REMARK']
      .forEach(function (k) { o[k] = idx(t[0], k); });
    return o;
  };
  var cb = cols(bkTab), cd = cols(dsTab);
  var P = {};
  var find = function (x) { while (P[x] !== x) { P[x] = P[P[x]]; x = P[x]; } return x; };
  var add = function (x) { if (!(x in P)) P[x] = x; };
  var uni = function (a, b) { a = find(a); b = find(b); if (a !== b) P[a] = b; };
  var units = {};
  // v1.23: ของซื้อกับของแถมนับแยกกัน (ของแถม = ชื่อสินค้า + " (แถม)")
  var line = function (r, c) {
    var prod = oosNorm_(r[c.SKU_NAME]), u = oosNorm_(r[c.TRD_UTQNAME]), f = oosUnitFactor_(u);
    (units[prod] = units[prod] || {})[f] = u;
    return [{ prod: prod, ea: oosNum_(r[c.TRD_QTY]) * f }, { prod: prod + OOS_FREE, ea: oosNum_(r[c.TRD_Q_FREE]) * f }];
  };
  var ds = [];
  dsTab.slice(1).forEach(function (r) {
    var refs = (String(r[cd.DI_REMARK]).match(/(?:BK|BV)\d+\/\d+/g) || []).filter(function (x, i, a) { return a.indexOf(x) === i; });
    if (!refs.length) return;
    refs.forEach(add); refs.slice(1).forEach(function (x) { uni(refs[0], x); });
    ds.push({ r: r, refs: refs, date: oosToIso_(r[cd.DI_DATE]), ref: oosNorm_(r[cd.DI_REF]) });
  });
  var bkHave = {}, G = {}, order = [], billG = {};
  var grp = function (k) {
    if (!G[k]) { G[k] = { bk: {}, ds: {}, bkK: [], dsK: [], dates: {}, dateK: [], missing: false, cus: '', name: '', sale: '', wh: '', orders: [] }; order.push(k); }
    return G[k];
  };
  var put = function (g, which, l) {
    var m = g[which], ks = g[which + 'K'];
    if (!(l.prod in m)) { m[l.prod] = 0; ks.push(l.prod); }
    m[l.prod] += l.ea;
  };
  bkTab.slice(1).forEach(function (r) {
    var ref = oosNorm_(r[cb.DI_REF]); if (!(ref in P)) return;
    bkHave[ref] = 1;
    var g = grp(find(ref)); line(r, cb).forEach(function (l) { put(g, 'bk', l); });
    g.cus = g.cus || oosNorm_(r[cb.AR_CODE]); g.name = g.name || oosNorm_(r[cb.AR_NAME]);
    if (/\(ROO\)/.test(r[cb.SLMN_NAME]))   // เฉพาะเซลล์ ROO
      oosOrderNos_(r[cb.DI_REMARK]).forEach(function (x) { if (g.orders.indexOf(x) < 0) g.orders.push(x); });
    g.sale = g.sale || oosNorm_(r[cb.SLMN_NAME]); g.wh = g.wh || oosNorm_(r[cb.WL_CODE]);
  });
  ds.forEach(function (d) {
    var g = grp(find(d.refs[0])); line(d.r, cd).forEach(function (l) { put(g, 'ds', l); });
    billG[d.ref] = g;
    if (!g.dates[d.date]) { g.dates[d.date] = []; g.dateK.push(d.date); }
    if (g.dates[d.date].indexOf(d.ref) < 0) g.dates[d.date].push(d.ref);
    if (d.refs.some(function (x) { return !bkHave[x]; })) g.missing = true;
    g.cus = g.cus || oosNorm_(d.r[cd.AR_CODE]); g.name = g.name || oosNorm_(d.r[cd.AR_NAME]);
    g.sale = g.sale || oosNorm_(d.r[cd.SLMN_NAME]); g.wh = g.wh || oosNorm_(d.r[cd.WL_CODE]);
  });
  // v1.24: ใบลดหนี้ IS "สินค้าขาดจากสต็อก" อ้างเลขบิล (TRD_REFER_REF) → หักออกจากบิลนั้น = ขาดเพิ่ม (= computeFromOrder ของแอป)
  if (isTab && isTab.length > 1) {
    var ci = {};
    ['SKU_NAME', 'TRD_UTQNAME', 'TRD_QTY', 'TRD_Q_FREE', 'DI_REMARK', 'TRD_REFER_REF'].forEach(function (k) {
      ci[k] = isTab[0].map(function (h) { return oosNorm_(h).toUpperCase(); }).indexOf(k);
    });
    if (Object.keys(ci).every(function (k) { return ci[k] >= 0; })) isTab.slice(1).forEach(function (r) {
      if (oosNorm_(r[ci.DI_REMARK]) !== OOS_IS_SHORT) return;
      var g = billG[oosNorm_(r[ci.TRD_REFER_REF])]; if (!g) return;
      line(r, ci).forEach(function (l) { put(g, 'ds', { prod: l.prod, ea: -l.ea }); });
    });
  }
  var rows = [];
  order.forEach(function (k) {
    var g = G[k];
    if (!g.dateK.length || g.missing || !g.bkK.length) return;   // ใบจองเก่ากว่าที่ไฟล์เก็บไว้ — เทียบไม่ได้ ไม่เดา
    var bases = [];
    g.bkK.concat(g.dsK).forEach(function (p) { p = oosBase_(p); if (bases.indexOf(p) < 0) bases.push(p); });
    var multi = g.dateK.length > 1;
    g.dateK.forEach(function (date) {
      bases.forEach(function (b) {
        var dp = (g.ds[b] || 0) - (g.bk[b] || 0), df = (g.ds[b + OOS_FREE] || 0) - (g.bk[b + OOS_FREE] || 0);
        // ซื้อขาดแต่แถมเกิน (หรือกลับกัน) = บิลย้ายจำนวนระหว่างซื้อ/แถม → นับรวมบรรทัดเดียวแบบเดิม
        var list = dp && df && (dp > 0) !== (df > 0) ? [[b, dp + df]] : [[b, dp], [b + OOS_FREE, df]];
        list.forEach(function (x) {
          if (x[1]) rows.push({ date: date, ds: g.dates[date].join(', '), wh: g.wh, sale: g.sale, cusId: g.cus, cusName: g.name,
            prod: x[0], diff: x[1], multi: multi, orders: g.orders.join(', ') });
        });
      });
    });
  });
  // v1.30: ใบจองที่ไม่มีบิลไหนอ้างถึงเลย (= S.noBill ของแอป v1.72) · เช็คทุกเลขใบจองใน DI_REMARK · ไม่เอา BO (ออนไลน์ Thaimart)
  var billed = {};
  dsTab.slice(1).forEach(function (r) { (String(r[cd.DI_REMARK]).match(/[A-Z]{2}\d+\/\d+/g) || []).forEach(function (x) { billed[x] = 1; }); });
  var NB = {}, nbK = [];
  bkTab.slice(1).forEach(function (r) {
    var ref = oosNorm_(r[cb.DI_REF]); if (!ref || /^BO/i.test(ref) || (ref in P) || billed[ref]) return;
    var nb = NB[ref];
    if (!nb) { nb = NB[ref] = { ref: ref, cusId: oosNorm_(r[cb.AR_CODE]), cusName: oosNorm_(r[cb.AR_NAME]), sale: oosNorm_(r[cb.SLMN_NAME]), wh: oosNorm_(r[cb.WL_CODE]), orders: [], prods: {}, prodK: [] }; nbK.push(ref); }
    if (/\(ROO\)/.test(r[cb.SLMN_NAME])) oosOrderNos_(r[cb.DI_REMARK]).forEach(function (x) { if (nb.orders.indexOf(x) < 0) nb.orders.push(x); });
    line(r, cb).forEach(function (l) { if (!l.ea) return; if (!(l.prod in nb.prods)) { nb.prods[l.prod] = 0; nb.prodK.push(l.prod); } nb.prods[l.prod] += l.ea; });
  });
  var noBill = nbK.map(function (k) { return NB[k]; }).filter(function (x) { return x.prodK.length; });
  return { rows: rows, units: units, noBill: noBill };
}
/** = qtyText ของแอป (หน่วยจากใบจอง/บิล): ชิ้น → "2 ลังx24(CS) 3 ชิ้นx1(EA)" */
var OOS_FREE = ' (แถม)';
function oosBase_(p) { p = String(p); return p.slice(-OOS_FREE.length) === OOS_FREE ? p.slice(0, -OOS_FREE.length) : p; }
function oosQtyText_(units, prod, ea) {
  var u = units[oosBase_(prod)];
  if (!u) return ea + ' ชิ้น';
  var fs = Object.keys(u).map(Number).sort(function (a, b) { return b - a; }), rem = ea, parts = [];
  fs.forEach(function (f) { if (f <= 1) return; var c = Math.floor(rem / f); if (c) { parts.push(c + ' ' + u[f]); rem -= c * f; } });
  if (rem) parts.push(rem + ' ' + (u[1] || 'ชิ้นx1(EA)'));
  return parts.join(' ');
}
/** = buildStores ของแอป: รวมรายการต่อร้าน → ข้อความ สินค้าขาด/สินค้าเพิ่ม แบบเดียวกับที่แอปบันทึก */
function oosBuildStores_(rows, units) {
  var by = {}, keys = [];
  var addU = function (a, v) { if (v && a.indexOf(v) < 0) a.push(v); };
  rows.forEach(function (r) {
    var s = by[r.cusId];
    if (!s) { s = by[r.cusId] = { cusId: r.cusId, cusName: r.cusName, wh: [], bills: [], sale: [], prods: {}, prodK: [], multi: false, orders: [] }; keys.push(r.cusId); }
    if (r.multi) s.multi = true;
    if (r.orders) r.orders.split(', ').forEach(function (x) { addU(s.orders, x); });
    addU(s.wh, r.wh); addU(s.bills, r.ds); addU(s.sale, r.sale);
    if (!(r.prod in s.prods)) { s.prods[r.prod] = 0; s.prodK.push(r.prod); }
    s.prods[r.prod] += r.diff;
    var b = oosBase_(r.prod);   // แบบเดิม (ซื้อ+แถมรวมกัน) — ไว้เทียบกับข้อความที่ส่งไปก่อน v1.23 กันส่งซ้ำ
    s.prods0 = s.prods0 || {}; s.prodK0 = s.prodK0 || [];
    if (!(b in s.prods0)) { s.prods0[b] = 0; s.prodK0.push(b); }
    s.prods0[b] += r.diff;
  });
  var out = [];
  var mk = function (prods, keys) {
    var lines = [];
    keys.forEach(function (prod) {
      var ea = prods[prod]; if (!ea) return;
      lines.push({ type: ea < 0 ? 'short' : 'add', prod: prod, qty: oosQtyText_(units, prod, Math.abs(ea)) });
    });
    lines.sort(function (a, b) { return a.type === b.type ? a.prod.localeCompare(b.prod, 'th') : a.type === 'short' ? -1 : 1; });
    var txt = function (t, ic) { return lines.filter(function (l) { return l.type === t; }).map(function (l) { return ic + l.prod + ' ' + l.qty; }).join('\n'); };
    return { n: lines.length, short: txt('short', '🔴') || '-', add: txt('add', '🟢') || '-' };
  };
  keys.forEach(function (k) {
    var s = by[k], t = mk(s.prods, s.prodK), t0 = mk(s.prods0, s.prodK0);
    if (!t.n) return;
    out.push({
      cusId: s.cusId, cusName: s.cusName, wh: s.wh.join(','), bills: s.bills.join(', '), orders: s.orders.slice().sort().join(', '),
      sale: s.sale.join(', '), short: t.short, add: t.add, short0: t0.short, add0: t0.add, multi: s.multi
    });
  });
  return out;
}

/* ───────────── Flex (แบบ A กรมท่า-ทอง · v1.2) ───────────── */
var OOS_NAVY = '#0d1b3e', OOS_GOLD = '#c9a84c', OOS_RED = '#c0392b', OOS_GREEN = '#1e8449', OOS_MAX_ROWS = 40;
var OOS_TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

/** "2026-10-01" → "1 ต.ค. 2569" */
function oosThaiDateLong_(iso) {
  var a = String(iso).split('-');
  return a.length === 3 ? (+a[2]) + ' ' + OOS_TH_MON[(+a[1]) - 1] + ' ' + ((+a[0]) + 543) : String(iso);
}

/** "🔴แม่ประนอม 980ก. 2 ลังx12(CS) 3 ชิ้นx1(EA)" → { name, qty:'2 ลัง 3 ชิ้น', sub:'x12' } */
function oosParseLine_(line) {
  var s = String(line).replace(/^[\s\u{1F534}\u{1F7E2}\u2B55\uFE0F]+/u, '').trim();
  var re = /(\d+)\s+([^\s\d]+?)x(\d+)\((\w+)\)/g, m, parts = [], first = -1;
  while ((m = re.exec(s))) { if (first < 0) first = m.index; parts.push(m); }
  if (!parts.length) return { name: s, qty: '', sub: '' };
  return {
    name: s.slice(0, first).trim() || s,
    qty: parts.map(function (p) { return p[1] + ' ' + p[2]; }).join(' '),
    sub: parts.filter(function (p) { return +p[3] > 1; }).map(function (p) { return 'x' + p[3]; }).join(' ')
  };
}

function oosLines_(txt) {
  var t = String(txt || '').trim();
  if (!t || t === '-') return [];
  return t.split('\n').map(function (l) { return l.trim(); }).filter(Boolean).map(oosParseLine_);
}

function oosSection_(label, color, items, maxRows) {
  var out = [{
    type: 'box', layout: 'horizontal', margin: 'xl', spacing: 'md', alignItems: 'center', contents: [
      {
        type: 'box', layout: 'vertical', flex: 0, backgroundColor: color, cornerRadius: '14px',
        paddingStart: '12px', paddingEnd: '12px', paddingTop: '3px', paddingBottom: '3px',
        contents: [{ type: 'text', text: label, color: '#ffffff', size: 'sm', weight: 'bold' }]
      },
      { type: 'text', text: items.length + ' รายการ', size: 'xs', color: '#8a8a8a', flex: 1 }
    ]
  }];
  var shown = items.slice(0, maxRows);
  shown.forEach(function (it, i) {
    if (i) out.push({ type: 'separator', margin: 'md', color: '#eef0f4' });
    var right = [{ type: 'text', text: it.qty || '-', size: 'md', weight: 'bold', color: color === OOS_GREEN ? OOS_GREEN : OOS_RED, align: 'end' }];
    if (it.sub) right.push({ type: 'text', text: it.sub, size: 'xxs', color: '#9a9a9a', align: 'end' });
    if (it.was) right.push({ type: 'text', text: 'เดิม ' + it.was, size: 'xxs', color: '#e67e22', weight: 'bold', align: 'end' });
    out.push({
      type: 'box', layout: 'horizontal', margin: 'md', spacing: 'md', alignItems: 'center', contents: [
        { type: 'text', text: it.name, size: 'sm', color: '#222222', wrap: true, flex: 1 },
        { type: 'box', layout: 'vertical', flex: 0, contents: right }
      ]
    });
  });
  if (items.length > shown.length) {
    out.push({ type: 'text', text: '…และอีก ' + (items.length - shown.length) + ' รายการ', size: 'xs', color: '#8a8a8a', margin: 'md' });
  }
  return out;
}

/** v1.22: รายการที่เปลี่ยนจากครั้งก่อน (ส่งก่อนหน้า) — ของใหม่ + จำนวนเปลี่ยน (แนบ "เดิม") · ของที่ไม่ขาดแล้วไม่แจ้ง
 *  คืน null = ไม่เคยส่ง (ส่งเต็ม) · {empty:true} = ไม่มีอะไรเปลี่ยน */
function oosDeltaObj_(o) {
  var p = null;
  try { p = o.prev ? JSON.parse(o.prev) : null; } catch (e) { p = null; }
  if (!p) return null;
  var key = function (line) { var t = String(line).trim(); return t.slice(0, 2) + '|' + oosParseLine_(t).name; };
  var old = {};
  [p.s, p.a].forEach(function (txt) {
    String(txt || '').split('\n').forEach(function (l) { l = l.trim(); if (l && l !== '-') old[key(l)] = oosParseLine_(l).qty; });
  });
  var was = {}, pick = function (txt) {
    return String(txt || '').split('\n').map(function (l) { return l.trim(); }).filter(function (l) {
      if (!l || l === '-') return false;
      var k = key(l), q = oosParseLine_(l).qty;
      if (!(k in old)) return true;
      if (old[k] !== q) { was[oosParseLine_(l).name] = old[k]; return true; }
      return false;
    }).join('\n');
  };
  var s = pick(o.short), a = pick(o.add);
  if (!s && !a) return { empty: true };
  var d = {}; Object.keys(o).forEach(function (k) { d[k] = o[k]; });
  d.short = s || '-'; d.add = a || '-'; d.update = true; d.was = was;
  return d;
}

/** LINE จำกัด JSON ของ bubble ~30KB → ลดจำนวนแถวที่โชว์ลงจนกว่าจะพอดี */
function oosFlex_(o) {
  for (var n = OOS_MAX_ROWS; n > 5; n -= 5) {
    var f = oosFlexBuild_(o, n);
    if (Utilities.newBlob(JSON.stringify(f)).getBytes().length < 28000) return f;
  }
  return oosFlexBuild_(o, 5);
}

function oosFlexBuild_(o, maxRows) {
  var shortItems = oosLines_(o.short), addItems = oosLines_(o.add);
  if (o.was) shortItems.concat(addItems).forEach(function (it) { if (o.was[it.name]) it.was = o.was[it.name]; });
  var body = [
    { type: 'text', text: String(o.cusName || '-'), size: 'lg', weight: 'bold', color: OOS_NAVY, wrap: true },
  ];
  // v1.26: แสดงเลขที่บิลแทนรหัสร้าน (user สั่ง)
  var bills = String(o.bills || '').trim();
  if (bills && bills !== '-') body.push({ type: 'text', text: (o.billLabel || 'เลขที่บิล') + ' ' + bills, size: 'xs', color: '#8a8a8a', wrap: true });   // v1.29 ใบจองไม่มีบิล = "เลขที่ใบจอง"
  var kv = function (k, v) {
    return {
      type: 'box', layout: 'horizontal', spacing: 'md', contents: [
        { type: 'text', text: k, size: 'xs', color: '#8a8a8a', flex: 0 },
        { type: 'text', text: v, size: 'xs', color: '#222222', weight: 'bold', wrap: true, flex: 1 }
      ]
    };
  };
  var info = [];
  if (o.orders && String(o.orders).trim()) info.push(kv('เลขออเดอร์', String(o.orders).split(/\s*,\s*/).join(', ')));   // ออเดอร์ ROO · v1.28 เรียงต่อแถวเดียว (ยาวเกินขึ้นบรรทัดเอง)
  if (o.sale && String(o.sale).trim() && String(o.sale).trim() !== '-') info.push(kv('เซลล์', String(o.sale).replace(/\s*\(ROO\)\s*$/, '')));
  if (info.length) {
    body.push({ type: 'box', layout: 'vertical', margin: 'md', backgroundColor: '#f5f7fb', cornerRadius: '10px', paddingAll: '10px', spacing: 'xs', contents: info });
  }
  if (shortItems.length) {
    body = body.concat(oosSection_('สินค้าขาด', '#e74c3c', shortItems, maxRows));
    body.push({ type: 'text', text: o.shortNote || '* อาจมีสินค้าขาดเพิ่มเติมจากรายการนี้', size: 'xxs', color: '#9a9a9a', wrap: true, margin: 'md' });
  }
  if (addItems.length) {
    body = body.concat(oosSection_('อาจได้รับเพิ่ม / ส่งแทน', OOS_GREEN, addItems, maxRows));
    body.push({ type: 'text', text: '* รายการส่งแทน / เพิ่ม อาจได้รับหรือไม่ได้รับ ขึ้นอยู่กับสินค้าที่มีในวันจัดส่ง', size: 'xxs', color: '#9a9a9a', wrap: true, margin: 'md' });
  }
  return {
    type: 'bubble', size: 'giga',
    header: {
      type: 'box', layout: 'vertical', paddingAll: '0px', contents: [
        {
          type: 'box', layout: 'vertical', backgroundColor: OOS_NAVY, paddingAll: '16px', paddingStart: '18px', contents: [
            { type: 'text', text: 'RATTANA · แจ้งรายละเอียดสินค้า', size: 'xs', color: OOS_GOLD, weight: 'bold' },
            { type: 'text', text: o.update ? 'อัปเดต สินค้าขาด / ส่งแทน' : 'สินค้าขาด / ส่งแทน', size: 'xl', color: '#ffffff', weight: 'bold', margin: 'xs', wrap: true },
            { type: 'text', text: 'วันที่ ' + oosThaiDateLong_(o.date), size: 'xs', color: '#c3c9d6', margin: 'xs' }
          ].concat(o.update ? [
            { type: 'text', text: 'แจ้งเฉพาะรายการที่เพิ่ม / เปลี่ยนจากข้อความก่อนหน้า', size: 'xs', color: OOS_GOLD, margin: 'sm', wrap: true }
          ] : [])
        },
        { type: 'box', layout: 'vertical', height: '4px', backgroundColor: OOS_GOLD, contents: [] }
      ]
    },
    body: { type: 'box', layout: 'vertical', paddingStart: '18px', paddingEnd: '18px', contents: body },
    footer: {
      type: 'box', layout: 'vertical', paddingStart: '18px', paddingEnd: '18px', contents: [
        { type: 'text', text: 'ขออภัยในความไม่สะดวก 🙏', size: 'xs', color: '#6b7896' },
        { type: 'text', text: 'สอบถามเพิ่มเติม ติดต่อเซลล์ผู้ดูแล หรือแชทนี้ได้เลย', size: 'xs', color: '#6b7896', wrap: true }
      ]
    },
    styles: { footer: { separator: true, separatorColor: '#eef0f4' } }
  };
}
