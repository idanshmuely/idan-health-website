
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
