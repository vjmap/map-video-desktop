import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=fileURLToPath(new URL('.',import.meta.url)),repo=path.resolve(here,'..'),win=process.platform==='win32',arch=process.arch;
const require=createRequire(path.join(process.env.ATLAS_CI_TOOLING||repo,'package.json')), puppeteer=require('puppeteer-core');
const {extractFile}=await import(pathToFileURL(require.resolve('@electron/asar')));
const out=path.resolve(process.env.ATLAS_CI_OUTPUT||path.join(repo,'atlas-output'));
const bundle=process.env.ATLAS_CI_INSTALLED_BUNDLE||(win?path.join(out,'win-unpacked'):path.join(out,arch==='arm64'?'mac-arm64':'mac','唯杰地图动画平台.app'));
const res=path.join(bundle,win?'resources':'Contents/Resources'),studio=path.join(res,'studio'),rt=path.join(studio,'.runtime');
const appAsar=path.join(res,'app.asar'),meta=JSON.parse(extractFile(appAsar,'package.json')), identity=extractFile(appAsar,'identity.config.json');
const target=(win?'win':'mac')+'-'+arch,suffix=win?'.exe':'',tmp=await fs.mkdtemp(path.join(os.tmpdir(),'atlas-native-check-'));
const report={version:meta.version,target,osRelease:os.release(),identityRequired:meta.atlasIdentityRequired,input:process.env.ATLAS_CI_INSTALLED_BUNDLE?(win?'NSIS':'DMG'):'unpacked'};
function run(exe,args,options={}) {
  const r=spawnSync(exe,args,{encoding:'utf8',timeout:120000,...options});assert.equal(r.status,0,r.stderr||r.error?.message);return r.stdout;
}
let browser,server;
try {
  assert.equal(meta.atlasIdentityRequired,true);
  assert.equal(meta.productName,'唯杰地图动画平台');
  if(win){
    const exe=path.join(bundle,'VJAtlasStudio.exe');
    const command="([Diagnostics.FileVersionInfo]::GetVersionInfo($env:ATLAS_TEST_BINARY) | Select-Object FileDescription,ProductName) | ConvertTo-Json -Compress";
    const info=JSON.parse(run('pwsh',['-NoProfile','-Command',command],{env:{...process.env,ATLAS_TEST_BINARY:exe}}));
    assert.equal(info.FileDescription,meta.productName);assert.equal(info.ProductName,meta.productName);
    report.applicationName=info.ProductName;
  }else{
    const plist=path.join(bundle,'Contents/Info.plist');
    for(const key of ['CFBundleName','CFBundleDisplayName'])assert.equal(run('plutil',['-extract',key,'raw','-o','-',plist]).trim(),meta.productName);
    report.applicationName=meta.productName;
  }
  const resources=JSON.parse(extractFile(appAsar,'studio-resources.json')).files;
  for(const [relative,[size,expected]] of Object.entries(resources)){
    const bytes=await fs.readFile(path.join(studio,relative));
    assert.equal(bytes.length,size,relative);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,relative);
  }
  report.verifiedResources=Object.keys(resources).length;
  report.examples=(await fs.readdir(path.join(studio,'examples/official'))).filter(name=>name.endsWith('.v2.json')).sort();
  assert.equal(report.examples.length,9);
  const core=path.join(studio,'bin/atlas-core'+suffix),cli=path.join(studio,'bin/atlas'+suffix);
  run(core,['verify-config'],{input:identity});
  const first=spawnSync(core,['-root',studio,'-offline'],{encoding:'utf8',timeout:12000});
  assert.notEqual(first.status,0);assert.match(first.stderr,/激活|授权/);
  run(cli,['--help']);
  if(!win){
    run('codesign',['--verify','--deep','--strict',bundle]);
    run('lipo',[core,'-verify_arch',arch==='x64'?'x86_64':arch]);
    report.codeSignature=run('sh',['-c','codesign -dv "$1" 2>&1','codesign',bundle]).includes('Signature=adhoc')?'ad-hoc':'signed';
  }
  const scene=await fs.readFile(path.join(here,'qa/scene.json'));
  const routes=[['/vendor/cesium/',path.join(rt,'cesium')],['/runtime/',path.join(studio,'apps/studio/runtime')],['/fonts/',path.join(rt,'fonts')],['/api/preview-files/',path.join(studio,'examples')],['/',path.join(studio,'apps/studio')]];
  server=createServer(async(req,res)=>{
    try{
      const p=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
      if(p==='/api/scene'){res.writeHead(200,{'Content-Type':'application/json'}).end(scene);return}
      if(p==='/api/config'){res.writeHead(200,{'Content-Type':'application/json'}).end('{"tianditu":{"tk":""}}');return}
      const [prefix,base]=routes.find(([prefix])=>p.startsWith(prefix));
      const f=path.resolve(base,p.slice(prefix.length));assert(f.startsWith(base+path.sep));
      const type={'.js':'application/javascript','.html':'text/html','.css':'text/css','.xml':'application/xml','.json':'application/json','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.wasm':'application/wasm','.woff2':'font/woff2'}[path.extname(f)];
      const s=await fs.stat(f);if(!s.isFile())throw Error('file');
      res.writeHead(200,{'Content-Type':type||'application/octet-stream','Content-Length':s.size});createReadStream(f).on('error',()=>res.destroy()).pipe(res);
    }catch{res.writeHead(404).end();}
  }).listen(0,'127.0.0.1');await once(server,'listening');
  browser=await puppeteer.launch({executablePath:path.join(rt,'chrome','chrome-headless-shell'+suffix),headless:true,
    args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],userDataDir:path.join(tmp,'browser'),defaultViewport:{width:1280,height:720}});
  const page=await browser.newPage();
  const diagnostics=new Set();
  const trace=message=>{if(diagnostics.size<15&&!diagnostics.has(message)){diagnostics.add(message);console.warn(message)}};
  page.on('response',r=>{if(r.status()>=400)trace('HTTP '+r.status()+' '+new URL(r.url()).pathname)});
  page.on('pageerror',e=>trace(String(e)));
  page.on('console',message=>{if(['error','warn'].includes(message.type()))trace(message.text().slice(0,350))});
  await page.goto('http://127.0.0.1:'+server.address().port+'/frame.html');
  const dimensions=await page.evaluate(async()=>{const stage=await window.atlasReady;return [stage.width,stage.height,stage.frameCount]});assert.deepEqual(dimensions,[1280,720,360]);
  const poseHashes=new Set(), checkpoints=[45,195,330];
  for(let frame=0;frame<dimensions[2];frame++){
    await page.evaluate(async n=>(await window.atlasReady).seek(n),frame);
    const file=path.join(tmp,'frame-'+String(frame).padStart(3,'0')+'.jpg');
    const bytes=await page.screenshot({path:file,type:'jpeg',quality:92});
    if(checkpoints.includes(frame)){
      assert(bytes.length>6000,'地球样片检查帧过小 '+frame);
      poseHashes.add(createHash('sha256').update(bytes).digest('hex'));
    }
  }
  assert.equal(poseHashes.size,checkpoints.length,'北京、飞行和巴黎镜头应有各自的画面');
  await browser.close();browser=undefined;
  const movie=path.join(out,target+'-beijing-paris.mp4'),ff=path.join(rt,'bin','ffmpeg'+suffix);
  run(ff,['-v','error','-y','-framerate','30','-i',path.join(tmp,'frame-%03d.jpg'),'-i',path.join(here,'qa/audio.m4a'),'-t','12','-pix_fmt','yuv420p','-c:v',win?'h264_mf':'h264_videotoolbox',...(win?[]:['-allow_sw','1']),'-c:a','copy',movie]);
  const info=JSON.parse(run(path.join(rt,'bin','ffprobe'+suffix),['-v','error','-show_streams','-of','json',movie]));
  assert.equal(info.streams[0].codec_name,'h264');assert.equal(info.streams[0].nb_frames,'360');assert.equal(info.streams[1].channels,2);
  report.nativeMedia={frames:360,seconds:12,poseCount:360,checkpoints,audio:info.streams[1].codec_name,sampleRate:info.streams[1].sample_rate,renderer:'SwiftShader'};
  await fs.writeFile(path.join(out,target+'-native.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
}finally{if(browser)await browser.close();if(server)server.close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
