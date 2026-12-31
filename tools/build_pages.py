#!/usr/bin/env python3
"""Builds the content pages, the consultation page, nav and site-docs for the static site.
Safe to rerun: it never touches booking/ content (only its nav, css version and chat button)."""
import re, json, os, html, sys
ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'content-src')
CSSV = '10'
def rd(p): return open(os.path.join(ROOT, p), encoding='utf-8').read()
def wr(p, s):
    full = os.path.join(ROOT, p); os.makedirs(os.path.dirname(full) or '.', exist_ok=True)
    open(full, 'w', encoding='utf-8').write(s)
def frag(n): return open(os.path.join(SRC, n), encoding='utf-8').read()

def nav(pre):
    def a(href, label, cls=''):
        return '<a%s href="%s%s">%s</a>' % (' class="%s"' % cls if cls else '', pre, href, label)
    return ('<nav id="primary-navigation" class="main-nav" aria-label="ניווט ראשי"><ul>'
        '<li>' + a('index.html', 'בית') + '</li>'
        '<li>' + a('consultation/index.html', '🌿 ייעוץ עם ד״ר צ׳אן יאמן') + '</li>'
        '<li>' + a('about/index.html', 'אודות') + '</li>'
        '<li>' + a('treatments/index.html', 'טיפולים') + '</li>'
        '<li class="has-sub">' + a('articles/index.html', 'מאמרים וטיפים') +
          '<ul class="sub-menu"><li>' + a('nutrition/index.html', 'תזונה סינית') + '</li><li>' + a('recipes/index.html', 'מתכונים') + '</li></ul></li>'
        '<li>' + a('recommended-products/index.html', 'מוצרים מומלצים') + '</li>'
        '<li>' + a('contact/index.html', 'יצירת קשר') + '</li>'
        '<li class="nav-mobile-only">' + a('booking/index.html', 'קביעת תור אונליין') + '</li>'
        '</ul></nav>')

def chat_float(pre):
    return '<a class="chat-float" href="%sconsultation/index.html" aria-label="ייעוץ עם ד״ר צ׳אן יאמן">💬</a>' % pre

def fix_common(s, pre):
    s = re.sub(r'<nav id="primary-navigation".*?</nav>', lambda m: nav(pre), s, count=1, flags=re.S)
    s = re.sub(r'style\.css\?v=\d+', 'style.css?v=' + CSSV, s)
    s = re.sub(r'(href="(?:\.\./|/)?)style\.css"', r'\1style.css?v=' + CSSV + '"', s)
    s = re.sub(r'<a class="chat-float".*?</a>', '', s, flags=re.S)
    s = s.replace('</body>', chat_float(pre) + '</body>', 1)
    return s

TEMPLATE = rd('about/index.html')
head_part, rest = TEMPLATE.split('<main id="main">', 1)
tail_part = rest.split('</main>', 1)[1]

def page(path, title, main_html, extra_head='', body_class=''):
    h = re.sub(r'<title>.*?</title>', '<title>%s – עידן הבריאות</title>' % title, head_part, count=1)
    if extra_head: h = h.replace('</head>', extra_head + '</head>', 1)
    if body_class: h = h.replace('<body>', '<body class="%s">' % body_class, 1)
    s = h + '<main id="main">' + main_html + '</main>' + tail_part
    wr(path, fix_common(s, '../'))

def simple(eyebrow, h1, body):
    return ('<div class="page-head"><div class="wrap"><span class="eyebrow">%s</span><h1>%s</h1></div></div>'
            '<div class="wrap content-shell"><article class="entry-content">%s</article></div>') % (eyebrow, h1, body)

WA = 'https://wa.me/972502850950'
# ---------- content pages ----------
page('about/index.html', 'אודות', simple('עידן הבריאות', 'אודות', frag('about.html')))
page('treatments/index.html', 'טיפולים', frag('treatments.html'))
page('articles/index.html', 'מאמרים וטיפים', frag('articles.html'))
page('nutrition/index.html', 'תזונה סינית', frag('nutrition.html'))
page('recipes/index.html', 'מתכונים', frag('recipes.html'))

# recommended products: the one product catalogue. The old "מוצרים בהנחה" page had the same content;
# since Dec 31 2026 its address only forwards here (Google saw the two as duplicates).
disc = rd('recommended-products/index.html')
rec = re.sub(r'<title>.*?</title>', '<title>מוצרים מומלצים – עידן הבריאות</title>', disc, count=1)
rec = rec.replace('<h1>מוצרים בהנחה</h1>', '<h1>מוצרים מומלצים</h1>', 1)
wr('recommended-products/index.html', fix_common(rec, '../'))
wr('discount-products/index.html',
   '<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="UTF-8"><title>מוצרים מומלצים – עידן הבריאות</title>'
   '<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0; url=../recommended-products/">'
   '<script>location.replace("../recommended-products/"+location.search+location.hash);</script></head>'
   '<body><p>הדף עבר: <a href="../recommended-products/">מוצרים מומלצים</a></p></body></html>')

