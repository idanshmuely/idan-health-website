/* Consultation page UI. Answers from the site's text; uses the chat server only when its address is set. */
(function () {
  var log = document.getElementById('chat-log'), form = document.getElementById('chat-form'), input = document.getElementById('chat-input');
  if (!log || !form || !input) return;
  var docs = window.IDAN_SITE_DOCS || [], api = (window.IDAN_CHAT_API || '').trim();
  var history = [], sent = 0, MAX_PER_PAGE = 20, busy = false;
  var base = location.pathname.indexOf('/consultation/') >= 0 ? '../' : '';

  function add(role, text, sources, wa) {
    var box = document.createElement('div'); box.className = 'msg ' + role;
    String(text).split('\n').forEach(function (line, i) {
      if (i) box.appendChild(document.createElement('br'));
      box.appendChild(document.createTextNode(line));
    });
    if (sources && sources.length) {
      var s = document.createElement('div'); s.className = 'msg-links';
      sources.forEach(function (src) {
        if (!/^[a-z-]+\/index\.html$/.test(src.url)) return;
        var a = document.createElement('a'); a.href = base + src.url; a.textContent = src.title; s.appendChild(a);
      });
      box.appendChild(s);
    }
    if (wa) {
      var w = document.createElement('a'); w.className = 'msg-wa'; w.href = ChatCore.WA; w.target = '_blank'; w.rel = 'noopener noreferrer';
      w.textContent = 'לכתוב לעידן בוואטסאפ'; box.appendChild(w);
    }
    log.appendChild(box); log.scrollTop = log.scrollHeight;
    return box;
  }
  function finish(ans, msg) {
    add('bot', ans.text, ans.sources, ans.wa);
    history.push({ role: 'user', text: msg }, { role: 'bot', text: ans.text });
    history = history.slice(-6);
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    var msg = ChatCore.clean(input.value);
    if (!msg) return;
    if (sent >= MAX_PER_PAGE) { add('bot', 'הגעתם למספר השאלות האפשרי כאן. להמשך אפשר לכתוב לעידן בוואטסאפ.', [], true); return; }
    sent++; input.value = ''; add('user', msg);
    var kind = ChatCore.safety(msg);
    if (kind) { finish(ChatCore.safeAnswer(kind), msg); return; }
    if (!api) { finish(ChatCore.siteAnswer(docs, msg), msg); return; }
    busy = true; var wait = add('bot wait', 'רגע, בודק…');
    fetch(api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'chat', message: msg, history: history }) })
      .then(function (r) { return r.json(); })
      .then(function (d) { wait.remove(); if (d && d.ok && d.text) finish(d, msg); else finish(ChatCore.siteAnswer(docs, msg), msg); })
      .catch(function () { wait.remove(); finish(ChatCore.siteAnswer(docs, msg), msg); })
      .then(function () { busy = false; });
  });
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit')); } });
})();
