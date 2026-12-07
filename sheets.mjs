import {headers, splitState, joinState, encodeChanges, readRows, mergeEdit} from './records.mjs';
import {clientId, pickerKey, spreadsheetId} from './google-config.mjs';

const scope='https://www.googleapis.com/auth/drive.file';
const sheetRoot='https://sheets.googleapis.com/v4/spreadsheets/'+spreadsheetId;
const scripts=new Map();
function script(src) {
  if(!scripts.has(src)) scripts.set(src,new Promise((resolve,reject)=>{
    const el=document.createElement('script'); el.src=src; el.onload=resolve;
    el.onerror=()=>{scripts.delete(src);reject(Error('Google sign-in could not load. Check your internet connection.'));};
    document.head.append(el);
  }));
  return scripts.get(src);
}
function accessToken() {
  return new Promise((resolve,reject)=>{
    const client=google.accounts.oauth2.initTokenClient({
      client_id:clientId, scope, include_granted_scopes:false, hd:'uthm.edu.my',
      callback:r=>r.access_token ? resolve(r.access_token) : reject(Error('Google access was not granted.')),
      error_callback:()=>reject(Error('Sign-in was closed. Choose Sign in to try again.'))
    });
    client.requestAccessToken({prompt:''});
  });
}
async function pickSheet(token) {
  await script('https://apis.google.com/js/api.js');
  await new Promise((ok,fail)=>gapi.load('picker',{callback:ok,onerror:()=>fail(Error('Google Picker could not load.'))}));
  return new Promise((ok,fail)=>{
    const view=new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS).setQuery('JTKE Programme Dashboard Database');
    new google.picker.PickerBuilder().addView(view).setTitle('Select the JTKE Programme Dashboard Database')
      .setAppId(clientId.split('-')[0]).setDeveloperKey(pickerKey).setOAuthToken(token)
      .setCallback(r=>{
        if(r.action===google.picker.Action.CANCEL) fail(Error('Select the JTKE database to open the programme.'));
        if(r.action===google.picker.Action.PICKED) {
          if(r.docs?.[0]?.id===spreadsheetId) ok();
          else fail(Error('Please select the JTKE Programme Dashboard Database.'));
        }
      }).build().setVisible(true);
  });
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function connect(programme,ui) {
  if(!/^(BNE|BNF|BND)14[02]$/.test(programme)) throw Error('Unknown programme.');
  const dataUrl=sheetRoot+'/values/'+encodeURIComponent("'"+programme+"'!A:J");
  const gate=document.getElementById('db-entry'), message=document.getElementById('db-message');
  const sign=document.getElementById('db-sign'), retry=document.getElementById('db-retry');
  const backup=document.getElementById('db-backup'), reload=document.getElementById('db-reload');
  const tools=document.getElementById('db-tools'), shell=document.querySelector('.shell');
  let token='', db=null, base=null, draft=null, pending=null, busy=false, conflicted=false, timer=null;
  const status=t=>document.getElementById('saveStatus').textContent=t;
  function fault(msg) {status(msg);tools.hidden=false;retry.hidden=conflicted;backup.hidden=!draft;reload.hidden=!conflicted;}
  async function api(url,options={}) {
    const response=await fetch(url,{...options,headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json',...options.headers},cache:'no-store'});
    if(!response.ok) {
      const err=Error(response.status===401?'Google sign-in expired.':response.status===403?'Google denied access. Check your Sheet permissions.':response.status===429?'Google is busy. Retry in a moment.':'Google Sheets request failed ('+response.status+').');
      err.status=response.status;throw err;
    }
    return response.json();
  }
  async function read() {
    const {values=[]}=await api(dataUrl+'?valueRenderOption=UNFORMATTED_VALUE');
    if(!same(values[0],headers)) throw Error('The programme tab has unexpected column headings.');
    const result=readRows(values.slice(1));
    if(!result.records.has('field/programme')) throw Error('The programme backup has not been imported yet.');
    return result;
  }
  async function readWithPermission() {
    try{return await read();}catch(e){
      if(e.status!==403&&e.status!==404)throw e;
      await pickSheet(token);return await read();
    }
  }
  function install(result,first=false) {
    db=result;
    const raw=joinState(db.records);raw.updated=Math.max(raw.updated || 0,result.savedAt);
    const normalized=ui.apply(raw,first);
    base=splitState(structuredClone(normalized));
    status('Saved in Google Sheets');tools.hidden=true;
  }
  async function login() {
    token=await accessToken();
  }
  async function open() {
    sign.disabled=true; message.textContent='Opening the private programme records…';
    try{
      await login();const result=await readWithPermission();
      install(result,true);gate.hidden=true;shell.hidden=false;
    }catch(e){message.textContent=e.message;sign.disabled=false;}
  }
  sign.disabled=true;
  script('https://accounts.google.com/gsi/client').then(()=>{sign.disabled=false;}).catch(e=>{message.textContent=e.message;});
  sign.onclick=open;
  backup.onclick=()=>ui.backup(draft);
  reload.onclick=()=>{if(window.confirm('Replace this unsaved draft with the current shared records? Download a copy first if needed.')){draft=null;pending=null;location.reload();}};
  retry.onclick=async()=>{try{if(!token)await login();await flush();}catch(e){fault(e.message);}};
  window.addEventListener('beforeunload',e=>{if(draft||pending||busy){e.preventDefault();e.returnValue='';}});
  function capture(state){
    draft=structuredClone(state);status('Saving to Google Sheets…');
    clearTimeout(timer);timer=setTimeout(flush,650);
  }
  function plan(snapshot) {
    const submitted=splitState(snapshot), changes=new Map();
    for(const key of new Set([...base.keys(),...submitted.keys()])) {
      if(key==='field/updated'||same(base.get(key),submitted.get(key))) continue;
      changes.set(key,mergeEdit(db.records.get(key),base.get(key),submitted.get(key)));
    }
    if(!changes.size)return null;
    const tx=crypto.randomUUID(), stamp=new Date().toISOString();
    return {tx,snapshot,changes,rows:encodeChanges(changes,db.revisions,tx,stamp)};
  }
  async function flush() {
    if(busy||conflicted||!draft)return;
    busy=true;
    try{
      while(draft) {
        pending ||= plan(draft);
        if(!pending){draft=null;status('Saved in Google Sheets');break;}
        const task=pending, latest=await read();
        if(!latest.accepted.has(task.tx)&&!latest.rejected.has(task.tx)){
          await api(dataUrl+':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',{method:'POST',body:JSON.stringify({majorDimension:'ROWS',values:task.rows})});
        }
        const confirmed=await read();
        if(!confirmed.accepted.has(task.tx)){
          conflicted=true;throw Error('Another editor changed this record. Download your draft and reload.');
        }
        for(const [key,value] of task.changes){
          if(value===undefined)db.records.delete(key);else db.records.set(key,value);
          db.revisions.set(key,task.tx);
        }
        base=splitState(task.snapshot); pending=null;
        if(draft===task.snapshot){
          draft=null;install(confirmed);break;
        }
      }
    }catch(e){if(e.status===401)token='';fault(e.message);}
    finally{busy=false;}
  }
  return {capture};
}
