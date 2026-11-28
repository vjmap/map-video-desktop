import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createReadStream, createWriteStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pipeline} from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=fileURLToPath(new URL('.',import.meta.url)), repo=path.resolve(here,'..');
const require=createRequire(path.join(repo,'package.json'));
const {build,Platform}=require('electron-builder');
const tar=require('tar');
const asarModule=await import('@electron/asar');
const manifest=JSON.parse(await fs.readFile(path.join(here,'inputs.json'),'utf8'));
const win=process.platform==='win32', arch=process.arch, target=(win?'win':'mac')+'-'+arch;
assert(manifest.targets[target] && (win || process.platform==='darwin'));
if(process.env.GITHUB_REF_TYPE==='tag')assert.equal(process.env.GITHUB_REF_NAME,'atlas-v'+manifest.version);
const tmp=await fs.mkdtemp(path.join(process.env.RUNNER_TEMP||os.tmpdir(),'atlas-ci-'));
const app=path.join(tmp,'app'), studio=path.join(tmp,'studio'), rt=path.join(studio,'.runtime');
const output=path.resolve(process.env.ATLAS_CI_OUTPUT||path.join(repo,'atlas-output'));
const vendor={
  'win-x64':['VJMapVideo-Setup-1.0.1-x64.exe','5249fc8a944ed147749ddeeb1ea349fc04f49241fe4038107b7a9412e05e1e7b','windows-x64','4853d74160d639557db1ebde9d327c38fb95b1db0886afc18d9ef962459d84e2'],
  'mac-arm64':['VJMapVideo-1.0.1-mac-arm64.zip','0bfccb9db9f9ce7432091fbefde7e55c533c4ee03c5672c520cb2c4c86a0e19e','darwin-arm64','9667289c143d1fbdd440055af4041bb432f44b07ddf0aef048a8c7f2f7c65e2d'],
  'mac-x64':['VJMapVideo-1.0.1-mac-x64.zip','628f69dc07089dd9fb2c1b3c81ea14e199f95a2b0e2169ce4036bfce85b3ace6','darwin-x64','4bc40c124a1b419cfa922cadb3d68c2d67b2082276360b3ca36003aa350d9ad4'],
}[target];
function run(exe,args,options={}) {
  const r=spawnSync(exe,args,{stdio:'inherit',...options});
  if(r.error||r.status!==0)throw Error('运行失败 '+path.basename(exe)+' '+(r.error?.message||r.status));
  return r;
}
async function hash(file) {
  const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex');
}
async function download(url,file,expected) {
  const supplied=process.env.ATLAS_CI_VENDOR_DIR&&path.join(process.env.ATLAS_CI_VENDOR_DIR,path.basename(url));
  if(supplied)await fs.copyFile(supplied,file);
  else run('curl',['-fLsS','--retry','4','--retry-all-errors','--output',file,url]);
  assert.equal(await hash(file),expected,path.basename(url));
}
async function restore(entry,dest) {
  const file=path.join(tmp,'part-'+entry.sha256+'.tgz');
  const parts=async function*(){for(const p of entry.parts){
    assert.match(p,/^[a-z0-9_.-]+$/);yield* createReadStream(path.join(here,'payload',p));
  }};
  await pipeline(parts(),createWriteStream(file));
  assert.equal(await hash(file),entry.sha256);
  await fs.mkdir(dest,{recursive:true});
  await tar.x({file,cwd:dest,strict:true});
  await fs.unlink(file);
}
async function findFile(root,name) {
  const f=(await fs.readdir(root,{recursive:true})).find(v=>path.basename(v)===name);
  assert(f,'缺少 '+name);return path.join(root,f);
}
try {
  for(const entry of manifest.common)await restore(entry,studio);
  await restore(manifest.targets[target],path.join(studio,'bin'));
  const shell=path.join(here,'app.asar');assert.equal(await hash(shell),manifest.shellSHA256);
  asarModule.extractAll(shell,app);
  const meta=JSON.parse(await fs.readFile(path.join(app,'package.json')));
  assert.equal(meta.version,manifest.version);assert.equal(meta.atlasIdentityRequired,true);
  const name=win?'atlas-core.exe':'atlas-core';
  if(!win)for(const n of ['atlas','atlas-core'])await fs.chmod(path.join(studio,'bin',n),0o755);
  run(path.join(studio,'bin',name),['verify-config'],{input:await fs.readFile(path.join(app,'identity.config.json')),stdio:['pipe','inherit','inherit']});
  const media=path.join(tmp,vendor[0]), un=path.join(tmp,'media');
  await download('https://github.com/vjmap/map-video-desktop/releases/download/v1.0.1/'+vendor[0],media,vendor[1]);
  await fs.mkdir(un);let bin;
  if(win){
    run('7z',['x','-y','-bso0',media,'$PLUGINSDIR/app-64.7z','-o'+un]);
    run('7z',['x','-y','-bso0',await findFile(un,'app-64.7z'),'resources/bin/*','resources/licenses/*','-o'+un]);
    bin=path.join(un,'resources/bin');
  }else{
    run('unzip',['-q',media,'*/Contents/Resources/bin/*','*/Contents/Resources/licenses/*','-d',un]);
    bin=path.join(un,(await fs.readdir(un)).find(p=>p.endsWith('.app')),'Contents/Resources/bin');
  }
  await fs.cp(path.join(bin,'../licenses'),path.join(studio,'licenses'),{recursive:true});
  const suffix=win?'.exe':'';
  const chrome=await findFile(path.join(bin,'chrome-headless-shell'),'chrome-headless-shell'+suffix);
  await fs.cp(path.dirname(chrome),path.join(rt,'chrome'),{recursive:true,verbatimSymlinks:true});
  const ff=await findFile(bin,'ffmpeg'+suffix),ffDir=path.join(rt,'bin');
  await fs.mkdir(ffDir,{recursive:true});
  for(const n of await fs.readdir(path.dirname(ff)))if(n==='ffmpeg'+suffix||n==='ffprobe'+suffix||win&&n.endsWith('.dll'))await fs.copyFile(path.join(path.dirname(ff),n),path.join(ffDir,n));
  await fs.access(path.join(ffDir,'ffprobe'+suffix));
  const op='opencode-'+vendor[2]+'.zip', archive=path.join(tmp,op);
  await download('https://github.com/anomalyco/opencode/releases/download/v1.17.15/'+op,archive,vendor[3]);
  const ai=path.join(tmp,'ai');await fs.mkdir(ai);
  if(win)run('7z',['x','-y','-bso0',archive,'-o'+ai]);else run('unzip',['-q',archive,'-d',ai]);
  const agent=path.join(studio,'bin','opencode'+suffix);await fs.copyFile(await findFile(ai,'opencode'+suffix),agent);
  await fs.writeFile(path.join(studio,'licenses/OpenCode-source.json'),JSON.stringify({version:'1.17.15',url:'https://github.com/anomalyco/opencode/releases/download/v1.17.15/'+op,sha256:vendor[3],license:'MIT'},null,2));
  if(!win)for(const f of [agent,chrome,path.join(ffDir,'ffmpeg'),path.join(ffDir,'ffprobe'),path.join(rt,'chrome','chrome-headless-shell')])await fs.chmod(f,0o755);
  run(agent,['--version']);run(path.join(ffDir,'ffprobe'+suffix),['-version']);
  const originalBuild=path.join(repo,'build'), signed=Boolean(process.env.CSC_LINK);
  if(!signed){
    delete process.env.CSC_LINK;
    delete process.env.CSC_KEY_PASSWORD;
  }
  const config={appId:'com.vjmap.atlasstudio',productName:'唯杰地图动画平台',electronVersion:manifest.electron,
    directories:{output,buildResources:originalBuild}, files:['**/*'], extraResources:[{from:studio,to:'studio'}],
    electronLanguages:['en-US','zh-CN'],asar:true,publish:null,npmRebuild:false,
    electronFuses:{runAsNode:false,enableCookieEncryption:true,enableNodeOptionsEnvironmentVariable:false,enableNodeCliInspectArguments:false,enableEmbeddedAsarIntegrityValidation:true,onlyLoadAppFromAsar:true,grantFileProtocolExtraPrivileges:false},
    win:{icon:path.join(originalBuild,'icon.ico'),executableName:'VJAtlasStudio'},
    nsis:{oneClick:false,perMachine:false,allowElevation:false,allowToChangeInstallationDirectory:true,createDesktopShortcut:true,shortcutName:meta.productName,deleteAppDataOnUninstall:false,artifactName:'VJAtlasStudio-Setup-${version}-${arch}.${ext}'},
    mac:{category:'public.app-category.video',icon:path.join(originalBuild,'icon.png'),...(signed?{}:{identity:'-'}),hardenedRuntime:signed,
      notarize:Boolean(signed&&process.env.APPLE_ID&&process.env.APPLE_APP_SPECIFIC_PASSWORD&&process.env.APPLE_TEAM_ID),
      entitlements:path.join(originalBuild,'entitlements.mac.plist'),entitlementsInherit:path.join(originalBuild,'entitlements.mac.plist'),
      extendInfo:{NSMicrophoneUsageDescription:'录制地图动画旁白时使用麦克风'},artifactName:'VJAtlasStudio-${version}-mac-${arch}.${ext}'}};
  config.electronDist=process.env.ATLAS_CI_ELECTRON_DIST||path.join(repo,'node_modules/electron/dist');
  await build({projectDir:app,targets:(win?Platform.WINDOWS:Platform.MAC).createTarget(win?['nsis']:['dmg','zip']),config,publish:'never'});
  const artifacts=[];
  for(const n of await fs.readdir(output))if(/\.(exe|dmg|zip|blockmap)$/i.test(n))artifacts.push({name:n,sha256:await hash(path.join(output,n)),bytes:(await fs.stat(path.join(output,n))).size});
  assert(artifacts.some(a=>a.name.endsWith(win?'.exe':'.dmg')));
  await fs.writeFile(path.join(output,target+'-checksums.json'),JSON.stringify({version:meta.version,target,artifacts},null,2)+'\n');
} finally {await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
