/**
 * מערכת התורים של עידן הבריאות – Google Apps Script
 *
 * איך זה עובד:
 * - אירוע בשם "פנוי" ביומן פותח את הזמן שלו לקביעת תורים באתר, בתורים של 40 דקות.
 * - כל אירוע אחר באותו זמן סוגר אותו. מחיקה או הזזה של האירוע פותחת שוב.
 * - זמן בלי "פנוי" סגור.
 * - תור שנקבע נכנס ליומן עם שם המטופל, ובתיאור: "טלפון: ..." ו"נקבע דרך האתר".
 * - כל תור מקבל קוד אישי ארוך. רק מי שמחזיק בקישור עם הקוד יכול לשנות או לבטל.
 *   מספר טלפון לבדו לא מספיק.
 * - תור שבוטל חוזר להיות "פנוי", ובתיאור שלו נכתב של מי היה התור ומתי בוטל.
 *   תור שהועבר: האירוע החדש מציין מאיפה הועבר, והישן חוזר להיות "פנוי" עם הערה.
 *
 * - עמוד ניהול פרטי (כתובת הפריסה הפרטית עם ?admin=1) נפתח רק לבעל החשבון.
 *
 * הקוד רץ בחשבון גוגל של מי שמפרסם אותו (idanhealth@gmail.com), ולכן אין בו
 * סיסמאות או מפתחות. האתר רואה רק את השעות הפנויות, לא את שמות האירועים.
 */

var CONFIG = {
  FREE_TITLE: 'פנוי',            // שם האירוע שפותח זמן
  SLOT_MINUTES: 40,              // אורך טיפול
  DAYS_AHEAD: 30,                // כמה ימים קדימה מוצגים באתר
  MIN_NOTICE_MINUTES: 120,       // כמה זמן מראש לפחות אפשר לקבוע
  CHANGE_LIMIT_MINUTES: 720,     // עד כמה זמן לפני הטיפול מטופל יכול לשנות או לבטל (12 שעות)
  TIME_ZONE: 'Asia/Jerusalem',
  CALENDAR_ID: 'idanhealth@gmail.com', // היומן של עידן הבריאות (גם כשנכנסים לניהול מחשבון אחר)
  EXTRA_BLOCKING_CALENDARS: [],  // יומנים נוספים שאירועים בהם יסגרו שעות (אופציונלי)
  MAX_BOOKINGS_PER_PHONE_PER_DAY: 3
};

var TAG_HASH = 'idanBookingHash';

/* ---------- לוגיקה טהורה (נבדקת גם מחוץ לגוגל) ---------- */

function isFreeTitle_(title) {
  return String(title || '').replace(/\s+/g, ' ').trim() === CONFIG.FREE_TITLE;
}

/** מאחד מרווחי זמן חופפים או צמודים. כל מרווח: {start, end} במילישניות. */
function mergeIntervals_(list) {
  var sorted = list.slice().sort(function (a, b) { return a.start - b.start; });
  var out = [];
  sorted.forEach(function (iv) {
    if (iv.end <= iv.start) return;
    var last = out[out.length - 1];
    if (last && iv.start <= last.end) {
      last.end = Math.max(last.end, iv.end);
    } else {
      out.push({ start: iv.start, end: iv.end });
    }
  });
  return out;
}

/**
 * מחשב תורים פנויים.
 * freeEvents / busyEvents: [{start, end}] במילישניות.
 * מחזיר [{start, end}] של תורים פנויים, מסודרים לפי זמן.
 */
function computeSlots_(freeEvents, busyEvents, nowMs, opts) {
  opts = opts || {};
  var slotMs = (opts.slotMinutes || CONFIG.SLOT_MINUTES) * 60000;
  var earliest = nowMs + (opts.minNoticeMinutes != null ? opts.minNoticeMinutes : CONFIG.MIN_NOTICE_MINUTES) * 60000;
  var blocks = mergeIntervals_(freeEvents);
  var busy = mergeIntervals_(busyEvents);
  var slots = [];
  blocks.forEach(function (block) {
    var t = block.start;
    while (t + slotMs <= block.end) {
      var end = t + slotMs;
      var clash = null;
      for (var i = 0; i < busy.length; i++) {
        if (busy[i].start < end && busy[i].end > t) { clash = busy[i]; break; }
      }
      if (clash) {
        t = Math.max(t + 60000, clash.end);
        continue;
      }
      if (t >= earliest) slots.push({ start: t, end: end });
      t = end;
    }
  });
  return slots;
}

function normalizePhone_(raw) {
  var digits = String(raw || '').replace(/[^\d+]/g, '');
  if (digits.indexOf('+972') === 0) digits = '0' + digits.slice(4);
  else if (digits.indexOf('972') === 0 && digits.length === 12) digits = '0' + digits.slice(3);
  digits = digits.replace(/\D/g, '');
  if (/^05\d{8}$/.test(digits) || /^0[2-9]\d{7}$/.test(digits) || /^07\d{8}$/.test(digits)) return digits;
  return null;
}

function cleanName_(raw) {
  var name = String(raw || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 60) return null;
  return name;
}

/** 'f' או 'm' מהטופס הופך לשורה בתיאור האירוע. ערך אחר או חסר: בלי שורה. */
function genderLine_(g) { return g === 'f' ? 'מטופלת' : g === 'm' ? 'מטופל' : ''; }

function validToken_(token) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
}

function canChange_(startMs, nowMs) {
  return startMs - nowMs >= CONFIG.CHANGE_LIMIT_MINUTES * 60000;
}

/* ---------- כלים ---------- */

function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
}

function hashToken_(token) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function formatLocal_(ms) {
  return Utilities.formatDate(new Date(ms), CONFIG.TIME_ZONE, 'dd.MM.yyyy HH:mm');
}

/* ---------- גישה ליומן ---------- */

function calendar_() {
  var cal = CONFIG.CALENDAR_ID ? CalendarApp.getCalendarById(CONFIG.CALENDAR_ID) : CalendarApp.getDefaultCalendar();
  if (!cal) throw new Error('no_calendar');
  return cal;
}

function isTransparent_(ev) {
  try {
    if (typeof ev.getTransparency === 'function') {
      return String(ev.getTransparency()) === String(CalendarApp.EventTransparency.TRANSPARENT);
    }
  } catch (e) {}
  return false;
}

function isDeclined_(ev) {
  try {
    return String(ev.getMyStatus()) === String(CalendarApp.GuestStatus.NO);
  } catch (e) { return false; }
}

/** קורא אירועים ומפריד ל"פנוי" ולתפוס. ignoreId: אירוע שלא נחשב תפוס (בהעברה). */
function readCalendar_(fromMs, toMs, ignoreId) {
  var from = new Date(fromMs), to = new Date(toMs);
  var free = [], busy = [], freeEvents = [];
  calendar_().getEvents(from, to).forEach(function (ev) {
    var iv = { start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() };
    if (isFreeTitle_(ev.getTitle())) {
      if (!ev.isAllDayEvent()) { free.push(iv); freeEvents.push({ iv: iv, ev: ev }); }
      return;
    }
    if (ignoreId && ev.getId() === ignoreId) return;
    if (isDeclined_(ev) || isTransparent_(ev)) return;
    busy.push(iv);
  });
  CONFIG.EXTRA_BLOCKING_CALENDARS.forEach(function (id) {
    var cal = CalendarApp.getCalendarById(id);
    if (!cal) return;
    cal.getEvents(from, to).forEach(function (ev) {
      if (isDeclined_(ev) || isTransparent_(ev)) return;
      busy.push({ start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() });
    });
  });
  return { free: free, busy: busy, freeEvents: freeEvents };
}

/* ---------- רישום הקודים (רק גיבוב של הקוד נשמר, לא הקוד עצמו) ---------- */

function store_() { return PropertiesService.getScriptProperties(); }

function saveBooking_(hash, eventId, startMs) {
  store_().setProperty('b_' + hash, JSON.stringify({ id: eventId, start: startMs }));
}

function forgetBooking_(hash) { store_().deleteProperty('b_' + hash); }

function pruneOld_(nowMs) {
  var props = store_().getProperties();
  Object.keys(props).forEach(function (k) {
    if (k.indexOf('b_') !== 0) return;
    try {
      var v = JSON.parse(props[k]);
      if (v.start < nowMs - 86400000) store_().deleteProperty(k);
    } catch (e) { store_().deleteProperty(k); }
  });
}

/** מוצא את האירוע של קוד. מחזיר null בכל מקרה של כישלון, כדי לא לחשוף כלום. */
function findBooking_(token) {
  if (!validToken_(token)) return null;
  var hash = hashToken_(token);
  var raw = store_().getProperty('b_' + hash);
  if (!raw) return null;
  var rec;
  try { rec = JSON.parse(raw); } catch (e) { return null; }
  var ev = null;
  try { ev = calendar_().getEventById(rec.id); } catch (e) {}
  if (!ev) return null;
  var tag = null;
  try { tag = ev.getTag(TAG_HASH); } catch (e) {}
  if (tag !== hash || isFreeTitle_(ev.getTitle())) return null;
  return { ev: ev, hash: hash };
}

/** הופך אירוע תור בחזרה ל"פנוי", עם הערה למטפל. בלי מספר טלפון, כדי שלא תצא תזכורת. */
function releaseToFree_(ev, note) {
  ev.setTitle(CONFIG.FREE_TITLE);
  ev.setDescription(note);
  try { ev.deleteTag(TAG_HASH); } catch (e) {}
}

/** שם תור בזמן נתון: משנה אירוע "פנוי" מדויק, או יוצר אירוע חדש בתוך בלוק פנוי. */
function placeBooking_(data, start, end, name, description, hash) {
  var exact = data.freeEvents.filter(function (f) {
    return f.iv.start === start && f.iv.end === end && !f.ev.isRecurringEvent();
  })[0];
  var ev;
  if (exact) {
    ev = exact.ev;
    ev.setTitle(name);
    ev.setDescription(description);
  } else {
    ev = calendar_().createEvent(name, new Date(start), new Date(end), { description: description });
  }
  ev.setTag(TAG_HASH, hash);
  return ev;
}

