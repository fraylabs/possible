import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpathSync} from 'node:fs';
import {cp,lstat,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Update this single pin when a reviewed possible-prompts release is ready.
export const PROMPTS_COMMIT = '49eaac5d423ce9f7ef7feec9256ff967825a5f59';
class SafeDeliveryError extends Error {}
const exec=promisify(execFile);
const quiet={encoding:'utf8',maxBuffer:1024*1024};
async function checkoutPrivate(folder,credential){
 const env={PATH:process.env.PATH,HOME:folder,GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',GIT_CONFIG_VALUE_0:`Authorization: Bearer ${credential}`};
 await exec('git',['init','-q',folder],{...quiet,env});
 await exec('git',['-C',folder,'fetch','-q','--depth=1','https://github.com/fraylabs/possible-prompts.git',PROMPTS_COMMIT],{...quiet,env});
 await exec('git',['-C',folder,'checkout','-q','--detach','FETCH_HEAD'],{...quiet,env});
 const {stdout}=await exec('git',['-C',folder,'rev-parse','HEAD'],{...quiet,env});
 if(stdout.trim()!==PROMPTS_COMMIT)throw new SafeDeliveryError('Pinned revision mismatch');
}
async function buildPrivate(folder,root,mapping){
 await exec(process.execPath,[join(folder,'scripts/build.mjs'),'--site',root],{...quiet,env:{PATH:process.env.PATH,POSSIBLE_DELIVERY_TOKENS_JSON:mapping}});
}
async function regular(path){const stat=await lstat(path);return stat.isFile()&&!stat.isSymbolicLink();}
export async function preparePagesDelivery({root,tokenJson,repoToken,siteDeliveryDir,checkout=checkoutPrivate,build=buildPrivate}){
 if(siteDeliveryDir){if(tokenJson||repoToken)throw new SafeDeliveryError('Sites and Pages delivery credentials cannot be combined.');return 'sites';}
 const links=JSON.parse(await readFile(join(root,'apps/web/src/payment-links.json'),'utf8'));
 const live=Object.entries(links).filter(([,value])=>typeof value==='string'&&value.trim()!=='').map(([slug])=>slug);
 if(!tokenJson&&!repoToken){if(live.length)throw new SafeDeliveryError('Active payment links require delivery credentials.');return 'skipped';}
 if(!tokenJson||!repoToken)throw new SafeDeliveryError('Both delivery credentials are required.');
 if(!/^[A-Za-z0-9_]{20,255}$/.test(repoToken))throw new SafeDeliveryError('Invalid delivery credentials.');
 let mapping;try{mapping=JSON.parse(tokenJson)}catch{throw new SafeDeliveryError('Invalid delivery mappings.');}
 if(!mapping||typeof mapping!=='object'||Array.isArray(mapping))throw new SafeDeliveryError('Invalid delivery mappings.');
 if(live.some(slug=>!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)))throw new SafeDeliveryError('Invalid product name.');
 // Paid recipes (apps/web/src/paid-recipes.json) ship a key-claim thanks page only, and need a token only once live.
 const recipes=await readFile(join(root,'apps/web/src/paid-recipes.json'),'utf8').then(JSON.parse,error=>{if(error?.code==='ENOENT')return {};throw new SafeDeliveryError('Invalid paid recipe list.');});
 if(!recipes||typeof recipes!=='object'||Array.isArray(recipes))throw new SafeDeliveryError('Invalid paid recipe list.');
 const isRecipe=slug=>Object.hasOwn(recipes,slug);
 const allTokens=Object.keys(links).filter(slug=>!isRecipe(slug)||live.includes(slug)).map(slug=>mapping[slug]);
 if(allTokens.some(t=>typeof t!=='string'||!/^[A-Za-z0-9_-]{20,128}$/.test(t))||new Set(allTokens).size!==allTokens.length)throw new SafeDeliveryError('Invalid delivery mappings.');
 const tokens=live.map(slug=>mapping[slug]);
 if(!live.length)return 'skipped';
 const folder=await mkdtemp(join(tmpdir(),'possible-delivery-'));
 try{
  await checkout(folder,repoToken);await build(folder,root,tokenJson);
  const source=join(folder,'dist/delivery/d');
  {
   for(const dir of [join(folder,'dist'),join(folder,'dist/delivery'),source]){const stat=await lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw new SafeDeliveryError('Invalid delivery output.');}
   const names=await readdir(source);if(names.length!==tokens.length||names.some(n=>!tokens.includes(n)))throw new SafeDeliveryError('Delivery output does not match active products.');
   for(const [index,slug] of live.entries()){
    const dir=join(source,tokens[index]);const stat=await lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw new SafeDeliveryError('Invalid delivery output.');
    const files=await readdir(dir);
    if(isRecipe(slug)){if(files.length!==1||files[0]!=='index.html'||!await regular(join(dir,'index.html')))throw new SafeDeliveryError('Invalid delivery output.');continue;}
    const zip=slug==='all'?'possible-all.zip':`${slug}.zip`;
    if(files.length!==2||!files.includes('index.html')||!files.includes(zip)||!await regular(join(dir,'index.html'))||!await regular(join(dir,zip)))throw new SafeDeliveryError('Invalid delivery output.');
   }
   const out=join(root,'apps/web/out/d');
   await cp(source,out,{recursive:true,force:false,errorOnExist:true});
  }
  return 'built';
 }finally{await rm(folder,{recursive:true,force:true});}
}
function ranDirectly(){
 try{return realpathSync(fileURLToPath(import.meta.url))===realpathSync(process.argv[1]);}
 catch{return false;}
}
if(ranDirectly()){
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 try{const status=await preparePagesDelivery({root,tokenJson:process.env.POSSIBLE_DELIVERY_TOKENS_JSON,repoToken:process.env.POSSIBLE_PROMPTS_READ_TOKEN,siteDeliveryDir:process.env.POSSIBLE_DELIVERY_DIR});console.log(status==='sites'?'Paid delivery handled by Sites distribution.':status==='skipped'?'Paid delivery skipped: no active links.':'Paid delivery prepared.');}
 catch(error){console.error(error instanceof SafeDeliveryError?'Paid delivery preparation failed: '+error.message:'Paid delivery preparation failed. Check the build configuration and credentials.');process.exitCode=1;}
}
