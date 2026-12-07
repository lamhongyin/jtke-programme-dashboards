export const headers = ['Record key','Course code','Record name','Revision','Previous revision','Part','Total parts','Operation','Data','Saved at (UTC)'];

export function splitState(state) {
  const records = new Map();
  for (const [key,value] of Object.entries(state)) {
    if (key !== 'courses') records.set('field/'+key, value);
  }
  const order = [];
  for (const course of state.courses) {
    const key = 'course/'+course.id;
    if (!course.id || records.has(key)) throw Error('Each course needs a unique record ID.');
    records.set(key,course);
    order.push(course.id);
  }
  records.set('order/courses',order);
  return records;
}

export function joinState(records) {
  const state = Object.fromEntries([...records].filter(([key])=>key.startsWith('field/')).map(([key,value])=>[key.slice(6),value]));
  state.courses = (records.get('order/courses') || []).map(id=>{
    const course = records.get('course/'+id);
    if (!course) throw Error('A course is missing from the database. Please check the latest revision.');
    return course;
  });
  return state;
}

export function encodeChanges(changes, revisions, revision, timestamp) {
  const rows = [];
  for (const [key,value] of changes) {
    const serialized = JSON.stringify(value ?? null);
    const parts = serialized.match(/[\s\S]{1,12000}/gu) || [''];
    parts.forEach((part,i)=>rows.push([key,value?.code || '',value?.name || key,revision,revisions.get(key) || '',i+1,parts.length,value === undefined ? 'delete':'set',part,timestamp]));
  }
  return rows;
}

export function readRows(rows) {
  const records = new Map(), revisions = new Map(), accepted = new Set(), rejected = new Set();
  let savedAt=0;
  for (let i=0;i<rows.length;) {
    const tx=rows[i][3], stamp=Date.parse(rows[i][9]), changes=new Map();
    if (!tx) throw Error('Invalid revision in the programme tab.');
    while(i<rows.length && rows[i][3]===tx) {
      const [key,,, ,previous,part,total,op] = rows[i];
      const count=Number(total);
      if(Number(part)!==1 || !Number.isInteger(count) || count<1 || i+count>rows.length || !['set','delete'].includes(op)) throw Error('Incomplete data in the programme tab.');
      let serialized='';
      for(let n=0;n<count;n++) {
        const row=rows[i++];
        if(row[0]!==key || row[3]!==tx || Number(row[5])!==n+1 || Number(row[6])!==count || row[7]!==op) throw Error('Invalid programme record parts.');
        serialized+=row[8];
      }
      changes.set(key,{previous:previous || '',value:op==='delete'?undefined:JSON.parse(serialized)});
    }
    if(accepted.has(tx)||rejected.has(tx)) continue;
    if([...changes].some(([k,v])=>(revisions.get(k)||'')!==v.previous)) { rejected.add(tx); continue; }
    for(const [key,{value}] of changes) {
      if(value===undefined) records.delete(key); else records.set(key,value);
      revisions.set(key,tx);
    }
    accepted.add(tx);
    if(Number.isFinite(stamp))savedAt=Math.max(savedAt,stamp);
  }
  return {records,revisions,accepted,rejected,savedAt};
}

// Apply just the properties changed by this dashboard version. This preserves
// optional fields present in backups from other versions.
export function mergeEdit(raw, previous, next) {
  if(JSON.stringify(previous)===JSON.stringify(next)) return raw;
  if(!previous || !next || typeof previous!=='object' || typeof next!=='object' || Array.isArray(previous) || Array.isArray(next)) return next;
  const merged={...raw};
  for(const key of new Set([...Object.keys(previous),...Object.keys(next)])) {
    if(!Object.hasOwn(next,key)) delete merged[key];
    else if(!Object.hasOwn(previous,key)) merged[key]=next[key];
    else if(JSON.stringify(previous[key])!==JSON.stringify(next[key])) merged[key]=mergeEdit(raw?.[key],previous[key],next[key]);
  }
  return merged;
}
