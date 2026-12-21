from playwright.sync_api import sync_playwright
import json,math,sys
from pathlib import Path
bridge=Path('Logicont/app/src/main/java/com/acousticdsp/app/bridge/BridgeScript.kt').read_text().split(chr(34)*3)[1]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox','--mute-audio'])
 for name in sys.argv[1:] or ['HiPassFilter','FiveBandPEQ','FifteenBandPEQ','TubeSimulator','Matrix','LoPassFilter','BandPassFilter']:
  t=b.new_page(viewport={'width':440,'height':940})
  t.on('pageerror',lambda e:print('ERROR',e))
  t.add_init_script('window._AcousticDspNative={onDspStateChanged:s=>window.sent=JSON.parse(s)};'+bridge)
  t.goto('http://127.0.0.1:4173',wait_until='domcontentloaded')
  t.set_default_timeout(20000)
  def click(s): t.get_by_text(s,exact=True).last.click()
  click('Select'); t.get_by_text(name,exact=True).locator('../../..').locator('button').click();click('FX');click('全展開')
  if name in ['HiPassFilter','LoPassFilter']:click('-12');click('-24')
  if name=='BandPassFilter':
   t.get_by_text('-12',exact=True).first.click()
   t.get_by_text('-24',exact=True).first.click()
   t.get_by_text('0',exact=True).last.click()
  if name.endswith('PEQ'):
   el=t.locator('[title^="Band 3:"]');el.scroll_into_view_if_needed()
   box=el.locator('..').bounding_box()
   el.hover();t.mouse.down();t.mouse.move(box['x']+box['width']*math.log(100)/math.log(4000),box['y']+box['height']*.35,steps=6);t.mouse.up()
  if name=='TubeSimulator':
   for i in range(6):click('全畳み');click('全展開')
  if name=='Matrix':click('L/R入替');print(t.locator('body').inner_text()[-450:])
  t.wait_for_timeout(700)
  snap=t.evaluate('sent');print(name,str(snap['modules'])[:320])
  t.reload();t.wait_for_function('!!window.sent');after=t.evaluate('sent')
  print('reload',len(after['modules']),snap['modules']==after['modules'])
  assert snap['modules']==after['modules'] and after['modules']
  snap=after
  open('scratch/post/'+name+'.json','w').write(json.dumps(snap))
  t.close()
