from PIL import Image
from pathlib import Path
import json, shutil, zipfile
base=Path('/mnt/data/dolve_work/daily-journal-fixed')
ref=Image.open('/mnt/data/0F58DC34-7D21-496D-AA3F-CADD74A64CD8.png').convert('RGB')
# Exact Dolve Daily app tile from the supplied reference (right-hand icon).
icon=ref.crop((860,135,1291,556)).resize((1024,1024),Image.Resampling.LANCZOS)
icon.save(base/'dolve-daily-icon-1024.png', optimize=True)
for size,name in [(512,'dolve-daily-icon-512.png'),(192,'dolve-daily-icon-192.png'),(180,'apple-touch-icon.png'),(64,'favicon.png')]:
    icon.resize((size,size),Image.Resampling.LANCZOS).save(base/name,optimize=True)
# Crop the exact Daily mark from the lower-right lockup and remove the white canvas.
mark=ref.crop((790,660,990,850)).convert('RGBA')
pix=mark.load()
for y in range(mark.height):
  for x in range(mark.width):
    r,g,b,a=pix[x,y]
    # Make the white background transparent while retaining anti-aliased blue edges.
    whiteness=min(r,g,b)
    if r>235 and g>235 and b>235:
      alpha=max(0,255-int((min(r,g,b)-235)*12.75))
      pix[x,y]=(r,g,b,alpha)
mark.save(base/'dolve-daily-mark.png', optimize=True)
html=(base/'index.html').read_text()
html=html.replace('<meta name="description" content="A personal space to check in, keep memories, and reflect on your days." />','<meta name="description" content="Dolve Daily — a personal space to check in, keep memories, and reflect on your days." />')
html=html.replace('<title>Daily Journal</title>','<title>Dolve Daily</title>')
html=html.replace('<link rel="stylesheet" href="styles.css" />','<link rel="icon" type="image/png" href="favicon.png" />\n  <link rel="apple-touch-icon" href="apple-touch-icon.png" />\n  <link rel="manifest" href="manifest.webmanifest" />\n  <link rel="stylesheet" href="styles.css" />')
html=html.replace('<div class="brand-spacer" aria-hidden="true"></div>\n      <div class="brand-block"><div class="brand-name">Daily Journal</div><div class="today-date" id="todayDate"></div></div>','<div class="brand-spacer"><img class="brand-symbol" src="dolve-daily-mark.png" alt="Dolve Daily symbol" /></div>\n      <div class="brand-block"><div class="brand-name"><span class="brand-dolve">Dolve</span> <span class="brand-daily">Daily</span></div><div class="today-date" id="todayDate"></div></div>')
(base/'index.html').write_text(html)
css=(base/'styles.css').read_text()
css=css.replace('.brand-block{text-align:center}.brand-name{font-size:25px;font-weight:800;letter-spacing:-.5px}', '.brand-spacer{justify-self:start;display:flex;align-items:center}.brand-symbol{display:block;width:43px;height:43px;object-fit:contain}.brand-block{text-align:center}.brand-name{font-size:25px;font-weight:800;letter-spacing:-.5px}.brand-dolve{color:#102d70}.brand-daily{color:#4d91ed}')
css=css.replace('.topbar{height:66px}.brand-name{font-size:22px}', '.topbar{height:66px}.brand-name{font-size:22px}.brand-symbol{width:36px;height:36px}')
(base/'styles.css').write_text(css)
manifest={"name":"Dolve Daily","short_name":"Dolve Daily","start_url":"./","display":"standalone","background_color":"#f5f7fb","theme_color":"#4d91ed","icons":[{"src":"dolve-daily-icon-192.png","sizes":"192x192","type":"image/png"},{"src":"dolve-daily-icon-512.png","sizes":"512x512","type":"image/png"}]}
(base/'manifest.webmanifest').write_text(json.dumps(manifest,indent=2))
# Zip the full deployable site files, preserving the app's existing functionality.
out=Path('/mnt/data/dolve-daily-brand-update.zip')
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
  for p in sorted(base.iterdir()):
    if p.is_file() and p.name!='build.py': z.write(p,p.name)
print(out, out.stat().st_size)
print('files:', [p.name for p in base.iterdir() if p.is_file()])
