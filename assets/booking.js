(function () {
  var TZ = 'Asia/Jerusalem';
  var API = window.IDAN_BOOKING_API || '';
  var demo = /[?&]demo=1/.test(location.search);
  var $ = function (id) { return document.getElementById(id); };
  var app = $('booking-app'), mine = $('booking-mine'), fallback = $('booking-fallback');
  if (!app) return;
  if (!demo && !/^https:\/\/script\.google\.com\/macros\/s\//.test(API)) return;
  fallback.hidden = true;
  if (demo) $('booking-demo').hidden = false;

  var SLOT_MS = 40 * 60000;
  var WA = 'https://wa.me/972502850950';
  var dayFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'numeric' });
  var longFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
  var timeFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
  var keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  function when(ms) { var d = new Date(ms); return longFmt.format(d) + ' בשעה ' + timeFmt.format(d); }
  var STORE = demo ? 'idanBookingDemo' : 'idanBooking';

  /* ---------- שמירה במכשיר ---------- */
  function loadTokens() { try { return JSON.parse(localStorage.getItem(STORE) || '[]'); } catch (e) { return []; } }
  function saveTokens(list) { try { localStorage.setItem(STORE, JSON.stringify(list)); } catch (e) {} }
  function rememberToken(token, start) {
    var list = loadTokens().filter(function (x) { return x.t !== token; });
    list.push({ t: token, s: start }); saveTokens(list);
  }
  function forgetToken(token) { saveTokens(loadTokens().filter(function (x) { return x.t !== token; })); }

  /* ---------- שרת אמיתי או הדגמה ---------- */
  var server = demo ? demoServer() : {
    slots: function () { return fetch(API).then(function (r) { return r.json(); }); },
    mine: function (t) { return fetch(API + '?action=mine&token=' + encodeURIComponent(t)).then(function (r) { return r.json(); }); },
    post: function (body) {
      return fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json(); });
    }
  };

  function demoServer() {
    var KEY = 'idanDemoData';
    function data() { try { return JSON.parse(localStorage.getItem(KEY)) || { bookings: {} }; } catch (e) { return { bookings: {} }; } }
    function save(d) { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) {} }
    function token() { var a = new Uint8Array(32); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
    function baseSlots() {
      var out = [], now = Date.now();
      for (var d = 1; d <= 10; d++) {
        var key = keyFmt.format(new Date(now + d * 86400000));
        var wd = new Date(key + 'T12:00:00Z').getUTCDay();
        if (wd === 5 || wd === 6) continue;
        ['09:00', '09:40', '10:20', '11:00', '11:40', '16:00', '16:40'].forEach(function (t, i) {
          if ((d + i) % 3 === 0) return;
          var guess = Date.parse(key + 'T' + t + ':00Z');
          var local = new Date(guess).toLocaleString('en-US', { timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit' });
          var diff = (parseInt(local.slice(0, 2), 10) % 24) * 60 + parseInt(local.slice(3, 5), 10) - (parseInt(t.slice(0, 2), 10) * 60 + parseInt(t.slice(3, 5), 10));
          out.push(guess - diff * 60000);
        });
      }
      return out;
    }
    function free() {
      var taken = {}; var b = data().bookings;
      Object.keys(b).forEach(function (k) { taken[b[k].start] = 1; });
      return baseSlots().filter(function (s) { return !taken[s]; });
    }
    function iso(ms) { return new Date(ms).toISOString(); }
    function wait(v) { return new Promise(function (r) { setTimeout(function () { r(v); }, 400); }); }
    return {
      slots: function () { return wait({ ok: true, changeLimitMinutes: 720, slots: free().map(function (s) { return { start: iso(s), end: iso(s + SLOT_MS) }; }) }); },
      mine: function (t) {
        var b = data().bookings[t];
        if (!b) return wait({ ok: false, error: 'not_found' });
        return wait({ ok: true, start: iso(b.start), end: iso(b.start + SLOT_MS), canChange: b.start - Date.now() >= 43200000, changeLimitMinutes: 720 });
      },
      post: function (body) {
        var d = data(), s = Date.parse(body.start);
        if (body.action === 'cancel') {
          if (!d.bookings[body.token]) return wait({ ok: false, error: 'not_found' });
          delete d.bookings[body.token]; save(d); return wait({ ok: true });
        }
        if (body.action === 'move') {
          if (!d.bookings[body.token]) return wait({ ok: false, error: 'not_found' });
          if (free().indexOf(s) < 0) return wait({ ok: false, error: 'taken' });
          d.bookings[body.token].start = s; save(d); return wait({ ok: true, start: iso(s), end: iso(s + SLOT_MS) });
        }
        if (free().indexOf(s) < 0) return wait({ ok: false, error: 'taken' });
        var t = token(); d.bookings[t] = { start: s }; save(d);
        return wait({ ok: true, start: iso(s), end: iso(s + SLOT_MS), token: t, changeLimitMinutes: 720 });
      }
    };
  }

  /* ---------- בחירת יום ושעה ---------- */
  var state = { slots: [], day: null, slot: null, mode: 'book', moving: null, limit: 720 };
  function setMsg(text, isError) { var m = $('booking-msg'); m.textContent = text || ''; m.className = isError ? 'bk-err' : ''; }

  function loadSlots() {
    setMsg('טוען שעות פנויות...');
    return server.slots().then(function (data) {
      if (!data.ok) throw new Error('server');
      state.limit = data.changeLimitMinutes || state.limit;
      state.slots = data.slots.map(function (s) { return { start: Date.parse(s.start), iso: s.start }; });
      setMsg(''); renderDays();
    }).catch(function () {
      setMsg('לא הצלחנו לטעון את השעות הפנויות. אפשר לנסות שוב בעוד רגע, או לשלוח הודעה בוואטסאפ.', true);
    });
  }

  function renderDays() {
    var days = {}, order = [];
    state.slots.forEach(function (s) {
      var k = keyFmt.format(new Date(s.start));
      if (!days[k]) { days[k] = []; order.push(k); }
      days[k].push(s);
    });
    state.days = days;
    var wrap = $('booking-days'); wrap.innerHTML = '';
    if (!order.length) { $('booking-times').innerHTML = ''; if ($('booking-picker')) $('booking-picker').hidden = true; setMsg('כרגע אין תורים פנויים באתר. אפשר לשלוח הודעה בוואטסאפ ונמצא זמן.'); return; }
    if ($('booking-picker')) $('booking-picker').hidden = false;
    if (!state.day || !days[state.day]) state.day = order[0];
    order.forEach(function (k) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'bk-day';
      b.textContent = dayFmt.format(days[k][0].start);
      b.setAttribute('aria-pressed', String(k === state.day));
      b.addEventListener('click', function () { state.day = k; state.slot = null; renderDays(); });
      wrap.appendChild(b);
    });
    renderTimes();
  }

  function renderTimes() {
    var wrap = $('booking-times'); wrap.innerHTML = '';
    var list = state.days[state.day] || [];
    var tt = $('booking-times-title'); if (tt) tt.textContent = list.length ? 'שעות פנויות ב' + dayFmt.format(list[0].start) : 'שעות פנויות';
    (state.days[state.day] || []).forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'bk-time';
      b.textContent = timeFmt.format(new Date(s.start));
      b.setAttribute('aria-pressed', String(state.slot === s));
      b.addEventListener('click', function () { state.slot = s; renderTimes(); showChoice(); });
      wrap.appendChild(b);
    });
    if (!state.slot) { $('booking-form').hidden = true; $('booking-move').hidden = true; }
  }

  function range(ms) { var d = new Date(ms); return longFmt.format(d) + ', ' + timeFmt.format(d) + '–' + timeFmt.format(new Date(ms + SLOT_MS)); }

  function showChoice() {
    if (state.mode === 'move') {
      $('booking-move-to').textContent = range(state.slot.start);
      var lateMove = state.slot.start - Date.now() < state.limit * 60000;
      $('bk-move-late').hidden = !lateMove;
      $('bk-move-late').textContent = 'שימו לב: המועד החדש בעוד פחות מ-' + (state.limit / 60) + ' שעות, ולכן אחרי ההעברה לא יהיה אפשר לשנות או לבטל אותו באתר.';
      $('booking-move').hidden = false; $('bk-move-err').textContent = '';
      $('bk-move-go').focus();
    } else {
      $('booking-chosen').textContent = range(state.slot.start);
      var late = state.slot.start - Date.now() < state.limit * 60000;
      $('bk-late-note').hidden = !late;
      $('bk-late-note').textContent = 'שימו לב: התור הזה בעוד פחות מ-' + (state.limit / 60) + ' שעות, ולכן לא יהיה אפשר לשנות או לבטל אותו באתר. לשינוי אפשר לשלוח הודעה בוואטסאפ.';
      $('booking-form').hidden = false;
      $('bk-name').focus();
    }
  }

  var errors = {
    taken: 'השעה הזאת נתפסה הרגע. בחרו שעה אחרת.', name: 'נא למלא שם.', phone: 'נא למלא מספר טלפון תקין.',
    limit: 'כבר נקבעו כמה תורים מהמספר הזה היום. לשינוי אפשר לשלוח הודעה בוואטסאפ.', busy: 'המערכת עמוסה רגע. נסו שוב.',
    not_found: 'לא מצאנו את התור הזה. ייתכן שבוטל או שונה. אפשר לשלוח הודעה בוואטסאפ.'
  };
  function tooLate() { return 'אפשר לשנות או לבטל עד ' + (state.limit / 60) + ' שעות לפני הטיפול. עכשיו אפשר לשלוח הודעה בוואטסאפ.'; }

  /* ---------- קביעת תור ---------- */
  $('booking-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('bk-name').value.trim(), phone = $('bk-phone').value.trim();
    var picked = document.querySelector('#bk-gender input:checked');
    var err = $('bk-err'); err.textContent = '';
    if (name.length < 2) { err.textContent = errors.name; return; }
    if (!picked) { err.textContent = 'נא לבחור מטופל או מטופלת.'; document.querySelector('#bk-gender input').focus(); return; }
    if (phone.replace(/\D/g, '').length < 9) { err.textContent = errors.phone; return; }
    var btn = $('bk-submit'); btn.disabled = true; btn.textContent = 'קובע...';
    server.post({ action: 'book', name: name, gender: picked.value, phone: phone, start: state.slot.iso, website: $('bk-website').value }).then(function (res) {
      btn.disabled = false; btn.textContent = 'קביעת התור';
      if (res.ok) { rememberToken(res.token, Date.parse(res.start)); showDone(res.token, Date.parse(res.start), 'התור נקבע'); return; }
      err.textContent = errors[res.error] || 'משהו השתבש. אפשר לנסות שוב או לשלוח הודעה בוואטסאפ.';
      if (res.error === 'taken') { state.slot = null; loadSlots(); }
    }).catch(function () { btn.disabled = false; btn.textContent = 'קביעת התור'; err.textContent = 'אין חיבור כרגע. נסו שוב בעוד רגע.'; });
  });

  function manageLink(token) {
    return location.origin + location.pathname + (demo ? '?demo=1' : '') + '#t=' + token;
  }

  function showDone(token, start, title) {
    app.hidden = true; mine.hidden = true;
    var done = $('booking-done'); done.hidden = false;
    $('bk-done-title').textContent = title;
    $('bk-done-when').textContent = when(start) + (demo ? ' (הדגמה, שום דבר לא נשמר ביומן)' : '');
    var link = manageLink(token);
    $('bk-link').value = link;
    $('bk-wa').href = 'https://wa.me/?text=' + encodeURIComponent('התור שלי בעידן הבריאות: ' + when(start) + '\nלשינוי או ביטול: ' + link);
    var lateDone = start - Date.now() < state.limit * 60000;
    $('bk-limit-note').textContent = lateDone
      ? 'התור בעוד פחות מ-' + (state.limit / 60) + ' שעות, ולכן אי אפשר לשנות או לבטל אותו באתר. לשינוי אפשר לשלוח הודעה בוואטסאפ.'
      : 'אפשר לשנות או לבטל עד ' + (state.limit / 60) + ' שעות לפני הטיפול, דרך הקישור האישי. הקישור נשמר גם בדפדפן הזה, ואפשר לשלוח אותו לעצמכם בוואטסאפ.';
    done.scrollIntoView({ block: 'start' });
  }

  $('bk-copy').addEventListener('click', function () {
    var input = $('bk-link'), status = $('bk-copy-status');
    function ok() { status.textContent = 'הקישור הועתק.'; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value).then(ok, function () { input.select(); status.textContent = 'סמנו את הקישור והעתיקו.'; });
    } else { input.select(); try { document.execCommand('copy'); ok(); } catch (e) { status.textContent = 'סמנו את הקישור והעתיקו.'; } }
  });

  /* ---------- התור שלי: שינוי וביטול ---------- */
  function showMine(token) {
    return server.mine(token).then(function (res) {
      if (!res.ok) { forgetToken(token); return false; }
      state.limit = res.changeLimitMinutes || state.limit;
      rememberToken(token, Date.parse(res.start));
      state.moving = { token: token, start: Date.parse(res.start) };
      mine.hidden = false;
      $('bk-mine-when').textContent = when(Date.parse(res.start));
      $('bk-mine-actions').hidden = !res.canChange;
      $('bk-mine-late').hidden = !!res.canChange;
      $('bk-mine-late').textContent = tooLate();
      $('bk-cancel-confirm').hidden = true;
      $('bk-mine-err').textContent = '';
      return true;
    }).catch(function () { return false; });
  }

  $('bk-mine-move').addEventListener('click', function () {
    state.mode = 'move'; state.slot = null;
    $('booking-pick-title').textContent = 'בחרו מועד חדש לתור'; $('booking-pick-help').textContent = 'בחרו יום ושעה חדשים, ואשרו את ההעברה.';
    app.hidden = false; renderTimes();
    $('booking-pick-title').scrollIntoView({ block: 'start' });
  });
  $('bk-move-back').addEventListener('click', function () {
    state.mode = 'book'; state.slot = null; $('booking-pick-title').textContent = 'קביעת תור חדש'; $('booking-pick-help').textContent = 'בחרו יום ושעה פנויים לטיפול (40 דקות), ומלאו שם וטלפון.'; renderTimes();
  });
  $('bk-move-go').addEventListener('click', function () {
    var btn = this, err = $('bk-move-err'); btn.disabled = true; err.textContent = '';
    server.post({ action: 'move', token: state.moving.token, start: state.slot.iso }).then(function (res) {
      btn.disabled = false;
      if (res.ok) { rememberToken(state.moving.token, Date.parse(res.start)); state.mode = 'book'; showDone(state.moving.token, Date.parse(res.start), 'התור הועבר'); return; }
      err.textContent = res.error === 'too_late' ? tooLate() : (errors[res.error] || 'משהו השתבש. התור הקודם שלך נשאר כמו שהוא.');
      if (res.error === 'taken') { state.slot = null; loadSlots(); }
    }).catch(function () { btn.disabled = false; err.textContent = 'אין חיבור כרגע. התור הקודם שלך נשאר כמו שהוא.'; });
  });

  $('bk-mine-cancel').addEventListener('click', function () { $('bk-cancel-confirm').hidden = false; $('bk-cancel-yes').focus(); });
  $('bk-cancel-no').addEventListener('click', function () { $('bk-cancel-confirm').hidden = true; });
  $('bk-cancel-yes').addEventListener('click', function () {
    var btn = this, err = $('bk-mine-err'); btn.disabled = true; err.textContent = '';
    server.post({ action: 'cancel', token: state.moving.token }).then(function (res) {
      btn.disabled = false;
      if (res.ok) {
        forgetToken(state.moving.token);
        mine.innerHTML = '<div class="bk-done"><h2>התור בוטל</h2><p>השעה שוחררה. אפשר לקבוע תור חדש למטה.</p></div>';
        if (location.hash) history.replaceState(null, '', location.pathname + location.search);
        state.mode = 'book'; app.hidden = false; loadSlots();
        return;
      }
      err.textContent = res.error === 'too_late' ? tooLate() : (errors[res.error] || 'משהו השתבש. אפשר לנסות שוב או לשלוח הודעה בוואטסאפ.');
    }).catch(function () { btn.disabled = false; err.textContent = 'אין חיבור כרגע. נסו שוב בעוד רגע.'; });
  });

  /* ---------- התחלה ---------- */
  var fromLink = (location.hash.match(/[#&]t=([a-f0-9]{64})/) || [])[1];
  var stored = loadTokens().filter(function (x) { return x.s > Date.now() - 3600000; }).map(function (x) { return x.t; });
  saveTokens(loadTokens().filter(function (x) { return x.s > Date.now() - 3600000; }));
  var first = fromLink || stored[stored.length - 1];
  app.hidden = false;
  loadSlots();
  if (first) {
    showMine(first).then(function (found) {
      if (!found && fromLink) { mine.hidden = false; mine.innerHTML = '<p class="booking-note">' + errors.not_found + '</p>'; }
    });
  }
})();