/* ---------- נקודות קצה ---------- */

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function iso_(ms) { return new Date(ms).toISOString(); }

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (p.admin === '1') return adminPage_();
    var now = Date.now();
    if (p.action === 'mine') {
      var found = findBooking_(p.token);
      if (!found) return json_({ ok: false, error: 'not_found' });
      var s = found.ev.getStartTime().getTime(), en = found.ev.getEndTime().getTime();
      return json_({ ok: true, start: iso_(s), end: iso_(en), canChange: canChange_(s, now),
        changeLimitMinutes: CONFIG.CHANGE_LIMIT_MINUTES });
    }
    var data = readCalendar_(now, now + CONFIG.DAYS_AHEAD * 86400000);
    var slots = computeSlots_(data.free, data.busy, now);
    return json_({ ok: true, timeZone: CONFIG.TIME_ZONE, slotMinutes: CONFIG.SLOT_MINUTES,
      changeLimitMinutes: CONFIG.CHANGE_LIMIT_MINUTES,
      slots: slots.map(function (s) { return { start: iso_(s.start), end: iso_(s.end) }; }) });
  } catch (err) {
    return json_({ ok: false, error: 'server' });
  }
}

function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return json_({ ok: false, error: 'bad_request' }); }
  if (body.website) return json_({ ok: false, error: 'bad_request' }); // שדה מלכודת לבוטים
  var action = body.action || 'book';
  if ((action === 'cancel' || action === 'move') && !validToken_(body.token)) return json_({ ok: false, error: 'not_found' });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'busy' });
  try {
    if (action === 'book') return book_(body);
    if (action === 'cancel') return cancel_(body);
    if (action === 'move') return move_(body);
    return json_({ ok: false, error: 'bad_request' });
  } catch (err) {
    return json_({ ok: false, error: 'server' });
  } finally {
    lock.releaseLock();
  }
}

function book_(body) {
  var name = cleanName_(body.name);
  var phone = normalizePhone_(body.phone);
  var start = Date.parse(body.start);
  if (!name) return json_({ ok: false, error: 'name' });
  if (!phone) return json_({ ok: false, error: 'phone' });
  if (!isFinite(start)) return json_({ ok: false, error: 'bad_request' });

  var cache = CacheService.getScriptCache();
  var key = 'p' + phone;
  var count = Number(cache.get(key) || 0);
  if (count >= CONFIG.MAX_BOOKINGS_PER_PHONE_PER_DAY) return json_({ ok: false, error: 'limit' });

  var now = Date.now();
  var end = start + CONFIG.SLOT_MINUTES * 60000;
  // בודקים שוב את היומן רגע לפני השמירה
  var data = readCalendar_(start - 86400000, start + 86400000);
  var slots = computeSlots_(data.free, data.busy, now);
  if (!slots.some(function (s) { return s.start === start; })) return json_({ ok: false, error: 'taken' });

  var token = newToken_();
  var hash = hashToken_(token);
  var ev = placeBooking_(data, start, end, name, 'טלפון: ' + phone + (genderLine_(body.gender) ? '\n' + genderLine_(body.gender) : '') + '\nנקבע דרך האתר', hash);
  saveBooking_(hash, ev.getId(), start);
  cache.put(key, String(count + 1), 86400);
  try { pruneOld_(now); } catch (e) {}
  return json_({ ok: true, start: iso_(start), end: iso_(end), token: token, changeLimitMinutes: CONFIG.CHANGE_LIMIT_MINUTES });
}

function cancel_(body) {
  var found = findBooking_(body.token);
  if (!found) return json_({ ok: false, error: 'not_found' });
  var ev = found.ev, now = Date.now();
  var start = ev.getStartTime().getTime();
  if (!canChange_(start, now)) return json_({ ok: false, error: 'too_late', changeLimitMinutes: CONFIG.CHANGE_LIMIT_MINUTES });
  var name = String(ev.getTitle() || '').trim();
  releaseToFree_(ev, 'בוטל דרך האתר: התור של ' + name + ', ביטול ב-' + formatLocal_(now));
  forgetBooking_(found.hash);
  return json_({ ok: true });
}

function move_(body) {
  var found = findBooking_(body.token);
  if (!found) return json_({ ok: false, error: 'not_found' });
  var oldEv = found.ev, now = Date.now();
  var oldStart = oldEv.getStartTime().getTime();
  if (!canChange_(oldStart, now)) return json_({ ok: false, error: 'too_late', changeLimitMinutes: CONFIG.CHANGE_LIMIT_MINUTES });
  var start = Date.parse(body.start);
  if (!isFinite(start)) return json_({ ok: false, error: 'bad_request' });
  if (start === oldStart) return json_({ ok: true, start: iso_(start), end: iso_(oldEv.getEndTime().getTime()) });
  var end = start + CONFIG.SLOT_MINUTES * 60000;

  // התור הנוכחי לא נחשב תפוס, כדי שאפשר יהיה לעבור גם לשעה צמודה
  var data = readCalendar_(start - 86400000, start + 86400000, oldEv.getId());
  var slots = computeSlots_(data.free, data.busy, now);
  if (!slots.some(function (s) { return s.start === start; })) return json_({ ok: false, error: 'taken' });

  var name = String(oldEv.getTitle() || '').trim();
  var phoneLine = (String(oldEv.getDescription() || '').match(/^טלפון:.*$/m) || [''])[0];
  var genderLine = (String(oldEv.getDescription() || '').match(/^(?:מטופלת|מטופל)$/m) || [''])[0];
  var description = (phoneLine ? phoneLine + '\n' : '') + (genderLine ? genderLine + '\n' : '') + 'נקבע דרך האתר\nהועבר דרך האתר מ-' + formatLocal_(oldStart);

  // קודם קובעים את החדש. רק אם הצליח, משחררים את הישן – כך תור לא הולך לאיבוד.
  var newEv = placeBooking_(data, start, end, name, description, found.hash);
  saveBooking_(found.hash, newEv.getId(), start);
  releaseToFree_(oldEv, 'התור של ' + name + ' הועבר דרך האתר ל-' + formatLocal_(start));
  return json_({ ok: true, start: iso_(start), end: iso_(end) });
}

/* ======================================================================
 * עמוד ניהול התורים – רק לבעל החשבון
 * כל פעולה בודקת בשרת שמי שמבקש הוא בעל החשבון שהקוד רץ בו.
 * גוגל מחזיר את כתובת המשתמש רק לבעלים עצמו; לזרים היא ריקה.
 * ====================================================================== */

// החשבונות שמורשים לפתוח את עמוד הניהול. הבדיקה נעשית בשרת בכל קריאה ובכל שינוי.
var ADMIN_EMAILS = ['idanhealth@gmail.com', 'idanshmuely@gmail.com'];

function isOwner_() {
  var active = '';
  try { active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) {}
  if (!active) return false;
  for (var i = 0; i < ADMIN_EMAILS.length; i++) if (ADMIN_EMAILS[i].toLowerCase() === active) return true;
  return false;
}

function requireOwner_() {
  if (!isOwner_()) throw new Error('no_access');
}

var CLOSED_TITLE = 'סגור';

function dayRange_(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey))) throw new Error('bad_date');
  var start = Utilities.parseDate(dateKey + ' 00:00', CONFIG.TIME_ZONE, 'yyyy-MM-dd HH:mm').getTime();
  var nextKey = Utilities.formatDate(new Date(start + 36 * 3600000), CONFIG.TIME_ZONE, 'yyyy-MM-dd');
  var end = Utilities.parseDate(nextKey + ' 00:00', CONFIG.TIME_ZONE, 'yyyy-MM-dd HH:mm').getTime();
  return { start: start, end: end };
}

function localMs_(dateKey, hhmm) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey)) || !/^\d{2}:\d{2}$/.test(String(hhmm))) throw new Error('bad_time');
  return Utilities.parseDate(dateKey + ' ' + hhmm, CONFIG.TIME_ZONE, 'yyyy-MM-dd HH:mm').getTime();
}

function phoneOf_(ev) {
  var d = String(ev.getDescription() || '');
  var m = d.match(/טלפון:\s*([+\d][\d\s\-]{7,})/);
  var raw = m ? m[1] : (String(ev.getTitle() || '').match(/(\+?\d[\d\s\-\u202a-\u202e]{8,}\d)/) || [])[1];
  return raw ? (normalizePhone_(raw.replace(/[\u202a-\u202e]/g, '')) || '') : '';
}

function findEventAt_(id, startMs) {
  var s = Number(startMs);
  var list = calendar_().getEvents(new Date(s - 60000), new Date(s + 60000));
  for (var i = 0; i < list.length; i++) {
    if (list[i].getId() === id && list[i].getStartTime().getTime() === s) return list[i];
  }
  return null;
}

function coveredByFree_(startMs, endMs, exceptEv) {
  var data = readCalendar_(startMs - 86400000, endMs + 86400000);
  var blocks = mergeIntervals_(data.freeEvents.filter(function (f) {
    return !(exceptEv && f.ev.getId() === exceptEv.getId() && f.iv.start === exceptEv.getStartTime().getTime());
  }).map(function (f) { return f.iv; }));
  return blocks.some(function (b) { return b.start <= startMs && b.end >= endMs; });
}

function overlapsBusy_(startMs, endMs, exceptEv) {
  var list = calendar_().getEvents(new Date(startMs), new Date(endMs));
  return list.some(function (ev) {
    if (exceptEv && ev.getId() === exceptEv.getId()) return false;
    if (isFreeTitle_(ev.getTitle()) || isDeclined_(ev) || isTransparent_(ev)) return false;
    return ev.getStartTime().getTime() < endMs && ev.getEndTime().getTime() > startMs;
  });
}

