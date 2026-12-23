'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const Auth=require('../lib/auth'),root=path.resolve(__dirname,'..');
global.fetch=()=>{throw Error('External network forbidden');};
const flush=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
const lookup=(lang,key)=>key.split('.').reduce((v,k)=>v?.[k],require('../locales/'+lang+'.json'));
function harness(lang='en',options={}) {
 const calls={login:0,devices:0,emit:0,create:0,done:0},logs=[],steps=[],handlers={},listeners={},elements=new Map(),created=[];
 const config={authorizationService:{URL:'https://auth.synthetic.invalid'},personalizationService:{URL:'https://devices.synthetic.invalid'}};
 const fakeFetch=async url=>{
   const phase=url.endsWith('backoffice.json')?'config':url.includes('/authorization')?'login':'devices';
   if(phase==='login')calls.login++;if(phase==='devices')calls.devices++;
   if(options.httpGate)await options.httpGate.promise;
   const status=options.failurePhase===phase?(options.httpStatus||401):200;
   const data=status!==200?{error:'SYNTHETIC_PRIVATE_DETAIL'}:phase==='config'?config:phase==='login'?
     {householdId:'SYNTHETIC_HOUSEHOLD',accessToken:'SYNTHETIC_ACCESS',refreshToken:'SYNTHETIC_REFRESH'}:
     {assignedDevices:options.boxes===undefined?[{deviceId:'SYNTHETIC_BOX',name:'SYNTHETIC_NAME'}]:options.boxes};
   return{status,ok:status===200,headers:{get(){return null;},getSetCookie(){return[];}},text:async()=>JSON.stringify(data)};
 };
 const ziggo={login:(u,p,o)=>new Auth.AuthClient({fetch:fakeFetch,diagnostic:o.diagnostic}).login(u,p),
   getDevices:(c,s,k,o)=>new Auth.AuthClient({fetch:fakeFetch,diagnostic:o.diagnostic}).getDevices(c,s,k)};
 const box={module:{exports:{}},require:id=>id==='homey'?{Driver:class{log(){}getDevices(){return options.added||[];}}}:id==='../../lib/ziggo'?ziggo:Auth};
 vm.runInNewContext(fs.readFileSync(path.join(root,'drivers/ziggo_next/driver.js'),'utf8'),box);
 const driver=new box.module.exports();driver.homey={app:{recordDiag:s=>{if(options.diagnosticFails)throw Error('Synthetic storage failure');logs.push(s);}}};
 const ready=driver.onPair({setHandler:(k,v)=>{handlers[k]=v;},emit:(k,v)=>{if(options.progressFails)throw Error('Synthetic progress failure');listeners[k]?.(v);return Promise.resolve();}});
 const el=id=>{if(!elements.has(id)){let text='';const e={value:'',disabled:false,style:{},children:[],appendChild:c=>{e.children.push(c);},addEventListener:(name,fn)=>{e[name]=fn;}};Object.defineProperty(e,'textContent',{get:()=>text,set:v=>{text=v;if(id==='status')steps.push(v);}});elements.set(id,e);}return elements.get(id);};
 const Homey={__:options.translate||((k)=>lookup(lang,k)),setTitle(){},on:(k,fn)=>{if(options.registrationFails)throw Error('Synthetic unavailable event bridge');listeners[k]=fn;},
   emit:async(k,v)=>{calls.emit++;await ready;return handlers[k](v);},
   createDevice:async d=>{calls.create++;if(options.createGate)await options.createGate.promise;if(options.replyLost){created.push(d);throw Error('SYNTHETIC_LOST_REPLY');}if(options.createFails)throw Error('SYNTHETIC_HOST_DETAIL');created.push(d);return{};},
   done:()=>{calls.done++;if(options.doneFails)throw Error('SYNTHETIC_FINISH_DETAIL');return Promise.resolve();}};
 const html=fs.readFileSync(path.join(root,'drivers/ziggo_next/pair/ziggo_login.html'),'utf8');
 // Window.status is a pre-existing string accessor in a real browser. A global
 // `var status = element` invokes its setter instead of retaining the element.
 let windowStatus='';
 const browserScope={Homey,document:{getElementById:el}};
 Object.defineProperty(browserScope,'status',{configurable:true,enumerable:true,
   get:()=>windowStatus,set:value=>{windowStatus=String(value);}});
 vm.runInNewContext(html.match(/<script type="application\/javascript">([\s\S]*?)<\/script>/)[1],browserScope);
 const credentials=()=>{el('username').value='synthetic@example.invalid';el('password').value='SYNTHETIC_PASSWORD';};credentials();
 return{calls,logs,steps,el,created,options,handlers,listeners,credentials,click:()=>el('pair').click(),ready,browserScope};
}

