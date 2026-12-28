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
  var ev = placeBooking_(data, start, end, name, 'טלפון: ' + phone + '\nנקבע דרך האתר', hash);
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
  var description = (phoneLine ? phoneLine + '\n' : '') + 'נקבע דרך האתר\nהועבר דרך האתר מ-' + formatLocal_(oldStart);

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
    recurring: ev.isRecurringEvent(), fromSite: !!tag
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
  return { ok: true, dateKey: dateKey, items: items, open: open, slotMinutes: CONFIG.SLOT_MINUTES };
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
function adminAdd(name, phone, dateKey, time, force) {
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
    var desc = p ? 'טלפון: ' + p : '';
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
var ADMIN_HTML = "<!DOCTYPE html>\n<html lang=\"he\" dir=\"rtl\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>ניהול תורים – עידן הבריאות</title>\n<link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Varela+Round&amp;display=swap\">\n<style>\n:root{--forest:#173f33;--green:#335f4b;--cream:#faf7ed;--sage:#eaf1e8;--line:#dde3da;--ink:#22362e;--red:#a32d2d;--gold:#c6a56a}\n*{box-sizing:border-box;min-width:0}\nbody{margin:0;background:#f6f4ec;color:var(--ink);font:16px/1.6 'Varela Round',Arial,sans-serif}\nheader{position:sticky;top:0;z-index:5;background:var(--forest);color:#fff;padding:12px 16px}\nheader h1{margin:0;font-size:18px}\n.nav{display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap}\n.nav button,.nav input{font:inherit;border-radius:12px;border:0;padding:8px 12px;min-height:44px}\n.nav button{background:#ffffff22;color:#fff;cursor:pointer}\n.nav input{background:#fff;color:var(--ink);flex:1;min-width:150px}\nmain{max-width:640px;margin:0 auto;padding:16px}\n.daytitle{font-size:20px;color:var(--forest);margin:4px 0 2px}\n.summary{color:#5d6d63;margin:0 0 14px;font-size:14px}\n.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:12px 14px;margin:0 0 10px}\n.card.free{background:var(--sage);border-color:#c9dccb}\n.card.closed{background:#f3eeee;border-color:#e2d2d2}\n.card.other{background:#f4f4f2;color:#5d6460}\n.row{display:flex;justify-content:space-between;gap:10px;align-items:baseline}\n.time{font-weight:bold;direction:ltr;white-space:nowrap}\n.label{font-size:12px;border-radius:20px;padding:2px 10px;background:#fff;border:1px solid var(--line);white-space:nowrap}\n.name{font-size:17px;margin:4px 0 0}\n.phone a{color:var(--green)}\n.slots{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}\n.slot{font-size:13px;background:#fff;border-radius:20px;padding:2px 10px;border:1px solid #b8cfbc;direction:ltr}\n.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}\nbutton.b,a.b{font:inherit;font-size:15px;border:0;border-radius:24px;padding:9px 16px;min-height:44px;cursor:pointer;background:var(--forest);color:#fff;text-decoration:none;display:inline-flex;align-items:center}\nbutton.o{background:#fff;color:var(--forest);border:1px solid var(--forest)}\nbutton.r{background:var(--red)}\na.wa{background:#177b55}\n.panel{background:var(--cream);border:1px solid var(--line);border-radius:14px;padding:12px;margin-top:10px}\n.panel label{display:block;font-size:14px;color:var(--forest);margin:6px 0 2px;font-weight:bold}\n.panel input{font:inherit;font-size:16px;width:100%;padding:9px 12px;border:1px solid #c9d3c9;border-radius:12px;background:#fff}\n.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}\n.check{display:flex;gap:8px;align-items:center;margin:8px 0;font-size:14px}\n.check input{width:20px;height:20px}\n.msg{min-height:1.2em;font-size:14px;margin:6px 0 0}\n.err{color:var(--red)}\n.ok{color:var(--green)}\nh2{font-size:17px;color:var(--forest);margin:22px 0 8px}\n.tools{display:grid;gap:10px}\ndetails.tool{background:#fff;border:1px solid var(--line);border-radius:16px;padding:10px 14px}\ndetails.tool summary{cursor:pointer;font-weight:bold;color:var(--forest);min-height:32px;display:flex;align-items:center}\n.demo{background:#fff9e6;border:2px dashed var(--gold);border-radius:14px;padding:10px 14px;margin-bottom:14px;font-size:14px}\n.empty{color:#5d6d63;text-align:center;padding:16px}\n.loading{opacity:.55;pointer-events:none}\n</style>\n</head>\n<body>\n<header>\n  <h1>ניהול תורים – עידן הבריאות</h1>\n  <div class=\"nav\">\n    <button type=\"button\" id=\"prev\" aria-label=\"יום קודם\">› קודם</button>\n    <input type=\"date\" id=\"date\" aria-label=\"בחירת יום\">\n    <button type=\"button\" id=\"next\" aria-label=\"יום הבא\">הבא ‹</button>\n    <button type=\"button\" id=\"today\">היום</button>\n  </div>\n</header>\n<main>\n  <p id=\"demo\" class=\"demo\" hidden><strong>מצב הדגמה:</strong> השמות והשעות כאן מומצאים, ושום דבר לא נשמר ביומן.</p>\n  <p class=\"daytitle\" id=\"daytitle\"></p>\n  <p class=\"summary\" id=\"summary\" aria-live=\"polite\"></p>\n  <div id=\"list\"></div>\n  <p class=\"msg\" id=\"topmsg\" aria-live=\"polite\"></p>\n\n  <h2>פעולות ליום הזה</h2>\n  <div class=\"tools\">\n    <details class=\"tool\">\n      <summary>פתיחת שעות להזמנה</summary>\n      <div class=\"two\"><div><label for=\"openFrom\">מ-</label><input type=\"time\" id=\"openFrom\" step=\"600\" value=\"09:00\"></div>\n      <div><label for=\"openTo\">עד</label><input type=\"time\" id=\"openTo\" step=\"600\" value=\"13:00\"></div></div>\n      <div class=\"acts\"><button type=\"button\" class=\"b\" id=\"openGo\">פתיחה</button></div>\n      <p class=\"msg\" id=\"openMsg\" aria-live=\"polite\"></p>\n    </details>\n    <details class=\"tool\">\n      <summary>סגירת שעות</summary>\n      <div class=\"two\"><div><label for=\"closeFrom\">מ-</label><input type=\"time\" id=\"closeFrom\" step=\"600\" value=\"09:00\"></div>\n      <div><label for=\"closeTo\">עד</label><input type=\"time\" id=\"closeTo\" step=\"600\" value=\"10:00\"></div></div>\n      <div class=\"acts\"><button type=\"button\" class=\"b\" id=\"closeGo\">סגירה</button></div>\n      <p class=\"msg\" id=\"closeMsg\" aria-live=\"polite\"></p>\n    </details>\n    <details class=\"tool\">\n      <summary>הוספת תור ידנית</summary>\n      <label for=\"addName\">שם המטופל</label><input id=\"addName\" autocomplete=\"off\" maxlength=\"60\">\n      <label for=\"addPhone\">טלפון</label><input id=\"addPhone\" type=\"tel\" inputmode=\"tel\" dir=\"ltr\" maxlength=\"20\">\n      <label for=\"addTime\">שעה</label><input type=\"time\" id=\"addTime\" step=\"600\" value=\"09:00\">\n      <div class=\"acts\"><button type=\"button\" class=\"b\" id=\"addGo\">הוספה</button></div>\n      <p class=\"msg\" id=\"addMsg\" aria-live=\"polite\"></p>\n    </details>\n  </div>\n</main>\n<script>\n(function () {\n  var TZ = 'Asia/Jerusalem';\n  var hasServer = typeof google !== 'undefined' && google.script && google.script.run;\n  var $ = function (id) { return document.getElementById(id); };\n  var keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });\n  var dayFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });\n  var tFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });\n  var shortFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'numeric' });\n  function hm(ms) { return tFmt.format(new Date(ms)); }\n  function todayKey() { return keyFmt.format(new Date()); }\n  function shiftKey(key, days) { return keyFmt.format(new Date(Date.parse(key + 'T12:00:00Z') + days * 86400000)); }\n  var current = todayKey();\n\n  /* ---------- שרת אמיתי או הדגמה ---------- */\n  function call(fn) {\n    var args = Array.prototype.slice.call(arguments, 1);\n    if (!hasServer) return demo[fn].apply(null, args);\n    return new Promise(function (resolve, reject) {\n      var r = google.script.run.withSuccessHandler(resolve).withFailureHandler(function (e) { reject(e); });\n      r[fn].apply(r, args);\n    });\n  }\n\n  var demo = (function () {\n    var events = [], seq = 0;\n    function at(key, hhmm) {\n      var guess = Date.parse(key + 'T' + hhmm + ':00Z');\n      var local = new Date(guess).toLocaleString('en-GB', { timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit' });\n      var diff = (parseInt(local.slice(0, 2), 10) % 24) * 60 + parseInt(local.slice(3, 5), 10) - (parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(3, 5), 10));\n      if (diff < -720) diff += 1440; if (diff > 720) diff -= 1440;\n      return guess - diff * 60000;\n    }\n    function add(key, from, to, title, phone, extra) {\n      var e = { id: 'd' + (++seq), start: at(key, from), end: at(key, to), title: title, phone: phone || '', fromSite: false, recurring: false, mine: true };\n      for (var k in extra || {}) e[k] = extra[k];\n      events.push(e); return e;\n    }\n    for (var d = 0; d < 7; d++) {\n      var k = shiftKey(todayKey(), d);\n      var wd = new Date(k + 'T12:00:00Z').getUTCDay();\n      if (wd === 5 || wd === 6) continue;\n      add(k, '09:00', '13:00', 'פנוי', '', { recurring: d % 2 === 0 });\n      add(k, '09:40', '10:20', ['נועה לוי', 'דוד כהן', 'מיכל ברק', 'יעל אדם', 'רון שחר'][d % 5], '0501234567', { fromSite: true });\n      add(k, '11:00', '11:40', ['אורי טל', 'שירה גל', 'עמית רז', 'ליאת בן', 'גיל אור'][d % 5], '0529876543');\n      if (d % 2) add(k, '16:30', '17:15', 'חוג כדורגל', '', { mine: false });\n    }\n    function kind(e) { return e.title === 'פנוי' ? 'free' : e.title === 'סגור' ? 'closed' : e.mine ? 'appointment' : 'other'; }\n    function busyOverlap(s, en, except) { return events.some(function (e) { return e !== except && kind(e) !== 'free' && e.start < en && e.end > s; }); }\n    function covered(s, en) { return events.some(function (e) { return kind(e) === 'free' && e.start <= s && e.end >= en; }); }\n    function find(id, s) { return events.filter(function (e) { return e.id === id && e.start === Number(s); })[0]; }\n    function wait(v) { return new Promise(function (r) { setTimeout(function () { r(v); }, 250); }); }\n    function slotsOf(key) {\n      var start = at(key, '00:00'), end = at(shiftKey(key, 1), '00:00'), out = [];\n      events.filter(function (e) { return kind(e) === 'free' && e.start < end && e.end > start; }).forEach(function (f) {\n        var t = f.start;\n        while (t + 2400000 <= f.end) {\n          var clash = events.filter(function (e) { return kind(e) !== 'free' && e.start < t + 2400000 && e.end > t; })[0];\n          if (clash) { t = Math.max(t + 60000, clash.end); continue; }\n          out.push(t); t += 2400000;\n        }\n      });\n      return out;\n    }\n    return {\n      adminDay: function (key) {\n        var start = at(key, '00:00'), end = at(shiftKey(key, 1), '00:00');\n        var items = events.filter(function (e) { return e.start < end && e.end > start; }).map(function (e) {\n          return { id: e.id, start: e.start, end: e.end, kind: kind(e), allDay: false, title: e.title, phone: kind(e) === 'appointment' ? e.phone : '', recurring: e.recurring, fromSite: e.fromSite };\n        }).sort(function (a, b) { return a.start - b.start; });\n        return wait({ ok: true, dateKey: key, items: items, open: slotsOf(key), slotMinutes: 40 });\n      },\n      adminOpen: function (key, from, to) { add(key, from, to, 'פנוי'); return wait({ ok: true }); },\n      adminClose: function (key, from, to) { add(key, from, to, 'סגור'); return wait({ ok: true }); },\n      adminRemoveBlock: function (id, s) { var e = find(id, s); if (!e) return wait({ ok: false, error: 'not_found' }); if (e.recurring) return wait({ ok: false, error: 'recurring' }); events.splice(events.indexOf(e), 1); return wait({ ok: true }); },\n      adminAdd: function (name, phone, key, time, force) {\n        var s = at(key, time), en = s + 2400000;\n        if (!force && busyOverlap(s, en)) return wait({ ok: false, error: 'overlap' });\n        add(key, time, hm(en), name, (phone || '').replace(/\\D/g, '')); return wait({ ok: true });\n      },\n      adminCancel: function (id, s, reopen) {\n        var e = find(id, s); if (!e) return wait({ ok: false, error: 'not_found' });\n        var info = { ok: true, name: e.title, phone: e.phone, start: e.start };\n        var cov = covered(e.start, e.end);\n        if (reopen) { if (cov) events.splice(events.indexOf(e), 1); else { e.title = 'פנוי'; e.phone = ''; } }\n        else { if (cov) { e.title = 'סגור'; e.phone = ''; } else events.splice(events.indexOf(e), 1); }\n        return wait(info);\n      },\n      adminMove: function (id, s, key, time, reopen, force) {\n        var e = find(id, s); if (!e) return wait({ ok: false, error: 'not_found' });\n        var ns = at(key, time), dur = e.end - e.start;\n        if (!force && busyOverlap(ns, ns + dur, e)) return wait({ ok: false, error: 'overlap' });\n        var os = e.start, oe = e.end, cov = covered(os, oe);\n        e.start = ns; e.end = ns + dur;\n        if (reopen && !cov) events.push({ id: 'd' + (++seq), start: os, end: oe, title: 'פנוי', phone: '', mine: true });\n        if (!reopen && cov) events.push({ id: 'd' + (++seq), start: os, end: oe, title: 'סגור', phone: '', mine: true });\n        return wait({ ok: true, name: e.title, phone: e.phone, start: ns, oldStart: os });\n      }\n    };\n  })();\n\n  /* ---------- תצוגה ---------- */\n  var errors = {\n    busy: 'המערכת עמוסה רגע. נסו שוב.', not_found: 'האירוע לא נמצא. אולי השתנה ביומן. רעננו את היום.',\n    recurring: 'זה אירוע חוזר. כדי לא לשנות את כל הסדרה, שנו אותו ביומן גוגל.', short: 'טווח השעות קצר מדי.',\n    name: 'נא למלא שם.', phone: 'מספר הטלפון לא תקין.', no_access: 'אין גישה. צריך להיות מחוברים לחשבון idanhealth או idanshmuely.', no_calendar: 'אין לחשבון הזה גישה ליומן של עידן הבריאות. צריך לשתף את היומן עם החשבון, עם הרשאה לבצע שינויים.'\n  };\n  function errText(e) {\n    var code = e && (e.error || (e.message && e.message.replace(/^.*Error:\\s*/, '')));\n    return errors[code] || 'משהו השתבש. נסו שוב.';\n  }\n  function el(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }\n  function btn(text, cls, onClick) { var b = el('button', 'b ' + (cls || ''), text); b.type = 'button'; b.addEventListener('click', onClick); return b; }\n  function intl(phone) { var d = String(phone || '').replace(/\\D/g, ''); return d.charAt(0) === '0' ? '972' + d.slice(1) : d; }\n  function waLink(phone, text) { return 'https://wa.me/' + intl(phone) + '?text=' + encodeURIComponent(text); }\n\n  function load() {\n    $('date').value = current;\n    $('daytitle').textContent = dayFmt.format(new Date(Date.parse(current + 'T12:00:00Z')));\n    $('list').classList.add('loading');\n    return call('adminDay', current).then(render).catch(function (e) {\n      $('list').classList.remove('loading');\n      $('list').innerHTML = ''; $('summary').textContent = errText(e);\n    });\n  }\n\n  function render(data) {\n    var list = $('list'); list.classList.remove('loading'); list.innerHTML = '';\n    var appts = data.items.filter(function (i) { return i.kind === 'appointment'; }).length;\n    $('summary').textContent = appts + ' תורים · ' + data.open.length + ' תורים פנויים להזמנה באתר';\n    if (!data.items.length) list.appendChild(el('p', 'empty', 'אין אירועים ביום הזה. אפשר לפתוח שעות למטה.'));\n    data.items.forEach(function (it) { list.appendChild(card(it, data.open)); });\n  }\n\n  var labels = { free: 'פנוי להזמנה', closed: 'סגור', appointment: 'תור', other: 'אירוע אחר' };\n\n  function card(it, open) {\n    var c = el('div', 'card ' + it.kind);\n    var row = el('div', 'row');\n    row.appendChild(el('span', 'time', it.allDay ? 'כל היום' : hm(it.start) + '–' + hm(it.end)));\n    row.appendChild(el('span', 'label', labels[it.kind] + (it.fromSite ? ' · מהאתר' : '') + (it.recurring ? ' · חוזר' : '')));\n    c.appendChild(row);\n    if (it.kind === 'appointment' || it.kind === 'other') c.appendChild(el('p', 'name', it.title));\n    if (it.phone) {\n      var p = el('p', 'phone'); var a = el('a', null, it.phone); a.href = 'tel:' + it.phone; a.dir = 'ltr'; p.appendChild(a); c.appendChild(p);\n    }\n    if (it.kind === 'free') {\n      var mine = open.filter(function (s) { return s >= it.start && s < it.end; });\n      var slots = el('div', 'slots');\n      if (!mine.length) slots.appendChild(el('span', null, 'כל השעות כאן תפוסות'));\n      mine.forEach(function (s) { slots.appendChild(el('span', 'slot', hm(s))); });\n      c.appendChild(slots);\n    }\n    var acts = el('div', 'acts'), panel = el('div'), msg = el('p', 'msg'); msg.setAttribute('aria-live', 'polite');\n    if ((it.kind === 'free' || it.kind === 'closed') && !it.recurring) {\n      acts.appendChild(btn(it.kind === 'free' ? 'מחיקת הזמן הפנוי' : 'פתיחה מחדש', 'o', function () {\n        call('adminRemoveBlock', it.id, it.start).then(function (r) { if (r.ok) load(); else { msg.className = 'msg err'; msg.textContent = errText(r); } })\n          .catch(function (e) { msg.className = 'msg err'; msg.textContent = errText(e); });\n      }));\n    }\n    if (it.kind === 'appointment' && !it.recurring) {\n      acts.appendChild(btn('העברה', 'o', function () { panel.innerHTML = ''; panel.appendChild(movePanel(it, msg)); }));\n      acts.appendChild(btn('ביטול', 'o', function () { panel.innerHTML = ''; panel.appendChild(cancelPanel(it, msg)); }));\n    }\n    if (it.recurring && (it.kind === 'appointment' || it.kind === 'free')) c.appendChild(el('p', 'msg', 'אירוע חוזר: שינויים בו עושים ביומן גוגל.'));\n    if (acts.childNodes.length) c.appendChild(acts);\n    c.appendChild(panel); c.appendChild(msg);\n    return c;\n  }\n\n  function reopenBox(id, text) {\n    var w = el('label', 'check'); var i = el('input'); i.type = 'checkbox'; i.checked = true; i.id = id;\n    w.appendChild(i); w.appendChild(document.createTextNode(text)); return { wrap: w, input: i };\n  }\n\n  function movePanel(it, msg) {\n    var p = el('div', 'panel');\n    var two = el('div', 'two');\n    var d1 = el('div'), l1 = el('label', null, 'יום'), i1 = el('input'); i1.type = 'date'; i1.value = current; i1.id = 'mv-d-' + it.id;\n    l1.htmlFor = i1.id; d1.appendChild(l1); d1.appendChild(i1);\n    var d2 = el('div'), l2 = el('label', null, 'שעה'), i2 = el('input'); i2.type = 'time'; i2.step = 600; i2.value = hm(it.start); i2.id = 'mv-t-' + it.id;\n    l2.htmlFor = i2.id; d2.appendChild(l2); d2.appendChild(i2);\n    two.appendChild(d1); two.appendChild(d2); p.appendChild(two);\n    var ro = reopenBox('mv-r-' + it.id, 'לפתוח את השעה הישנה להזמנה באתר'); p.appendChild(ro.wrap);\n    var acts = el('div', 'acts');\n    function go(force) {\n      msg.className = 'msg'; msg.textContent = 'מעביר...';\n      call('adminMove', it.id, it.start, i1.value, i2.value, ro.input.checked, !!force).then(function (r) {\n        if (r.ok) { done(msg, r, 'move'); return; }\n        if (r.error === 'overlap') { askForce(msg, 'בזמן הזה כבר יש אירוע ביומן. להעביר בכל זאת?', function () { go(true); }); return; }\n        msg.className = 'msg err'; msg.textContent = errText(r);\n      }).catch(function (e) { msg.className = 'msg err'; msg.textContent = errText(e); });\n    }\n    acts.appendChild(btn('אישור ההעברה', '', function () { go(false); }));\n    p.appendChild(acts);\n    return p;\n  }\n\n  function cancelPanel(it, msg) {\n    var p = el('div', 'panel');\n    p.appendChild(el('p', null, 'לבטל את התור של ' + it.title + ' ב-' + hm(it.start) + '?'));\n    var ro = reopenBox('cn-r-' + it.id, 'לפתוח את השעה להזמנה באתר'); p.appendChild(ro.wrap);\n    var acts = el('div', 'acts');\n    acts.appendChild(btn('כן, לבטל', 'r', function () {\n      msg.className = 'msg'; msg.textContent = 'מבטל...';\n      call('adminCancel', it.id, it.start, ro.input.checked).then(function (r) {\n        if (r.ok) { done(msg, r, 'cancel'); return; }\n        msg.className = 'msg err'; msg.textContent = errText(r);\n      }).catch(function (e) { msg.className = 'msg err'; msg.textContent = errText(e); });\n    }));\n    p.appendChild(acts);\n    return p;\n  }\n\n  function askForce(msg, text, yes) {\n    msg.className = 'msg err'; msg.textContent = text + ' ';\n    msg.appendChild(btn('כן', 'o', yes));\n  }\n\n  function done(msg, r, kind) {\n    load().then(function () {\n      var top = $('topmsg'); top.className = 'msg ok'; top.innerHTML = '';\n      var when = shortFmt.format(new Date(r.start)) + ' בשעה ' + hm(r.start);\n      top.appendChild(document.createTextNode(kind === 'move' ? 'התור של ' + r.name + ' הועבר ל' + when + '. ' : 'התור של ' + r.name + ' בוטל. '));\n      if (r.phone) {\n        var text = kind === 'move'\n          ? 'שלום ' + r.name + ', התור שלך הועבר ל' + when + '. אם המועד לא מתאים, אפשר לכתוב לי כאן.\\nעידן הבריאות'\n          : 'שלום ' + r.name + ', התור שלך ב' + when + ' בוטל. אשמח לקבוע מועד אחר, אפשר לכתוב לי כאן.\\nעידן הבריאות';\n        var a = el('a', 'b wa', 'הודעה למטופל בוואטסאפ'); a.href = waLink(r.phone, text); a.target = '_blank'; a.rel = 'noopener noreferrer';\n        top.appendChild(a);\n      }\n      top.scrollIntoView({ block: 'center' });\n    });\n  }\n\n  function simple(fn, msgId, args, okText) {\n    var m = $(msgId); m.className = 'msg'; m.textContent = '...';\n    return call.apply(null, [fn].concat(args)).then(function (r) {\n      if (r.ok) { m.className = 'msg ok'; m.textContent = okText; load(); return; }\n      if (r.error === 'overlap') { askForce(m, 'בזמן הזה כבר יש אירוע ביומן. להוסיף בכל זאת?', function () { simple(fn, msgId, args.slice(0, 4).concat([true]), okText); }); return; }\n      m.className = 'msg err'; m.textContent = errText(r);\n    }).catch(function (e) { m.className = 'msg err'; m.textContent = errText(e); });\n  }\n\n  $('openGo').addEventListener('click', function () { simple('adminOpen', 'openMsg', [current, $('openFrom').value, $('openTo').value], 'השעות נפתחו להזמנה.'); });\n  $('closeGo').addEventListener('click', function () { simple('adminClose', 'closeMsg', [current, $('closeFrom').value, $('closeTo').value], 'השעות נסגרו.'); });\n  $('addGo').addEventListener('click', function () {\n    var n = $('addName').value.trim();\n    if (n.length < 2) { $('addMsg').className = 'msg err'; $('addMsg').textContent = errors.name; return; }\n    simple('adminAdd', 'addMsg', [n, $('addPhone').value.trim(), current, $('addTime').value], 'התור נוסף.').then(function () { $('addName').value = ''; $('addPhone').value = ''; });\n  });\n  $('prev').addEventListener('click', function () { current = shiftKey(current, -1); $('topmsg').textContent = ''; load(); });\n  $('next').addEventListener('click', function () { current = shiftKey(current, 1); $('topmsg').textContent = ''; load(); });\n  $('today').addEventListener('click', function () { current = todayKey(); $('topmsg').textContent = ''; load(); });\n  $('date').addEventListener('change', function () { if (this.value) { current = this.value; $('topmsg').textContent = ''; load(); } });\n  if (!hasServer) $('demo').hidden = false;\n  load();\n})();\n</script>\n</body>\n</html>\n";
