from playwright.sync_api import sync_playwright
from browser_server import BrowserServer
import json
with sync_playwright() as p:
 b=p.chromium.launch()
 page=b.new_page(viewport={"width":1440,"height":920})
 page.set_default_timeout(3200)
 errors=[]
 def report(r):
    if r.url.endswith('/api/check'):
        payload=r.json()
        if 'error' in payload:
            print("ENGINE",payload["error"][:450])
            open(".evidence/error.json","w").write(r.request.post_data)
 page.on('response',report)
 page.on('pageerror',lambda e:errors.append(str(e)))
 page.on('console',lambda e:errors.append(e.text[:180]) if e.type in ('error','warning') else None)
 page.goto(BrowserServer().url, timeout=30000)
 loc=page.locator
 btn=lambda s:page.get_by_role('button',name=s,exact=True).first.click()
 field=lambda s:loc('form [name="'+s+'"]')
 data=lambda:json.loads(page.evaluate('localStorage.getItem("niten.workspace.v1")'))['profiles']
 def apply(label='Apply'):
    btn(label)
    page.wait_for_timeout(170)
    if loc('form').count():raise Exception(loc("form").inner_text())
 try:
    loc('footer button').filter(has_text='1 of 2 examples passed').wait_for()
    page.screenshot(path=".evidence/wide.png")
    loc('[title="Patient.birthDate"]').click()
    loc('[aria-label=min]').fill("1")
    loc('[aria-label=min]').press("Tab")
    page.wait_for_timeout(250)
    assert data()[0]['differential']['element'][-2]['min']==1
    btn("Slicing")
    loc('[title="Patient.identifier"]').click()
    btn('Slicing');btn('Add slice')
    field('slice').fill('mrn')
    field('fixed').fill('https://example.org/mrn')
    apply()
    assert any(e.get('fixedUri') for e in data()[0]['differential']['element'])
    print('Slicing OK')
    loc('.newext').click()
    loc('form select').last.select_option(label='PatientAlias · Patient')
    apply()
    print('Extension OK')
    btn("Clinical Core");btn("New child profile")
    loc('form input').first.fill('ChildPatient')
    apply('Create')
    assert data()[-1]['baseDefinition']==data()[0]['url'],data()[-1]
    print('Derivation OK')
    loc('[title="Patient.birthDate"]').click()
    assert loc('[aria-label=min]').input_value()=='1'
    btn('Invariants');btn('Add invariant')
    for n,v in [('key','date-1'),('human','No future dates'),('expression','$this <= today()')]:field(n).fill(v)
    apply()
    btn('SD JSON')
    assert 'today()' in loc('pre').inner_text()
    btn('FHIRSchema')
    loc('footer button').filter(has_text='Example failed').wait_for()
    assert 'ChildPatient' in loc('pre').inner_text()
    print('Schema OK')
    btn('Validate')
    loc('footer button').filter(has_text='Example failed').wait_for()
    page.locator('.test').first.wait_for()
    print("Parent comparison",page.locator('.test').first.inner_text()[:90])
    btn('Export')
    with page.expect_download() as dl:btn('StructureDefinition bundle')
    assert len(json.load(open(dl.value.path()))['entry'])==4
    page.keyboard.press('Escape')
    loc('.panelhead button[title=Import]').click()
    loc('form textarea').fill('Profile: ExtraPatient\nParent: Patient\n* name 1..* MS')
    loc('form [type=submit]').click()
    page.get_by_role('button',name='Add to project',exact=True).click(timeout=25000)
    loc('form').wait_for(state='detached',timeout=15000)
    assert data()[-1]['name']=='ExtraPatient'
    print('FSH import OK')
    page.reload()
    loc('footer button').filter(has_text='Example failed').wait_for()
    assert len(data())==5
    for width in (375,694,980,1440):
        page.set_viewport_size({"width":width,"height":750})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
    print('Responsive OK')
 finally:
    print('errors',len(errors),errors[:4])
    if loc('form').count():print(loc('form').inner_text()[:480])
    page.screenshot(path='.evidence/last.png')
    b.close()
 assert not errors