for(const lang of ['en','nl'])test('browser Window.status stays untouched while empty input renders a visible message: '+lang,async()=>{
 const h=harness(lang);h.browserScope.status='existing browser status';
 h.el('username').value='';h.el('password').value='';h.click();await flush();
 assert.equal(h.el('status').textContent,lookup(lang,'login.required'));
 assert.equal(h.browserScope.status,'existing browser status');
 assert.equal(h.calls.emit,0);assert.equal(h.calls.login,0);
 assert.equal(h.calls.create,0);assert.equal(h.calls.done,0);
 assert.equal(h.el('pair').disabled,false);
});
test('only custom creation route remains in compose and generated manifest',()=>{
 const pair=require('../drivers/ziggo_next/driver.compose.json').pair;
 assert.deepEqual(pair,[{id:'ziggo_login'}]);assert.deepEqual(require('../app.json').drivers[0].pair,pair);
 assert.equal(pair.some(v=>v.template==='add_devices'||v.navigation),false);
});
for(const lang of ['en','nl']){
 test('complete pairing emits all stage messages and never logs premature pairing success: '+lang,async()=>{
   const h=harness(lang);h.click();await flush();assert.equal(h.calls.create,1);assert.equal(h.calls.done,1);assert.equal(h.el('password').value,'');
   for(const key of ['signingIn','config','discovery','validation','found','finishing','done'])assert.ok(h.steps.includes(lookup(lang,'pair.'+key)),key);
   assert.ok(h.logs.some(x=>x.startsWith('PAIR login.succeeded')));assert.ok(h.logs.some(x=>x.startsWith('PAIR discovery.completed')));assert.ok(h.logs.some(x=>x.startsWith('PAIR device.validated')));
   assert.ok(!h.logs.some(x=>x.includes('PAIR succesvol')));assert.equal(h.created[0].data.id,'SYNTHETIC_BOX');assert.equal(h.created[0].store.password,undefined);
   assert.ok(!/SYNTHETIC_|synthetic@example|deviceId|accessToken|cookieHeader/.test(h.logs.join('\n')));
 });
 for(const [phase,status,key]of [['config',503,'configFailed'],['login',401,'loginRejected'],['login',403,'loginRejected'],['login',503,'loginFailed'],['devices',403,'discoveryFailed']]){
   test('safe distinct '+phase+'/'+status+' failure: '+lang,async()=>{const h=harness(lang,{failurePhase:phase,httpStatus:status});h.click();await flush();assert.equal(h.el('status').textContent,lookup(lang,'pair.'+key));assert.equal(h.el('password').value,'');assert.equal(h.calls.create,0);assert.equal(h.el('pair').disabled,false);assert.ok(!h.steps.join('').includes('SYNTHETIC_'));});
 }
 for(const [boxes,key]of [[[],'noDevice'],[[{}],'invalidDevice'],[[{deviceId:42}],'invalidDevice'],[[{deviceId:'   '}],'invalidDevice']]){
   test('distinct validation '+key+' '+JSON.stringify(boxes)+': '+lang,async()=>{const h=harness(lang,{boxes});h.click();await flush();assert.equal(h.el('status').textContent,lookup(lang,'pair.'+key));assert.equal(h.calls.create,0);assert.equal(h.calls.done,0);assert.ok(!h.logs.some(x=>x.startsWith('PAIR device.validated')));});
 }
 for(const mode of ['createFails','replyLost'])test('unconfirmed creation never retries after '+mode+': '+lang,async()=>{
   const h=harness(lang,{[mode]:true});h.click();await flush();assert.equal(h.el('status').textContent,lookup(lang,'pair.addFailed'));assert.equal(h.el('password').value,'');assert.equal(h.el('pair').disabled,true);h.click();await flush();assert.equal(h.calls.create,1);assert.equal(h.calls.login,1);assert.equal(h.calls.done,0);assert.equal(h.created.length,mode==='replyLost'?1:0);
 });
 test('finish failure retries only screen completion: '+lang,async()=>{
   const h=harness(lang,{doneFails:true});h.click();await flush();assert.equal(h.el('status').textContent,lookup(lang,'pair.finishFailed'));assert.equal(h.el('pair').textContent,lookup(lang,'pair.finish'));h.options.doneFails=false;h.click();await flush();assert.equal(h.calls.create,1);assert.equal(h.calls.login,1);assert.equal(h.calls.done,2);
 });
 test('progress arriving after failure cannot overwrite the error: '+lang,async()=>{
   const h=harness(lang,{failurePhase:'login'});h.click();await flush();const last=h.el('status').textContent;h.listeners.pair_progress({phase:'discovery'});assert.equal(h.el('status').textContent,last);
 });
 test('pending creation blocks extra clicks and keeps step3, late progress ignored: '+lang,async()=>{
   const gate=deferred(),h=harness(lang,{createGate:gate});h.click();await flush();assert.equal(h.el('status').textContent,lookup(lang,'pair.found'));h.listeners.pair_progress({phase:'config'});assert.equal(h.el('status').textContent,lookup(lang,'pair.found'));h.click();gate.resolve();await flush();assert.equal(h.calls.create,1);
 });
 test('explicit retry after sign-in failure performs one new request: '+lang,async()=>{
   const h=harness(lang,{failurePhase:'login'});h.click();await flush();h.options.failurePhase=null;h.credentials();h.click();h.click();await flush();assert.equal(h.calls.login,2);assert.equal(h.calls.create,1);
 });
}
for(const translate of [()=>undefined,k=>k,()=>{throw Error('Synthetic missing locale');}])test('missing/broken translations use readable English for pairing failure',async()=>{
 const h=harness('nl',{failurePhase:'login',translate});h.click();await flush();assert.equal(h.el('status').textContent,lookup('en','pair.loginRejected'));assert.equal(h.el('password').value,'');
});
test('backend rejects concurrent pair request, resumes after first finishes',async()=>{
 const gate=deferred(),h=harness('en',{httpGate:gate});await h.ready;const a=h.handlers.pair_ziggo({username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'});await assert.rejects(h.handlers.pair_ziggo({username:'x',password:'y'}),/PAIR_BUSY/);gate.resolve();await a;assert.equal(h.calls.login,1);
});
for(const value of [null,42,{},''])test('invalid credentials are rejected without HTTP: '+JSON.stringify(value),async()=>{
 const h=harness();await h.ready;await assert.rejects(h.handlers.pair_ziggo({username:value,password:'synthetic'}),/PAIR_REQUIRED/);assert.equal(h.calls.login,0);
});
test('non-string name is replaced without altering valid device identity',async()=>{
 const h=harness('en',{boxes:[{deviceId:'SYNTHETIC_BOX',settings:{deviceName:42,name:'  Living room  '}}]});h.click();await flush();assert.equal(h.created[0].name,'Living room');assert.equal(h.created[0].data.id,'SYNTHETIC_BOX');
});
test('non-string metadata falls back to default name',async()=>{const h=harness('en',{boxes:[{deviceId:'SYNTHETIC_BOX',name:{raw:'PRIVATE'}}]});h.click();await flush();assert.equal(h.created[0].name,'Ziggo Next Mini');});
test('progress and diagnostic delivery failures do not prevent device creation',async()=>{const h=harness('en',{diagnosticFails:true,progressFails:true});h.click();await flush();assert.equal(h.calls.create,1);assert.equal(h.calls.done,1);});
test('unknown/prototype progress data cannot render arbitrary content',async()=>{const h=harness();h.listeners.pair_progress({phase:'toString'});assert.equal(h.el('status').textContent,'');});

test('optional progress-listener registration failure leaves pairing usable',async()=>{const h=harness('en',{registrationFails:true});h.click();await flush();assert.equal(h.calls.create,1);assert.equal(h.calls.done,1);});
test('empty password shows required message without driver calls',async()=>{const h=harness();h.el('password').value='';h.click();await flush();assert.equal(h.calls.emit,0);assert.equal(h.el('status').textContent,lookup('en','login.required'));});
test('server error details never cross the driver-to-UI boundary',async()=>{const h=harness('en',{failurePhase:'login',httpStatus:503});await h.ready;await assert.rejects(h.handlers.pair_ziggo({username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'}),e=>e.message==='PAIR_LOGIN_FAILED'&&!e.message.includes('SYNTHETIC'));assert.ok(!h.logs.join('').includes('SYNTHETIC'));});
