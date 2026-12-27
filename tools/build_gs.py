import json, sys, os
d = sys.argv[1]
core = open(os.path.join(d, 'src/core.gs'), encoding='utf-8').read()
admin = open(os.path.join(d, 'src/admin.gs'), encoding='utf-8').read()
html = open(os.path.join(d, 'src/admin.html'), encoding='utf-8').read()
extra = ''
p = os.path.join(d, 'src/chat.gs')
if os.path.exists(p): extra = open(p, encoding='utf-8').read()
out = core.rstrip() + '\n' + admin.rstrip() + '\n' + extra.rstrip() + '\n\n/* עמוד הניהול (נוצר אוטומטית מ-admin.html) */\nvar ADMIN_HTML = ' + json.dumps(html, ensure_ascii=False) + ';\n'
open(os.path.join(d, 'Code.gs'), 'w', encoding='utf-8').write(out)
open(os.path.join(d, 'admin-demo.html'), 'w', encoding='utf-8').write(html.replace('<title>ניהול תורים – עידן הבריאות</title>', '<title>ניהול תורים – הדגמה</title>'))
print('built', len(out))