consult_main = (
 '<div class="page-head"><div class="wrap"><span class="eyebrow">עידן הבריאות</span><h1>ייעוץ עם ד״ר צ׳אן יאמן</h1></div></div>'
 '<div class="wrap content-shell"><article class="entry-content consult">'
 + frag('consult-intro.html') +
 '<figure class="consult-figure"><img src="../assets/doctor-chan-original.png" alt="ד״ר צ׳אן יאמן" width="260" loading="eager"></figure>'
 '<p><strong>חדש: ייעוץ היברידי בניסוי</strong> — מתחילים בחיפוש בתכני האתר. המערכת עדיין לא מחוברת למאגר המסמכים המקצועי.</p>'
 '<div class="chat-box" id="chat-box">'
 '<div class="chat-title">🌿 התייעצו עם ד״ר צ׳אן יאמן</div>'
 '<div class="chat-log" id="chat-log" role="log" aria-live="polite">'
 '<p class="msg bot"><strong>שלום!</strong> כאן העוזר הווירטואלי של עידן הבריאות. ספרו מה מטריד אתכם. אשאל שאלות קצרות כשצריך, ואז אציע צעדים אפשריים להקלה.</p>'
 '</div>'
 '<form class="chat-form" id="chat-form" autocomplete="off">'
 '<label class="screen-reader-text" for="chat-input">הקלידו שאלה</label>'
 '<textarea id="chat-input" rows="2" maxlength="500" placeholder="מה תרצו לשאול? (לא להזין פרטים רפואיים מזהים)"></textarea>'
 '<button type="submit" class="pill">שליחה</button></form>'
 '<p class="chat-note">מידע כללי בלבד, לא אבחון או ייעוץ רפואי. אני עוזר וירטואלי ולא רופא. אין לשלוח מידע אישי או מזהה.</p>'
 '</div>'
 '<p>רוצים להתייעץ עם עידן? <a href="' + WA + '" target="_blank" rel="noopener noreferrer">שלחו הודעה בוואטסאפ</a>. אם חיפשתם מוצר שהקליניקה ממליצה עליו, <a href="../recommended-products/index.html">עיינו במוצרים המומלצים</a>.</p>'
 '<p class="note-small">הייעוץ ניתן באמצעות בינה מלאכותית למידע כללי בלבד ואינו מהווה אבחון, טיפול או תחליף לייעוץ רפואי. אין למסור פרטים רפואיים מזהים בצ׳אט. במצב חירום יש לפנות לעזרה רפואית דחופה.</p>'
 '</article></div>')
page('consultation/index.html', 'ייעוץ עם ד״ר צ׳אן יאמן', consult_main,
     '<script src="../assets/chat-config.js?v=1" defer></script><script src="../assets/site-docs.js?v=1" defer></script><script src="../assets/chat.js?v=1" defer></script>', 'consult-page')

# ---------- existing pages: nav, css, chat button ----------
for p, pre in [('index.html', ''), ('booking/index.html', '../'), ('privacy/index.html', '../'),
               ('contact/index.html', '../')]:
    wr(p, fix_common(rd(p), pre))
s404 = rd('404.html')
s404 = re.sub(r'<nav id="primary-navigation".*?</nav>', lambda m: nav('/').replace('/index.html"', '/"').replace('href="/index.html"','href="/"'), s404, count=1, flags=re.S)
s404 = re.sub(r'style\.css(\?v=\d+)?"', 'style.css?v=' + CSSV + '"', s404)
wr('404.html', s404)

# home: nutrition & recipes section (as on the live home page)
home = rd('index.html')
sec = ('<section class="section section-soft" id="home-nutrition"><div class="wrap"><div class="section-title">'
       '<span class="eyebrow">רפואה סינית ביומיום</span><h2>תזונה ומתכונים באווירה טובה</h2>'
       '<p>לגלות את חמשת האלמנטים ולנסות מתכונים ביתיים פשוטים.</p></div><div class="cards cards-2">'
       '<a class="card" href="nutrition/index.html"><div class="emoji">🍵</div><h3>תזונה סינית</h3><p>חמשת האלמנטים, יין ויאנג והתאמה אישית</p></a>'
       '<a class="card" href="recipes/index.html"><div class="emoji">🥬</div><h3>מתכונים</h3><p>כרוב כבוש, תזונה מחזקת יין, יאנג והרגעת הנפש</p></a>'
       '</div></div></section>')
