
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
