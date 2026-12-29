// Run with Node 24, Playwright and LEAFLET_DIST pointing at Leaflet 1.9.4/dist.
// Browser requests, including tiles, are intercepted. No live data or credentials.
import { join } from 'node:path';
import * as pages from '../src/dashboard/templates.ts';
import { DASHBOARD_CSS } from '../src/dashboard/styles.ts';
import { LIVE_DASHBOARD_JS } from '../src/dashboard/live-script.ts';
import { HISTORY_DASHBOARD_JS } from '../src/dashboard/history-script.ts';
import { ANALYTICS_DASHBOARD_JS } from '../src/dashboard/analytics-script.ts';
import { SYSTEM_HEALTH_JS } from '../src/dashboard/health-script.ts';
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = process.env.LEAFLET_DIST;
assert(dist, 'Set LEAFLET_DIST to the directory containing leaflet.js and leaflet.css');
const b = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
try {
  const files={'/':pages.DASHBOARD_HTML,'/history':pages.HISTORY_AUTH_HTML,'/analytics':pages.ANALYTICS_AUTH_HTML,'/system-health':pages.SYSTEM_HEALTH_HTML,'/dashboard.css':DASHBOARD_CSS,'/dashboard.js':LIVE_DASHBOARD_JS,'/history.js':HISTORY_DASHBOARD_JS,'/analytics.js':ANALYTICS_DASHBOARD_JS,'/system-health.js':SYSTEM_HEALTH_JS};
  // Exercise the actual serialized client scripts after Wrangler transforms helpers.
  if (process.env.DASHBOARD_WORKER_BUNDLE) {
    const worker = (await import(process.env.DASHBOARD_WORKER_BUNDLE)).default;
    for (const path of ['/history.js','/analytics.js','/dashboard.js','/system-health.js']) {
      const response = await worker.fetch(new Request('https://fixture.test'+path), {});
      assert.equal(response.status,200);
      files[path] = await response.text();
    }
  }
  const sources=['臺中市','臺北市','澎湖縣','高雄市'].map((municipality,i)=>({municipality,enabled:true,id:['taichung-fire','taipei-fire','penghu-fire','kaohsiung-fire'][i],map:{center:[24-i,120.6],zoom:10},identity_mode:i==1||i==2?'LIVE_UNRESOLVED':'TRACKED'}));
  const now=new Date().toISOString();
  const cases=Array.from({length:22},(_,i)=>({id:'case'+i,source_id:'taichung-fire',municipality:'臺中市',accepted_at:now,listing_state:'ACTIVE',case_class:'緊急救護',case_type:'急病',location:'測試區示例路',district:'測試區',dispatch_units:['示例分隊'],raw_status:'已出動',normalized_status:'DISPATCHED',coordinate_precision:'ROAD',coordinates:{latitude:24+i/100,longitude:120.6}}));
  cases[2].is_test=true;
  ['ARRIVED_SCENE','TRANSPORTING','LEFT_HOSPITAL','RETURNING','RETURNED','UNKNOWN'].forEach((status,i)=>{cases[i+3].normalized_status=status;});
  cases[21]={...cases[21],source_id:'kaohsiung-fire',municipality:'高雄市'};
  const health={status:'healthy',public_status:{enabled_sources:4,healthy_sources:4},ingestion_status:{enabled_sources:4,healthy_sources:4},sources:{},collector:{enabled:true,active_sources:4},ingestion_sources:{}};
  const point={latitude:25,longitude:121.5},start={latitude:24.95,longitude:121.6};
  const nwt={observed_at:now,stale:false,hospitals:[{hospital_name:'測試醫院',hospital_id:'test',destination:point,tasks:[{task_id:'a',vehicle_start:start,route:[],vehicle_name:'範例救護車'},{task_id:'b',vehicle_start:start,route:[start,point]}]}]};
  for(const width of [390,1440,768,320,1120]) {
    const p = await b.newPage({viewport:{width,height:880},reducedMotion:width===1440||width===390?'no-preference':'reduce',hasTouch:width < 800});
    p.setDefaultTimeout(6000);
    let conflict = 0;
    let healthFailure = false, sourceRecovered = false;
    let noteRevision = 0, reports = 0, searches = 0, dailyReads = 0;
    p.on('pageerror',e=>{console.log('ERROR',e.message);process.exitCode=1});
    await p.route('**/*',async r=>{
      const url=new URL(r.request().url()),path=url.pathname;
      if(url.host==='unpkg.com')return r.fulfill({path:join(dist, path.endsWith('.css') ? 'leaflet.css' : 'leaflet.js'),headers:{'access-control-allow-origin':'*'}});
      if(url.host!=='fixture.test')return r.fulfill({status:204});
      if(files[path])return r.fulfill({body:files[path],contentType:path.endsWith('js')?'text/javascript':path.endsWith('css')?'text/css':'text/html; charset=utf-8'});
      if(path.endsWith('/health/compact'))return healthFailure ? r.fulfill({status:503,json:{error:'failed'}}) : r.fulfill({json:{...health,sources:{
        'kaohsiung-fire':{municipality:'高雄市',freshness:sourceRecovered?'fresh':'stale',status:sourceRecovered?'healthy':'degraded',lastSuccessfulFetch:sourceRecovered?now:null},
        'taichung-fire':{municipality:'臺中市',freshness:'fresh',status:'healthy',lastSuccessfulFetch:now}
      }}});
      if(path.includes('health'))return healthFailure ? r.fulfill({status:503,json:{error:'failed'}}) : r.fulfill({json:health});
      if(path.endsWith('/events'))return r.fulfill({json:{data:[]}});
      if(path.endsWith('/note')){
        if(r.request().method()==='PUT')noteRevision++;
        return r.fulfill({json:{data:{revision:noteRevision,note:''}}});
      }
      let data=cases,meta={};
      const sid=url.searchParams.get('source_id');
      if (path === '/api/v1/archive/cases') {
        assert.equal(r.request().method(), 'POST');
        assert(!url.searchParams.has('keyword'));
        searches++;
        const {keyword,cursor}=r.request().postDataJSON();
        const result=cases.filter(i=>(!sid||i.source_id===sid)&&(!keyword||i.location.includes(keyword)));
        const index=cursor?20:0;
        return r.fulfill({json:{data:result.slice(index,index+20),next_cursor:result.length>index+20?'next':null,meta:{scanned:Math.min(20,result.length-index)}}});
      }
      if(path.endsWith('/stats/analytics'))reports++;
      if(path.endsWith('/stats/daily'))dailyReads++;
      if(path === '/api/v1/cases' && conflict < 2){
        conflict++;
        if(conflict === 1)return r.fulfill({json:{data:[cases[0]],next_cursor:'changed'}});
        return r.fulfill({status:409,json:{error:{code:'SNAPSHOT_CHANGED'}}});
      }
      if(path.endsWith('meta'))data={registered_sources:sources};
      else if(path.includes('new-taipei'))data=nwt;
      else if(path.includes('stats')){const days=Number(url.searchParams.get('days')||30);if(days===30)await new Promise(resolve=>setTimeout(resolve,320));data={today_total:22,archived:0,total:path.endsWith('daily')?21:days,range:{days,start_date:'2026-10-01',end_date:days===7?'2026-10-07':'2026-10-30'},by_district:Object.fromEntries(Array.from({length:20},(_,i)=>['臺中市 · 測試區'+i,i+1])),by_hour:{'02':10},by_class:{緊急救護:5}};}
      else if(path.endsWith('live-history'))data=['latest','older'].map(snapshot_version=>({snapshot_version,row_count:1,observed_at:now}));
      else if(path.includes('live-history/')){if(path.endsWith('older'))await new Promise(resolve=>setTimeout(resolve,280));data=[{...cases[0],municipality:'澎湖縣',record_kind:'LIVE_UNRESOLVED',location:path.split('/').pop()}];meta={observed_at:now,row_count:1}}
      else if(sid)data=cases.filter(c=>c.source_id===sid);
      return r.fulfill({json:{data,meta,next_cursor:null}});
    });
    for(const path of ['/','/history','/analytics','/system-health']){
      await p.goto('https://fixture.test'+path);
      await p.waitForSelector('.site-nav [aria-current=page]');
      if(path==='/') {
        await p.waitForSelector('#scopeOptions .scope-option:nth-child(3)',{state:'attached'});
        await p.waitForSelector('[data-case-id="case21"]');
        const testFilter = p.locator('#quickFilters [data-status="TEST"]');
        assert.equal(await testFilter.innerText(),'測試案件 1');
        assert(await p.locator('#quickFilters').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await testFilter.click();
        assert.equal(await p.locator('#caseFeed .case-item').count(),1);
        assert.equal(await p.innerText('[data-case-id="case2"] .test-case-tag'),'測試案件');
        assert.equal(await p.innerText('[data-case-id="case2"] .status-badge'),'已出動');
        await p.click('#quickFilters [data-status=""]');
        assert.equal(await p.locator('#caseFeed .case-item').count(),22);
        assert(await p.locator('#caseFeed .case-item').evaluateAll(rows=>rows.every(row=>{
          const time=row.querySelector('.case-time'), a=time.getBoundingClientRect(), b=row.querySelector('.case-title').getBoundingClientRect();
          return time.scrollWidth<=time.clientWidth+1 && (a.right<=b.left || b.right<=a.left);
        })), 'Time column overlaps case title at '+width);
        if(width<850) {
          assert(await p.isHidden('#mapPanel'));
          assert((await p.locator('#caseFeed .case-item').nth(1).boundingBox()).y < 780);
          await p.click('#mapViewButton');
          await p.waitForSelector('#caseMap');
          await p.click('#feedViewButton');
        }
        assert.equal(await p.innerText('#currentDispatch'),'22');
        assert.equal(conflict,2);
        assert.equal(await p.innerText('[data-case-id="case21"] .status-badge'),'狀態待確認');
        assert.equal(await p.innerText('[data-case-id="case0"] .status-badge'),'已出動');
        const delayedRow = p.locator('[data-case-id="case21"]');
        assert.match(await delayedRow.innerText(),/來源逾時/);
        healthFailure = true;
        await p.click('#refreshButton');
        await p.waitForFunction(()=>document.querySelector('[data-case-id="case0"]').innerText.includes('時效未知'));
        assert.match(await delayedRow.innerText(),/狀態待確認/);
        healthFailure = false;
        sourceRecovered = true;
        await p.click('#refreshButton');
        await p.waitForFunction(()=>document.querySelector('[data-case-id="case21"] .status-badge')?.textContent==='已出動');
        assert.doesNotMatch(await delayedRow.innerText(),/來源逾時|NEW/);
        assert.equal(await p.innerText('#currentDispatch'),'22');
        await p.click('#scopeButton');
        await p.fill('#scopeSearch','台中');
        await p.press('#scopeSearch','Enter');
        await p.waitForFunction(()=>document.querySelector('#scopeButtonLabel').textContent==='臺中市');
        await p.click('#scopeButton');
        await p.click('[data-source-id="__new_taipei_resource_map__"]');
        const tasks = p.locator('.nwt-task-case-item button.nwt-task-action');
        const backToList = async () => {
          if (width < 850) {
            await p.click('#feedViewButton');
            assert(await tasks.first().isVisible());
            assert.equal(await routes.count(),0);
          }
        };
        await tasks.first().waitFor();
        assert.equal(await tasks.count(),2);
        assert.equal(await p.textContent('#mapCount'),'1 所送醫目的地');
        assert(await p.isHidden('#todayTotal'));
        const routes = p.locator('.leaflet-overlay-pane path[fill="none"]');
        await tasks.first().press('Enter');
        await p.waitForSelector("#caseMap"); assert.equal(await p.innerText("#mapCount"),"1 所送醫目的地");
        await p.getByText('官方未提供路徑',{exact:true}).waitFor();
        assert.match(await p.innerText('.nwt-resource-popup'),/官方未提供路徑/);
        assert.equal(await routes.count(),0);
        await backToList();
        if(width<800)await tasks.last().tap();
        else await tasks.last().click();
        assert.equal(await routes.count(),1);
        await backToList();
        await tasks.first().press('Space');
        assert.equal(await routes.count(),0);
        await backToList();
        await tasks.last().click();
        assert.equal(await routes.count(),1);
        await p.waitForFunction(()=> {
          const popup = document.querySelector('.leaflet-popup');
          if (document.querySelectorAll('.leaflet-popup').length !== 1 ||
          !popup?.innerText.includes('救護送醫目的地，非案件發生位置') ||
          !popup.innerText.includes('測試醫院') || popup.innerText.includes('官方未提供路徑')) return false;
          if (!popup || Number(getComputedStyle(popup).opacity)<1) return false;
          const box = popup.getBoundingClientRect();
          const map = document.querySelector('#caseMap').getBoundingClientRect();
          return box.top >= map.top && box.left >= map.left && box.right <= map.right && box.bottom <= map.bottom;
        });
        assert.equal(await p.locator('.nwt-task-case-item.is-selected').count(),1);
        if(process.env.UI_SCREENSHOTS)await p.screenshot({path:join(process.env.UI_SCREENSHOTS,'route-'+width+'.png')});
        await p.click('.leaflet-popup-close-button');
        await p.waitForSelector('.leaflet-popup',{state:'detached'});
        if(width<850) {
          await tasks.last().waitFor();
          assert(await tasks.last().evaluate(el=>document.activeElement===el));
        }
        assert.equal(await p.locator('.leaflet-overlay-pane path').count(),0);
        await p.click('#scopeButton');
        assert.match(await p.innerText('[data-source-id="taichung-fire"]'),/21 筆/);
        assert.match(await p.innerText('[data-source-id="kaohsiung-fire"]'),/1 筆/);
        await p.click('[data-source-id="taichung-fire"]');
        await p.waitForSelector('#caseFeed .detail-button');
        assert(await p.isVisible('#todayTotal'));
        assert.equal(await p.getAttribute('#caseHistoryLink','href'),'/history?source_id=taichung-fire');
      }
      if(path==='/history'){
        assert(await p.isHidden('#historyResults'));
        await p.selectOption('#historyScope','penghu-fire');
        await p.click('#dateForm button');
        await p.waitForSelector('#liveHistoryVersion option',{state:'attached'});
        assert.match(await p.innerText('#liveHistoryTitle'),/澎湖/);
        await p.waitForFunction(()=>document.querySelector('#historyRows').textContent.includes('latest'));
        await p.fill('#historyKeyword','無結果測試');
        assert.equal(await p.locator('#historyRows .empty-copy').count(),1);
        await p.fill('#historyKeyword','latest');
        assert.match(await p.innerText('#historyRows'),/latest/);
        assert.equal(searches,0);
        await p.click('#historyClearFilters');
        const older = p.waitForResponse(res=>res.url().includes('live-history/older'));
        await p.selectOption('#liveHistoryVersion','older');
        await p.selectOption('#liveHistoryVersion','latest');
        await (await older).finished();
        await p.waitForFunction(()=>document.querySelector('#historyRows').textContent.includes('latest'));
        assert(await p.isHidden('#historyListing'));
        await p.selectOption('#historyScope','taichung-fire');
        await p.click('#dateForm button');
        const detail=p.locator('.history-detail-button').first();
        await detail.waitFor();
        assert(await p.isDisabled('#historyPrevious'));
        await detail.click();
        const draft=p.locator('.case-note textarea');
        await draft.fill('測試草稿');
        await Promise.all([p.waitForResponse(r=>r.url().includes('/archive/cases?')),p.click('#historyNext')]);
        await p.waitForFunction(()=>document.querySelectorAll('.history-detail-button').length===1);
        assert(await p.isDisabled('#historyNext'));
        await p.click('#historyPrevious');
        await detail.click();
        await p.waitForSelector('.case-note textarea:enabled');
        assert.equal(await draft.inputValue(),'測試草稿');
        assert.equal(noteRevision,0);
        await p.click('.case-note button');
        await p.waitForFunction(()=>document.querySelector('.case-note p').textContent==='已儲存');
        assert.equal(noteRevision,1);
        const beforeSearch = searches;
        const dailyBaseline = dailyReads;
        await p.fill('#historyKeyword','不符合');
        assert.equal(searches,beforeSearch);
        await p.click('#historyApplyFilters');
        await p.waitForFunction(()=>!document.querySelector('.history-detail-button'));
        assert.equal(searches,beforeSearch+1);
        assert.equal(dailyReads,dailyBaseline);
        await p.click('#historyClearFilters');
        await detail.waitFor();
      }
      if(path==='/analytics'){
        await p.waitForSelector('#analyticsForm button:enabled');
        await p.selectOption('#analyticsDays','90');
        await p.selectOption('#analyticsDays','7');
        assert.equal(reports,0);
        await p.click('#analyticsForm button');
        await p.waitForSelector('#analyticsSummary');
        assert.equal(await p.innerText('#analyticsTotal'),'7');
        await p.selectOption('#analyticsDays','30');
        assert.match(await p.innerText('#analyticsFeedback'), /條件已變更/);
        assert.equal(reports,1);
        assert.equal(await p.innerText('#analyticsTotal'),'7');
        assert.equal(await p.locator('#analyticsScope option[value="penghu-fire"]').count(),0);
        const bars=p.locator('#analyticsDistrictChart .bar-row');
        assert.equal(await bars.count(),8);
        await p.click('#analyticsDistrictChart button');
        assert.equal(await bars.count(),20);
        await p.click('#analyticsDistrictChart button');
        assert.equal(await bars.count(),8);
      }
      if(path==='/system-health'){
        await p.waitForFunction(()=>document.querySelector('#healthOverall').textContent==='來源運作正常');
        healthFailure=true;
        await p.reload();
        await p.waitForSelector('#healthSummary button');
        assert.doesNotMatch(await p.innerText('main'),/讀取中|正在讀取/);
        healthFailure=false;
        await p.click('#healthSummary button');
        await p.waitForFunction(()=>document.querySelector('#healthOverall').textContent==='來源運作正常');
      }
      if(process.env.UI_SCREENSHOTS)await p.screenshot({path:join(process.env.UI_SCREENSHOTS,width+(path.slice(1)||'home')+'.png')});
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+path);
      assert.doesNotMatch(await p.innerText('main'),/undefined|NaN/);
      console.log(width,path,'OK');
    }
    await p.close();
  }
}finally{await b.close()}