home = re.sub(r'<section class="section section-soft" id="home-nutrition">.*?</section>', '', home, flags=re.S)
home = home.replace('</main>', sec + '</main>', 1)
wr('index.html', home)

# ---------- site docs for the chat ----------
def text_of(x):
    x = re.sub(r'<(script|style)[^>]*>.*?</\1>', ' ', x, flags=re.S)
    x = re.sub(r'<br\s*/?>|</p>|</li>', '\n', x)
    x = re.sub(r'<[^>]+>', ' ', x)
    x = html.unescape(x)
    return re.sub(r'[ \t]+', ' ', re.sub(r'\n\s*', '\n', x)).strip()

def chunks(page_title, url, fragment):
    out = []
    parts = re.split(r'(<h[1-3][^>]*>.*?</h[1-3]>)', fragment, flags=re.S)
    cur_t, cur = page_title, ''
    for p in parts:
        m = re.match(r'<h[1-3][^>]*>(.*?)</h[1-3]>', p, flags=re.S)
        if m:
            if text_of(cur): out.append({'t': cur_t, 'p': page_title, 'u': url, 'x': text_of(cur)})
            cur_t, cur = text_of(m.group(1)), ''
        else:
            cur += p
    if text_of(cur): out.append({'t': cur_t, 'p': page_title, 'u': url, 'x': text_of(cur)})
    return out

docs = []
docs += chunks('אודות', 'about/index.html', frag('about.html'))
docs += chunks('טיפולים', 'treatments/index.html', re.sub(r'<a class="pill[^>]*>.*?</a>', '', frag('treatments.html')))
docs += chunks('מאמרים וטיפים', 'articles/index.html', frag('articles.html'))
docs += chunks('תזונה סינית', 'nutrition/index.html', frag('nutrition.html'))
docs += chunks('מתכונים', 'recipes/index.html', frag('recipes.html'))
cm = re.search(r'<main.*?</main>', rd('contact/index.html'), re.S).group(0)
docs += chunks('יצירת קשר', 'contact/index.html', cm)
dm = re.search(r'<div class="discount-grid">.*?</section>', disc, re.S)
if dm: docs += chunks('מוצרים מומלצים', 'recommended-products/index.html', re.sub(r'<small>[^<]*</small>', '', dm.group(0)))
docs.append({'t': 'קוד קופון למוצרים', 'p': 'מוצרים מומלצים', 'u': 'recommended-products/index.html',
             'x': 'קוד הקופון idan10. אל תשכחו להזין את קוד הקופון בקופה באתרי הספקים (אקוסאפ ונוביקס). המחירים עשויים להשתנות. הקוד idan10 מוזן בקופה באתר הספק, וההנחה כפופה לתנאיו. המידע אינו תחליף לייעוץ רפואי אישי.'})
docs.append({'t': 'קביעת תור', 'p': 'קביעת תור', 'u': 'booking/index.html',
             'x': 'קביעת תור אונליין לטיפול של 40 דקות. אפשר לשנות או לבטל דרך הקישור האישי עד 12 שעות לפני הטיפול, ואחר כך בהודעת וואטסאפ.'})
docs = [d for d in docs if len(d['x']) > 15]
for d in docs: d['x'] = d['x'][:1200]
js = json.dumps(docs, ensure_ascii=False)
wr('assets/site-docs.js', '/* generated by tools/build_pages.py */\nwindow.IDAN_SITE_DOCS=' + js + ';\n')
wr('chat-system/site-docs.json', js)

# ---------- one main address per page for search engines (canonical) ----------
SITE = 'https://idanhealth.co.il/'
CANON = {'discount-products/index.html': 'recommended-products/'}
for dirpath, dirs, files in os.walk(ROOT):
    rel_dir = os.path.relpath(dirpath, ROOT)
    if rel_dir.split(os.sep)[0] in ('.git', 'content-src', 'tools', 'booking-system', 'chat-system', 'assets'): continue
    for f in files:
        if f != 'index.html': continue
        rel = os.path.normpath(os.path.join(rel_dir, f)).replace(os.sep, '/')
        url = SITE + CANON.get(rel, '' if rel == 'index.html' else rel[:-len('index.html')])
        s = rd(rel)
        s = re.sub(r'<link rel="canonical"[^>]*>', '', s)
        s = s.replace('</head>', '<link rel="canonical" href="%s">' % url + '</head>', 1)
        wr(rel, s)
print('pages built; docs:', len(docs))