function kindOf_(ev) {
  var t = String(ev.getTitle() || '').trim();
  if (isFreeTitle_(t)) return 'free';
  if (t === CLOSED_TITLE) return 'closed';
  if (ev.isAllDayEvent()) return 'other';
  var mine = null;
  try { mine = !!ev.isOwnedByMe(); } catch (e) {}
  if (mine !== true) {
    // נכנסים לניהול גם מחשבון אחר: אירוע שנוצר באחד מחשבונות המרפאה נחשב תור.
    try {
      var cr = ev.getCreators() || [];
      for (var i = 0; i < cr.length; i++) {
        if (ADMIN_EMAILS.indexOf(String(cr[i]).toLowerCase()) >= 0) { mine = true; break; }
      }
    } catch (e) { if (mine === null) mine = true; }
  }
  return mine ? 'appointment' : 'other';
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy' };
  try { return fn(); } finally { lock.releaseLock(); }
}

function itemOf_(ev) {
  var s = ev.getStartTime().getTime(), e = ev.getEndTime().getTime();
  var kind = kindOf_(ev);
  var tag = null;
  try { tag = ev.getTag(TAG_HASH); } catch (x) {}
  return {
    id: ev.getId(), start: s, end: e, kind: kind, allDay: ev.isAllDayEvent(),
    title: String(ev.getTitle() || '').trim(), phone: kind === 'appointment' ? phoneOf_(ev) : '',
    recurring: ev.isRecurringEvent(), fromSite: !!tag,
    busy: kind !== 'free' && !isDeclined_(ev) && !isTransparent_(ev)
  };
}

/** יום אחד: כל האירועים, והשעות שפתוחות כרגע להזמנה באתר. */
function adminDay(dateKey) {
  requireOwner_();
  var r = dayRange_(dateKey);
  var items = calendar_().getEvents(new Date(r.start), new Date(r.end)).map(itemOf_)
    .sort(function (a, b) { return a.start - b.start || a.end - b.end; });
  var data = readCalendar_(r.start - 86400000, r.end + 86400000);
  var open = computeSlots_(data.free, data.busy, Date.now(), { minNoticeMinutes: 0 })
    .filter(function (s) { return s.start >= r.start && s.start < r.end; })
    .map(function (s) { return s.start; });
  return { ok: true, dateKey: dateKey, items: items, open: open, slotMinutes: CONFIG.SLOT_MINUTES, range: rangeOf_(dateKey), now: Date.now() };
}

/* ---------- טווח השעות של כל יום, וקוביות של 40 דקות ---------- */

var RANGE_DEFAULT = { from: '09:00', to: '19:00' };

function rangeOf_(dateKey) {
  var p = store_();
  var own = p.getProperty('range_' + dateKey);
  var r = null;
  try { r = JSON.parse(own || p.getProperty('range_default') || 'null'); } catch (e) { r = null; }
  if (!r || !/^\d{2}:\d{2}$/.test(r.from) || !/^\d{2}:\d{2}$/.test(r.to) || r.to <= r.from) r = RANGE_DEFAULT;
  return { from: r.from, to: r.to, saved: !!own };
}

/** שומר את טווח השעות של יום (וזוכר אותו כברירת מחדל לימים חדשים). */
function adminSetRange(dateKey, from, to) {
  requireOwner_();
  dayRange_(dateKey);
  if (!/^\d{2}:\d{2}$/.test(String(from)) || !/^\d{2}:\d{2}$/.test(String(to)) || to <= from) return { ok: false, error: 'short' };
  var p = store_(), v = JSON.stringify({ from: from, to: to });
  p.setProperty('range_' + dateKey, v);
  p.setProperty('range_default', v);
  var old = Utilities.formatDate(new Date(Date.now() - 3 * 86400000), CONFIG.TIME_ZONE, 'yyyy-MM-dd');
  Object.keys(p.getProperties()).forEach(function (k) {
    if (/^range_\d{4}-\d{2}-\d{2}$/.test(k) && k.slice(6) < old) p.deleteProperty(k);
  });
  return { ok: true, range: rangeOf_(dateKey) };
}

/** סיכום לכמה ימים: כמה תורים יש וכמה שעות פתוחות להזמנה. */
function adminDays(fromKey, count) {
  requireOwner_();
  var n = Math.max(1, Math.min(31, Number(count) || 14));
  var first = dayRange_(fromKey).start;
  var lastKey = Utilities.formatDate(new Date(first + (n - 1) * 86400000 + 12 * 3600000), CONFIG.TIME_ZONE, 'yyyy-MM-dd');
  var end = dayRange_(lastKey).end;
  var keyOf = function (ms) { return Utilities.formatDate(new Date(ms), CONFIG.TIME_ZONE, 'yyyy-MM-dd'); };
  var out = {}, order = [];
  for (var i = 0; i < n; i++) {
    var k = keyOf(first + i * 86400000 + 12 * 3600000);
    if (!out[k]) { out[k] = { dateKey: k, appts: 0, open: 0 }; order.push(k); }
  }
  calendar_().getEvents(new Date(first), new Date(end)).forEach(function (ev) {
    if (ev.isAllDayEvent() || kindOf_(ev) !== 'appointment') return;
    var k = keyOf(ev.getStartTime().getTime());
    if (out[k]) out[k].appts++;
  });
  var data = readCalendar_(first - 86400000, end + 86400000);
  computeSlots_(data.free, data.busy, Date.now(), { minNoticeMinutes: 0 }).forEach(function (sl) {
    var k = keyOf(sl.start);
    if (out[k]) out[k].open++;
  });
  return { ok: true, days: order.map(function (k) { return out[k]; }) };
}

/** מוריד את [s,e] מתוך אירוע (פנוי או סגור): מקצר, מפצל או מוחק אותו. */
function cutOut_(ev, s, e) {
  var a = ev.getStartTime().getTime(), b = ev.getEndTime().getTime();
  if (s <= a && e >= b) { ev.deleteEvent(); return; }
  if (s > a && e < b) {
    ev.setTime(new Date(a), new Date(s));
    var d = String(ev.getDescription() || '');
    calendar_().createEvent(ev.getTitle(), new Date(e), new Date(b), d ? { description: d } : {});
    return;
  }
  if (s > a) ev.setTime(new Date(a), new Date(s));
  else ev.setTime(new Date(e), new Date(b));
}

/** פותח או סוגר קובייה אחת של 40 דקות. */
function toggleSlot_(dateKey, hhmm, makeOpen) {
  var s = localMs_(dateKey, hhmm), e = s + CONFIG.SLOT_MINUTES * 60000;
  if (e <= Date.now()) return { ok: false, error: 'past' };
  var list = calendar_().getEvents(new Date(s - 60000), new Date(e + 60000)).filter(function (ev) { return !ev.isAllDayEvent(); });
  var t0 = function (ev) { return ev.getStartTime().getTime(); }, t1 = function (ev) { return ev.getEndTime().getTime(); };
  var over = function (ev) { return t0(ev) < e && t1(ev) > s; };
  var kinds = list.map(kindOf_);
  var taken = list.filter(function (ev, i) {
    return over(ev) && (kinds[i] === 'appointment' || (kinds[i] === 'other' && !isDeclined_(ev) && !isTransparent_(ev)));
  });
  var frees = list.filter(function (ev, i) { return kinds[i] === 'free'; });
  if (makeOpen) {
    if (taken.length) return { ok: false, error: 'taken' };
    var closed = list.filter(function (ev, i) { return kinds[i] === 'closed' && over(ev); });
    if (closed.some(function (ev) { return ev.isRecurringEvent(); })) return { ok: false, error: 'recurring' };
    closed.forEach(function (ev) { cutOut_(ev, s, e); });
    var covered = mergeIntervals_(frees.map(function (ev) { return { start: t0(ev), end: t1(ev) }; }))
      .some(function (b) { return b.start <= s && b.end >= e; });
    if (covered) return { ok: true };
    var touch = frees.filter(function (ev) { return !ev.isRecurringEvent() && t0(ev) <= e && t1(ev) >= s; });
    if (!touch.length) { calendar_().createEvent(CONFIG.FREE_TITLE, new Date(s), new Date(e)); return { ok: true }; }
    var a = s, b = e;
    touch.forEach(function (ev) { a = Math.min(a, t0(ev)); b = Math.max(b, t1(ev)); });
    touch[0].setTime(new Date(a), new Date(b));
    for (var i = 1; i < touch.length; i++) touch[i].deleteEvent();
    return { ok: true };
  }
  if (taken.some(function (ev) { return kindOf_(ev) === 'appointment'; })) return { ok: false, error: 'taken' };
  var recurring = false;
  frees.filter(over).forEach(function (ev) {
    if (ev.isRecurringEvent()) recurring = true; else cutOut_(ev, s, e);
  });
  if (recurring) calendar_().createEvent(CLOSED_TITLE, new Date(s), new Date(e));
  return { ok: true };
}

/** פתיחה/סגירה של כמה קוביות בבת אחת. changes: [{time:'09:40', open:true}] */
function adminSetSlots(dateKey, changes) {
  requireOwner_();
  dayRange_(dateKey);
  var list = (changes || []).slice(0, 40);
  return withLock_(function () {
    var results = list.map(function (c) {
      try { var r = toggleSlot_(dateKey, String(c.time), !!c.open); r.time = String(c.time); return r; }
      catch (err) { return { ok: false, time: String(c.time), error: String(err && err.message || err).replace(/^.*Error:\s*/, '') }; }
    });
    return { ok: results.every(function (r) { return r.ok; }), results: results };
  });
}

/** פתיחת שעות: יוצר אירוע "פנוי". */
function adminOpen(dateKey, from, to) {
  requireOwner_();
  var s = localMs_(dateKey, from), e = localMs_(dateKey, to);
  if (e - s < CONFIG.SLOT_MINUTES * 60000) return { ok: false, error: 'short' };
  return withLock_(function () {
    calendar_().createEvent(CONFIG.FREE_TITLE, new Date(s), new Date(e));
    return { ok: true };
  });
}

/** סגירת שעות: יוצר אירוע "סגור" שחוסם את הזמן. */
function adminClose(dateKey, from, to) {
  requireOwner_();
  var s = localMs_(dateKey, from), e = localMs_(dateKey, to);
  if (e <= s) return { ok: false, error: 'short' };
  return withLock_(function () {
    calendar_().createEvent(CLOSED_TITLE, new Date(s), new Date(e));
    return { ok: true };
  });
}

