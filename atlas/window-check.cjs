// Native shell regression on the host runner. Load the exact shell modules from
// the built ASAR, use a local status fixture, and exercise real Electron menus.
const {app,BrowserWindow,Menu,dialog}=require('electron');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const mac=process.platform==='darwin',tag=(mac?'mac':'win')+'-'+process.arch;
app.setName('唯杰地图动画平台');
const out=path.resolve(process.env.ATLAS_CI_OUTPUT||'atlas-output');
const bundle=process.env.ATLAS_CI_INSTALLED_BUNDLE||(mac?path.join(out,process.arch==='arm64'?'mac-arm64':'mac','唯杰地图动画平台.app'):path.join(out,'win-unpacked'));
const archive=path.join(bundle,mac?'Contents/Resources':'resources','app.asar');
const {installDesktopShell,windowOptions}=require(path.join(archive,'desktop-shell.cjs'));
const {installModelSettings}=require(path.join(archive,'model-settings.cjs'));
const tick=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f){for(let i=0;i<200;i++){if(await f())return;await tick(100)}throw Error('等待窗口状态超时');}
function find(label,menu=Menu.getApplicationMenu().items){for(const v of menu){if(v.label===label)return v;if(v.submenu){const n=find(label,v.submenu.items);if(n)return n}}}
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'atlas-window-'));
  let status={state:'idle',done:0,total:360},win,quitting=false,controller;
  const html='<!doctype html><html lang="zh"><style>:root{--panel:#232326;--text:#e8e8ec;--text-2:#b8b8c0;--font:system-ui}html[data-theme=light]{--panel:#ffffff;--text:#202020}html,body,#app{height:100%;margin:0}</style><body><main id="app"></main></body></html>';
  const server=http.createServer((req,res)=>{if(req.url==='/api/export')res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(status));else res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(html);}).listen(0,'127.0.0.1');
  await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const show=()=>{win.show();win.focus();};
  try{
    controller=installDesktopShell({dir,origin,output:dir,title:'唯杰地图动画平台',getWindow:()=>win,showWindow:show,quit:()=>{quitting=true},quitting:()=>quitting,cancelQuit:()=>{quitting=false}});
    win=new BrowserWindow({...windowOptions(dir).options,title:app.name,show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(archive,'preload.cjs'),additionalArguments:['--atlas-desktop-title']}});
    win.on('page-title-updated',event=>event.preventDefault());
    controller.bind(win);await win.loadURL(origin+'/edit/');show();
    assert.equal(win.getTitle(),'唯杰地图动画平台');
    const evaluate=code=>win.webContents.executeJavaScript(code);
    await until(()=>evaluate("Boolean(document.querySelector('#atlas-desktop-title'))"));
    await evaluate("window.settingsOpened=0;addEventListener('atlas-open-settings',()=>window.settingsOpened++);document.querySelector('[data-action=desktop-settings]').click()");
    assert.equal(await evaluate('window.settingsOpened'),1);
    await find('桌面设置…').click();
    await until(()=>evaluate('window.settingsOpened===2'));
    await installModelSettings(origin,dir,()=>win.webContents);
    for(const [category,method] of [['model','save'],['speech','saveSpeech'],['image','saveImage'],['asr','saveAsr']]){
      for(const location of ['local','remote']){
        const input={location,baseUrl:location==='local'?origin+'/v1':'https://example.invalid/v1',model:'fixture-'+location,...(category==='speech'?{kind:'compatible',voices:['fixture']}:{source:'custom'})};
        await evaluate('atlasModels.'+method+'('+JSON.stringify(input)+')');
      }
      const profiles=await evaluate('atlasModels.profiles('+JSON.stringify(category)+')');
      assert.equal(profiles.choices.local.model,'fixture-local');assert.equal(profiles.choices.remote.model,'fixture-remote');
    }
    const vendors=['deepseek','dashscope'];
    for(const protocol of vendors){
      const input={source:'custom',location:'remote',protocol,model:'fixture-'+protocol,baseUrl:'https://'+protocol+'.example.invalid/v1',thinking:true};
      await evaluate('atlasModels.save('+JSON.stringify(input)+')');
    }
    const cloudProfiles=await evaluate('atlasModels.profiles("model")');
    for(const protocol of vendors)assert.equal(cloudProfiles.choices['remote:'+protocol].model,'fixture-'+protocol);
    const color=()=>evaluate("getComputedStyle(document.querySelector('#atlas-desktop-title')).backgroundColor");
    const dark=await color();await evaluate("document.documentElement.dataset.theme='light'");await until(async()=>await color()!==dark);const light=await color();
    const position=await evaluate("({bar:document.querySelector('#atlas-desktop-title').getBoundingClientRect().bottom,content:document.querySelector('#app').getBoundingClientRect().top})");
    assert.equal(position.bar,position.content);
    const label=mac?'关闭窗口后保留工作台':'关闭窗口后驻留托盘';
    let keep=find(label);assert.equal(keep.checked,false);keep.click(keep);assert.equal(find(label).checked,true);
    win.close();await until(()=>!win.isDestroyed()&&!win.isVisible());find('打开工作台').click();await until(()=>win.isVisible());
    keep=find(label);keep.click(keep);assert.equal(find(label).checked,false);
    await evaluate("void(window.onbeforeunload=e=>{e.preventDefault();e.returnValue=''})");
    let prompted=false;
    const nativeDialog=dialog.showMessageBoxSync;
    dialog.showMessageBoxSync=()=>{prompted=true;return 0};
    try {win.close();await until(()=>prompted);assert(win.isVisible());}
    finally {dialog.showMessageBoxSync=nativeDialog}
    await evaluate("window.onbeforeunload=null");
    status={state:'running',jobId:'fixture',done:120,total:360};win.close();await until(()=>!win.isDestroyed()&&!win.isVisible());find('打开工作台').click();
    status={state:'idle',done:0,total:360};win.close();await until(()=>win.isDestroyed());
    const result={platform:process.platform,arch:process.arch,titlebar:{dark,light,...position},settingsMenu:true,separateProviderProfiles:4,idleClose:true,unsavedCloseCanceled:prompted,backgroundRenderKeepsWindow:true,residentReopen:true,macDock:mac&&Boolean(app.dock?.getMenu())};
    result.savedCloudProviders=vendors;
    if(mac)assert(result.macDock);
    await fs.writeFile(path.join(out,tag+'-window.json'),JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
  }finally{quitting=true;controller?.destroy();if(win&&!win.isDestroyed())win.destroy();server.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3});}
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
