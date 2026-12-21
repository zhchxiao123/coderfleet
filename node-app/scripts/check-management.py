"""Local renderer smoke test with Playwright. No Electron, external access or real account required."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
fixture = json.loads((root.parent / 'mobile/test/fixtures/management.json').read_text())
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(args=['--disable-background-networking'])
    page = browser.new_page(viewport={'width': 1200, 'height': 880})
    page.set_default_timeout(3000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.abort())
    page.set_content('<main id="view" class="content"></main><div id="toasts"></div>')
    page.add_style_tag(path=root / 'ui/theme.css')
    page.evaluate('window.coderFleet = {}')
    for module in ['core', 'accounts', 'projects', 'job', 'files', 'settings', 'mobile', 'dispatch', 'helper']:
        page.add_script_tag(path=root / f'ui/js/{module}.js')
    page.evaluate("""sample => {
      const view = document.querySelector('#view');
      Object.assign(CF.state, sample);
      window.calls = [];
      Date.now = () => Date.parse('2026-12-12T12:00:00Z');
      CF.timeZone.current = () => 'Asia/Shanghai';
      CF.app = {isLocal:()=>false, refreshProjects:async()=>{}, refreshConversations:async()=>{}, refreshAccounts:async()=>{},renderCurrent:()=>{}};
      CF.api = async(method, path, body) => {
        // Match desktop.ts JSON transport. Playwright otherwise maps undefined fields to null.
        calls.push(JSON.parse(JSON.stringify({method, path, body})));
        if(method === 'GET') {
          if(path==='project-directories?path=')return {path:'/data',directories:['/data/demo-project']};
          if(path==='project-directories?path=&hostId=site-b')return {path:'/srv',directories:['/srv/api']};
          if(path==='project-directories?path=%2Fsrv%2Fapi&hostId=site-b')return {path:'/srv/api',directories:[]};
          if(path==='settings?hostId=site-b')return {PROJECTS_ROOT:'/srv'};
          if(path==='settings')return {PROJECTS_ROOT:'/data'};
          if(path==='projects/demo/env')return {vars:{API_TOKEN:'fixture',MODE:'test'},revision:'r1'};
          if(path.endsWith('/job'))return {job:{id:'j',branch:'feature',state:'review',updatedAt:'2026-12-12T12:00:00Z',createdAt:'2026-12-12T11:30:00Z'}};
          if(path==='projects/demo/files/preview?path=a.dart')return {content:'+<b>text</b>\\n-old',truncated:true};
          if(path==='dispatch-rules')return {order:['codex'],models:{codex:['stale']}};
          if(path==='dispatch-rules/choices')return [{id:'codex', label:'Codex',takes:true,models:[{id:'new',label:'New model'}]}];
          if(path==='helper')return {installed:true,running:true,compatible:false,upgrade:true,bundled:'2',relay:'missing'};
          if(path==='mobile')return {listening:{},devices:[], addresses:[],extra:[],failures:[{address:'127.0.0.1',count:3}]};
        }
        if(method==='PUT'&&path==='projects/demo/accounts')return body;
        if(method==='PUT'&&path==='projects/demo/env')throw new Error('其他设备已修改项目环境变量');
        if(method==='POST'&&path==='projects')return {name:body.name};
        throw Error('Unexpected call '+method+' '+path);
      };
      CF.projects.mount(view);
    }""", fixture)
    view = page.locator('#view')
    dialog = page.locator('dialog[open]').last
    def click(label):
        page.get_by_text(label, exact=True).first.click()
    def close():
        page.keyboard.press('Escape')
        expect(page.locator('dialog[open]')).to_have_count(0)
    def writes():
        return page.evaluate("calls.filter(c=>c.method!=='GET')")
    expect(view).to_contain_text('2 个可用账号')
    rows = view.locator('.card:not(.needs-fix) li.row')
    lab = rows.filter(has_text='/data/lab')
    expect(lab.get_by_role('button', name='启动', exact=True)).to_be_enabled()
    expect(view).to_contain_text('已停止')
    expect(view).not_to_contain_text('网络只经 relay')
    view.get_by_placeholder('搜索项目').fill('LAB')
    expect(rows).to_have_count(1)
    view.get_by_placeholder('搜索项目').fill('')
    view.locator('.segmented').get_by_text('未运行',exact=True).click()
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text('lab')
    view.locator('.segmented').get_by_text('全部',exact=True).click()
    rows.first.get_by_title('更多').click()
    click('停止容器')
    expect(dialog).to_contain_text('中断运行中的任务')
    click('取消')
    expect(page.locator('dialog[open]')).to_have_count(0)
    assert writes() == []
    page.evaluate("CF.state.overview.operations=[{kind:'start',target:'lab',status:'running'}];CF.projects.mount(view)")
    expect(lab.get_by_role('button', name='启动 lab中', exact=True)).to_be_disabled()
    expect(view.get_by_text('全部容器',exact=True)).to_be_disabled()
    view.locator('.segmented').get_by_text('全部',exact=True).click()
    rows.first.get_by_title('更多').click()
    click('停止容器')
    expect(dialog).to_contain_text('中断运行中的任务')
    click('取消')
    expect(page.locator('dialog[open]')).to_have_count(0)
    assert writes() == []
    page.evaluate("CF.state.overview.operations=[];CF.projects.mount(view)")
    click('新建项目')
    dialog.get_by_text('选择…',exact=True).click()
    expect(dialog).to_contain_text('/data/demo-project')
    close_remote = dialog.get_by_role('button',name='选择',exact=True)
    close_remote.click()
    expect(dialog.get_by_placeholder('/home/you/code/my-app')).to_have_value('/data')
    expect(dialog.locator('.account-choice input:checked')).to_have_count(1)
    expect(dialog).to_contain_text('每种账号只能选一个')
    expect(dialog).to_contain_text('代理设置和已选的账号不一样')
    expect(dialog.locator('.account-choice input:disabled')).to_have_count(2)
    dialog.locator('.account-choice input').last.check()
    dialog.get_by_placeholder('例如 my-app').fill('demo-project')
    dialog.get_by_placeholder('/home/you/code/my-app').fill('/data/demo-project')
    dialog.get_by_label('创建后立即启动容器').uncheck()
    dialog.get_by_role('button',name='创建',exact=True).click()
    assert writes()[0]['body'] == fixture['expected'], writes()
    page.evaluate("CF.projects.env(CF.state.projects[0])")
    expect(dialog.locator('input[type=password]')).to_have_count(1)
    dialog.get_by_role('button', name='保存',exact=True).click()
    expect(dialog).to_contain_text('其他设备已修改')
    assert writes()[-1]['body']['revision']=='r1'
    expect(dialog.locator('input[type=password]')).to_have_value('fixture')
    close()
    page.evaluate("CF.projects.accounts(CF.state.projects[0])")
    expect(dialog).to_contain_text('保存并重启')
    dialog.locator('.account-choice input:checked').click()
    dialog.get_by_role('button', name='保存', exact=True).click()
    expect(dialog).to_contain_text('至少选择一个账号')
    dialog.locator('.account-choice input').first.click()
    dialog.get_by_role('button', name='保存', exact=True).click()
    expect(page.locator('dialog[open]')).to_have_count(0)
    assert writes()[-1] == {'method': 'PUT', 'path': 'projects/demo/accounts', 'body': {'accounts': ['codex']}}
    page.evaluate("CF.projects.mounts(CF.state.projects[0])")
    expect(dialog).to_contain_text('只读')
    close()
    page.evaluate("CF.accounts.mount(view)")
    expect(view.get_by_text('未登录', exact=True)).to_have_count(1)
    expect(view.get_by_text('还没有登录', exact=True)).to_have_count(0)
    expect(view).to_contain_text('容器里连不上额度接口，这是5 分钟前的数字')
    expect(view).to_contain_text('21:00 重置')
    expect(view).to_contain_text('周日 21:00 重置')
    expect(view.locator('.usage.amber')).to_have_count(1)
    expect(view.locator('.usage.red')).to_have_count(1)
    expect(view.get_by_text('重试',exact=True)).to_have_count(1)
    click('异常')
    expect(view.locator('li.row')).to_have_count(2)
    click('剩余额度')
    expect(view.locator('li.row').first).to_contain_text('codex-2')
    page.evaluate("CF.accounts.editEnv(CF.state.accounts[3])")
    expect(dialog.locator('input[type=password]')).to_have_value('')
    close()
    page.evaluate("""async()=>{const job=CF.job.watch('c1', value=>view.replaceChildren(CF.job.line(value)));await job.refresh();job.destroy()}""")
    expect(view).to_contain_text('在独立分支 feature 上做')
    page.evaluate("CF.files.preview('demo',{name:'a.dart',path:'a.dart'})")
    expect(dialog).to_contain_text('+<b>text</b>')
    expect(dialog).to_contain_text('512 KB')
    expect(dialog.locator('pre b')).to_have_count(0)
    close()
    page.evaluate("view.replaceChildren(CF.dispatchCard(),CF.helperCard(),CF.mobileCard({kind:'ssh'}))")
    expect(view).to_contain_text('列表里没有了')
    expect(view).to_contain_text('在运行，但版本太旧')
    expect(view).to_contain_text('连续认证失败')
    expect(view).to_contain_text('邀请管理设备')
    page.evaluate("view.replaceChildren(CF.mobileCard({linked:true,name:'lab'}))")
    expect(view).not_to_contain_text('邀请管理设备')
    assert len(writes())==3, writes()
    # Creating a second project should bind both directory lookups and the account to B.
    page.evaluate("""sample => {
      CF.state.overview.hosts = sample.hosts;
      CF.state.accounts.push(sample.account);
      CF.projects.mount(view);
    }""", fixture['multiHost'])
    click('新建项目')
    expect(dialog).to_contain_text('linux-b')
    choices = dialog.get_by_role('button', name='选择', exact=True)
    expect(choices.nth(1)).to_be_disabled()
    choices.last.click()
    expect(dialog.locator('.account-choice input')).to_have_count(1)
    expect(dialog.locator('.account-choice')).to_contain_text('remote-account')
    dialog.get_by_text('选择…', exact=True).click()
    dialog.get_by_text('/srv/api', exact=True).click()
    expect(dialog.locator('p.mono')).to_have_text('/srv/api')
    dialog.get_by_role('button',name='选择',exact=True).click()
    expect(dialog.get_by_placeholder('例如 my-app')).to_have_value('api')
    dialog.get_by_label('创建后立即启动容器').uncheck()
    dialog.get_by_role('button', name='创建', exact=True).click()
    assert writes()[3:] == [{'method':'POST', 'path':'projects', 'body':fixture['multiHost']['expected']}], writes()
    assert not errors, errors
    print('Desktop renderer: project, accounts, usage, conflict, mounts, branch, file preview, dispatch, helper, devices passed')
    browser.close()
