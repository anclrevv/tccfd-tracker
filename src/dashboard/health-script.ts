import { HEALTH_PRESENTATION_JS } from "./health-presentation.ts";

export const SYSTEM_HEALTH_JS = `(() => {
  'use strict';
  ${HEALTH_PRESENTATION_JS}
  const byId=(id)=>document.getElementById(id);
  const time=(value)=>value ? new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false})+'（臺灣時間）' : '未提供';
  const labels={HEALTHY:'同步正常',DEGRADED:'同步需注意',STALE:'資料逾時',FAILING:'持續失敗',fresh:'資料新鮮',delayed:'資料延遲',stale:'資料逾時',unknown:'尚無成功資料'};
  function text(tag,value,className){const node=document.createElement(tag);node.textContent=value;if(className)node.className=className;return node;}
  function row(source){
    const node=text('li','','source-health-row');
    const info=text('div','');info.append(text('strong',source.municipality||source.source_id),text('small',(source.lifecycle==='PUBLIC'?'公開來源':'未公開・觀察中')+' · '+(source.transport==='COLLECTOR'?'收集器同步':'直接同步')),text('small','最後成功：'+time(source.lastSuccessfulFetch)));
    const state=text('div','','health-state');[source.operational_status,source.freshness].forEach(value=>state.append(text('span',labels[value]||'狀態待確認','health-badge health-'+String(value).toLowerCase())));
    const evidence=text('div','','health-evidence');const q=source.quality||{};
    evidence.append(text('span','最近 '+(q.window_hours||24)+' 小時：'+(q.successful_observations||0)+' 成功／'+(q.failed_observations||0)+' 失敗'));
    const failed = source.reasons?.includes('collector_fetch_failed');
    if(failed) {
      const expired=source.reasons.includes('source_certificate_expired');
      evidence.append(text('strong',expired?'來源網站憑證已過期':'無法取得來源網站資料'),
        text('small','收集器回報時間：'+time(source.lastCollectorSeenAt)+'。此類失敗不計入上方同步次數，請以最後成功時間為準。'));
    }
    if(q.last_failure_at)evidence.append(text('small','最後一次同步失敗：'+time(q.last_failure_at)+'（非個別警示時間）'));
    const warnings=source.warnings||[];
    warnings.forEach(code=>{const view=qualityWarningView(code,source);const warning=text('div','','health-warning');warning.append(text('strong',view.title),text('p',view.detail));const details=document.createElement('details');details.append(text('summary','技術代碼與時間限制'),text('small',code+'；API 未提供這項警示的首次／最後發生時間，無法據此推定目前是否持續。'));warning.append(details);evidence.append(warning);});
    if(!failed&&!warnings.length)evidence.append(text('small','沒有觸發品質警示'));
    if(source.readiness){const details=document.createElement('details');details.append(text('summary','尚未公開的觀察條件（不是正式來源故障）'),text('small',(source.readiness.reasons||[]).join(' · ')||'仍須人工覆核，不會自動公開'));evidence.append(details);}
    node.append(info,state,evidence);return node;
  }
  async function load(){
    const response=await fetch('/health',{cache:'no-store',signal:AbortSignal.timeout(20000),headers:{Accept:'application/json'}});const health=await response.json();
    if(!health.public_status||!health.ingestion_status)throw new Error('Invalid health response');
    const view=renderHealthHeader(health);byId('healthOverall').textContent=view.title;
    byId('healthSummary').textContent='公開來源 '+health.public_status.healthy_sources+'/'+health.public_status.enabled_sources+' 正常 · 全部接收來源 '+health.ingestion_status.healthy_sources+'/'+health.ingestion_status.enabled_sources+' 正常';
    byId('healthExplanation').textContent=view.explanation;
    byId('collectorSummary').textContent=health.collector.enabled?'運作中 · '+health.collector.active_sources+' 個來源':'未啟用';
    const list=byId('sourceHealthList');list.replaceChildren();Object.values(health.ingestion_sources||{}).sort((a,b)=>String(a.municipality).localeCompare(String(b.municipality),'zh-Hant')).forEach(source=>list.append(row(source)));
  }
  load().catch(()=>{byId('healthOverall').textContent='暫時無法讀取';byId('collectorSummary').textContent='無法確認';
    byId('sourceHealthList').replaceChildren();
    byId('healthExplanation').textContent='未取得來源狀態，請稍後再試。';
    const retry=document.createElement('button');retry.className='button button-quiet';retry.textContent='重新載入';retry.addEventListener('click',()=>location.reload());byId('healthSummary').replaceChildren(retry);byId('systemState').textContent='系統狀態無法取得';});
})()`;
