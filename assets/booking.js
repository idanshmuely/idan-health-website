(function () {
  var TZ = 'Asia/Jerusalem';
  var api = window.IDAN_BOOKING_API || '';
  var demo = /[?&]demo=1/.test(location.search);
  var root = document.getElementById('booking-app');
  var fallback = document.getElementById('booking-fallback');
  if (!root) return;
  if (!demo && !/^https:\/\/script\.google\.com\/macros\/s\//.test(api)) return;
  fallback.hidden = true;
  root.hidden = false;

  var dayFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'numeric' });
  var longFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
  var timeFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
  var keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  var $ = function (id) { return document.getElementById(id); };
  var state = { slots: [], day: null, slot: null };

  function demoSlots() {
    var out = [], now = new Date();
    for (var d = 1; d <= 10; d++) {
      var base = new Date(now.getTime() + d * 86400000);
      var key = keyFmt.format(base);
      var wd = new Date(key + 'T12:00:00Z').getUTCDay();
      if (wd === 5 || wd === 6) continue;
      var off = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' }).formatToParts(base).filter(function (p) { return p.type === 'timeZoneName'; })[0].value.replace('GMT', '') || '+2';
      var sign = off[0] === '-' ? '-' : '+', hh = ('0' + off.replace(/[+-]/, '').split(':')[0]).slice(-2);
      ['09:00', '09:40', '10:20', '11:00', '11:40', '16:00', '16:40'].forEach(function (t, i) {
        if ((d + i) % 3 === 0) return;
        var s = Date.parse(key + 'T' + t + ':00' + sign + hh + ':00');
        out.push({ start: new Date(s).toISOString(), end: new Date(s + 2400000).toISOString() });
      });
    }
    return out;
  }

  function setMsg(text, isError) {
    var m = $('booking-msg'); m.textContent = text || ''; m.style.color = isError ? '#a32d2d' : '';
  }

  function load() {
    setMsg('טוען שעות פנויות...');
    var p = demo ? Promise.resolve({ ok: true, slots: demoSlots() }) : fetch(api, { method: 'GET' }).then(function (r) { return r.json(); });
    p.then(function (data) {
      if (!data.ok) throw new Error('server');
      state.slots = data.slots.map(function (s) { return { start: Date.parse(s.start), iso: s.start }; });
      setMsg('');
      renderDays();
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
    if (!order.length) {
      $('booking-times').innerHTML = '';
      setMsg('כרגע אין תורים פנויים באתר. אפשר לשלוח הודעה בוואטסאפ ונמצא זמן.');
      return;
    }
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
    (state.days[state.day] || []).forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'bk-time';
      b.textContent = timeFmt.format(new Date(s.start));
      b.setAttribute('aria-pressed', String(state.slot === s));
      b.addEventListener('click', function () { state.slot = s; renderTimes(); showForm(); });
      wrap.appendChild(b);
    });
    if (!state.slot) $('booking-form').hidden = true;
  }

  function showForm() {
    var s = state.slot, d = new Date(s.start);
    $('booking-chosen').textContent = longFmt.format(d) + ', ' + timeFmt.format(d) + '–' + timeFmt.format(new Date(s.start + 2400000));
    $('booking-form').hidden = false;
    $('bk-name').focus();
  }

  $('booking-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('bk-name').value.trim(), phone = $('bk-phone').value.trim();
    $('bk-err').textContent = '';
    if (name.length < 2) { $('bk-err').textContent = 'נא למלא שם.'; return; }
    if (phone.replace(/\D/g, '').length < 9) { $('bk-err').textContent = 'נא למלא מספר טלפון תקין.'; return; }
    var btn = $('bk-submit'); btn.disabled = true; btn.textContent = 'קובע...';
    var payload = { name: name, phone: phone, start: state.slot.iso, website: $('bk-website').value };
    var p = demo ? new Promise(function (r) { setTimeout(function () { r({ ok: true }); }, 600); })
      : fetch(api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) }).then(function (r) { return r.json(); });
    p.then(function (res) {
      btn.disabled = false; btn.textContent = 'קביעת התור';
      if (res.ok) {
        var d = new Date(state.slot.start);
        root.innerHTML = '<div class="bk-done"><h2>התור נקבע</h2><p></p><p>נשמח לראותך. אם צריך לשנות, אפשר לשלוח הודעה בוואטסאפ.</p></div>';
        root.querySelector('.bk-done p').textContent = longFmt.format(d) + ' בשעה ' + timeFmt.format(d) + (demo ? ' (הדגמה, שום דבר לא נשמר)' : '');
        return;
      }
      var msgs = { taken: 'השעה הזאת נתפסה הרגע. בחרו שעה אחרת.', name: 'נא למלא שם.', phone: 'נא למלא מספר טלפון תקין.', limit: 'כבר נקבעו כמה תורים מהמספר הזה היום. לשינוי אפשר לשלוח הודעה בוואטסאפ.', busy: 'המערכת עמוסה רגע. נסו שוב.' };
      $('bk-err').textContent = msgs[res.error] || 'משהו השתבש. אפשר לנסות שוב או לשלוח הודעה בוואטסאפ.';
      if (res.error === 'taken') { state.slot = null; load(); }
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'קביעת התור';
      $('bk-err').textContent = 'אין חיבור כרגע. נסו שוב בעוד רגע.';
    });
  });

  if (demo) $('booking-demo').hidden = false;
  load();
})();