/** מחיקת אירוע "פנוי" או "סגור" (רק המופע של היום, לא סדרה). */
function adminRemoveBlock(id, startMs) {
  requireOwner_();
  return withLock_(function () {
    var ev = findEventAt_(id, startMs);
    if (!ev) return { ok: false, error: 'not_found' };
    var k = kindOf_(ev);
    if (k !== 'free' && k !== 'closed') return { ok: false, error: 'not_block' };
    if (ev.isRecurringEvent()) return { ok: false, error: 'recurring' };
    ev.deleteEvent();
    return { ok: true };
  });
}

/** הוספת תור ידנית. force=true כדי לקבוע גם על זמן תפוס. */
function adminAdd(name, phone, dateKey, time, force, gender) {
  requireOwner_();
  var n = cleanName_(name);
  if (!n) return { ok: false, error: 'name' };
  var p = phone ? normalizePhone_(phone) : '';
  if (phone && !p) return { ok: false, error: 'phone' };
  var s = localMs_(dateKey, time), e = s + CONFIG.SLOT_MINUTES * 60000;
  return withLock_(function () {
    if (!force && overlapsBusy_(s, e, null)) return { ok: false, error: 'overlap' };
    var data = readCalendar_(s - 86400000, e + 86400000);
    var exact = data.freeEvents.filter(function (f) { return f.iv.start === s && f.iv.end === e && !f.ev.isRecurringEvent(); })[0];
    var desc = [p ? 'טלפון: ' + p : '', genderLine_(gender)].filter(String).join('\n');
    if (exact) { exact.ev.setTitle(n); exact.ev.setDescription(desc); }
    else calendar_().createEvent(n, new Date(s), new Date(e), desc ? { description: desc } : {});
    return { ok: true };
  });
}

/** ביטול תור. reopen=true: השעה נפתחת להזמנה; false: נשארת סגורה. */
function adminCancel(id, startMs, reopen) {
  requireOwner_();
  return withLock_(function () {
    var ev = findEventAt_(id, startMs);
    if (!ev) return { ok: false, error: 'not_found' };
    if (kindOf_(ev) !== 'appointment') return { ok: false, error: 'not_appointment' };
    if (ev.isRecurringEvent()) return { ok: false, error: 'recurring' };
    var s = ev.getStartTime().getTime(), e = ev.getEndTime().getTime();
    var info = { name: String(ev.getTitle() || '').trim(), phone: phoneOf_(ev), start: s };
    var tag = null; try { tag = ev.getTag(TAG_HASH); } catch (x) {}
    if (tag) forgetBooking_(tag);
    var covered = coveredByFree_(s, e, null);
    if (reopen) {
      if (covered) ev.deleteEvent();
      else releaseToFree_(ev, 'בוטל על ידי המטפל: התור של ' + info.name);
    } else {
      if (covered) { ev.setTitle(CLOSED_TITLE); ev.setDescription('בוטל על ידי המטפל: התור של ' + info.name); try { ev.deleteTag(TAG_HASH); } catch (x) {} }
      else ev.deleteEvent();
    }
    info.ok = true;
    return info;
  });
}

/** העברת תור לזמן חדש. reopen=true: הזמן הישן נפתח להזמנה. force=true: גם על זמן תפוס. */
function adminMove(id, startMs, newDateKey, newTime, reopen, force) {
  requireOwner_();
  return withLock_(function () {
    var ev = findEventAt_(id, startMs);
    if (!ev) return { ok: false, error: 'not_found' };
    if (kindOf_(ev) !== 'appointment') return { ok: false, error: 'not_appointment' };
    if (ev.isRecurringEvent()) return { ok: false, error: 'recurring' };
    var oldS = ev.getStartTime().getTime(), oldE = ev.getEndTime().getTime();
    var dur = oldE - oldS;
    var s = localMs_(newDateKey, newTime), e = s + dur;
    if (!force && overlapsBusy_(s, e, ev)) return { ok: false, error: 'overlap' };
    var oldCovered = coveredByFree_(oldS, oldE, null);
    ev.setTime(new Date(s), new Date(e));
    var tag = null; try { tag = ev.getTag(TAG_HASH); } catch (x) {}
    if (tag) saveBooking_(tag, ev.getId(), s);
    var name = String(ev.getTitle() || '').trim();
    if (reopen && !oldCovered) calendar_().createEvent(CONFIG.FREE_TITLE, new Date(oldS), new Date(oldE), { description: 'התור של ' + name + ' הועבר על ידי המטפל' });
    if (!reopen && oldCovered) calendar_().createEvent(CLOSED_TITLE, new Date(oldS), new Date(oldE), { description: 'התור של ' + name + ' הועבר על ידי המטפל' });
    return { ok: true, name: name, phone: phoneOf_(ev), start: s, oldStart: oldS };
  });
}

/** מגיש את עמוד הניהול. לזר מוצגת רק הודעה שאין גישה. */
function adminPage_() {
  if (!isOwner_()) {
    return HtmlService.createHtmlOutput('<p dir="rtl" style="font-family:sans-serif;padding:24px">אין גישה לעמוד הזה.</p>').setTitle('עידן הבריאות');
  }
  return HtmlService.createHtmlOutput(ADMIN_HTML).setTitle('ניהול תורים – עידן הבריאות')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}


