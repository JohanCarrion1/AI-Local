"""Exercise the real offline UI with a mock native boundary; no external writes."""
import base64
import io
import zipfile
import functools
import http.server
import json
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1] / 'app/src/main/assets'
server = http.server.ThreadingHTTPServer(('127.0.0.1', 8765), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()
models = json.loads((root / 'models.json').read_text())
state = dict(models=models, installed=['qwen05', 'qwen7', 'smol'], ram=7.2, available=3, budget=2.7, reserve=.3, storage=99, connected=False, active='qwen7', activeContext=1024, device='Samsung SM-A366E', lowMemory=False, pressure=False, source='ActivityManager + /proc/meminfo', usage=[])

def navigate(page, destination, literal=False):
    if page.evaluate('document.getElementById("settings").open'):
        page.locator('#closeSettings').click()
    if destination == 'github':
        settings(page, 'github')
        return
    if destination == 'chat' and not literal:
        destination = page.evaluate('chatSection()')
    page.locator('#menuToggle').click()
    page.locator(f'#drawer [data-page="{destination}"], #drawer [data-section="{destination}"]').click()

def settings(page, panel=None):
    page.locator('#menuToggle').click()
    page.locator('#profileButton').click()
    if panel:
        page.locator(f'#settingsNav [data-target="{panel}"]').click()

def deliver(page, text):
    page.evaluate('(text)=>{receive("answer",text);receive("done",true);}', text)

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, args=['--no-sandbox'])
    page = browser.new_page(viewport={'width':390,'height':844}, device_scale_factor=1)
    errors=[]
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    page.goto('http://127.0.0.1:8765')
    assert page.locator('#chat').is_visible() and not page.locator('#library').is_visible()
    assert not page.locator('#chatHint').is_visible()
    assert 'puede cometer errores' not in page.locator('body').inner_text()
    assert page.evaluate('prefs.accent') == '#ff9a62'
    assert page.locator('#prompt').bounding_box()['y'] > 650
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.evaluate('(s)=>receive("state",s)', state)
    assert not page.evaluate('calls.some(c=>c[0]==="load")'), 'Loading requires intent unless auto-load was enabled'

    # Drawer navigation and dismissal preserve focus and main-page isolation.
    page.locator('#menuToggle').click()
    assert page.locator('#menuToggle').get_attribute('aria-expanded') == 'true'
    assert page.evaluate('document.getElementById("app").inert')
    assert page.locator('#drawer [data-page], #drawer [data-section]').count() == 4
    page.keyboard.press('Escape')
    assert not page.locator('#drawer').is_visible()
    assert page.locator('#menuToggle').get_attribute('aria-expanded') == 'false'

    settings(page,'profile')
    page.locator('#displayName').fill('<img src=x onerror=alert(1)>')
    assert page.locator('#messages h1 img').count() == 0
    assert page.locator('.milo-kitten-welcome canvas').count()==1
    page.locator('#displayName').fill('Johan')
    page.locator('#settingsBack').click()
    page.locator('#settingsSearch').fill('acento')
    assert page.locator('#settingsNav button').count()==1
    page.locator('#settingsSearch').press('Enter')
    assert page.locator('[data-settings-panel="appearance"]').is_visible()
    page.get_by_role('button', name='Violeta', exact=True).click()
    page.locator('.accent-picker summary').click()
    page.locator('[data-theme-choice=light]').click()
    assert page.locator('html').get_attribute('data-mode') == 'light'
    assert page.evaluate('calls.filter(c=>c[0]==="appearance").at(-1)[1].light')
    page.locator('#customAccent').evaluate("e=>{e.value='#0a2244';e.dispatchEvent(new Event('input',{bubbles:true}));}")
    assert page.evaluate('prefs.accent') == '#0a2244'
    assert page.evaluate("contrast(rgb(prefs.accent),[0,0,0]) < contrast(rgb(prefs.accent),[255,255,255])")
    # The full palette works by touch/mouse and keyboard, without a native color dialog.
    page.locator('#colorHue').fill('210')
    page.locator('#colorSaturation').fill('100')
    page.locator('#colorValue').fill('100')
    assert page.evaluate('prefs.accent') == '#0080ff', page.evaluate('JSON.stringify({palette,accent:prefs.accent})')
    plane = page.locator('#colorPlane').bounding_box()
    page.mouse.click(plane['x']+plane['width']/2, plane['y']+plane['height']/2)
    assert page.evaluate('Math.abs(palette.s-.5)<.02 && Math.abs(palette.v-.5)<.02')
    page.locator('#customAccent').fill('#123abc')
    assert page.evaluate('prefs.accent') == '#123abc'
    page.locator('#customAccent').fill('invalid')
    assert page.evaluate('prefs.accent') == '#123abc'
    page.get_by_role('button', name='Naranja', exact=True).click()
    page.locator('[data-theme-choice=dark]').click()
    page.select_option('#contrastMode','on')
    assert page.locator('html').get_attribute('data-high-contrast')=='true'
    page.select_option('#contrastMode','system')
    page.locator('#settingsBack').click()
    page.locator('#settingsSearch').fill('')
    page.locator('#settingsNav [data-target=models]').click()
    page.select_option('#defaultModelCode','qwen7');assert page.evaluate('prefs.defaultModels.code')=='qwen7'
    page.select_option('#contextTokens','2048')
    page.select_option('#responseTokens','1024')
    page.locator('#settingsBack').click()
    page.locator('#settingsNav [data-target=personal]').click()
    page.locator('#instructions').fill('Responde en español, con ejemplos claros.')
    page.locator('#closeSettings').click()
    page.reload()
    page.evaluate('(s)=>receive("state",s)', state)
    assert page.evaluate('prefs.name') == 'Johan'
    assert page.evaluate('prefs.accent') == '#ff9a62'
    assert page.locator('#contextTokens').input_value() == '2048'
    assert page.locator('#responseTokens').input_value() == '1024'
    assert page.locator('#chat').is_visible()
    assert not page.evaluate('calls.some(c=>c[0]==="load")')
    greeting = page.locator('.welcome h1')
    assert float(greeting.evaluate('e=>getComputedStyle(e).fontSize').replace('px','')) <= 26
    assert greeting.evaluate('e=>getComputedStyle(e).textAlign') == 'center'
    box = greeting.bounding_box()
    assert abs(box['x']+box['width']/2-195) < 2
    page.screenshot(path='/tmp/auren-chat-preview.png')

    # Native chat payload, user text escaping, history and separate conversations.
    first = 'Mi primera conversación <img src=x onerror=alert(1)>'
    page.locator('#prompt').fill(first)
    page.locator('#send').click()
    call=page.evaluate('calls.at(-1)')
    assert call[0]=='chat' and call[1]['maxTokens']==1024
    assert call[1]['messages'][0]['content'].endswith('Responde en español, con ejemplos claros.') and call[1]['messages'][0]['content'].startswith('Modo Code')
    assert page.locator('#messages img').count()==0
    assert page.locator('#newChat').is_disabled()
    deliver(page, 'Primera respuesta guardada.')
    first_id=page.evaluate('current.id')
    page.locator('#newChat').click()
    assert page.locator('.bubble').count()==0
    page.locator('#prompt').fill('Segunda conversación')
    page.locator('#send').click()
    deliver(page, 'Segunda respuesta.')
    assert page.evaluate('store.sessions.length')==2
    page.locator('#menuToggle').click()
    assert page.locator('.history-item').count()==2
    page.locator('.history-item').filter(has_text='Mi primera').click()
    t118 = page.locator('.bubble.assistant').inner_text()
    assert 'Primera respuesta guardada.' in t118 and 'Guardar como' not in t118 and 'Copiar' not in t118, t118

    assert page.evaluate('current.id')==first_id
    page.reload();page.evaluate('(s)=>receive("state",s)', state)
    assert page.evaluate('store.sessions.length')==2
    assert page.evaluate('current.id')==first_id

    # A single accent feeds controls, preview and existing bubbles. Contrast follows the color.
    settings(page, 'appearance')
    for name in ['Verde','Amarillo','Dorado','Naranja','Azul']:
        swatch=page.get_by_role('button',name=name,exact=True)
        swatch.click()
        assert page.evaluate("""()=> {
            const css = selector => getComputedStyle(document.querySelector(selector));
            const color = css('.bubble.user').backgroundColor;
            return color===css('.accent-preview').backgroundColor &&
                color===css('[data-accent][aria-pressed=true]').backgroundColor &&
                color==='rgb('+rgb(prefs.accent).join(', ')+')';
        }""")
    if not page.locator('.accent-picker').evaluate('e=>e.open'):
        page.locator('.accent-picker summary').click()
    page.locator('#customAccent').fill('#103252')
    page.locator('#closeSettings').click()
    page.reload();page.evaluate('(s)=>receive("state",s)', state)
    assert page.locator('.bubble.user').evaluate('e=>getComputedStyle(e).backgroundColor')=='rgb(16, 50, 82)'
    assert page.locator('.bubble.user .message-text').evaluate('e=>getComputedStyle(e).color')=='rgb(255, 255, 255)'

    # Existing model catalog and realistic resource estimates remain functional.
    navigate(page,'library')
    def catalog_ids(p):
        return set(p.locator('#models article').evaluate_all('(els)=>els.map(el=>el.dataset.model)'))
    assert catalog_ids(page)=={m['id'] for m in models if m['kind']=='code'}
    page.locator('[data-filter="vision"]').click()
    assert catalog_ids(page)=={m['id'] for m in models if m['vision'] and m['kind']=='code'}
    page.locator('#modelSearch').fill('Llama')
    assert not catalog_ids(page)
    navigate(page,'library')
    page.locator('[data-filter="powerful"]').click()
    assert catalog_ids(page)=={m['id'] for m in models if m['kind']=='code' and m['parameters']>=7}
    # Changing context causes a real reload; an estimate never adds a benchmark gate.
    page.locator('[data-model="qwen7"] .actions button').click()
    call=page.evaluate('calls.at(-1)')
    assert call[0]=='load' and call[1]['id']=='qwen7' and call[1]['context']==2048
    assert call[1]['requestId'] and call[1]['sessionId']==page.evaluate('current.id')
    assert not page.locator('#confirm').is_visible()
    page.evaluate('receive("error","No se pudo cargar");receive("done",false);receive("idle",true)')
    assert page.evaluate('messages.length')==2, 'A load failure must not erase a saved conversation'
    settings(page, 'resources')
    page.locator('.device-settings>summary').click()
    assert page.locator('#ramTotal').inner_text()=='7.2 GiB'
    assert page.locator('#ramFree').inner_text()=='3.0 GiB'
    page.locator('#closeSettings').click()
    five=dict(ram=7.2,available=5,budget=4.75,storage=100,installed=[])
    assert page.evaluate('(d)=>assessModel(state.models.find(m=>m.id==="qwen7"),d).level',five)!='large'
    assert page.evaluate('(d)=>assessModel(state.models.find(m=>m.id==="qwen7-q3"),d).recommended',five)
    rec=page.evaluate('()=>{state.ram=7.2;state.available=5;state.budget=4.75;state.storage=100;return recommendedModelId()}')
    assert rec and page.evaluate('(id)=>{const m=state.models.find(x=>x.id===id);return m.kind!=="reasoning"&&assessModel(m).estimate.upper<=state.ram*.45}',rec)
    assert page.evaluate('()=>{state.ram=0;return recommendedModelId()}') is None

    # Persist reading, keyboard, export and code preferences, checking live effects after reload.
    opts=browser.new_page(viewport={'width':390,'height':844})
    opts.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};localStorage.setItem("auren.section","code");')
    opts.goto('http://127.0.0.1:8765')
    opts.evaluate('(s)=>receive("state",s)', state)
    settings(opts)
    assert opts.locator('#settings.at-index').is_visible()
    assert not opts.locator('#settingsNav [data-target=studio]').count()
    for category, changes in {
        'profile': {'displayName':'Ana'},
        'personal': {'privateGreeting':True},
        'reading': {'chatFont':'Serif','lineSpace':'Amplio','userSide':'Izquierda','bubbleSpace':'Reducido','chatWidth':'Estrecho','historyOrder':'Alfabético','autoFollow':False},
        'codeStyle': {'codeSize':'Grande','wrapCode':True,'highlightCode':False,'tabWidth':'4','exportType':'Word'},
        'voice': {'readCode':False},
        'keyboard': {'capitalize':False,'checkSpelling':False}
    }.items():
        opts.locator(f'#settingsNav [data-target="{category}"]').click()
        for key,value in changes.items():
            control=opts.locator('#'+key)
            if isinstance(value,bool): control.set_checked(value)
            elif key=='displayName': control.fill(value)
            else: control.select_option(value)
        opts.locator('#settingsBack').click()
    opts.locator('#closeSettings').click()
    opts.reload()
    opts.evaluate('(s)=>receive("state",s)',state)
    assert opts.evaluate('prefs.name==="Ana" && !prefs.autoFollow && prefs.historyOrder==="Alfabético"')
    assert 'Ana' not in opts.locator('.welcome h1').inner_text()
    assert opts.evaluate('!$("prompt").spellcheck && $("prompt").getAttribute("autocapitalize")==="off"')
    opts.locator('#prompt').fill('Mi pregunta')
    opts.locator('#send').click()
    deliver(opts,'Respuesta secreta\n\n```python\ndef test():\n    return 1\n```')
    assert opts.evaluate("""() => {
        const css=sel=>getComputedStyle(document.querySelector(sel));
        const c=css('.message-code'), msg=css('.assistant .message-text');
        return c.fontSize==='15px' && c.tabSize==='4' && c.whiteSpace==='pre-wrap'
          && css('.message-code .tk-k').color===c.color && msg.fontFamily.includes('Georgia')
          && parseFloat(msg.lineHeight)===2*parseFloat(msg.fontSize)
          && css('.bubble.user').marginLeft==='0px' && css('.bubble').marginBottom==='12px'
          && css('#chat').maxWidth==='680px';
    }""")
    opts.locator('.file-more').click()
    assert opts.locator('.file-viewer select').input_value()=='docx'
    opts.locator('.file-back').click()
    settings(opts,'voice')
    opts.locator('#speakLast').click()
    assert opts.evaluate('calls.at(-1)[1].text')=='Respuesta secreta'
    opts.locator('#closeSettings').click()
    opts.locator('#menuToggle').click()
    assert not opts.locator('#historySearch').count()
    assert opts.locator('.history-item').count()==1
    opts.close()

    # Explicit preferred-model auto-loading is persistent and happens only once per launch.
    settings(page, 'models')
    page.locator('#autoLoad').check()
    page.locator('#closeSettings').click()
    page.reload()
    unloaded={**state,'active':'','activeContext':0}
    page.evaluate('(s)=>receive("state",s)', unloaded)
    assert len(page.evaluate('calls.filter(c=>c[0]==="load")'))==1
    page.evaluate('(s)=>receive("state",s)', unloaded)
    assert len(page.evaluate('calls.filter(c=>c[0]==="load")'))==1
    loaded={**state,'activeContext':2048}
    page.evaluate('(s)=>receive("state",s)', loaded);page.evaluate('receive("loaded","qwen7")')
    assert page.evaluate('messages.length')==2

    # GitHub editing still requires review and sends the exact branch and original SHA.
    connected={**loaded,'connected':True}
    page.evaluate('(s)=>receive("state",s)',connected)
    page.evaluate('receive("repos",[{full_name:"owner/repo",default_branch:"dev"}])')
    navigate(page,'github')
    page.select_option('#repoSelect','owner/repo')
    assert page.locator('#branch').input_value()=='dev'
    page.locator('#filepath').fill('README.md');page.locator('#read').click()
    page.evaluate('receive("file",{repo:"owner/repo",branch:"dev",path:"README.md",result:{sha:"abc",text:"old"}})')
    page.locator('#editor').fill('new');page.locator('#commit').fill('Update README');page.locator('#save').click()
    assert page.evaluate('calls.at(-1)[0]')=='read'
    page.locator('#confirmYes').click();call=page.evaluate('calls.at(-1)')
    assert call[0]=='write' and call[1]['sha']=='abc' and call[1]['branch']=='dev'
    page.evaluate('receive("error","Conflicto SHA")');assert not page.locator('#save').is_disabled()
    navigate(page,'chat')
    page.locator('#prompt').fill('Escribe el código')
    page.locator('#send').click()
    deliver(page, '```js\nconst x = 1;\n```')
    page.locator('.to-github').last.click();page.locator('#confirmYes').click()
    assert page.locator('#editor').input_value()=='const x = 1;'

    # Back from a detail opens the settings index first.
    assert page.evaluate('handleBack()')
    assert page.locator('#settings.at-index').is_visible()
    assert page.evaluate('handleBack()')
    assert page.locator('#chat').is_visible()
    page.locator('#menuToggle').click();assert page.evaluate('handleBack()')
    settings(page);assert page.evaluate('handleBack()')
    assert not page.evaluate('handleBack()')

    # Deletion is explicit and does not resurrect a legacy chat on reload.
    settings(page, 'data');page.locator('#clearHistory').click();page.locator('#confirmNo').click()
    assert page.evaluate('store.sessions.length')==2
    page.locator('#clearHistory').click();page.locator('#confirmYes').click()
    assert page.evaluate('store.sessions.length')==1 and page.locator('.bubble').count()==0
    page.reload();page.evaluate('(s)=>receive("state",s)',loaded)
    assert page.locator('.bubble').count()==0
    assert page.evaluate('store.sessions.length')==1
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert not errors,errors

    # Worker ordering, long-prefill feedback and recoverable empty responses.
    recovery=browser.new_page(viewport={'width':390,'height':844})
    recovery.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    recovery.goto('http://127.0.0.1:8765')
    recovery.evaluate('(s)=>receive("state",s)',state)
    recovery.locator('#prompt').fill('Hola que tal')
    recovery.locator('#send').click()
    recovery.evaluate('receive("idle",true)')
    assert recovery.locator('#stop').is_visible(), 'A stale idle event must not erase an active reply'
    recovery.evaluate('receive("progress",{action:"chat",phase:"prompt",current:128,total:230})')
    assert recovery.locator('.thinking summary').last.inner_text()=='Pensando…'
    recovery.evaluate('receive("done",true)')
    assert recovery.locator('.operation-error').is_visible(), 'Empty inference cannot silently succeed'
    assert recovery.evaluate('messages.length')==1
    recovery.locator('.retry-operation').click()
    assert recovery.evaluate('calls.at(-1)[1].messages.filter(m=>m.role==="user").length')==1
    recovery.evaluate('receive("operationError",{action:"chat",message:"Fallo del contexto local"});receive("done",false)')
    assert 'Fallo del contexto local' in recovery.locator('.operation-error').inner_text()
    recovery.reload();recovery.evaluate('(s)=>receive("state",s)',state)
    assert recovery.locator('.retry-operation').is_visible()
    recovery.locator('.retry-operation').click()
    recovery.reload();recovery.evaluate('(s)=>receive("state",s)',unloaded)
    recovery.evaluate('receive("inference",{active:"",activeContext:0,busy:false,job:{}})')
    assert 'se interrumpió' in recovery.locator('.operation-error').inner_text()
    recovery.locator('.retry-operation').click()
    assert recovery.evaluate('calls.at(-1)[0]')=='load'
    recovery.evaluate('receive("progress",{action:"load",phase:"weights",current:64,total:100})')
    assert '64%' in recovery.locator('.model-progress').inner_text()
    recovery.evaluate('(s)=>receive("state",s)',state)
    recovery.evaluate('receive("loaded","qwen7")')
    assert recovery.evaluate('calls.at(-1)[0]')=='chat'
    deliver(recovery,'¡Hola! ¿En qué puedo ayudarte?')
    assert recovery.locator('.bubble.assistant .message-text').inner_text().startswith('¡Hola!')
    assert not recovery.locator('.operation-error').count()
    assert not recovery.locator('#chatHint').is_visible()
    navigate(recovery,'library')
    recovery.locator('[data-filter="all"]').click()
    recovery.locator('[data-model="qwen7"] button').filter(has_text='Eliminar del dispositivo').click()
    recovery.locator('#confirmYes').click()
    assert recovery.evaluate('running && operationKind === "delete"')
    recovery.evaluate('receive("idle",true)')
    assert not recovery.evaluate('running')
    navigate(recovery,'chat')
    settings(recovery, 'models');recovery.locator('#showStats').check();recovery.locator('#closeSettings').click()
    recovery.evaluate('receive("metrics",{context:1024,tps:3.5,stopped:false})')
    assert recovery.locator('#chatHint').inner_text()=='1024 contexto · 3.5 tokens/s'
    settings(recovery, 'models');recovery.locator('#showStats').uncheck();recovery.locator('#closeSettings').click()
    assert not recovery.locator('#chatHint').is_visible()

    # Activity/WebView reload attaches to the real native job instead of declaring interruption.
    bg=browser.new_page(viewport={'width':390,'height':844})
    bg.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    bg.goto('http://127.0.0.1:8765');bg.evaluate('(s)=>receive("state",s)',state)
    bg.locator('#prompt').fill('Sigue trabajando cuando cambie de app');bg.locator('#send').click()
    req=bg.evaluate('calls.at(-1)[1]')
    assert req['sessionId']==bg.evaluate('current.id') and req['requestId']
    job=dict(id=req['requestId'],sessionId=req['sessionId'],action='chat',status='running',modelId='qwen7',answer='Respuesta en curso',startedAt=1780000000000,progress=dict(phase='generate',current=0,total=512))
    live=dict(active='qwen7',activeContext=1024,busy=True,foreground=True,instanceId='service-a',revision=1,job=job)
    bg.evaluate('(s)=>receive("inference",s)',live)
    bg.reload();bg.evaluate('(s)=>receive("state",s)',{**state,'inference':live})
    assert not bg.locator('.operation-error').count()
    assert bg.locator('.streaming').inner_text()=='Respuesta en curso'
    complete={**live,'busy':False,'revision':2,'job':{**job,'status':'success','answer':'Respuesta completa en segundo plano.'}}
    bg.evaluate('(s)=>receive("inference",s)',complete)
    assert bg.locator('.bubble.assistant').count()==1
    bg.reload();bg.evaluate('(s)=>receive("state",s)',{**state,'inference':complete})
    assert bg.locator('.bubble.assistant').count()==1, 'A completed native response is imported exactly once'
    bg.evaluate('(s)=>receive("inference",s)',live)
    assert not bg.evaluate('running'), 'A delayed running snapshot cannot overwrite completion'
    assert bg.locator('.bubble.assistant').count()==1
    bg.locator('#prompt').fill('Segundo mensaje');bg.locator('#send').click()
    req2=bg.evaluate('calls.at(-1)[1]')
    interrupted={**live,'active':'','busy':False,'revision':3,'job':{**job,'id':req2['requestId'],'status':'interrupted','answer':'Una parte recuperada.','error':'Android interrumpió la ejecución anterior.'}}
    bg.evaluate('(s)=>receive("inference",s)',interrupted)
    assert 'Una parte recuperada.' in bg.locator('#messages').inner_text()
    assert bg.locator('.retry-operation').is_visible()
    assert bg.evaluate('messages.at(-1).incomplete')
    bg.locator('.retry-operation').click()
    assert bg.evaluate('calls.at(-1)[0]')=='load'
    assert bg.evaluate('messages.at(-1).role')=='user', 'Retry replaces the partial attempt, without duplicating the user'

    # Limited answers are distinguished from Android interruption and can be continued.
    limited=browser.new_page(viewport={'width':390,'height':844})
    limited.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    limited.goto('http://127.0.0.1:8765');limited.evaluate('(s)=>receive("state",s)',state)
    limited.locator('#prompt').fill('Escribe un programa completo');limited.locator('#send').click()
    limited.evaluate('continuationRounds=3')  # automatic continuation already exhausted
    limited.evaluate('receive("metrics",{finishReason:"length",context:1024,tps:1,stopped:false})')
    deliver(limited, '**Código**\n```python\nprint("<script>alert(1)</script>")\n```\nFin.')
    assert limited.locator('.message-code code').inner_text() == 'print("<script>alert(1)</script>")'
    assert limited.locator('.message-text script').count()==0
    assert limited.locator('.message-text strong').inner_text()=='Código'
    assert limited.locator('.continue-answer').is_visible()
    limited.reload();limited.evaluate('(s)=>receive("state",s)',state)
    assert limited.locator('.continue-answer').is_visible(), 'Finish reason survives reload'
    limited.locator('.continue-answer').click()
    assert limited.evaluate('running && calls.at(-1)[0] === "chat"')
    assert 'Continúa' in limited.evaluate('calls.at(-1)[1].messages.at(-1).content')
    calls_before=limited.evaluate('calls.length')
    limited.evaluate('window.dispatchEvent(new Event("focus"))')
    assert limited.evaluate('calls.at(-1)[0]')=='inferenceState'
    assert limited.evaluate('calls.length') > calls_before

    # Cut answers continue by themselves and are merged into one message with whole code blocks.
    auto=browser.new_page(viewport={'width':390,'height':844})
    auto.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    auto.goto('http://127.0.0.1:8765');auto.evaluate('(s)=>receive("state",s)',state)
    auto.locator('#prompt').fill('Haz un programa');auto.locator('#send').click()
    auto.evaluate('receive("metrics",{finishReason:"length",context:2048,tps:1,stopped:false})')
    deliver(auto, 'Aquí va:\n```python\ndef a():\n    if x_precio')
    auto.wait_for_function('calls.filter(c=>c[0]==="chat").length===2')
    sent=auto.evaluate('calls.at(-1)[1].messages.at(-1).content')
    assert 'x_precio' in sent and 'sin repetir' in sent
    assert auto.locator('.bubble.user').count()==1, 'The synthetic continuation prompt is hidden'
    auto.evaluate('receive("metrics",{finishReason:"stop",context:2048,tps:1,stopped:false})')
    deliver(auto, 'if x_precio > 0:\n        return 1\n```\nListo.')
    assert auto.locator('.bubble.assistant').count()==1, 'Continuation joins the previous answer'
    assert auto.locator('.message-code').count()==1, 'One uninterrupted code block'
    code=auto.locator('.message-code code').inner_text()
    assert code=='def a():\n    if x_precio > 0:\n        return 1', code
    auto.get_by_role('button',name='Opciones de respuesta',exact=True).click()
    auto.locator('.file-viewer .file-download').click()
    assert auto.evaluate('calls.at(-1)[1].format') == 'pdf'
    auto.locator('.file-viewer .file-back').click()
    assert auto.evaluate('calls.at(-1)[0]')=='export'
    assert 'def a()' in auto.evaluate('calls.at(-1)[1].content')
    assert not auto.locator('.continue-answer').count()
    assert auto.evaluate('calls.filter(c=>c[0]==="chat").length')==2

    # Reasoning stays hidden (collapsed) and the composer has no focus rectangle.
    think=browser.new_page(viewport={'width':390,'height':844})
    think.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    think.goto('http://127.0.0.1:8765');think.evaluate('(s)=>receive("state",s)',state)
    think.locator('#prompt').focus()
    assert think.evaluate('getComputedStyle(document.getElementById("prompt")).borderTopWidth')=='0px'
    assert think.evaluate('getComputedStyle(document.getElementById("prompt")).boxShadow')=='none'
    think.locator('#prompt').fill('Hola');think.locator('#send').click()
    think.evaluate('receive("answer","<think>razonando en secreto")')
    assert think.locator('.thinking summary').inner_text()=='Pensando…'
    think.evaluate('receive("metrics",{finishReason:"stop",context:2048,tps:1,stopped:false})')
    deliver(think, '<think>\nrazonando en secreto\n</think>\n\nRespuesta final.')
    assert think.locator('.bubble.assistant .message-text').inner_text()=='Respuesta final.'
    assert 'razonando' not in think.locator('.bubble.assistant').inner_text()
    assert think.locator('.thinking summary').inner_text()=='Pensamiento completado'
    assert think.evaluate('messages.at(-1).content')=='Respuesta final.'

    assert think.locator('.response-tools button').count()==7
    think.locator('.file-speaker').click()
    assert think.evaluate('calls.filter(c=>c[0]==="speakText").at(-1)[1].text')=='Respuesta final.'
    think.locator('.file-share').click()
    assert think.evaluate('calls.filter(c=>c[0]==="shareText").at(-1)[1].text')=='Respuesta final.'
    think.locator('.dislike').click()
    assert think.evaluate('messages.at(-1).feedback')==-1
    think.locator('.bubble.user').click(button="right")
    think.locator('.file-select').click()
    assert think.locator('.text-selection textarea').input_value()=='Hola'
    think.keyboard.press('Escape')
    think.locator('.bubble.user').press('Enter')
    think.locator('.user-menu[open] .file-trash').click()
    think.locator('#confirmYes').click()
    assert think.locator('.bubble.user').count()==0 and think.locator('.response-tools').count()==1

    # The thinking switch is sent to the engine.
    sw=browser.new_page(viewport={'width':390,'height':844})
    sw.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    sw.goto('http://127.0.0.1:8765');sw.evaluate('(s)=>receive("state",s)',state)
    assert sw.evaluate('prefs.thinking')==False
    sw.evaluate('()=>{$("thinking").checked=true;$("thinking").onchange()}')
    sw.locator('#prompt').fill('Hola');sw.locator('#send').click()
    sw.wait_for_function('calls.some(c=>c[0]==="chat")')
    assert sw.evaluate('calls.find(c=>c[0]==="chat")[1].thinking')==True

    # Any model can hand over real files: each code block becomes a saveable file with its extension.
    files=browser.new_page(viewport={'width':390,'height':844})
    files.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    files.goto('http://127.0.0.1:8765');files.evaluate('(s)=>receive("state",s)',state)
    reply='Aqui tienes `admin_store.py`:\n\n```python\nclass A:\n    pass\nprint(1)\n```\n\nY la web:\n\n```html\n<!DOCTYPE html>\n<h1>Hola</h1>\n<p>x</p>\n```\n\n```bash\npip install x\n```\n'
    files.locator('#prompt').fill('Hazme una tienda');files.locator('#send').click()
    files.evaluate('receive("metrics",{finishReason:"stop",context:2048,tps:1,stopped:false})')
    deliver(files, reply)
    assert files.locator('.md-lang').first.inner_text() == 'Python · .py'
    files.locator('.file-download').nth(1).click()
    assert files.evaluate('calls.at(-1)[1].mime') == 'text/html'
    assert files.locator('.md-lang').last.inner_text() == 'Shell · .sh'
    files.locator('.file-expand').first.click()
    files.locator('.file-viewer .file-download').click()
    sent=files.evaluate('calls.filter(c=>c[0]==="export").at(-1)[1]')
    assert sent['format']=='raw' and sent['title']=='admin_store.py' and sent['content'].startswith('class A:') and 'pip install' not in sent['content'], sent
    assert files.evaluate('handleBack()')
    assert not files.locator('.file-viewer').is_visible()
    assert files.get_by_role('button',name='Descargar index.html').count()==1
    files.locator('#prompt').fill('Dos documentos')
    files.locator('#send').click()
    deliver(files,'```pdf\nInforme\n```\n\n```word\nCarta\n```')
    for i,fmt in [(-2,'pdf'),(-1,'docx')]:
        files.locator('.file-download').nth(i).click()
        assert files.evaluate('calls.at(-1)[1].format') == fmt

    files.locator('#prompt').fill('Excel y PowerPoint')
    files.locator('#send').click()
    deliver(files,'```excel\nMes,Total\nEnero,52\n```\n\n```pptx\nInforme\nDatos\n---\nVentas\nResultados\n```')
    for i,fmt,part,value in [(-2,'xlsx','xl/worksheets/sheet1.xml',b'Enero'),(-1,'pptx','ppt/slides/slide2.xml',b'Ventas')]:
        files.locator('.file-download').nth(i).click()
        files.wait_for_function("fmt=>calls.at(-1)[1].format===fmt",arg=fmt)
        data=base64.b64decode(files.evaluate('calls.at(-1)[1].content'))
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            assert archive.testzip() is None and value in archive.read(part)
            parts={k:archive.read(k).decode() for k in archive.namelist() if k.startswith(('xl/worksheets/sheet','ppt/slides/slide'))}
            assert value.decode() in files.evaluate('(parts)=>officeText(parts)',parts)
    assert files.evaluate('(parts)=>officeText(parts)',{'word/document.xml':'<w:document xmlns:w="urn:word"><w:p><w:r><w:t>Milo</w:t></w:r></w:p></w:document>'})=='Milo'
    assert files.evaluate('(parts)=>officeText(parts)',{'xl/sharedStrings.xml':'<sst><si><t>Total</t></si></sst>','xl/worksheets/sheet1.xml':'<sheet><row><c r="B1" t="s"><v>0</v></c></row></sheet>'}).endswith('B1=Total')

    # Rich Markdown: no raw symbols, coloured code, tables, special tokens removed, never HTML injection.
    md=browser.new_page(viewport={'width':390,'height':844})
    md.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    md.goto('http://127.0.0.1:8765');md.evaluate('(s)=>receive("state",s)',state)
    md.locator('#prompt').fill('hola');md.locator('#send').click()
    deliver(md,'<|im_start|>assistant\n### Titulo\n\n> cita **fuerte**\n\n---\n\n- uno\n  - sub\n\n| A | B |\n|---|:-:|\n| 1 | 2 |\n\n```python\ndef f(x):\n    return "a"  # c\n```\n[doc](https://a.com) <img src=x onerror=window.pwn=1><|im_end|>')
    box=md.locator('.bubble.assistant .message-text')
    assert box.locator('h3').count()==1 and box.locator('blockquote').count()==1 and box.locator('hr').count()==1
    assert box.locator('ul ul').count()==1 and box.locator('table th').count()==2
    assert box.locator('.tk-k').count()>=2 and box.locator('.tk-s').count()==1 and box.locator('.tk-c').count()==1
    txt=box.inner_text()
    assert '###' not in txt and '<|' not in txt and '---' not in txt and '|---|' not in txt, txt
    assert md.evaluate('window.pwn')is None and box.locator('img').count()==0
    md.locator('.md-link').click()
    assert md.evaluate('calls.at(-1)')==['openLink',dict(url='https://a.com')]

    # Mobile reading area, including long unbroken code and a reduced keyboard viewport.
    for width, height in [(320, 380), (390, 844), (480, 920)]:
        md.set_viewport_size(dict(width=width, height=height))
        assert md.evaluate("""() => {
            const pre = document.querySelector('.message-code');
            pre.textContent = 'item '.repeat(150);
            pre.scrollLeft = 140;
            const rect = sel => document.querySelector(sel).getBoundingClientRect();
            const log = document.querySelector('#messages');
            log.scrollTop = log.scrollHeight;
            return rect('#topbar').height <= 45 && rect('#messages').top >= rect('#topbar').bottom - 1
                && rect('#messages').bottom <= rect('.composer').top + 1
                && rect('.composer').bottom <= innerHeight + 1
                && rect('.bubble:last-child').bottom <= rect('#messages').bottom + 1
                && pre.scrollLeft > 0 && log.scrollLeft === 0 && log.scrollWidth <= log.clientWidth + 1;
        }"""), width
    md.locator('.file-expand').first.click()
    assert md.locator('.file-viewer pre').evaluate('(pre)=>{pre.scrollLeft=80;return pre.scrollLeft>0}')
    md.locator('.file-viewer .file-back').click()
    md.set_viewport_size(dict(width=1100, height=800))
    assert md.locator('#topbar').bounding_box()['height'] == 64

    # Attachments of any text file: chip, content reaches the model, then clears.
    att=browser.new_page(viewport={'width':390,'height':844})
    att.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    att.goto('http://127.0.0.1:8765');att.evaluate('(s)=>receive("state",s)',state)
    att.locator('#attach').click();att.get_by_text('Archivo',exact=True).click()
    sid=att.evaluate('current.id')
    assert att.evaluate('calls.at(-1)')==['attachFile',dict(sessionId=sid)]
    att.evaluate('(s)=>receive("attachment",{status:"ok",name:"datos.csv",text:"a,b\\n1,2",sessionId:s})',sid)
    assert 'datos.csv' in att.locator('#fileChips').inner_text()
    att.locator('#send').click()
    att.wait_for_function('calls.some(c=>c[0]==="chat")')
    sent=att.evaluate('calls.find(c=>c[0]==="chat")[1].messages.at(-1).content')
    assert 'datos.csv' in sent and 'a,b' in sent, sent
    assert att.locator('#fileChips').is_hidden() and 'datos.csv' in att.locator('.bubble.user').inner_text()

    # Folder tools: model block -> approval -> native fs call -> result fed back automatically.
    ag=browser.new_page(viewport={'width':390,'height':844})
    ag.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    ag.goto('http://127.0.0.1:8765');ag.evaluate('(s)=>receive("state",s)',state)
    ag.evaluate('receive("folder",{name:"Proyectos"})')
    assert 'Proyectos' in ag.locator('#fileChips').inner_text()
    ag.locator('#prompt').fill('Crea hola.py');ag.locator('#send').click()
    ag.wait_for_function('calls.some(c=>c[0]==="chat")')
    assert 'auren-write' in ag.evaluate('calls.find(c=>c[0]==="chat")[1].messages[0].content') and 'Proyectos' in ag.evaluate('calls.find(c=>c[0]==="chat")[1].messages[0].content')
    ag.evaluate('receive("metrics",{finishReason:"stop",context:2048,tps:1,stopped:false})')
    deliver(ag,'Voy a crearlo.\n\n```auren-write src/hola.py\nprint("hola")\n```\n')
    assert ag.locator('.md-tool').count()==1
    ag.get_by_text('Milo quiere escribir un archivo').wait_for()
    ag.get_by_role('button',name='Permitir',exact=True).click()
    ag.wait_for_function('calls.some(c=>c[0]==="fs")')
    fs=ag.evaluate('calls.find(c=>c[0]==="fs")[1]')
    assert fs['op']=='write' and fs['path']=='src/hola.py' and fs['content']=='print("hola")', fs
    ag.evaluate('(i)=>receive("fsresult",{id:i,ok:true,op:"write",path:"src/hola.py",result:"Creado src/hola.py (13 B)."})',fs['id'])
    ag.wait_for_function('calls.filter(c=>c[0]==="chat").length==2')
    back=ag.evaluate('calls.filter(c=>c[0]==="chat")[1][1].messages.at(-1).content')
    assert 'Creado src/hola.py' in back, back
    assert ag.evaluate('parseTools("```auren-read ../x\\n```").length')==1

    # Resume a long chat after a cold launch without a manual model selection.
    mem=browser.new_page(viewport={'width':390,'height':844})
    mem.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};localStorage.setItem("auren.section","code")')
    mem.goto('http://127.0.0.1:8765')
    mem.evaluate("""() => {
      conversationModel="qwen7";
      messages.push({role:"user",content:"Mi gato se llama Nube."},{role:"assistant",content:"Entendido."});
      for(let i=0;i<25;i++) messages.push({role:"user",content:"Turno "+i+" detalle".repeat(35)},{role:"assistant",content:"Vale"});
      persist();
    }""")
    mem.reload()
    mem.evaluate('(s)=>receive("state",s)',dict(state,active=''))
    mem.locator('#prompt').fill("¿Cómo se llama mi gato?")
    mem.locator('#send').click()
    assert mem.evaluate('calls.at(-1)[0]==="load" && calls.at(-1)[1].id==="qwen7"')
    mem.evaluate('state.active="qwen7";receive("loaded","qwen7")')
    pending=mem.evaluate('calls.at(-1)[1].messages')
    assert len(pending)<40 and 'Nube' in pending[-1]['content'] and pending[-1]['content'].endswith('¿Cómo se llama mi gato?'),pending
    assert mem.evaluate('messages.length===53')
    mem.close()

    # Edit / regenerate keep both versions and navigation switches between them.
    br=browser.new_page(has_touch=True,viewport={'width':390,'height':844})
    br.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    br.goto('http://127.0.0.1:8765');br.evaluate('(s)=>receive("state",s)',state)
    br.locator('#prompt').fill('Pregunta uno');br.locator('#send').click()
    br.evaluate('receive("metrics",{finishReason:"stop",context:2048,tps:9.5,generatedTokens:12,stopped:false})')
    deliver(br,'Respuesta A')
    assert not br.locator('.stats-line').count()
    settings(br, 'models');br.locator('#showStats').check();br.locator('#closeSettings').click()
    assert '9.5 tokens/s' in br.locator('.stats-line').inner_text()
    br.get_by_role('button',name='Regenerar').click()
    n=br.evaluate('calls.filter(c=>c[0]==="chat").length');assert n==2,n
    assert br.evaluate('messages.length')==1
    deliver(br,'Respuesta B')
    assert '2 / 2' in br.locator('.version-nav').inner_text() and 'Respuesta B' in br.locator('.bubble.assistant').inner_text()
    br.get_by_role('button',name='Versión anterior').click()
    assert 'Respuesta A' in br.locator('.bubble.assistant').inner_text()
    assert br.locator('.bubble.user').inner_text() == 'Pregunta uno'
    rect=br.locator('.bubble.user').bounding_box()
    touch=br.context.new_cdp_session(br)
    touch.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':rect['x']+12,'y':rect['y']+10}]})
    br.locator('.user-menu[open]').wait_for()
    touch.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
    assert br.locator('.user-menu button').all_inner_texts()==['Copiar','Editar','Seleccionar texto','Borrar']
    br.get_by_role('button',name='Editar',exact=True).click()
    br.locator('.edit-box').fill('Pregunta dos')
    br.get_by_role('button',name='Guardar y regenerar').click()
    assert br.evaluate('calls.filter(c=>c[0]==="chat").length')==3
    assert br.evaluate('calls.filter(c=>c[0]==="chat")[2][1].messages.at(-1).content')=='Pregunta dos'
    deliver(br,'Respuesta C')
    assert '2 / 2' in br.locator('.bubble.user .version-nav').inner_text()
    br.locator('.bubble.user').get_by_role('button',name='Versión anterior').click()
    assert 'Pregunta uno' in br.locator('.bubble.user').inner_text() and br.locator('.bubble.assistant').count()==1
    assert br.evaluate('JSON.stringify(samplingPrefs())')

    # Import chats from a backup file.
    br.evaluate('receive("attachment",{status:"ok",purpose:"import",name:"x.json",text:JSON.stringify({sessions:[{id:"imp-1",title:"Importado",messages:[{role:"user",content:"hola"},{role:"assistant",content:"mundo"}]}]})})')
    assert br.evaluate('store.sessions.some(s=>s.id==="imp-1")')

    # Image generation page: catalog split, download, generate, result, gallery, RAM warning.
    im=browser.new_page(viewport={'width':390,'height':844})
    im.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    import base64;png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==')
    im.route('http://127.0.0.1:8765/gen/*',lambda r:r.fulfill(status=200,content_type='image/png',body=png))
    ierrors=[];im.on('pageerror',lambda e:ierrors.append(str(e)))
    im.goto('http://127.0.0.1:8765')
    fake=lambda i,gb,ram:dict(id=i,name='Img '+i,kind='image',description='Modelo de prueba.',ramGb=ram,steps=4,cfg=1,sizes=[512,768],negative='',files=[dict(file=i+'.gguf',size=int(gb*1073741824),role='model',sha256='0'*64,url='https://x/'+i)])
    ist=dict(state,models=models+[fake('small',1.5,2.5),fake('huge',7,12)],installed=['qwen7','small'])
    im.evaluate('(s)=>receive("state",s)',ist)
    assert im.evaluate('state.models.every(m=>m.kind!=="image")') and im.evaluate('state.imageModels.length')==2
    navigate(im,'imagine')
    assert im.locator('#imagine').is_visible()
    navigate(im,'library')
    assert catalog_ids(im)=={'small','huge'}
    im.locator('[data-filter="installed"]').click()
    assert catalog_ids(im)=={'small'}
    im.locator('#models .actions button').click()
    assert im.locator('#imagine').is_visible()
    assert im.locator('#imgDownloadBox').is_hidden()
    assert im.locator('#imgModel').input_value()=='small' and not im.locator('#imgGo').is_disabled()
    assert 'requiere más RAM' in im.locator('#imgModel option[value=huge]').inner_text()
    im.select_option('#imgModel','huge')
    assert im.locator('#imgDownload').is_visible()
    assert im.locator('#imgGo').is_disabled()
    im.select_option('#imgModel','small')
    assert im.locator('#imgDownloadBox').is_hidden()
    assert im.locator('#imgGo').is_enabled()
    im.locator('#imgPrompt').fill('un zorro astronauta')
    im.locator('#imgGo').click()
    c=im.evaluate('calls.filter(c=>c[0]==="imagine")');assert len(c)==1 and c[0][1]['prompt']=='un zorro astronauta' and c[0][1]['id']=='small' and c[0][1]['size']==512,c
    rid=c[0][1]['requestId']
    im.evaluate('(id)=>receive("resources",{inference:{}})||applyInference({instanceId:"i",revision:1,active:"",job:{id,action:"imagine",status:"running",progress:{phase:"Generando imagen",current:2,total:4}}})',rid)
    assert '2/4' in im.locator('#imgStatus').inner_text()
    im.evaluate('(id)=>applyInference({instanceId:"i",revision:2,active:"",job:{id,action:"imagine",status:"success",answer:"'+'a'*32+'.png",seed:7}})',rid)
    assert im.locator('#imgResult').is_visible() and im.locator('#imgOut').get_attribute('src').endswith('a'*32+'.png')
    im.wait_for_timeout(300);g=im.evaluate("localStorage.getItem(\"auren.gallery\")");assert g and len(json.loads(g))==1,g
    im.locator('#imgSave').click()
    assert im.evaluate('calls.some(c=>c[0]==="saveImage"&&c[1].name==="'+'a'*32+'.png")')
    im.locator('#imgAgain').click()
    assert im.evaluate('calls.filter(c=>c[0]==="imagine").length')==2
    im.select_option('#imgModel','huge')
    im.evaluate('(s)=>receive("state",s)',dict(ist,installed=['qwen7','small','huge']))
    assert im.locator('#imgDownloadBox').is_hidden()
    assert not im.evaluate('document.getElementById("imgModel").disabled')
    assert not ierrors,ierrors

    # Arial everywhere, and large-repository search through the GitHub bridge.
    assert 'Arial' in im.evaluate('getComputedStyle(document.body).fontFamily')
    assert 'Arial' in im.evaluate('getComputedStyle(document.getElementById("prompt")).fontFamily')
    im.evaluate('()=>{const o=document.createElement("option");o.value="a/b";o.textContent="a/b";document.getElementById("repoSelect").append(o);document.getElementById("repoSelect").value="a/b";document.getElementById("repoQuery").value="main";repoSearch("find");repoSearch("search");}')
    sc=im.evaluate('calls.filter(c=>c[0]==="find"||c[0]==="search").map(c=>[c[0],c[1].repo,c[1].query])')
    assert sc==[['find','a/b','main'],['search','a/b','main']],sc
    im.evaluate('receive("found",{repo:"a/b",query:"main",mode:"name",results:[{path:"src/main.c",size:2048}],truncated:true})')
    t=im.locator('#directory').text_content()
    assert 'src/main.c' in t and '2 KB' in t and 'parciales' in t,t
    im.evaluate('receive("file",{repo:"a/b",path:"",branch:"main",result:[{name:"x",path:"x",type:"file"},{name:"… y 5 elementos más. Usa Buscar.",type:"note"}]})')
    assert 'elementos más' in im.locator('#directory').text_content() and im.locator('#directory button').count()==1
    assert not ierrors,ierrors

    # Chat / Code / Imágenes: separate history and separate model lists per section.
    chat_id=next(m['id'] for m in models if m['kind']=='chat')
    code_names=sorted(m['name'] for m in models if m['id'] in ('qwen05','qwen7'))
    sx=browser.new_page(viewport={'width':390,'height':844})
    sx.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};localStorage.setItem("auren.section","chat");')
    sx.goto('http://127.0.0.1:8765')
    sst={**state,'installed':['qwen05','qwen7','smol',chat_id],'active':chat_id,'activeContext':2048}
    sx.evaluate('(s)=>receive("state",s)',sst)
    sx.locator('#prompt').fill('pregunta de chat');sx.locator('#send').click()
    assert sx.evaluate('calls.some(c=>c[0]==="chat")')
    deliver(sx,'respuesta de chat')
    sx.locator('#modelSwitch').click()
    chat_names=sx.locator('#installedModels .installed-model strong').all_inner_texts()
    assert chat_names and not any('Coder' in n for n in chat_names),chat_names
    sx.locator('#closePicker').click()
    navigate(sx,'chat',literal=True)
    navigate(sx,'library')
    assert catalog_ids(sx)=={m['id'] for m in models if m['kind']!='code'}
    sx.locator('[data-filter="vision"]').click()
    assert catalog_ids(sx)=={m['id'] for m in models if m['kind']=='vision'}
    navigate(sx,'code')
    assert sx.evaluate('section')=='code' and sx.evaluate('current.section')=='code' and sx.evaluate('messages.length')==0
    assert sx.locator('#activeModel').inner_text()=='Milo Code'
    sx.locator('#menuToggle').click()
    assert 'pregunta de chat' not in sx.locator('#chatHistory').inner_text()
    sx.keyboard.press('Escape')
    sx.locator('#modelSwitch').click()
    names=sorted(sx.locator('#installedModels .installed-model strong').all_inner_texts())
    assert names==code_names,names
    sx.locator('#closePicker').click()
    sx.locator('#prompt').fill('hola');sx.locator('#send').click()
    assert sx.locator('#modelPicker').is_visible()
    assert not sx.evaluate('calls.filter(c=>c[0]==="chat").length>1')
    sx.locator('#closePicker').click()
    navigate(sx,'chat',True)
    assert sx.evaluate('section')=='chat' and 'pregunta de chat' in sx.evaluate('JSON.stringify(messages)')
    assert sx.evaluate('localStorage.getItem("auren.section")')=='chat'

    # GitHub onboarding is an actual app action, available before loading a model.
    git=browser.new_page(viewport={'width':390,'height':844})
    git.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.getItem("auren.section")||localStorage.setItem("auren.section","code")}catch(e){}')
    git.goto('http://127.0.0.1:8765');git.evaluate('(s)=>receive("state",s)',unloaded)
    git.locator('#prompt').fill('Conéctate a GitHub; necesito que edites un código.')
    git.locator('#send').click()
    assert git.locator('.github-setup').inner_text()=='Conectar GitHub'
    assert not git.evaluate('calls.some(c=>c[0]==="chat" || c[0]==="load")')
    git.locator('.github-setup').click()
    assert git.locator('#settings').is_visible() and git.locator('#githubGroup').is_visible() and git.locator('#token').evaluate('e=>document.activeElement===e')
    git.locator('#createToken').click();assert git.evaluate('calls.at(-1)[0]')=='tokenHelp'
    # A PAT accidentally pasted into chat is moved to the private field, never stored or sent to inference.
    secret='github_pat_'+'x'*50
    navigate(git,'chat');git.locator('#prompt').fill('Este es mi token: '+secret);git.locator('#send').click()
    assert git.locator('#token').input_value()==secret
    assert secret not in git.evaluate('JSON.stringify(store)')
    assert not git.evaluate('calls.some(c=>c[0]==="chat")')
    git.locator('#connect').click()
    assert git.evaluate('calls.at(-1)[0]')=='connect' and git.locator('#token').input_value()==''
    git.evaluate('receive("githubError",{action:"connect",message:"Token no aceptado"})')
    assert not git.locator('#connect').is_disabled() and git.locator('#connection').inner_text()=='Token no aceptado'
    # Real account/file state supplies a selected reference to the model, without reusing a wrong file.
    git.evaluate('(s)=>receive("state",s)',{**state,'connected':True,'githubLogin':'johan'})
    git.evaluate('receive("repos",[{full_name:"owner/repo",default_branch:"dev"}]);receive("file",{repo:"owner/repo",branch:"dev",path:"main.js",result:{sha:"v1",text:"const x = 1;"}})')
    git.locator('#askFile').click()
    assert git.locator('#workspaceContext').is_visible()
    git.locator('#prompt').fill('Cambia x a 2 y entrega el archivo completo');git.locator('#send').click()
    payload=git.evaluate('calls.at(-1)[1]')
    assert payload['workspace']==dict(repo='owner/repo',branch='dev',path='main.js',sha='v1',text='const x = 1;')
    assert not any('Conéctate a GitHub' in m['content'] for m in payload['messages'])
    deliver(git,'Aquí está el archivo:\n```js\nconst x = 2;\n```')
    git.locator('.to-github').last.click();git.locator('#confirmYes').click()
    assert git.locator('#editor').input_value()=='const x = 2;'
    git.evaluate('receive("file",{repo:"owner/repo",branch:"dev",path:"other.js",result:{sha:"z1",text:"keep this"}})')
    navigate(git,'chat');git.locator('.to-github').last.click()
    assert not git.locator('#confirm').is_visible() and git.locator('#editor').input_value()=='keep this'
    git.evaluate('receive("file",{repo:"owner/repo",branch:"dev",path:"main.js",result:{sha:"v2",text:"new revision"}})')
    navigate(git,'chat');git.locator('.to-github').last.click()
    assert not git.locator('#confirm').is_visible() and git.locator('#editor').input_value()=='new revision'

    cv=browser.new_page(viewport={'width':390,'height':844})
    cv.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};localStorage.setItem("auren.section","code");')
    cv.goto('http://127.0.0.1:8765')
    cv.evaluate('(s)=>receive("state",s)',{**state,'active':'code-vl4','installed':['code-vl4'],'activeContext':2048})
    cv.locator('#menuToggle').click()
    assert not cv.locator('.drawer-footer #drawerNewChat').count()
    assert cv.locator('.history-heading #drawerNewChat').inner_text()=='Nuevo chat'
    assert cv.locator('#drawerNewChat svg + span').is_visible()
    assert not cv.locator('.history-item').count()
    cv.locator('#drawerNewChat').click()
    cv.evaluate('renderHistory()')
    assert not cv.locator('.history-item').count()
    cv.locator('#attach').click()
    cv.locator('.attach-item').first.click()
    assert cv.evaluate('calls.at(-1)[0]')=='image'
    cv.evaluate('receive("image",{sessionId:current.id,status:"ready",id:"foto-code",width:200,height:200,name:"prueba.jpg"})')
    cv.locator('#prompt').fill('Programa esta interfaz')
    cv.locator('#send').click()
    assert cv.evaluate('calls.at(-1)[1].imageId')=='foto-code'
    cv.close()

    # Photos are prepared before sending, previewed, session-owned and identified at JNI boundary.
    vision=browser.new_page(viewport={'width':390,'height':844})
    vision.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};localStorage.setItem("auren.section","chat");')
    vision.goto('http://127.0.0.1:8765')
    vision_state={**state,'active':'smol','activeContext':2048}
    vision.evaluate('(s)=>receive("state",s)',vision_state)
    vision.locator('#attach').click();vision.locator('.attach-item').first.click()
    session=vision.evaluate('current.id')
    assert vision.evaluate('calls.at(-1)')==['image',dict(sessionId=session)]
    # Cancellation leaves the composer usable; loading and decode errors cannot send a text-only turn.
    vision.evaluate('receive("image",null)')
    assert not vision.locator('#send').is_disabled()
    vision.evaluate('(s)=>receive("image",{sessionId:s,status:"loading"})',session)
    assert vision.locator('#send').is_disabled() and 'Preparando' in vision.locator('#attachmentLabel').inner_text()
    vision.evaluate('(s)=>receive("image",{sessionId:s,status:"error",error:"No se pudo leer la foto"})',session)
    assert vision.locator('#send').is_disabled() and 'No se pudo leer' in vision.locator('#attachmentLabel').inner_text()
    vision.locator('#removeImage').click()
    assert not vision.locator('#send').is_disabled()
    preview=vision.evaluate("(()=>{let c=document.createElement('canvas');c.width=c.height=8;let x=c.getContext('2d');x.fillStyle='red';x.fillRect(0,0,8,8);return c.toDataURL('image/jpeg');})()")
    photo=dict(id='photo-red',sessionId=session,status='ready',name='foto.jpg',width=224,height=224,thumbnail=preview)
    root=dict(active='smol',activeContext=2048,busy=False,instanceId='photo-service',revision=1,selectedImage=photo,job={})
    vision.evaluate('(s)=>receive("inference",s)',root)
    vision.wait_for_function('document.getElementById("attachmentPreview").naturalWidth>0')
    # Recreating WebView recovers the prepared photo from the independent service.
    vision.reload()
    vision.evaluate('(s)=>receive("inference",s)',root)
    assert not vision.evaluate('attachment'), 'The photo waits for its model catalog'
    vision.evaluate('(s)=>receive("state",s)',vision_state)
    assert vision.evaluate('attachment.id')=='photo-red'
    vision.locator('#prompt').fill('¿Qué ves?');vision.locator('#send').click()
    payload=vision.evaluate('calls.at(-1)[1]')
    assert payload['imageId']=='photo-red' and payload['expectsImage']
    assert payload['messages'][-1]['imageId']=='photo-red'
    assert vision.locator('.message-photo img').count()==1
    deliver(vision,'Un cuadro rojo.')
    vision.locator('#prompt').fill('¿De qué color era?');vision.locator('#send').click()
    payload=vision.evaluate('calls.at(-1)[1]')
    assert payload['imageId']=='photo-red' and payload['messages'][-3]['imageId']=='photo-red'
    assert 'imageId' not in payload['messages'][-1], 'A follow-up must preserve the actual image turn'
    deliver(vision,'Rojo.')
    vision.locator('#newChat').click()
    vision.evaluate('(s)=>receive("image",s)',photo)
    assert not vision.evaluate('attachment'), 'A photo from another conversation must not be attached'
    assert not vision.locator('.message-photo img').count()
    assert not errors, errors

    # A configured server works with no installed model and can be disabled.
    remote=browser.new_page(viewport={'width':390,'height':844})
    remote.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};')
    remote.goto('http://127.0.0.1:8765')
    remote.evaluate('(s)=>receive("state",s)',dict(state,active='',installed=[],connected=True,githubLogin='demo'))
    settings(remote, 'server')
    remote.locator('#serverUrl').fill('http://localhost:8080')
    remote.locator('#probeServer').click()
    assert remote.evaluate('calls.at(-1)[0]')=='serverModels'
    remote.evaluate('receive("serverModels",{url:"http://localhost:8080/v1",models:["tiny","coder"]})')
    remote.select_option('#serverModel','coder')
    remote.locator('#useServer').click()
    remote.locator('#closeSettings').click()
    remote.locator('#prompt').fill('Hola')
    remote.locator('#send').click()
    assert remote.evaluate('calls.at(-1)[1].server.model')=='coder'
    deliver(remote,'Hola de vuelta')
    settings(remote, 'server')
    remote.locator('#usePhone').click()
    assert remote.evaluate('remoteModel()===null')
    remote.evaluate('receive("repos",[{full_name:"demo/app",default_branch:"dev"}])')
    remote.locator('#settingsBack').click()
    remote.locator('#settingsNav [data-target=github]').click()
    remote.select_option('#repoSelect','demo/app')
    remote.evaluate('stageFile("src/app.js","const x = 1;");stageFile("README.md","demo")')
    remote.locator('#pushMessage').fill('Dos archivos')
    remote.locator('#reviewPush').click()
    assert remote.evaluate('calls.at(-1)[1].op')=='review'
    remote.evaluate('receive("gitDesk",{requestId:calls.at(-1)[1].requestId,parent:"abcde123",review:["Crear app.js","Crear README.md"]})')
    remote.locator('#confirmYes').click()
    pushed=remote.evaluate('calls.at(-1)[1]')
    assert pushed['op']=='push' and pushed['parent']=='abcde123' and len(pushed['files'])==2
    remote.evaluate('receive("gitDesk",{requestId:calls.at(-1)[1].requestId,message:"Commit creado"})')
    remote.wait_for_function('!document.querySelector("#stagedFiles").childElementCount')
    remote.close()

    # GitHub real desde el chat: listar repos sin inventar, leer, y subir un commit con confirmación.
    gh=browser.new_page(viewport={'width':390,'height':844})
    gh.add_init_script('window.calls=[];window.Native={command:(a,d)=>calls.push([a,JSON.parse(d)])};try{localStorage.setItem("auren.section","code")}catch(e){}')
    gh.goto('http://127.0.0.1:8765')
    gh.evaluate('(s)=>receive("state",s)',{**state,'connected':True,'githubLogin':'johan','active':'qwen7'})
    assert gh.evaluate('calls.some(c=>c[0]==="repos")'),'Debe cargar los repositorios al conectarse'
    gh.evaluate('receive("repos",[{full_name:"johan/app",default_branch:"dev"},{full_name:"johan/otro",default_branch:"main",private:true}])')
    gh.evaluate('void (window.rootResult=runGitHubTool({op:"gh-list",path:"johan/app dev"}))')
    assert gh.evaluate('calls.at(-1)[1]')==dict(repo='johan/app',branch='dev',path='')
    gh.evaluate('receive("file",{repo:"johan/app",branch:"dev",path:"",result:[]})')
    assert "johan/app@dev:/" in gh.evaluate("rootResult")
    gh.locator('#prompt').fill('Listame los repositorios, ojo repositorios');gh.locator('#send').click()
    assert not gh.evaluate('calls.some(c=>c[0]==="chat")'),'Listar repositorios no debe depender del modelo'
    gh.evaluate('receive("repos",[{full_name:"johan/app",default_branch:"dev"},{full_name:"johan/otro",default_branch:"main",private:true}])')
    gh.locator('.bubble.assistant').last.wait_for()
    text=gh.locator('.bubble.assistant').last.inner_text()
    assert 'johan/app' in text and 'johan/otro' in text and 'proyecto-frontend' not in text, text
    # El modelo pide leer un archivo: se ejecuta contra GitHub y el resultado vuelve al modelo.
    gh.locator('#prompt').fill('Abre main.js del repositorio johan/app');gh.locator('#send').click()
    assert gh.evaluate('calls.at(-1)[0]')=='chat'
    sysmsg=gh.evaluate('calls.at(-1)[1].messages[0].content')
    assert 'auren-gh-ACCIÓN' in sysmsg and 'johan/app' in sysmsg and 'read repo ruta' in sysmsg
    deliver(gh,'```auren-gh-read johan/app main.js\n```')
    cmd=gh.evaluate('calls.at(-1)');assert cmd[0]=='read' and cmd[1]['repo']=='johan/app' and cmd[1]['branch']=='dev' and cmd[1]['path']=='main.js',cmd
    gh.evaluate('receive("file",{repo:"johan/app",branch:"dev",path:"main.js",result:{sha:"v1",text:"const x = 1;"}})')
    gh.wait_for_function('calls.at(-1)[0]==="chat"')
    assert 'const x = 1;' in gh.evaluate('calls.at(-1)[1].messages.at(-1).content')
    # Subir un archivo nuevo: confirmación obligatoria, busca el sha, y escribe un commit.
    deliver(gh,'```auren-gh-write johan/app nuevo.js @dev -- Añade nuevo\nconst y = 2;\n```')
    gh.locator('.tool-sheet').wait_for()
    assert not gh.evaluate('calls.some(c=>c[0]==="write")'),'No debe subir nada antes de confirmar'
    gh.get_by_text('Confirmar y subir').click()
    gh.wait_for_function('calls.at(-1)[0]==="read"')
    gh.evaluate('receive("githubError",{action:"read",message:"GitHub no encontró eso. Revisa el repositorio."})')
    gh.wait_for_function('calls.at(-1)[0]==="write"')
    w=gh.evaluate('calls.at(-1)[1]')
    assert w['repo']=='johan/app' and w['branch']=='dev' and w['path']=='nuevo.js' and w['sha']=='' and w['text']=='const y = 2;' and w['message']=='Añade nuevo',w
    gh.evaluate('receive("saved",{repo:"johan/app",path:"nuevo.js",branch:"dev",sha:"n1",url:"https://github.com/johan/app/commit/abc"})')
    gh.wait_for_function('calls.at(-1)[0]==="chat"')
    assert 'Commit subido correctamente' in gh.evaluate('calls.at(-1)[1].messages.at(-1).content')
    # Chats normales no cargan las instrucciones de GitHub (menos tokens) y las llamadas se ven como una línea.
    gh.evaluate('receive("state",{...state,connected:true,githubLogin:"johan",active:"qwen7"})')
    deliver(gh,'Listo.')
    gh.evaluate('newConversation()')
    gh.locator('#prompt').fill('Hola, explícame qué es una variable');gh.locator('#send').click()
    assert 'auren-gh-' not in gh.evaluate('calls.at(-1)[1].messages[0].content')
    # El progreso de «Procesando mensaje» no reconstruye el chat (eso rompía el scroll).
    gh.evaluate('window.__n=document.querySelector("#messages .bubble.user")')
    for i in range(3): gh.evaluate('receive("progress",{action:"chat",phase:"prompt",current:%d,total:1640})'%(100*(i+1)))
    assert gh.evaluate('window.__n&&window.__n.isConnected'),'El chat no debe re-renderizarse con cada avance'
    assert gh.locator('.thinking summary').last.inner_text()=='Pensando…'
    deliver(gh,'Claro.\n```auren-gh-list johan/app src\n```')
    gh.wait_for_selector('.bubble.assistant em')
    assert 'GitHub' in gh.locator('.bubble.assistant em').first.inner_text() and not gh.locator('.bubble.assistant .md-tool').count()
    # A failed action must not spin through more identical attempts.
    gh.evaluate('receive("githubError",{action:"read",message:"Ruta no encontrada"})')
    gh.wait_for_function('calls.at(-1)[0]==="chat"')
    before=gh.evaluate('calls.length')
    deliver(gh,'```auren-gh-list johan/app src\n```')
    assert gh.evaluate('calls.length') == before
    assert 'Ruta no encontrada' in gh.locator('.bubble.assistant').last.inner_text()
    # Sin cuenta conectada, pedir los repositorios muestra la conexión en vez de inventar nada.
    gh.evaluate('(s)=>receive("state",s)',{**state,'connected':False})
    gh.close()

    # Each kitten is drawn on a canvas and keeps moving in an open conversation.
    bot=browser.new_page(viewport={'width':360,'height':760})
    sprite_requests=[]
    bot.on('request',lambda request: sprite_requests.append(request.url)
           if request.resource_type=='image' else None)
    bot.add_init_script("if(!localStorage.getItem('auren.section'))localStorage.setItem('auren.section','code');window.Native={command:()=>{}};")
    bot.goto('http://127.0.0.1:8765')
    welcome=bot.locator('.milo-kitten-welcome')
    drawing=welcome.locator('canvas')
    drawing.wait_for()
    start=welcome.bounding_box()
    bot.wait_for_function("x=>Math.abs(document.querySelector('.milo-kitten').getBoundingClientRect().x-x)>24",arg=start['x'])
    for action in ['turn','jump','play']:
        bot.wait_for_function('name=>document.querySelector(".milo-kitten").dataset.action===name',arg=action)
    assert abs(start['y']-welcome.bounding_box()['y'])>45
    bot.evaluate('(s)=>receive("state",s)',state)
    bot.locator('#prompt').fill('Hola, Milo')
    bot.locator('#send').click()
    kitten=bot.locator('#kitten-companion .milo-kitten')
    assert kitten.is_visible() and not welcome.count()
    deliver(bot,'Hola, aquí estoy.')
    assert kitten.is_visible()
    assert kitten.bounding_box()['y']+kitten.bounding_box()['height'] <= bot.locator('.composer').bounding_box()['y']
    bot.emulate_media(reduced_motion='reduce')
    bot.wait_for_function('()=>document.querySelector(".milo-kitten").dataset.action==="walk"')
    kitten.evaluate("k=>k.click()")
    assert kitten.get_attribute('data-action')=='play'
    settings(bot, 'mascot')
    bot.locator('#animateMascot').uncheck()
    assert kitten.get_attribute('data-action') is None
    bot.locator('#animateMascot').check()
    bot.locator('#closeSettings').click()
    bot.wait_for_function('()=>!!document.querySelector(".milo-kitten").dataset.action')
    bot.evaluate("setSection('chat')")
    assert welcome.is_visible()
    bot.evaluate('(s)=>receive("state",s)',{**state,'active':'smol'})
    bot.locator('#prompt').fill('Hola desde Chat')
    bot.locator('#send').click()
    deliver(bot,'Hola desde Milo.')
    assert kitten.is_visible()
    bot.reload()
    assert kitten.is_visible()
    assert not sprite_requests, sprite_requests
    settings(bot, 'mascot')
    bot.locator('#showMascot').uncheck()
    bot.locator('#closeSettings').click()
    assert not kitten.is_visible()
    settings(bot, 'data')
    bot.locator('#archiveCurrent').click()
    settings(bot, 'data')
    bot.locator('[data-settings-panel=data] summary').click()
    assert bot.locator('#archivedChats').get_by_text('Hola desde Chat').is_visible()
    bot.locator('#archivedChats button').click()
    assert bot.locator('#archivedChats').get_by_text('No hay chats archivados.').is_visible()
    bot.close()

    # Upgrade migration from the 2.2 single-chat store preserves the original messages.
    legacy=browser.new_page(viewport={'width':360,'height':760})
    legacy.add_init_script('''if(!localStorage.getItem('seeded')){localStorage.setItem('chat',JSON.stringify([{role:'user',content:'Chat anterior'},{role:'assistant',content:'Respuesta anterior'}]));localStorage.setItem('chatModel','qwen7');localStorage.setItem('seeded','1');}window.Native={command:()=>{}};''')
    legacy.goto('http://127.0.0.1:8765')
    assert legacy.locator('.bubble.user').inner_text()=='Chat anterior'
    assert legacy.evaluate('store.sessions.length')==1
    legacy.reload();assert legacy.evaluate('store.sessions.length')==1
    assert legacy.locator('.bubble.assistant .message-text').inner_text()=='Respuesta anterior'
    browser.close()
server.shutdown()
print('PASS: chat-first UI, drawer, profile/themes, persistent history/migration, model loads, memory estimates and reviewed GitHub editing')
