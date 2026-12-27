/* ===== Chat server for עידן הבריאות (separate Apps Script project) =====
   It has no calendar access and stores nothing visitors write.
   Optional: Project Settings > Script properties > GEMINI_API_KEY (and GEMINI_MODEL).
   Without a key it answers only from the site's own text. */
var CHAT_LIMITS = { PER_MINUTE: 20, PER_DAY: 400, DEFAULT_MODEL: 'gemini-3.5-flash-lite' };

function doGet() { return chatJson_({ ok: true, service: 'idan-chat' }); }

function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return chatJson_({ ok: false, error: 'bad_request' }); }
  try { return chatJson_(chatReply_(body)); }
  catch (err) { return chatJson_({ ok: false, error: 'server' }); }
}

function chatReply_(body) {
  var msg = ChatCore.clean(body && body.message);
  if (!msg) return { ok: false, error: 'empty' };
  var kind = ChatCore.safety(msg);
  if (kind) return withOk_(ChatCore.safeAnswer(kind));
  if (!underLimit_()) return { ok: false, error: 'busy' };
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('GEMINI_API_KEY');
  var site = ChatCore.siteAnswer(SITE_DOCS, msg);
  if (!key) return withOk_(site);
  var hits = ChatCore.search(SITE_DOCS, msg, 3);
  var context = hits.length ? hits.map(function (d, i) { return '[' + (i + 1) + '] ' + d.p + ' – ' + d.t + ':\n' + d.x; }).join('\n\n')
                            : '(לא נמצאו קטעים מתאימים באתר)';
  var contents = ChatCore.cleanHistory(body.history).map(function (t) {
    return { role: t.role === 'bot' ? 'model' : 'user', parts: [{ text: t.text }] };
  });
  contents.push({ role: 'user', parts: [{ text: 'קטעים מאתר עידן הבריאות:\n' + context + '\n\nשאלת המשתמש:\n' + msg }] });
  var model = props.getProperty('GEMINI_MODEL') || CHAT_LIMITS.DEFAULT_MODEL;
  var text = null;
  try {
    var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-goog-api-key': key },
      payload: JSON.stringify({
        systemInstruction: { parts: [{ text: ChatCore.SYSTEM }] },
        contents: contents,
        generationConfig: { temperature: 0.3, maxOutputTokens: 600 }
      })
    });
    if (res.getResponseCode() === 200) {
      var data = JSON.parse(res.getContentText());
      var parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
      if (parts) text = parts.map(function (p) { return p.text || ''; }).join('');
    }
  } catch (err) { text = null; }
  text = ChatCore.checkOut(text);
  if (!text) return withOk_(site);
  return { ok: true, mode: 'ai', text: text, sources: hits.map(function (d) { return { title: d.t, url: d.u }; }), wa: true };
}

function withOk_(a) { a.ok = true; return a; }

function underLimit_() {
  var cache = CacheService.getScriptCache();
  var tz = 'Asia/Jerusalem', now = new Date();
  var mKey = 'cm_' + Utilities.formatDate(now, tz, 'yyyyMMddHHmm');
  var dKey = 'cd_' + Utilities.formatDate(now, tz, 'yyyyMMdd');
  var m = Number(cache.get(mKey) || 0), d = Number(cache.get(dKey) || 0);
  if (m >= CHAT_LIMITS.PER_MINUTE || d >= CHAT_LIMITS.PER_DAY) return false;
  cache.put(mKey, String(m + 1), 120);
  cache.put(dKey, String(d + 1), 21600);
  return true;
}

function chatJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