/* עמוד הניהול (נוצר אוטומטית מ-admin.html) */
var ADMIN_HTML = "<!DOCTYPE html>\n<html lang=\"he\" dir=\"rtl\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>ניהול תורים – עידן הבריאות</title>\n<link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Varela+Round&amp;display=swap\">\n<style>\n:root{--forest:#173f33;--green:#335f4b;--cream:#faf7ed;--sage:#eaf1e8;--line:#dde3da;--ink:#22362e;--red:#a32d2d;--gold:#c6a56a;--open:#2f7d57}\n*{box-sizing:border-box;min-width:0}\nbody{margin:0;background:#f6f4ec;color:var(--ink);font:16px/1.5 'Varela Round',Arial,sans-serif}\nheader{position:sticky;top:0;z-index:5;min-height:56px;background:var(--forest);color:#fff;padding:10px 16px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}\nheader h1{margin:0;font-size:18px}\n.layout{display:grid;grid-template-columns:240px minmax(0,1fr);gap:20px;width:100%;margin:0;padding:0 0 0 20px;min-height:calc(100vh - 56px)}\n/* ימים – מימין */\n.days{overflow-x:hidden;background:#fff;border:0;border-left:1px solid var(--line);border-radius:0;padding:12px 10px;align-self:stretch;position:sticky;top:56px;height:calc(100vh - 56px);overflow-y:auto}\n.days h2{font-size:15px;margin:2px 4px 8px;color:var(--forest)}\n.dnav{display:flex;gap:6px;margin-bottom:8px}\n.dnav button{flex:1;font:inherit;font-size:13px;border:1px solid var(--line);background:var(--cream);color:var(--forest);border-radius:10px;min-height:36px;cursor:pointer}\n.day{display:flex;justify-content:space-between;align-items:center;gap:6px;width:100%;text-align:right;font:inherit;border:1px solid transparent;background:none;border-radius:12px;padding:8px 10px;cursor:pointer;color:var(--ink);min-height:48px}\n.day:hover{background:var(--sage)}\n.day.sel{background:var(--forest);color:#fff}\n.day .dn{font-size:15px;line-height:1.25}\n.day .dn small{display:block;font-size:12px;opacity:.75}\n.day .bd{display:flex;flex-direction:column;align-items:flex-end;gap:2px;font-size:11px;white-space:nowrap}\n.pill{border-radius:20px;padding:0 8px;background:var(--sage);color:var(--open)}\n.pill.ap{background:#f4ecd9;color:#7a5a1d}\n.day.sel .pill{background:#ffffff26;color:#fff}\n.day.weekend .dn{opacity:.6}\n.day.more{justify-content:center;color:var(--green);font-size:14px;border:1px dashed var(--line);margin-top:6px}\n/* שעות – משמאל */\n.hours{min-width:0;padding:16px 0 24px}\n.dtitle{font-size:22px;color:var(--forest);margin:0}\n.summary{color:#5d6d63;margin:2px 0 12px;font-size:14px}\n.rangebar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;background:#fff;border:1px solid var(--line);border-radius:14px;padding:10px 12px;margin-bottom:12px}\n.rangebar label{font-size:14px;color:var(--forest);font-weight:bold}\n.rangebar select{font:inherit;font-size:16px;border:1px solid #c9d3c9;border-radius:10px;padding:6px 8px;background:#fff;direction:ltr}\n.rangebar .sp{flex:1}\n.rangebar .rl{font-size:14px;color:var(--forest);font-weight:bold}\n.rp{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}\nbutton.b,a.b{font:inherit;font-size:14px;border:0;border-radius:22px;padding:8px 14px;min-height:40px;cursor:pointer;background:var(--forest);color:#fff;text-decoration:none;display:inline-flex;align-items:center}\nbutton.o{background:#fff;color:var(--forest);border:1px solid var(--forest)}\nbutton.r{background:var(--red)}\na.wa{background:#177b55}\n.legend{display:flex;flex-wrap:wrap;gap:12px;font-size:13px;color:#5d6d63;margin:0 0 10px}\n.legend i{display:inline-block;width:14px;height:14px;border-radius:4px;vertical-align:-2px;margin-left:5px;border:1px solid #0002}\n.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px}\n.tile{font:inherit;text-align:center;border-radius:14px;padding:10px 6px;min-height:72px;cursor:pointer;border:2px solid transparent;display:flex;flex-direction:column;justify-content:center;gap:2px;transition:transform .06s}\n.tile:active{transform:scale(.97)}\n.tile .t{font-size:17px;font-weight:bold;direction:ltr}\n.tile .s{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.tile.open{background:var(--open);color:#fff}\n.tile.off{background:#fff;color:#6b746f;border-color:#dfe3dd}\n.tile.closed{background:#f1e9e9;color:#8a4b4b;border-color:#e6d3d3}\n.tile.appt{background:#f6ecd5;color:#5a4316;border-color:#e3cfa0}\n.tile.busy{background:#ececea;color:#5d6460;border-style:dashed;border-color:#c9cbc7}\n.tile.past{opacity:.45;cursor:default}\n.tile.pending{outline:3px solid var(--gold);outline-offset:1px}\n.tile.sel{border-color:var(--forest)}\n.legend .open{background:var(--open)}.legend .off{background:#fff}.legend .closed{background:#f1e9e9}.legend .appt{background:#f6ecd5}.legend .busy{background:#ececea}\n.note{font-size:13px;color:#5d6d63;margin:10px 0 0}\n.msg{min-height:1.2em;font-size:14px;margin:8px 0 0}\n.err{color:var(--red)}\n.ok{color:var(--green)}\n.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:12px 14px;margin:12px 0 0}\n.card.free{background:var(--sage);border-color:#c9dccb}\n.card.closed{background:#f3eeee;border-color:#e2d2d2}\n.card.other{background:#f4f4f2;color:#5d6460}\n.card.appointment{border-color:#e3cfa0}\n.row{display:flex;justify-content:space-between;gap:10px;align-items:baseline}\n.time{font-weight:bold;direction:ltr;white-space:nowrap}\n.label{font-size:12px;border-radius:20px;padding:2px 10px;background:#fff;border:1px solid var(--line);white-space:nowrap}\n.name{font-size:17px;margin:4px 0 0}\n.phone a{color:var(--green)}\n.slots{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}\n.slot{font-size:13px;background:#fff;border-radius:20px;padding:2px 10px;border:1px solid #b8cfbc;direction:ltr}\n.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}\n.panel{background:var(--cream);border:1px solid var(--line);border-radius:14px;padding:12px;margin-top:10px}\n.panel label{display:block;font-size:14px;color:var(--forest);margin:6px 0 2px;font-weight:bold}\n.panel input,.panel select{font:inherit;font-size:16px;width:100%;padding:9px 12px;border:1px solid #c9d3c9;border-radius:12px;background:#fff}\n.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}\n.check{display:flex;gap:8px;align-items:center;margin:8px 0;font-size:14px}\n.check input{width:20px;height:20px}\ndetails.tool{background:#fff;border:1px solid var(--line);border-radius:16px;padding:10px 14px;margin-top:14px}\ndetails.tool summary{cursor:pointer;font-weight:bold;color:var(--forest);min-height:32px;display:flex;align-items:center}\n.demo{background:#fff9e6;border:2px dashed var(--gold);border-radius:14px;padding:10px 14px;margin:0 0 12px;font-size:14px}\n.loading{opacity:.55;pointer-events:none}\n@media (max-width:640px){\n  .layout{grid-template-columns:118px minmax(0,1fr);gap:10px;padding:0 0 0 10px}\n  .days{padding:6px}\n  .hours{padding:10px 0 20px}\n  .dnav{display:grid;grid-template-columns:1fr 1fr;gap:4px}\n  .dnav{grid-template-columns:1fr}\n  .dnav button{font-size:12px;min-height:34px;padding:0 2px}\n  .rangebar{gap:6px;padding:8px}\n  .day{padding:6px;flex-direction:column;align-items:flex-start}\n  .day .bd{align-items:flex-start}\n  .tiles{grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:6px}\n  .tile{min-height:62px;padding:8px 4px}\n  .tile .t{font-size:15px}\n  .dtitle{font-size:18px}\n}\n</style>\n</head>\n<body>\n<header>\n  <h1>ניהול תורים – עידן הבריאות</h1>\n  <button type=\"button\" class=\"b o\" id=\"refresh\">רענון</button>\n</header>\n<div class=\"layout\">\n  <aside class=\"days\" aria-label=\"ימים\">\n    <h2>ימים</h2>\n    <div class=\"dnav\"><button type=\"button\" id=\"prevDays\" aria-label=\"להציג גם שבועיים אחורה\">› ימים קודמים</button><button type=\"button\" id=\"todayDays\">היום</button></div>\n    <div id=\"dayList\"></div>\n  </aside>\n  <main class=\"hours\">\n    <p id=\"demo\" class=\"demo\" hidden><strong>מצב הדגמה:</strong> השמות והשעות כאן מומצאים, ושום דבר לא נשמר ביומן.</p>\n    <p class=\"dtitle\" id=\"dtitle\"></p>\n    <p class=\"summary\" id=\"summary\" aria-live=\"polite\"></p>\n    <div class=\"rangebar\">\n      <span class=\"rl\">שעות העבודה ביום הזה:</span>\n      <span class=\"rp\"><label for=\"rFrom\">מ-</label><select id=\"rFrom\"></select></span>\n      <span class=\"rp\"><label for=\"rTo\">עד</label><select id=\"rTo\"></select></span>\n      <span class=\"sp\"></span>\n      <button type=\"button\" class=\"b o\" id=\"openAll\">לפתוח הכול</button>\n      <button type=\"button\" class=\"b o\" id=\"closeAll\">לסגור הכול</button>\n    </div>\n    <p class=\"legend\"><span><i class=\"open\"></i>פתוח להזמנה</span><span><i class=\"off\"></i>סגור</span><span><i class=\"appt\"></i>תור</span><span><i class=\"busy\"></i>אירוע אחר ביומן</span></p>\n    <div class=\"tiles\" id=\"tiles\" role=\"group\" aria-label=\"שעות היום\"></div>\n    <p class=\"msg\" id=\"tmsg\" aria-live=\"polite\"></p>\n    <div id=\"detail\"></div>\n    <p class=\"msg\" id=\"topmsg\" aria-live=\"polite\"></p>\n    <p class=\"note\" id=\"siteNote\"></p>\n    <details class=\"tool\">\n      <summary>הוספת תור ידנית</summary>\n      <label for=\"addName\">שם המטופל</label><input id=\"addName\" autocomplete=\"off\" maxlength=\"60\">\n      <label for=\"addGender\">מטופל או מטופלת</label><select id=\"addGender\"><option value=\"\">בחירה</option><option value=\"m\">מטופל</option><option value=\"f\">מטופלת</option></select>\n      <label for=\"addPhone\">טלפון</label><input id=\"addPhone\" type=\"tel\" inputmode=\"tel\" dir=\"ltr\" maxlength=\"20\">\n      <label for=\"addTime\">שעה</label><select id=\"addTime\"></select>\n      <div class=\"acts\"><button type=\"button\" class=\"b\" id=\"addGo\">הוספה</button></div>\n      <p class=\"msg\" id=\"addMsg\" aria-live=\"polite\"></p>\n    </details>\n    <details class=\"tool\" id=\"allEvents\">\n      <summary>כל האירועים ביום</summary>\n      <div id=\"list\"></div>\n    </details>\n  </main>\n</div>\n<script>\n(function () {\n  var TZ = 'Asia/Jerusalem';\n  var hasServer = typeof google !== 'undefined' && google.script && google.script.run;\n  var $ = function (id) { return document.getElementById(id); };\n  var keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });\n  var dayFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });\n  var wdFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long' });\n  var dmFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, day: 'numeric', month: 'numeric' });\n  var tFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });\n  var shortFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'numeric' });\n  function hm(ms) { return tFmt.format(new Date(ms)); }\n  function todayKey() { return keyFmt.format(new Date()); }\n  function shiftKey(key, days) { return keyFmt.format(new Date(Date.parse(key + 'T12:00:00Z') + days * 86400000)); }\n  function noonOf(key) { return new Date(Date.parse(key + 'T12:00:00Z')); }\n  /* זמן מקומי (ירושלים) של יום ושעה, במילישניות */\n  function at(key, hhmm) {\n    var want = Date.parse(key + 'T' + hhmm + ':00Z'), guess = want;\n    for (var i = 0; i < 3; i++) {\n      var p = {}; new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })\n        .formatToParts(new Date(guess)).forEach(function (x) { p[x.type] = x.value; });\n      var shown = Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + (p.hour === '24' ? '00' : p.hour) + ':' + p.minute + ':00Z');\n      guess -= shown - want;\n    }\n    return guess;\n  }\n  function pad(n) { return (n < 10 ? '0' : '') + n; }\n  function mins(hhmm) { return parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(3, 5), 10); }\n  function hhmmOf(m) { return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }\n\n  var current = todayKey(), daysFrom = todayKey(), DAYS = 21, CHUNK = 14, SLOT = 40, loadingMore = false;\n  var dayData = null, daySums = {};\n\n  /* ---------- שרת אמיתי או הדגמה ---------- */\n  function call(fn) {\n    var args = Array.prototype.slice.call(arguments, 1);\n    if (!hasServer) return demo[fn].apply(null, args);\n    return new Promise(function (resolve, reject) {\n      var r = google.script.run.withSuccessHandler(resolve).withFailureHandler(function (e) { reject(e); });\n      r[fn].apply(r, args);\n    });\n  }\n\n  var demo = (function () {\n    var events = [], seq = 0, ranges = {}, defRange = { from: '09:00', to: '19:00' };\n    function add(key, from, to, title, phone, extra) {\n      var e = { id: 'd' + (++seq), start: at(key, from), end: at(key, to), title: title, phone: phone || '', fromSite: false, recurring: false, mine: true };\n      for (var k in extra || {}) e[k] = extra[k];\n      events.push(e); return e;\n    }\n    for (var d = 0; d < 9; d++) {\n      var k = shiftKey(todayKey(), d);\n      var wd = noonOf(k).getUTCDay();\n      if (wd === 5 || wd === 6) continue;\n      add(k, '09:00', '13:00', 'פנוי');\n      add(k, '15:40', '18:20', 'פנוי');\n      add(k, '09:40', '10:20', ['נועה לוי', 'דוד כהן', 'מיכל ברק', 'יעל אדם', 'רון שחר'][d % 5], '0501234567', { fromSite: true });\n      add(k, '11:00', '11:40', ['אורי טל', 'שירה גל', 'עמית רז', 'ליאת בן', 'גיל אור'][d % 5], '0529876543');\n      if (d % 2) add(k, '16:30', '17:15', 'חוג כדורגל', '', { mine: false });\n    }\n    function kind(e) { return e.title === 'פנוי' ? 'free' : e.title === 'סגור' ? 'closed' : e.mine ? 'appointment' : 'other'; }\n    function busyOverlap(s, en, except) { return events.some(function (e) { return e !== except && kind(e) !== 'free' && e.start < en && e.end > s; }); }\n    function covered(s, en) { return events.some(function (e) { return kind(e) === 'free' && e.start <= s && e.end >= en; }); }\n    function find(id, s) { return events.filter(function (e) { return e.id === id && e.start === Number(s); })[0]; }\n    function wait(v) { return new Promise(function (r) { setTimeout(function () { r(JSON.parse(JSON.stringify(v))); }, 200); }); }\n    function slotsBetween(start, end) {\n      var out = [];\n      events.filter(function (e) { return kind(e) === 'free' && e.start < end && e.end > start; }).sort(function (a, b) { return a.start - b.start; }).forEach(function (f) {\n        var t = f.start;\n        while (t + 2400000 <= f.end) {\n          var clash = events.filter(function (e) { return kind(e) !== 'free' && e.start < t + 2400000 && e.end > t; })[0];\n          if (clash) { t = Math.max(t + 60000, clash.end); continue; }\n          if (out.indexOf(t) < 0) out.push(t); t += 2400000;\n        }\n      });\n      return out.sort(function (a, b) { return a - b; });\n    }\n    function cut(e, s, en) {\n      if (s <= e.start && en >= e.end) { events.splice(events.indexOf(e), 1); return; }\n      if (s > e.start && en < e.end) { var n = { id: 'd' + (++seq), start: en, end: e.end, title: e.title, phone: '', mine: true }; e.end = s; events.push(n); return; }\n      if (s > e.start) e.end = s; else e.start = en;\n    }\n    function toggle(key, time, open) {\n      var s = at(key, time), en = s + 2400000;\n      if (en <= Date.now()) return { ok: false, error: 'past', time: time };\n      var over = function (e) { return e.start < en && e.end > s; };\n      var taken = events.filter(function (e) { return over(e) && (kind(e) === 'appointment' || kind(e) === 'other'); });\n      if (open) {\n        if (taken.length) return { ok: false, error: 'taken', time: time };\n        events.filter(function (e) { return kind(e) === 'closed' && over(e); }).forEach(function (e) { cut(e, s, en); });\n        if (covered(s, en)) return { ok: true, time: time };\n        var touch = events.filter(function (e) { return kind(e) === 'free' && e.start <= en && e.end >= s; });\n        if (!touch.length) { add(key, time, hm(en), 'פנוי'); return { ok: true, time: time }; }\n        var a = s, b = en; touch.forEach(function (e) { a = Math.min(a, e.start); b = Math.max(b, e.end); });\n        touch[0].start = a; touch[0].end = b; touch.slice(1).forEach(function (e) { events.splice(events.indexOf(e), 1); });\n        return { ok: true, time: time };\n      }\n      if (taken.some(function (e) { return kind(e) === 'appointment'; })) return { ok: false, error: 'taken', time: time };\n      events.filter(function (e) { return kind(e) === 'free' && over(e); }).forEach(function (e) { cut(e, s, en); });\n      return { ok: true, time: time };\n    }\n    function rangeOf(key) { return ranges[key] ? { from: ranges[key].from, to: ranges[key].to, saved: true } : { from: defRange.from, to: defRange.to, saved: false }; }\n    return {\n      adminDays: function (from, n) {\n        var out = [];\n        for (var i = 0; i < n; i++) {\n          var k = shiftKey(from, i), st = at(k, '00:00'), en = at(shiftKey(k, 1), '00:00');\n          out.push({ dateKey: k, appts: events.filter(function (e) { return kind(e) === 'appointment' && e.start >= st && e.start < en; }).length, open: slotsBetween(st, en).filter(function (t) { return t >= st && t < en; }).length });\n        }\n        return wait({ ok: true, days: out });\n      },\n      adminDay: function (key) {\n        var start = at(key, '00:00'), end = at(shiftKey(key, 1), '00:00');\n        var items = events.filter(function (e) { return e.start < end && e.end > start; }).map(function (e) {\n          var k = kind(e);\n          return { id: e.id, start: e.start, end: e.end, kind: k, allDay: false, title: e.title, phone: k === 'appointment' ? e.phone : '', recurring: !!e.recurring, fromSite: !!e.fromSite, busy: k !== 'free' };\n        }).sort(function (a, b) { return a.start - b.start; });\n        return wait({ ok: true, dateKey: key, items: items, open: slotsBetween(start, end).filter(function (t) { return t >= start && t < end; }), slotMinutes: 40, range: rangeOf(key), now: Date.now() });\n      },\n      adminSetRange: function (key, from, to) { if (to <= from) return wait({ ok: false, error: 'short' }); ranges[key] = { from: from, to: to }; defRange = { from: from, to: to }; return wait({ ok: true, range: rangeOf(key) }); },\n      adminSetSlots: function (key, changes) { var r = changes.map(function (c) { return toggle(key, c.time, c.open); }); return wait({ ok: r.every(function (x) { return x.ok; }), results: r }); },\n      adminAdd: function (name, phone, key, time, force) {\n        var s = at(key, time), en = s + 2400000;\n        if (!force && busyOverlap(s, en)) return wait({ ok: false, error: 'overlap' });\n        var exact = events.filter(function (e) { return kind(e) === 'free' && e.start === s && e.end === en; })[0];\n        if (exact) { exact.title = name; exact.phone = (phone || '').replace(/\\D/g, ''); }\n        else add(key, time, hm(en), name, (phone || '').replace(/\\D/g, ''));\n        return wait({ ok: true });\n      },\n      adminRemoveBlock: function (id, s) { var e = find(id, s); if (!e) return wait({ ok: false, error: 'not_found' }); events.splice(events.indexOf(e), 1); return wait({ ok: true }); },\n      adminCancel: function (id, s, reopen) {\n        var e = find(id, s); if (!e) return wait({ ok: false, error: 'not_found' });\n        var info = { ok: true, name: e.title, phone: e.phone, start: e.start };\n        var cov = covered(e.start, e.end);\n        if (reopen) { if (cov) events.splice(events.indexOf(e), 1); else { e.title = 'פנוי'; e.phone = ''; } }\n        else { if (cov) { e.title = 'סגור'; e.phone = ''; } else events.splice(events.indexOf(e), 1); }\n        return wait(info);\n      },\n      adminMove: function (id, s, key, time, reopen, force) {\n        var e = find(id, s); if (!e) return wait({ ok: false, error: 'not_found' });\n        var ns = at(key, time), dur = e.end - e.start;\n        if (!force && busyOverlap(ns, ns + dur, e)) return wait({ ok: false, error: 'overlap' });\n        var os = e.start, oe = e.end, cov = covered(os, oe);\n        e.start = ns; e.end = ns + dur;\n        if (reopen && !cov) events.push({ id: 'd' + (++seq), start: os, end: oe, title: 'פנוי', phone: '', mine: true });\n        if (!reopen && cov) events.push({ id: 'd' + (++seq), start: os, end: oe, title: 'סגור', phone: '', mine: true });\n        return wait({ ok: true, name: e.title, phone: e.phone, start: ns, oldStart: os });\n      }\n    };\n  })();\n\n  /* ---------- טקסטים ---------- */\n  var errors = {\n    busy: 'המערכת עמוסה רגע. נסו שוב.', not_found: 'האירוע לא נמצא. אולי השתנה ביומן. רעננו את היום.',\n    recurring: 'יש כאן אירוע חוזר. כדי לא לשנות את כל הסדרה, שנו אותו ביומן גוגל.', short: 'טווח השעות קצר מדי.',\n    name: 'נא למלא שם.', phone: 'מספר הטלפון לא תקין.', past: 'השעה הזו כבר עברה.', taken: 'בשעה הזו יש תור או אירוע ביומן.',\n    no_access: 'אין גישה. צריך להיות מחוברים לחשבון idanhealth או idanshmuely.', no_calendar: 'אין לחשבון הזה גישה ליומן של עידן הבריאות. צריך לשתף את היומן עם החשבון, עם הרשאה לבצע שינויים.'\n  };\n  function errText(e) {\n    var code = e && (e.error || (e.message && e.message.replace(/^.*Error:\\s*/, '')));\n    return errors[code] || 'משהו השתבש. נסו שוב.';\n  }\n\n  function el(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }\n  function btn(text, cls, onClick) { var b = el('button', 'b ' + (cls || ''), text); b.type = 'button'; b.addEventListener('click', onClick); return b; }\n  function intl(phone) { var d = String(phone || '').replace(/\\D/g, ''); return d.charAt(0) === '0' ? '972' + d.slice(1) : d; }\n  function waLink(phone, text) { return 'https://wa.me/' + intl(phone) + '?text=' + encodeURIComponent(text); }\n\n\n  /* ---------- רשימת הימים (מימין) ---------- */\n  /* טוען סיכומים לטווח ימים, בחלקים של עד 31 ימים (מגבלת השרת). */\n  function loadDays(from, n) {\n    from = from || daysFrom; n = n || DAYS;\n    var parts = [];\n    for (var i = 0; i < n; i += 31) parts.push(call('adminDays', shiftKey(from, i), Math.min(31, n - i)));\n    return Promise.all(parts).then(function (rs) {\n      rs.forEach(function (r) { if (r && r.ok) r.days.forEach(function (d) { daySums[d.dateKey] = d; }); });\n      renderDays();\n    }).catch(function (e) { $('summary').textContent = errText(e); });\n  }\n  /* גלילה בלי הגבלה: כשמגיעים לתחתית הרשימה נטענים עוד שבועיים. */\n  function moreDays() {\n    if (loadingMore) return;\n    loadingMore = true;\n    var start = shiftKey(daysFrom, DAYS);\n    DAYS += CHUNK; renderDays();\n    loadDays(start, CHUNK).then(function () { loadingMore = false; checkMore(); }, function () { loadingMore = false; });\n  }\n  function checkMore() {\n    var d = document.querySelector('.days');\n    if (d && d.scrollHeight - d.scrollTop - d.clientHeight < 200) moreDays();\n  }\n  function renderDays() {\n    var box = $('dayList'); box.innerHTML = '';\n    var today = todayKey();\n    for (var i = 0; i < DAYS; i++) {\n      (function (k) {\n        var sum = daySums[k], wd = noonOf(k).getUTCDay();\n        var b = el('button', 'day' + (k === current ? ' sel' : '') + (wd === 5 || wd === 6 ? ' weekend' : ''));\n        b.type = 'button'; if (k === current) b.setAttribute('aria-current', 'date');\n        var dn = el('span', 'dn', k === today ? 'היום' : wdFmt.format(noonOf(k)));\n        dn.appendChild(el('small', null, dmFmt.format(noonOf(k)))); b.appendChild(dn);\n        var bd = el('span', 'bd');\n        if (sum && sum.open) bd.appendChild(el('span', 'pill', sum.open + ' פתוחים'));\n        if (sum && sum.appts) bd.appendChild(el('span', 'pill ap', sum.appts + ' תורים'));\n        b.appendChild(bd);\n        b.addEventListener('click', function () { current = k; $('topmsg').textContent = ''; renderDays(); load(); });\n        box.appendChild(b);\n      })(shiftKey(daysFrom, i));\n    }\n    var more = el('button', 'day more', 'עוד ימים ‹'); more.type = 'button';\n    more.addEventListener('click', moreDays); box.appendChild(more);\n  }\n  function refreshSum(k) {\n    return call('adminDays', k, 1).then(function (r) { if (r && r.ok) { daySums[k] = r.days[0]; renderDays(); } }).catch(function () {});\n  }\n\n  /* ---------- טווח השעות ---------- */\n  function fillTimes(sel, fromM, toM, step, value) {\n    sel.innerHTML = '';\n    for (var m = fromM; m <= toM; m += step) { var o = el('option', null, hhmmOf(m)); o.value = hhmmOf(m); sel.appendChild(o); }\n    sel.value = value;\n  }\n  function saveRange() {\n    var f = $('rFrom').value, t = $('rTo').value;\n    if (mins(t) - mins(f) < SLOT) { $('tmsg').className = 'msg err'; $('tmsg').textContent = errors.short; return; }\n    dayData.range = { from: f, to: t, saved: true }; renderTiles();\n    call('adminSetRange', current, f, t).then(function (r) { if (!r.ok) { $('tmsg').className = 'msg err'; $('tmsg').textContent = errText(r); } })\n      .catch(function (e) { $('tmsg').className = 'msg err'; $('tmsg').textContent = errText(e); });\n  }\n  $('rFrom').addEventListener('change', saveRange);\n  $('rTo').addEventListener('change', saveRange);\n\n  /* ---------- יום אחד: קוביות השעות (משמאל) ---------- */\n  function load() {\n    $('dtitle').textContent = dayFmt.format(noonOf(current));\n    if (!dayData || dayData.dateKey !== current) $('tiles').classList.add('loading');\n    return call('adminDay', current).then(function (d) {\n      $('tiles').classList.remove('loading');\n      if (!d || !d.ok) { $('summary').textContent = errText(d); return; }\n      dayData = d; SLOT = d.slotMinutes || 40; pending = {};\n      fillTimes($('rFrom'), 5 * 60, 23 * 60, 10, d.range.from);\n      fillTimes($('rTo'), 5 * 60 + 40, 23 * 60 + 50, 10, d.range.to);\n      renderTiles(); renderList();\n    }).catch(function (e) {\n      $('tiles').classList.remove('loading'); $('tiles').innerHTML = ''; $('summary').textContent = errText(e);\n    });\n  }\n\n  var pending = {}, queue = [], inFlight = false, selected = null;\n\n  function freeBlocks() {\n    var f = dayData.items.filter(function (i) { return i.kind === 'free' && !i.allDay; }).map(function (i) { return { start: i.start, end: i.end }; })\n      .sort(function (a, b) { return a.start - b.start; });\n    var out = [];\n    f.forEach(function (iv) { var l = out[out.length - 1]; if (l && iv.start <= l.end) l.end = Math.max(l.end, iv.end); else out.push({ start: iv.start, end: iv.end }); });\n    return out;\n  }\n\n  function grid() {\n    var r = dayData.range, step = SLOT * 60000;\n    var dayStart = at(current, '00:00'), dayEnd = at(shiftKey(current, 1), '00:00');\n    var start = at(current, r.from), end = at(current, r.to);\n    dayData.items.forEach(function (i) {\n      if (i.allDay || (i.kind !== 'free' && i.kind !== 'appointment')) return;\n      while (start > Math.max(i.start, dayStart) && start - step >= dayStart) start -= step;\n      while (end < Math.min(i.end, dayEnd) && end + step <= dayEnd) end += step;\n    });\n    var out = [];\n    for (var t = start; t + step <= end; t += step) out.push(t);\n    return out;\n  }\n\n  function stateOf(t) {\n    var e = t + SLOT * 60000;\n    var over = dayData.items.filter(function (i) { return !i.allDay && i.start < e && i.end > t; });\n    var ap = over.filter(function (i) { return i.kind === 'appointment'; })[0];\n    if (ap) return { s: 'appt', label: ap.title, item: ap };\n    var other = over.filter(function (i) { return i.kind === 'other' && i.busy; })[0];\n    if (other) return { s: 'busy', label: other.title, item: other };\n    var cov = freeBlocks().some(function (b) { return b.start <= t && b.end >= e; });\n    var closed = over.filter(function (i) { return i.kind === 'closed'; })[0];\n    if (cov && !closed) return { s: 'open', label: 'פתוח' };\n    return { s: 'off', label: 'סגור', closedItem: closed };\n  }\n\n  function renderTiles() {\n    var box = $('tiles'); box.innerHTML = '';\n    var now = Date.now(), times = grid(), openCount = 0;\n    var appts = dayData.items.filter(function (i) { return i.kind === 'appointment'; }).length;\n    times.forEach(function (t) {\n      var key = hm(t), st = stateOf(t), past = t + SLOT * 60000 <= now;\n      var shown = st.s;\n      if (pending[key] != null) shown = pending[key] ? 'open' : 'off';\n      if (shown === 'open') openCount++;\n      var b = el('button', 'tile ' + shown + (past ? ' past' : '') + (pending[key] != null ? ' pending' : '') + (selected === t ? ' sel' : ''));\n      b.type = 'button';\n      b.appendChild(el('span', 't', key));\n      b.appendChild(el('span', 's', pending[key] != null ? (pending[key] ? 'פותח...' : 'סוגר...') : st.label));\n      var lbl = key + ', ' + (shown === 'open' ? 'פתוח להזמנה' : shown === 'off' ? 'סגור' : st.label);\n      b.setAttribute('aria-label', lbl); b.title = lbl;\n      if (shown === 'open' || shown === 'off') b.setAttribute('aria-pressed', shown === 'open' ? 'true' : 'false');\n      if (past) b.disabled = true;\n      b.addEventListener('click', function () { onTile(t, key, st); });\n      box.appendChild(b);\n    });\n    if (!times.length) box.appendChild(el('p', 'note', 'בחרו טווח שעות לעבודה ביום הזה.'));\n    $('summary').textContent = appts + ' תורים · ' + openCount + ' שעות פתוחות להזמנה';\n    var future = dayData.open.filter(function (s) { return s > now; });\n    $('siteNote').textContent = future.length ? 'באתר מוצגות ביום הזה: ' + future.map(hm).join(', ') : 'באתר לא מוצגות שעות ביום הזה.';\n    var sel = $('addTime'), keep = sel.value; sel.innerHTML = '';\n    times.filter(function (t) { return t + SLOT * 60000 > now; }).forEach(function (t) { var o = el('option', null, hm(t)); o.value = hm(t); sel.appendChild(o); });\n    if (keep) sel.value = keep;\n  }\n\n  function onTile(t, key, st) {\n    $('tmsg').textContent = ''; $('topmsg').textContent = '';\n    if (st.s === 'appt' || st.s === 'busy') {\n      selected = t; renderTiles();\n      var d = $('detail'); d.innerHTML = '';\n      d.appendChild(card(st.item, dayData.open));\n      if (st.s === 'busy') d.appendChild(el('p', 'note', 'זה אירוע ביומן גוגל שלא נוצר כאן, ולכן משנים אותו ביומן עצמו.'));\n      d.scrollIntoView({ block: 'nearest' });\n      return;\n    }\n    selected = null; $('detail').innerHTML = '';\n    var cur = pending[key] != null ? pending[key] : st.s === 'open';\n    pending[key] = !cur;\n    queue = queue.filter(function (c) { return c.time !== key; });\n    queue.push({ time: key, open: !cur });\n    renderTiles(); flush();\n  }\n\n  function flush() {\n    if (inFlight || !queue.length) return;\n    var batch = queue; queue = []; inFlight = true;\n    var day = current;\n    call('adminSetSlots', day, batch).then(function (r) {\n      var bad = (r.results || []).filter(function (x) { return !x.ok; });\n      if (bad.length) { $('tmsg').className = 'msg err'; $('tmsg').textContent = bad[0].time + ': ' + errText(bad[0]); }\n      else if (!r.ok) { $('tmsg').className = 'msg err'; $('tmsg').textContent = errText(r); }\n    }).catch(function (e) { $('tmsg').className = 'msg err'; $('tmsg').textContent = errText(e); })\n      .then(function () {\n        inFlight = false;\n        if (queue.length) { flush(); return; }\n        if (day === current) load(); refreshSum(day);\n      });\n  }\n\n  function bulk(open) {\n    var now = Date.now();\n    grid().forEach(function (t) {\n      if (t + SLOT * 60000 <= now) return;\n      var key = hm(t), st = stateOf(t);\n      if (open && st.s === 'off' && !pending[key]) { pending[key] = true; queue.push({ time: key, open: true }); }\n      if (!open && st.s === 'open' && pending[key] !== false) { pending[key] = false; queue.push({ time: key, open: false }); }\n    });\n    renderTiles(); flush();\n  }\n  $('openAll').addEventListener('click', function () { bulk(true); });\n  $('closeAll').addEventListener('click', function () { bulk(false); });\n\n  function renderList() {\n    var list = $('list'); list.innerHTML = '';\n    if (!dayData.items.length) list.appendChild(el('p', 'note', 'אין אירועים ביום הזה.'));\n    dayData.items.forEach(function (it) { list.appendChild(card(it, dayData.open)); });\n    if (selected != null) {\n      var still = dayData.items.filter(function (i) { return i.start < selected + SLOT * 60000 && i.end > selected && (i.kind === 'appointment' || i.kind === 'other'); })[0];\n      $('detail').innerHTML = '';\n      if (still) $('detail').appendChild(card(still, dayData.open)); else selected = null;\n    }\n  }\n\n  var labels = { free: 'פנוי להזמנה', closed: 'סגור', appointment: 'תור', other: 'אירוע אחר' };\n\n  function card(it, open) {\n    var c = el('div', 'card ' + it.kind);\n    var row = el('div', 'row');\n    row.appendChild(el('span', 'time', it.allDay ? 'כל היום' : hm(it.start) + '–' + hm(it.end)));\n    row.appendChild(el('span', 'label', labels[it.kind] + (it.fromSite ? ' · מהאתר' : '') + (it.recurring ? ' · חוזר' : '')));\n    c.appendChild(row);\n    if (it.kind === 'appointment' || it.kind === 'other') c.appendChild(el('p', 'name', it.title));\n    if (it.phone) {\n      var p = el('p', 'phone'); var a = el('a', null, it.phone); a.href = 'tel:' + it.phone; a.dir = 'ltr'; p.appendChild(a); c.appendChild(p);\n    }\n    if (it.kind === 'free') {\n      var mine = open.filter(function (s) { return s >= it.start && s < it.end; });\n      var slots = el('div', 'slots');\n      if (!mine.length) slots.appendChild(el('span', null, 'כל השעות כאן תפוסות'));\n      mine.forEach(function (s) { slots.appendChild(el('span', 'slot', hm(s))); });\n      c.appendChild(slots);\n    }\n    var acts = el('div', 'acts'), panel = el('div'), msg = el('p', 'msg'); msg.setAttribute('aria-live', 'polite');\n    if ((it.kind === 'free' || it.kind === 'closed') && !it.recurring) {\n      acts.appendChild(btn(it.kind === 'free' ? 'מחיקת הזמן הפנוי' : 'פתיחה מחדש', 'o', function () {\n        call('adminRemoveBlock', it.id, it.start).then(function (r) { if (r.ok) load(); else { msg.className = 'msg err'; msg.textContent = errText(r); } })\n          .catch(function (e) { msg.className = 'msg err'; msg.textContent = errText(e); });\n      }));\n    }\n    if (it.kind === 'appointment' && !it.recurring) {\n      acts.appendChild(btn('העברה', 'o', function () { panel.innerHTML = ''; panel.appendChild(movePanel(it, msg)); }));\n      acts.appendChild(btn('ביטול', 'o', function () { panel.innerHTML = ''; panel.appendChild(cancelPanel(it, msg)); }));\n    }\n    if (it.recurring && (it.kind === 'appointment' || it.kind === 'free')) c.appendChild(el('p', 'msg', 'אירוע חוזר: שינויים בו עושים ביומן גוגל.'));\n    if (acts.childNodes.length) c.appendChild(acts);\n    c.appendChild(panel); c.appendChild(msg);\n    return c;\n  }\n\n  function reopenBox(id, text) {\n    var w = el('label', 'check'); var i = el('input'); i.type = 'checkbox'; i.checked = true; i.id = id;\n    w.appendChild(i); w.appendChild(document.createTextNode(text)); return { wrap: w, input: i };\n  }\n\n  function movePanel(it, msg) {\n    var p = el('div', 'panel');\n    var two = el('div', 'two');\n    var d1 = el('div'), l1 = el('label', null, 'יום'), i1 = el('input'); i1.type = 'date'; i1.value = current; i1.id = 'mv-d-' + it.id;\n    l1.htmlFor = i1.id; d1.appendChild(l1); d1.appendChild(i1);\n    var d2 = el('div'), l2 = el('label', null, 'שעה'), i2 = el('input'); i2.type = 'time'; i2.step = 600; i2.value = hm(it.start); i2.id = 'mv-t-' + it.id;\n    l2.htmlFor = i2.id; d2.appendChild(l2); d2.appendChild(i2);\n    two.appendChild(d1); two.appendChild(d2); p.appendChild(two);\n    var ro = reopenBox('mv-r-' + it.id, 'לפתוח את השעה הישנה להזמנה באתר'); p.appendChild(ro.wrap);\n    var acts = el('div', 'acts');\n    function go(force) {\n      msg.className = 'msg'; msg.textContent = 'מעביר...';\n      call('adminMove', it.id, it.start, i1.value, i2.value, ro.input.checked, !!force).then(function (r) {\n        if (r.ok) { done(msg, r, 'move'); return; }\n        if (r.error === 'overlap') { askForce(msg, 'בזמן הזה כבר יש אירוע ביומן. להעביר בכל זאת?', function () { go(true); }); return; }\n        msg.className = 'msg err'; msg.textContent = errText(r);\n      }).catch(function (e) { msg.className = 'msg err'; msg.textContent = errText(e); });\n    }\n    acts.appendChild(btn('אישור ההעברה', '', function () { go(false); }));\n    p.appendChild(acts);\n    return p;\n  }\n\n  function cancelPanel(it, msg) {\n    var p = el('div', 'panel');\n    p.appendChild(el('p', null, 'לבטל את התור של ' + it.title + ' ב-' + hm(it.start) + '?'));\n    var ro = reopenBox('cn-r-' + it.id, 'לפתוח את השעה להזמנה באתר'); p.appendChild(ro.wrap);\n    var acts = el('div', 'acts');\n    acts.appendChild(btn('כן, לבטל', 'r', function () {\n      msg.className = 'msg'; msg.textContent = 'מבטל...';\n      call('adminCancel', it.id, it.start, ro.input.checked).then(function (r) {\n        if (r.ok) { done(msg, r, 'cancel'); return; }\n        msg.className = 'msg err'; msg.textContent = errText(r);\n      }).catch(function (e) { msg.className = 'msg err'; msg.textContent = errText(e); });\n    }));\n    p.appendChild(acts);\n    return p;\n  }\n\n  function askForce(msg, text, yes) {\n    msg.className = 'msg err'; msg.textContent = text + ' ';\n    msg.appendChild(btn('כן', 'o', yes));\n  }\n\n  function done(msg, r, kind) {\n    refreshSum(current);\n    load().then(function () {\n      var top = $('topmsg'); top.className = 'msg ok'; top.innerHTML = '';\n      var when = shortFmt.format(new Date(r.start)) + ' בשעה ' + hm(r.start);\n      top.appendChild(document.createTextNode(kind === 'move' ? 'התור של ' + r.name + ' הועבר ל' + when + '. ' : 'התור של ' + r.name + ' בוטל. '));\n      if (r.phone) {\n        var text = kind === 'move'\n          ? 'שלום ' + r.name + ', התור שלך הועבר ל' + when + '. אם המועד לא מתאים, אפשר לכתוב לי כאן.\\nעידן הבריאות'\n          : 'שלום ' + r.name + ', התור שלך ב' + when + ' בוטל. אשמח לקבוע מועד אחר, אפשר לכתוב לי כאן.\\nעידן הבריאות';\n        var a = el('a', 'b wa', 'הודעה למטופל בוואטסאפ'); a.href = waLink(r.phone, text); a.target = '_blank'; a.rel = 'noopener noreferrer';\n        top.appendChild(a);\n      }\n      top.scrollIntoView({ block: 'center' });\n    });\n  }\n\n\n  $('addGo').addEventListener('click', function () {\n    var n = $('addName').value.trim(), m = $('addMsg');\n    if (n.length < 2) { m.className = 'msg err'; m.textContent = errors.name; return; }\n    if (!$('addGender').value) { m.className = 'msg err'; m.textContent = 'נא לבחור מטופל או מטופלת.'; $('addGender').focus(); return; }\n    function go(force) {\n      m.className = 'msg'; m.textContent = '...';\n      call('adminAdd', n, $('addPhone').value.trim(), current, $('addTime').value, !!force, $('addGender').value).then(function (r) {\n        if (r.ok) { m.className = 'msg ok'; m.textContent = 'התור נוסף.'; $('addName').value = ''; $('addGender').value = ''; $('addPhone').value = ''; load(); refreshSum(current); return; }\n        if (r.error === 'overlap') { askForce(m, 'בזמן הזה כבר יש אירוע ביומן. להוסיף בכל זאת?', function () { go(true); }); return; }\n        m.className = 'msg err'; m.textContent = errText(r);\n      }).catch(function (e) { m.className = 'msg err'; m.textContent = errText(e); });\n    }\n    go(false);\n  });\n  $('prevDays').addEventListener('click', function () { var old = daysFrom; daysFrom = shiftKey(daysFrom, -CHUNK); DAYS += CHUNK; renderDays(); loadDays(daysFrom, CHUNK); document.querySelector('.days').scrollTop = 0; });\n  $('todayDays').addEventListener('click', function () { daysFrom = todayKey(); DAYS = 21; current = todayKey(); renderDays(); loadDays(); load(); document.querySelector('.days').scrollTop = 0; });\n  document.querySelector('.days').addEventListener('scroll', checkMore);\n  window.addEventListener('resize', checkMore);\n  $('refresh').addEventListener('click', function () { loadDays(); load(); });\n  if (!hasServer) $('demo').hidden = false;\n  renderDays(); loadDays().then(checkMore); load();\n})();\n</script>\n</body>\n</html>\n";
