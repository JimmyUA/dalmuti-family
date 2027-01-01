import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from '../dist/server/index.js';
const config=JSON.parse(readFileSync('dist/server/wrangler.json','utf8'));
assert.deepEqual(config.assets.run_worker_first,['/api/*','/']);
assert.equal(config.assets.binding,'ASSETS');
assert.deepEqual(config.triggers.crons,['*/15 * * * *']);
assert.equal(typeof worker.scheduled,'function');
const page=readFileSync('dist/client/index.html','utf8');
assert.match(page,/Crownturn/);assert.match(page,/<meta property="og:title" content="Crownturn">/);assert.match(page,/rel="icon"/);assert.match(page,/type="module"/);
let assetCalls=0;
const env={ASSETS:{fetch:async()=>{assetCalls++;return new Response('static')}},NETWORK_LIMIT:{limit:async()=>({success:true})},SESSION_LIMIT:{},CREATE_LIMIT:{},JOIN_LIMIT:{},DB:{prepare:()=>({first:async()=>({rooms:0,presence:0})})}};
assert.equal(await (await worker.fetch(new Request('https://game.test/'),env)).text(),'static');
assert.equal((await worker.fetch(new Request('https://game.test/api/game'),env)).status,405);
assert.equal((await worker.fetch(new Request('https://game.test/api/growth'),env)).status,405);
let growthWrites=0;
const growthEnv={...env,CREATE_LIMIT:{limit:async()=>({success:true})},DB:{prepare:()=>({bind(){return this},async run(){growthWrites++;return {meta:{changes:1}};}})}};
const growth=await worker.fetch(new Request('https://game.test/api/growth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event:'landing_loaded',source:'direct'})}),growthEnv);
assert.equal(growth.status,204);assert.equal(growthWrites,1);
const growthStaging=await worker.fetch(new Request('https://dalmuti-family-staging.example.workers.dev/api/growth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event:'invite_landing',source:'invite'})}),{...growthEnv,CROWNTURN_ENV:'staging'});
assert.equal(growthStaging.status,204);assert.equal(growthStaging.headers.get('X-Robots-Tag'),'noindex, nofollow');
assert.equal((await worker.fetch(new Request('https://game.test/api/unknown'),env)).status,404);
const health=await worker.fetch(new Request('https://game.test/api/health'),env);
assert.equal(health.status,200);assert.equal((await health.json()).status,'ok');
const rejected=await worker.fetch(new Request('https://game.test/api/game',{method:'POST',headers:{Origin:'https://other.test','Content-Type':'application/json'},body:'{}'}),env);
assert.equal(rejected.status,403);assert.equal(assetCalls,1);

// Staging routes all static assets through the Worker to add noindex headers.
// Production requests without CROWNTURN_ENV must retain their existing responses.
const stageEnv={...env,CROWNTURN_ENV:'staging'};
for(const resource of ['/', '/en/how-to-play.html', '/share.png']){
 const response=await worker.fetch(new Request('https://dalmuti-family-staging.example.workers.dev'+resource),stageEnv);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('X-Robots-Tag'),'noindex, nofollow');
 assert.equal(response.headers.get('X-Crownturn-Environment'),'staging');
}
const stagingHealth=await worker.fetch(new Request('https://dalmuti-family-staging.example.workers.dev/api/health'),stageEnv);
assert.equal(stagingHealth.status,200);
assert.equal(stagingHealth.headers.get('X-Crownturn-Environment'),'staging');
assert.equal(stagingHealth.headers.get('X-Robots-Tag'),'noindex, nofollow');
const productionGuide=await worker.fetch(new Request('https://crownturn.com/en/how-to-play.html'),env);
assert.equal(productionGuide.headers.get('X-Crownturn-Environment'),null);
assert.equal(productionGuide.headers.get('X-Robots-Tag'),null);
console.log('Passed: staging isolation headers on all assets and health, without changing production responses.');
console.log('Passed: static asset configuration, direct API routing, health and cross-site protection.');

// Privacy is a static asset: no game session, database or rate-limit bindings needed.
const privacy=readFileSync('dist/client/privacy.html','utf8');
assert.match(privacy,/<article id="en" lang="en">/);
assert.match(privacy,/<article id="uk" lang="uk">/);
assert.match(privacy,/<article id="nl" lang="nl">/);
assert(!/<script[^>]+src=/.test(privacy));
assert.equal(await (await worker.fetch(new Request('https://game.test/privacy.html?lang=uk'),{ASSETS:{fetch:async request=>{assert.equal(new URL(request.url).pathname,'/privacy.html');return new Response(privacy)}}})).text(),privacy);
const {runInNewContext}=await import('node:vm');
const {privacyContent}=await import('../scripts/privacy-page.mjs');
function privacyLanguage(query,saved,browser,storageFails=false){
 const articles=Object.keys(privacyContent).map(lang=>({lang,hidden:false}));
 const links=articles.map(a=>({dataset:{lang:a.lang},setAttribute(name,value){this[name]=value}}));
 const document={documentElement:{},querySelectorAll:selector=>selector==='article'?articles:links,querySelector:()=>({textContent:privacyContent[articles.find(a=>!a.hidden).lang].title})};
 const code=privacy.match(/<script>([\s\S]*?)<\/script>/)[1];
 runInNewContext(code,{document,location:{search:query},navigator:{language:browser},URLSearchParams,localStorage:{getItem:key=>{assert.equal(key,'dalmuti-language');if(storageFails)throw Error('Storage blocked');return saved}}});
 const selected=articles.filter(a=>!a.hidden);assert.equal(selected.length,1);assert.equal(links.filter(a=>a['aria-current']==='page').length,1);
 assert.equal(document.documentElement.lang,selected[0].lang);return selected[0].lang;
}
assert.equal(privacyLanguage('?lang=uk','nl','en'), 'uk');
assert.equal(privacyLanguage('','nl','en'), 'nl');
assert.equal(privacyLanguage('?lang=invalid',null,'uk-UA',true),'uk');
assert.equal(privacyLanguage('',null,'fr-FR',true),'en');
console.log('Passed: static privacy page, three languages, language preference and blocked-storage fallback.');

// Public pages are crawlable without JavaScript; invitations stay out of search.
assert.match(page,/<link rel="canonical" href="https:\/\/crownturn.com\/">/);
assert.match(page,/<meta property="og:image" content="https:\/\/crownturn.com\/share.png">/);
assert.match(page,/<h1>Crownturn/);
// The listing verifier can discover the badge before JavaScript executes.
assert.match(page, /<a href="https:\/\/indieradar\.games\/games\/crownturn"[^>]*><img[^>]+src="https:\/\/indieradar\.games\/badges\/crest\.svg"[^>]+alt="Spotted on IndieRadar"[^>]+width="120"[^>]+height="96"[^>]+referrerpolicy="no-referrer"[^>]+crossorigin="anonymous"/);
assert.equal((page.match(/indieradar\.games\/badges\/crest\.svg/g)||[]).length,1);
for(const lang of ['en','uk','nl'])assert(privacyContent[lang].sections.some(([,description])=>description.includes('indieradar.games')));

for(const lang of ['en','uk','nl']){
 const guide=readFileSync(`dist/client/${lang}/how-to-play.html`,'utf8');
 assert.match(guide,new RegExp(`<html lang="${lang}">`));
 assert.match(guide,new RegExp(`rel="canonical" href="https://crownturn.com/${lang}/how-to-play.html"`));
 for(const other of ['en','uk','nl'])assert(guide.includes(`hreflang="${other}"`));
 assert(guide.includes('<ol>'));assert(!guide.includes('<script'));
}
const sitemap=readFileSync('dist/client/sitemap.xml','utf8');assert.equal((sitemap.match(/<loc>/g)||[]).length,4);assert(!sitemap.includes('?room='));
assert.match(readFileSync('dist/client/robots.txt','utf8'),/Sitemap: https:\/\/crownturn.com\/sitemap.xml/);
const image=readFileSync('dist/client/share.png');assert.equal(image.readUInt32BE(16),1200);assert.equal(image.readUInt32BE(20),630);
const staticOnly={ASSETS:{fetch:async()=>new Response('Crownturn')}};
for(const url of ['https://crownturn.com/?room=ABC123','https://dalmuti-family.sergii-pryhodko.workers.dev/'])assert.equal((await worker.fetch(new Request(url),staticOnly)).headers.get('X-Robots-Tag'),'noindex, follow');
assert.equal((await worker.fetch(new Request('https://crownturn.com/'),staticOnly)).headers.get('X-Robots-Tag'),null);
console.log('Passed: canonical metadata, static multilingual guides, sitemap, share image and room indexing headers.');
