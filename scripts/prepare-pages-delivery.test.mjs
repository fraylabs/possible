import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile,access,symlink,readdir,copyFile,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {preparePagesDelivery} from './prepare-pages-delivery.mjs';
const one='synthetic_token_11111111111111',two='synthetic_token_22222222222222',three='synthetic_token_33333333333333';
async function fixture(t,links){
 const root=await mkdtemp(join(tmpdir(),'possible-pages-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'apps/web/src'),{recursive:true});await mkdir(join(root,'apps/web/out'),{recursive:true});
 await writeFile(join(root,'apps/web/src/payment-links.json'),JSON.stringify(links));return root;
}
const exists=path=>access(path).then(()=>true,()=>false);
function stub(slugs,addExtra=false){return async(folder)=>{
 for(const [token,slug] of slugs){const dir=join(folder,'dist/delivery/d',token);await mkdir(dir,{recursive:true});await writeFile(join(dir,'index.html'),'synthetic page');await writeFile(join(dir,slug==='all'?'possible-all.zip':slug+'.zip'),'synthetic zip');}
 if(addExtra)await mkdir(join(folder,'dist/delivery/d','unexpected'),{recursive:true});
};}
const options=(root,build)=>({root,repoToken:'synthetic_credential_123456789',tokenJson:JSON.stringify({demo:one,other:three,all:two}),checkout:async()=>{},build});
test('skips only without credentials and active links',async t=>{
 const root=await fixture(t,{demo:'',all:''});assert.equal(await preparePagesDelivery({root}),'skipped');
 await assert.rejects(preparePagesDelivery({...options(root,stub([])),repoToken:'bad\nheader'}),/Invalid delivery credentials/);
 await assert.rejects(preparePagesDelivery({root,repoToken:'fixture'}),/Both delivery credentials/);
 await assert.rejects(preparePagesDelivery({root,tokenJson:'{}'}),/Both delivery credentials/);
 await writeFile(join(root,'apps/web/src/payment-links.json'),JSON.stringify({demo:'https://example.test'}));
 await assert.rejects(preparePagesDelivery({root}),/Active payment links require delivery credentials/);
});
test('copies only switched-on products into the static export',async t=>{
 const root=await fixture(t,{demo:'https://example.test',other:'',all:''});
 await assert.rejects(preparePagesDelivery(options(root,stub([[one,'demo'],[three,'other']]))),/Delivery output does not match active products/);
 assert.equal(await preparePagesDelivery(options(root,stub([[one,'demo']]))),'built');
 assert.equal(await readFile(join(root,'apps/web/out/d',one,'index.html'),'utf8'),'synthetic page');
 assert.equal(await exists(join(root,'apps/web/out/d',one,'demo.zip')),true);
 assert.deepEqual(await readdir(join(root,'apps/web/out/d')),[one]);
});
test('rejects invalid mappings, unexpected output and overwrites',async t=>{
 const root=await fixture(t,{demo:'https://example.test',all:'https://example.test'});
 const base=options(root,stub([[one,'demo'],[two,'all']]));
 await assert.rejects(preparePagesDelivery({...base,tokenJson:'{'}),/Invalid delivery mappings/);
 await assert.rejects(preparePagesDelivery({...base,tokenJson:JSON.stringify({demo:one,all:one})}),/Invalid delivery mappings/);
 await assert.rejects(preparePagesDelivery({...base,tokenJson:JSON.stringify({demo:'../unsafe',all:two})}),/Invalid delivery mappings/);
 await assert.rejects(preparePagesDelivery({...base,build:stub([[one,'demo'],[two,'all']],true)}),/Delivery output does not match active products/);
 await mkdir(join(root,'apps/web/out/d',one),{recursive:true});await writeFile(join(root,'apps/web/out/d',one,'index.html'),'existing');
 await assert.rejects(preparePagesDelivery(base),{code:'ERR_FS_CP_EEXIST'});assert.equal(await readFile(join(root,'apps/web/out/d',one,'index.html'),'utf8'),'existing');
});
test('command-line failure does not print provided values',async()=>{
 const {spawnSync}=await import('node:child_process');
 const token='synthetic_private_value_do_not_log_123';
 const result=spawnSync(process.execPath,[fileURLToPath(new URL('./prepare-pages-delivery.mjs',import.meta.url))],{encoding:'utf8',cwd:fileURLToPath(new URL('..',import.meta.url)),env:{PATH:process.env.PATH,POSSIBLE_PROMPTS_READ_TOKEN:token,POSSIBLE_DELIVERY_TOKENS_JSON:'{bad'}});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Invalid delivery mappings/);assert.doesNotMatch(result.stdout+result.stderr,/synthetic_private_value_do_not_log_123|\{bad/);
});

test('configured build does no private work when no links are active',async t=>{const root=await fixture(t,{demo:''});assert.equal(await preparePagesDelivery({...options(root,stub([[one,'demo']])),checkout:async()=>{throw Error('must not fetch')}}),'skipped');});

test('Sites delivery remains responsible for active links when its directory is set',async t=>{
 const root=await fixture(t,{demo:'https://example.test'});
 await assert.rejects(preparePagesDelivery({...options(root,stub([[one,'demo']])),siteDeliveryDir:'/synthetic/sites-delivery'}),/cannot be combined/);
 assert.equal(await preparePagesDelivery({root,siteDeliveryDir:'/synthetic/sites-delivery',checkout:async()=>{throw Error('must not fetch')}}),'sites');
 assert.equal(await exists(join(root,'apps/web/out/d')),false);
});
test('malformed output and invalid product slugs fail and private checkouts are cleaned',async t=>{
 const root=await fixture(t,{demo:'https://example.test'}),base=options(root,stub([[one,'demo']]));
 for(const kind of ['wrong-zip','extra-file','symlink']){
  const build=async folder=>{const dir=join(folder,'dist/delivery/d',one);await mkdir(dir,{recursive:true});
   if(kind==='symlink')await symlink('/nonexistent',join(dir,'index.html'));else await writeFile(join(dir,'index.html'),'synthetic');
   await writeFile(join(dir,kind==='wrong-zip'?'wrong.zip':'demo.zip'),'zip');if(kind==='extra-file')await writeFile(join(dir,'extra'),'extra');};
  await assert.rejects(preparePagesDelivery({...base,build}),/Invalid delivery output/);
 }
 let captured;await assert.rejects(preparePagesDelivery({...base,checkout:async folder=>{captured=folder;throw Error('synthetic checkout failure')}}),/synthetic checkout failure/);assert.equal(await exists(captured),false);
 await writeFile(join(root,'apps/web/src/payment-links.json'),JSON.stringify({'../bad':'https://example.test'}));
 await assert.rejects(preparePagesDelivery({...base,tokenJson:JSON.stringify({'../bad':one})}),/Invalid product name/);
});

test('paid recipes need a token only once live and ship only a key-claim page',async t=>{
 const root=await fixture(t,{demo:'https://example.test','demo-series':''});
 await writeFile(join(root,'apps/web/src/paid-recipes.json'),JSON.stringify({'demo-series':{kind:'series'}}));
 const tokenJson=JSON.stringify({demo:one});
 assert.equal(await preparePagesDelivery({...options(root,stub([[one,'demo']])),tokenJson}),'built');
 await rm(join(root,'apps/web/out/d'),{recursive:true,force:true});
 await writeFile(join(root,'apps/web/src/payment-links.json'),JSON.stringify({demo:'https://example.test','demo-series':'https://example.test/series'}));
 await assert.rejects(preparePagesDelivery({...options(root,stub([[one,'demo']])),tokenJson}),/Invalid delivery mappings/);
 const withRecipe=JSON.stringify({demo:one,'demo-series':three});
 const claimPage=async folder=>{await stub([[one,'demo']])(folder);const dir=join(folder,'dist/delivery/d',three);await mkdir(dir,{recursive:true});await writeFile(join(dir,'index.html'),'synthetic claim page');};
 assert.equal(await preparePagesDelivery({...options(root,claimPage),tokenJson:withRecipe}),'built');
 assert.deepEqual(await readdir(join(root,'apps/web/out/d',three)),['index.html']);
 await rm(join(root,'apps/web/out/d'),{recursive:true,force:true});
 const withZip=async folder=>{await claimPage(folder);await writeFile(join(folder,'dist/delivery/d',three,'demo-series.zip'),'zip');};
 await assert.rejects(preparePagesDelivery({...options(root,withZip),tokenJson:withRecipe}),/Invalid delivery output/);
});

test('rejects a symlinked delivery root',async t=>{const root=await fixture(t,{demo:'https://example.test'});const build=async folder=>{await mkdir(join(folder,'dist/delivery'),{recursive:true});await symlink(root,join(folder,'dist/delivery/d'));};await assert.rejects(preparePagesDelivery(options(root,build)),/Invalid delivery output/);});

test('rejects symlinked delivery ancestors',async t=>{const root=await fixture(t,{demo:'https://example.test'});for(const segment of ['dist','delivery']){const build=async folder=>{if(segment==='dist')await symlink(root,join(folder,'dist'));else{await mkdir(join(folder,'dist'),{recursive:true});await symlink(root,join(folder,'dist/delivery'));}};await assert.rejects(preparePagesDelivery(options(root,build)),/Invalid delivery output/);}});

test('child process failure does not reveal credentials or temporary paths',async t=>{
 const root=await fixture(t,{demo:'https://example.test'}),bin=join(root,'bin');await mkdir(bin);await mkdir(join(root,'scripts'));
 await copyFile(fileURLToPath(new URL('./prepare-pages-delivery.mjs',import.meta.url)),join(root,'scripts/prepare-pages-delivery.mjs'));
 const git=join(bin,'git');await writeFile(git,'#!/bin/sh\nprintf "%s\n" "$GIT_CONFIG_VALUE_0" "$HOME" >&2\nexit 1\n');await chmod(git,0o700);
 const {spawnSync}=await import('node:child_process');const token='synthetic_private_value_do_not_log_123';
 const result=spawnSync(process.execPath,[join(root,'scripts/prepare-pages-delivery.mjs')],{cwd:root,encoding:'utf8',env:{PATH:bin+':'+process.env.PATH,POSSIBLE_PROMPTS_READ_TOKEN:token,POSSIBLE_DELIVERY_TOKENS_JSON:JSON.stringify({demo:one})}});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Paid delivery preparation failed/);assert.doesNotMatch(result.stdout+result.stderr,/synthetic_private_value_do_not_log_123|possible-delivery-/);
});
