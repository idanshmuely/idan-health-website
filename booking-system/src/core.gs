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
