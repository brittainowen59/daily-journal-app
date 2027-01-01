const DB_NAME='daily-journal-local', DB_VERSION=1, STORE='entries';
const DEFAULT_QUICK_TAGS=['Friends','Family','School','Relaxing','Productive','Outside'];
const BUILT_IN_TAGS=['Family','Friends','Boyfriend','Girlfriend','Socializing','Party','New Person','Date','Workout','Sports','Soccer','Running','Trip','Adventure','Concert','Special Occasion','New Experience','Traveling','School','School Event','Studying','Test','Homework','Relaxing','Productive','Busy','Lazy','Outside','Outdoor Activity','Stayed Home','Gaming','Movie','Music','Shopping','Accomplishments','Personal Growth','New Purchase','Sick','Tired','Wellness Goal'];
const $=id=>document.getElementById(id);
const dateKey=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const parseDate=k=>{const [y,m,d]=k.split('-').map(Number);return new Date(y,m-1,d);};
const formatDate=d=>d.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'});
const ratingColor=r=>`var(--rating-${r})`;
let db, entries={}, visibleMonth=new Date(new Date().getFullYear(),new Date().getMonth(),1), weekOffset=0, pixelsYearValue=new Date().getFullYear(), editingDate=null, detailDate=null;
let selectedTags=new Set(), selectedPhotos=[], chartMode='bars', selectedStatsTag=null;

// Supabase cloud sync: photos intentionally remain in local IndexedDB only.
let supabaseClient=null, authSession=null, cloudSyncReady=false, accountSignupMode=false;
function initSupabase(){
  const cfg=window.DOLVE_SUPABASE_CONFIG||{};
  if(!window.supabase?.createClient||!cfg.url||!cfg.anonKey||cfg.url.includes('YOUR_')||cfg.anonKey.includes('YOUR_')) return;
  try{supabaseClient=window.supabase.createClient(cfg.url,cfg.anonKey); }catch(err){console.error('Supabase initialization failed:',err);}
}
function setAccountMessage(message){const el=$('accountMessage');if(el)el.textContent=message||'';}
function setAccountSignupMode(enabled){
  accountSignupMode=!!enabled;
  $('signupEmailConfirm').hidden=!accountSignupMode;
  $('signupPasswordConfirm').hidden=!accountSignupMode;
  $('signInButton').hidden=accountSignupMode;
  $('cancelSignUpButton').hidden=!accountSignupMode;
  $('accountPassword').autocomplete=accountSignupMode?'new-password':'current-password';
  if(!accountSignupMode){$('accountEmailConfirm').value='';$('accountPasswordConfirm').value='';}
}
function updateAccountUI(){
  const signedIn=!!authSession;
  $('accountSignedOut').hidden=signedIn; $('accountSignedIn').hidden=!signedIn;
  // Keep the person icon in the button; never replace it with text when auth state changes.
  $('accountButton').setAttribute('aria-label', signedIn ? 'Account (signed in)' : 'Account');
  $('accountButton').setAttribute('title', signedIn ? 'Account (signed in)' : 'Account');
  $('accountStatus').textContent=!supabaseClient?'Add your Supabase project URL and publishable key to supabase-config.js to enable accounts.':signedIn?'Your account is connected. Sync to bring your text entries onto this device.':'Sign in or create an account to sync journal entries across devices.';
  $('accountEmailLabel').textContent=authSession?.user?.email||'';
}
async function refreshAuthSession(){
  if(!supabaseClient){authSession=null;await loadEntries();updateAccountUI();return;}
  const {data,error}=await supabaseClient.auth.getSession();if(error)console.error(error);
  authSession=data?.session||null;
  await activateCurrentAccount();
  updateAccountUI();
  supabaseClient.auth.onAuthStateChange((_event,session)=>{
    authSession=session||null;cloudSyncReady=false;updateAccountUI();
    // Defer IndexedDB work until Supabase finishes its auth callback.
    setTimeout(async()=>{try{await activateCurrentAccount();renderAll();}catch(err){console.error('Account data switch failed:',err);setAccountMessage('Could not load this account’s local entries. Please refresh.');}},0);
  });
}
async function activateCurrentAccount(){
  if(!authSession){await loadEntries();return;}
  const userId=authSession.user.id;
  // Any entries created while signed out are guest entries. Transfer them only
  // to the account that is signing in now, then remove them from the guest store.
  const guestEntries=await requestStore('readonly',s=>s.getAll(),'entries');
  for(const entry of guestEntries){await saveEntryForUser(entry,userId);}
  for(const entry of guestEntries){await requestStore('readwrite',s=>s.delete(entry.date),'entries');}
  await loadEntries();
}
function cloudRowFromEntry(e,userId){return {user_id:userId,entry_date:e.date,rating:e.rating,tags:Array.isArray(e.tags)?e.tags:[],location:e.location||null,notes:e.notes||null,updated_at:e.updatedAt||new Date().toISOString()};}
function localEntryFromCloud(row,existing){return {date:row.entry_date,rating:row.rating,tags:Array.isArray(row.tags)?row.tags:[],location:row.location||'',notes:row.notes||'',photos:existing?.photos||[],updatedAt:row.updated_at||new Date().toISOString()};}
async function pushEntryToCloud(e){
  if(!supabaseClient||!authSession||!cloudSyncReady)return;
  const row=cloudRowFromEntry(e,authSession.user.id);
  const {error}=await supabaseClient.from('entries').upsert(row,{onConflict:'user_id,entry_date'});
  if(error)throw error;
}
async function syncEntries(){
  if(!supabaseClient||!authSession){setAccountMessage('Sign in first.');return;}
  const button=$('syncEntriesButton');button.disabled=true;button.textContent='Syncing…';setAccountMessage('Keeping your local and cloud entries in sync…');
  try{
    const {data:remoteRows,error}=await supabaseClient.from('entries').select('entry_date,rating,tags,location,notes,updated_at');
    if(error)throw error;
    const remoteByDate=new Map((remoteRows||[]).map(r=>[r.entry_date,r]));
    const localRows=Object.values(entries);
    // Merge by date and most recent update. Existing local photos are retained and never uploaded.
    for(const row of (remoteRows||[])){
      const local=entries[row.entry_date];
      const localTime=local?.updatedAt?new Date(local.updatedAt).getTime():0;
      const remoteTime=row.updated_at?new Date(row.updated_at).getTime():0;
      if(!local||remoteTime>localTime){await saveEntry(localEntryFromCloud(row,local));}
    }
    for(const local of localRows){
      const remote=remoteByDate.get(local.date);
      const localTime=local.updatedAt?new Date(local.updatedAt).getTime():0;
      const remoteTime=remote?.updated_at?new Date(remote.updated_at).getTime():0;
      if(!remote||localTime>=remoteTime){await supabaseClient.from('entries').upsert(cloudRowFromEntry(local,authSession.user.id),{onConflict:'user_id,entry_date'}).then(({error})=>{if(error)throw error;});}
    }
    cloudSyncReady=true;renderAll();setAccountMessage(`Sync complete. ${Object.keys(entries).length} entries are available on this device. Photos remain local.`);
  }catch(err){console.error('Entry sync failed:',err);setAccountMessage(`Sync couldn't finish: ${err.message||'Please try again.'}`);}
  finally{button.disabled=false;button.textContent='Sync entries now';}
}
async function signInOrSignUp(mode){
  if(!supabaseClient){setAccountMessage('Supabase is not configured yet.');return;}
  if(mode==='signup'&&!accountSignupMode){
    setAccountSignupMode(true);
    setAccountMessage('Enter your email address and password twice to make sure they are correct.');
    $('accountEmailConfirm').focus();
    return;
  }
  const email=$('accountEmail').value.trim(),password=$('accountPassword').value;
  if(!email||!password){setAccountMessage('Enter your email and password.');return;}
  if(mode==='signup'){
    const confirmEmail=$('accountEmailConfirm').value.trim();
    const confirmPassword=$('accountPasswordConfirm').value;
    if(!confirmEmail||!confirmPassword){setAccountMessage('Fill in both confirmation fields.');return;}
    if(email.toLowerCase()!==confirmEmail.toLowerCase()){$('accountEmailConfirm').focus();setAccountMessage('The email addresses do not match. Please check them.');return;}
    if(password!==confirmPassword){$('accountPasswordConfirm').focus();setAccountMessage('The passwords do not match. Please check them.');return;}
  }
  setAccountMessage(mode==='signup'?'Creating account…':'Signing in…');
  try{
    const confirmationRedirect = `${window.location.origin}${window.location.pathname}`;
    const result=mode==='signup'
      ?await supabaseClient.auth.signUp({email,password,options:{emailRedirectTo:confirmationRedirect}})
      :await supabaseClient.auth.signInWithPassword({email,password});
    if(result.error)throw result.error;
    authSession=result.data.session||null;updateAccountUI();
    if(mode==='signup'&&!authSession)setAccountMessage('Account created. If email confirmation is enabled, check your inbox; otherwise, you can sign in.');
    else {setAccountSignupMode(false);await activateCurrentAccount();renderAll();setAccountMessage('Signed in. Your entries are now separated for this account. Choose “Sync entries now” to sync.');}
  }catch(err){setAccountMessage(err.message||'Authentication failed.');}
}
async function signOut(){if(!supabaseClient)return;const {error}=await supabaseClient.auth.signOut();if(error){setAccountMessage(error.message);return;}authSession=null;cloudSyncReady=false;await loadEntries();renderAll();updateAccountUI();setAccountMessage('Signed out. This account’s entries are hidden until you sign back in.');}

let settings={theme:'light',background:'white',weekStart:0,quickTags:[...DEFAULT_QUICK_TAGS],customTags:[]};
function openDatabase(){return new Promise((resolve,reject)=>{const r=indexedDB.open(DB_NAME,2);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(STORE))r.result.createObjectStore(STORE,{keyPath:'date'});if(!r.result.objectStoreNames.contains('accountEntries'))r.result.createObjectStore('accountEntries',{keyPath:'storageKey'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function requestStore(mode,fn,storeName){return new Promise((resolve,reject)=>{const tx=db.transaction(storeName|| (authSession?'accountEntries':STORE),mode),r=fn(tx.objectStore(storeName|| (authSession?'accountEntries':STORE)));r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);tx.onabort=()=>reject(tx.error);});}
function userStorageKey(entry,userId){return `${userId}::${entry.date}`;}
async function saveEntryForUser(e,userId){const copy={...e,storageKey:userStorageKey(e,userId)};await requestStore('readwrite',s=>s.put(copy),'accountEntries');}
async function loadEntries(){const rows=authSession?await requestStore('readonly',s=>s.getAll(),'accountEntries'):await requestStore('readonly',s=>s.getAll(),STORE);const userPrefix=authSession?`${authSession.user.id}::`:null;entries={};rows.filter(e=>!userPrefix||String(e.storageKey||'').startsWith(userPrefix)).forEach(e=>entries[e.date]=e);}
async function saveEntry(e){if(authSession){await saveEntryForUser(e,authSession.user.id);}else{await requestStore('readwrite',s=>s.put(e),STORE);}entries[e.date]=e;}
function allTags(){return [...new Set([...BUILT_IN_TAGS,...(settings.customTags||[])])];}
function loadSettings(){try{const old=JSON.parse(localStorage.getItem('dailyJournalSettings')||'{}');settings={...settings,...old};settings.customTags=Array.isArray(settings.customTags)?settings.customTags:[];settings.quickTags=Array.isArray(settings.quickTags)?settings.quickTags:[...DEFAULT_QUICK_TAGS];}catch{} applySettings();}
function saveSettings(){localStorage.setItem('dailyJournalSettings',JSON.stringify(settings));applySettings();}
function applySettings(){document.body.dataset.theme=settings.theme||'light';document.body.dataset.background=settings.background||'white';$('themeSelect').value=settings.theme||'light';$('weekStartSelect').value=String(settings.weekStart??0);document.querySelectorAll('.background-choice').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.bg===settings.background)));renderCalendar();renderWeek();renderPixels();}
function setupBackgroundChoices(){const wrap=$('backgroundChoices');wrap.innerHTML='';['white','blue','green','pink','purple','yellow'].forEach(bg=>{const b=document.createElement('button');b.className='background-choice';b.dataset.bg=bg;b.title=bg[0].toUpperCase()+bg.slice(1);b.setAttribute('aria-label',b.title);b.addEventListener('click',()=>{settings.background=bg;saveSettings();});wrap.append(b);});}
function setPage(id){document.querySelectorAll('.page').forEach(p=>p.classList.toggle('active-page',p.id===id));document.querySelectorAll('.nav-button').forEach(b=>b.classList.toggle('active',b.dataset.page===id));if(id==='statisticsPage')renderStatistics();}
function openModal(id){$(id).hidden=false;document.body.style.overflow='hidden';}
function closeModal(id){$(id).hidden=true;document.body.style.overflow=document.querySelector('.modal-backdrop:not([hidden])')?'hidden':'';}
function fillCalendarFilter(){const select=$('calendarTagFilter'),current=select.value,y=visibleMonth.getFullYear(),m=visibleMonth.getMonth(),used=new Set();Object.values(entries).forEach(e=>{const d=parseDate(e.date);if(d.getFullYear()===y&&d.getMonth()===m)(e.tags||[]).forEach(t=>used.add(t));});const tags=[...used].sort((a,b)=>a.localeCompare(b));select.innerHTML='<option value="">All tags</option>'+tags.map(t=>`<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');select.value=tags.includes(current)?current:'';}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function renderCalendar(){const y=visibleMonth.getFullYear(),m=visibleMonth.getMonth(),grid=$('calendarGrid'),filter=$('calendarTagFilter').value; $('monthLabel').textContent=visibleMonth.toLocaleDateString(undefined,{month:'long',year:'numeric'});grid.innerHTML='';const days=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'],ordered=days.slice(settings.weekStart).concat(days.slice(0,settings.weekStart));ordered.forEach(n=>{const el=document.createElement('div');el.className='calendar-weekday';el.textContent=n;grid.append(el);});const offset=(new Date(y,m,1).getDay()-settings.weekStart+7)%7,total=new Date(y,m+1,0).getDate(),rows=Math.ceil((offset+total)/7),today=dateKey(new Date());for(let i=0;i<rows*7;i++){const n=i-offset+1,cell=document.createElement('button');cell.className='calendar-day';if(n<1||n>total){cell.classList.add('outside');cell.disabled=true;}else{const d=new Date(y,m,n),key=dateKey(d),entry=entries[key];cell.innerHTML=`<span class="day-number">${n}</span>`;if(key===today)cell.classList.add('today');if(entry){cell.classList.add('has-rating');cell.style.background=ratingColor(entry.rating);cell.title=`${formatDate(d)} · ${entry.rating}/10`;}if(filter&&(!entry||!(entry.tags||[]).includes(filter)))cell.classList.add('filtered-out');if(filter&&entry&&(entry.tags||[]).includes(filter))cell.classList.add('filter-match');cell.addEventListener('click',()=>entry?showDetail(key):openCheckin(key));}grid.append(cell);}}
function weekDates(){const today=new Date(),start=new Date(today);start.setDate(today.getDate()-1+weekOffset*7);return Array.from({length:7},(_,i)=>{const d=new Date(start);d.setDate(start.getDate()+i);return d;});}
function renderWeek(){const strip=$('weekStrip'),dates=weekDates(),todayKey=dateKey(new Date());strip.innerHTML='';let sum=0,count=0;const start=dates[0],end=dates[6];$('weekDateRange').textContent=`${start.toLocaleDateString(undefined,{month:'short',day:'numeric'})} – ${end.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})}`;dates.forEach(d=>{const key=dateKey(d),e=entries[key],b=document.createElement('button');b.className='week-day'+(key===todayKey?' today':'');if(e){b.classList.add('has-rating');b.style.background=ratingColor(e.rating);sum+=e.rating;count++;}b.innerHTML=`<span class="weekday">${d.toLocaleDateString(undefined,{weekday:'short'})}</span><span class="week-date">${d.getDate()}</span><span class="week-score">${e?e.rating:''}</span>`;b.addEventListener('click',()=>e?showDetail(key):openCheckin(key));strip.append(b);});$('weeklyAverage').textContent=count?(sum/count).toFixed(1):'—';$('weeklyCount').textContent=`${count} of 7 checked in`;requestAnimationFrame(()=>{strip.scrollLeft=0;});}
function renderPixels(){const grid=$('pixelsGrid'),year=pixelsYearValue;$('pixelsYear').textContent=year;grid.innerHTML='';const corner=document.createElement('span');corner.className='pixel-corner';grid.append(corner);for(let m=0;m<12;m++){const h=document.createElement('span');h.className='pixel-month';h.textContent=new Date(year,m,1).toLocaleDateString(undefined,{month:'narrow'});grid.append(h);}for(let day=1;day<=31;day++){const label=document.createElement('span');label.className='pixel-day-label';label.textContent=day;grid.append(label);for(let m=0;m<12;m++){const cell=document.createElement('button');cell.className='pixel-cell';const d=new Date(year,m,day);if(d.getMonth()!==m){cell.classList.add('empty');cell.disabled=true;}else{const key=dateKey(d),e=entries[key];if(e)cell.style.background=ratingColor(e.rating);cell.title=`${formatDate(d)}${e?` · ${e.rating}/10`:''}`;cell.addEventListener('click',()=>e?showDetail(key):openCheckin(key));}grid.append(cell);}}const legend=$('pixelsLegendColors');if(legend){legend.innerHTML='';for(let r=1;r<=10;r++){const swatch=document.createElement('span');swatch.style.background=ratingColor(r);swatch.title=`${r}/10`;legend.append(swatch);}}}

function exportPixels(){const year=pixelsYearValue,canvas=document.createElement('canvas'),scale=2,W=1000,H=1200;canvas.width=W*scale;canvas.height=H*scale;const ctx=canvas.getContext('2d');ctx.scale(scale,scale);const card=document.querySelector('.pixels-card'),bg=getComputedStyle(card).backgroundColor||'#fff',textColor=getComputedStyle(document.body).getPropertyValue('--text').trim()||'#222',muted='#687080';ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);ctx.textAlign='center';ctx.fillStyle=textColor;ctx.font='700 48px Arial, sans-serif';ctx.fillText('Year in Pixels',W/2,78);ctx.font='600 34px Arial, sans-serif';ctx.fillText(String(year),W/2,126);const labelW=34,cellW=65,cellH=22,gapX=4,gapY=3,gridW=labelW+12*cellW+11*gapX,left=(W-gridW)/2,top=205;ctx.font='600 22px Arial, sans-serif';ctx.fillStyle=muted;ctx.textAlign='center';for(let m=0;m<12;m++){ctx.fillText(new Date(year,m,1).toLocaleDateString(undefined,{month:'short'}),left+labelW+m*(cellW+gapX)+cellW/2,top-18);}let logged=0;for(let day=1;day<=31;day++){const y=top+(day-1)*(cellH+gapY);ctx.textAlign='right';ctx.font='17px Arial, sans-serif';ctx.fillStyle=muted;ctx.fillText(String(day),left+labelW-10,y+cellH/2+6);for(let m=0;m<12;m++){const d=new Date(year,m,day);if(d.getMonth()!==m)continue;const e=entries[dateKey(d)],x=left+labelW+m*(cellW+gapX);if(e)logged++;ctx.fillStyle=e?getComputedStyle(document.documentElement).getPropertyValue(`--rating-${e.rating}`).trim():'#e9edf3';ctx.beginPath();ctx.roundRect(x,y,cellW,cellH,5);ctx.fill();}}const gridBottom=top+31*cellH+30*gapY;ctx.textAlign='center';ctx.fillStyle=textColor;ctx.font='600 25px Arial, sans-serif';ctx.fillText(`${logged} days logged out of 365`,W/2,gridBottom+82);const legendY=gridBottom+132,sw=42,sh=18,legendGap=9,totalLegend=10*sw+9*legendGap+88,startX=(W-totalLegend)/2;ctx.font='18px Arial, sans-serif';ctx.fillStyle=muted;ctx.textAlign='right';ctx.fillText('1',startX+30,legendY+15);for(let r=1;r<=10;r++){ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue(`--rating-${r}`).trim();ctx.beginPath();ctx.roundRect(startX+42+(r-1)*(sw+legendGap),legendY,sw,sh,4);ctx.fill();}ctx.fillStyle=muted;ctx.textAlign='left';ctx.fillText('10',startX+42+10*(sw+legendGap),legendY+15);const a=document.createElement('a');a.download=`year-in-pixels-${year}.png`;a.href=canvas.toDataURL('image/png');a.click();}

function renderQuickTags(){const wrap=$('quickTags');wrap.innerHTML='';settings.quickTags.forEach(tag=>{const b=document.createElement('button');b.className='tag-chip'+(selectedTags.has(tag)?' selected':'');b.textContent=tag;b.addEventListener('click',()=>{selectedTags.has(tag)?selectedTags.delete(tag):selectedTags.add(tag);renderQuickTags();});wrap.append(b);});renderAllTags();}
function renderAllTags(){const input=$('checkinTagSearch'),results=$('allTagsResults');if(!input||!results)return;const q=input.value.trim().toLowerCase();results.innerHTML='';const matches=allTags().filter(t=>!settings.quickTags.includes(t)&&t.toLowerCase().includes(q));if(!matches.length){const empty=document.createElement('p');empty.className='all-tags-empty';empty.textContent=q?'No matching tags.':'No additional tags available.';results.append(empty);return;}matches.forEach(tag=>{const b=document.createElement('button');b.type='button';b.className='tag-chip'+(selectedTags.has(tag)?' selected':'');b.textContent=tag;b.addEventListener('click',()=>{selectedTags.has(tag)?selectedTags.delete(tag):selectedTags.add(tag);renderQuickTags();});results.append(b);});}
function renderQuickTagSettings(){const wrap=$('quickTagSettings');wrap.innerHTML='';settings.quickTags.forEach(tag=>{const chip=document.createElement('span');chip.className='quick-setting';const text=document.createElement('span');text.textContent=tag;const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`Remove ${tag} from quick tags`);remove.addEventListener('click',()=>{settings.quickTags=settings.quickTags.filter(t=>t!==tag);if((settings.customTags||[]).includes(tag))settings.customTags=settings.customTags.filter(t=>t!==tag);saveSettings();renderQuickTagSettings();});chip.append(text,remove);wrap.append(chip);});renderTagSearch();}
function renderTagSearch(){const input=$('quickTagSearch'),results=$('quickTagSearchResults'),controls=document.querySelector('.tag-library-controls'),more=$('moreTagsButton'),q=input.value.trim().toLowerCase(),suggested=['Workout','Traveling','Party','Shopping','Homework'];results.innerHTML='';const available=allTags().filter(t=>!settings.quickTags.includes(t));const matches=q?available.filter(t=>t.toLowerCase().includes(q)):suggested.filter(t=>available.includes(t));const expanded=more?.dataset.expanded==='true';const shown=q?matches:(expanded?available:matches.slice(0,5));shown.forEach(tag=>{const b=document.createElement('button');b.type='button';b.textContent=`＋ ${tag}`;b.addEventListener('click',()=>{settings.quickTags.push(tag);saveSettings();renderQuickTagSettings();});results.append(b);});if(more&&controls){more.hidden=available.length<=5;more.textContent=expanded?'Less':'More...';more.classList.remove('inline-more');if(!q&&!expanded&&!more.hidden){more.classList.add('inline-more');results.append(more);}else{controls.append(more);}}}
function addCustomTag(){const input=$('customTagInput'),name=input.value.trim();if(!name)return;const existing=allTags().find(t=>t.toLowerCase()===name.toLowerCase());if(existing){if(!settings.quickTags.includes(existing))settings.quickTags.push(existing);input.value='';saveSettings();renderQuickTagSettings();return;}settings.customTags.push(name);settings.quickTags.push(name);input.value='';saveSettings();renderQuickTagSettings();}
function openCheckin(key=dateKey(new Date())){editingDate=key;const e=entries[key];$('deleteEditingEntryButton').hidden=!e;selectedTags=new Set(e?.tags||[]);selectedPhotos=e?.photos?[...e.photos]:[];$('modalDate').textContent=formatDate(parseDate(key));$('modalTitle').textContent=e?'Edit your check-in':'How was your day?';$('ratingSlider').value=e?.rating||7;$('ratingValue').textContent=e?.rating||7;$('locationInput').value=e?.location||'';$('notesInput').value=e?.notes||'';$('photoInput').value='';renderQuickTags();renderPhotoPreviews();$('saveStatus').textContent='Your check-in is saved on this device.';openModal('checkinModal');}
function renderPhotoPreviews(){const wrap=$('photoPreview');wrap.innerHTML='';selectedPhotos.forEach((p,i)=>{const img=document.createElement('img');img.className='photo-thumb';img.src=p.data;img.alt=p.name||'Selected photo';img.title='Tap to remove';img.addEventListener('click',()=>{selectedPhotos.splice(i,1);renderPhotoPreviews();});wrap.append(img);});}
function fileToData(file){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve({name:file.name,data:r.result});r.onerror=reject;r.readAsDataURL(file);});}
async function saveCheckin(){const button=$('saveCheckinButton');button.disabled=true;button.textContent='Saving…';try{const photos=[...selectedPhotos];for(const f of $('photoInput').files)photos.push(await fileToData(f));const e={date:editingDate,rating:Number($('ratingSlider').value),tags:[...selectedTags],location:$('locationInput').value.trim(),notes:$('notesInput').value.trim(),photos,updatedAt:new Date().toISOString()};await saveEntry(e);if(authSession&&cloudSyncReady){try{await pushEntryToCloud(e);$('saveStatus').textContent='Saved on this device and synced to your account.';}catch(cloudErr){console.error(cloudErr);$('saveStatus').textContent='Saved on this device. Cloud sync will need another try.';}}closeModal('checkinModal');renderAll();}catch(err){$('saveStatus').textContent='Could not save this entry. Please try again.';console.error(err);}finally{button.disabled=false;button.textContent='Save check-in';}}
async function deleteEntry(key,sourceModal){
  const entry=entries[key];if(!entry)return;
  if(!window.confirm(`Delete your check-in for ${formatDate(parseDate(key))}? This cannot be undone.`))return;
  try{
    if(authSession&&supabaseClient){const {error}=await supabaseClient.from('entries').delete().eq('user_id',authSession.user.id).eq('entry_date',key);if(error)throw error;}
    if(authSession){await requestStore('readwrite',store=>store.delete(userStorageKey({date:key},authSession.user.id)),'accountEntries');}
    else{await requestStore('readwrite',store=>store.delete(key),STORE);}
    delete entries[key];
    if(sourceModal==='checkinModal')closeModal('checkinModal');
    closeModal('detailModal');renderAll();
  }catch(err){console.error('Entry deletion failed:',err);window.alert(`The entry could not be deleted. Nothing was removed locally. ${err.message||'Please try again.'}`);}
}
function openPhotoViewer(src,alt='Entry photo'){$('photoViewerImage').src=src;$('photoViewerImage').alt=alt;$('photoViewerCaption').textContent=alt==='Entry photo'?'':alt;openModal('photoViewerModal');}
function showDetail(key){const e=entries[key];if(!e)return;detailDate=key;$('detailDate').textContent=formatDate(parseDate(key));$('detailRating').textContent=e.rating;$('detailSwatch').style.background=ratingColor(e.rating);$('detailTags').innerHTML='';(e.tags||[]).forEach(tag=>{const b=document.createElement('span');b.className='tag-chip selected';b.textContent=tag;$('detailTags').append(b);});$('detailLocation').textContent=e.location?`Location · ${e.location}`:'';$('detailNotes').textContent=e.notes||'No notes added.';$('detailPhotos').innerHTML='';(e.photos||[]).forEach(p=>{const img=document.createElement('img');img.src=p.data;img.alt=p.name||'Entry photo';img.tabIndex=0;img.setAttribute('role','button');img.setAttribute('aria-label',`View ${img.alt}`);img.title='Tap to view';img.addEventListener('click',()=>openPhotoViewer(p.data,img.alt));img.addEventListener('keydown',ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();openPhotoViewer(p.data,img.alt);}});$('detailPhotos').append(img);});openModal('detailModal');}
function renderStatistics(){const values=Object.values(entries),ratings=values.map(e=>e.rating),avg=ratings.length?ratings.reduce((a,b)=>a+b,0)/ratings.length:null,now=new Date(),month=values.filter(e=>{const d=parseDate(e.date);return d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth();}).map(e=>e.rating);$('overallAverage').textContent=avg===null?'—':avg.toFixed(1);$('totalCheckins').textContent=values.length;$('monthAverage').textContent=month.length?(month.reduce((a,b)=>a+b,0)/month.length).toFixed(1):'—';const counts=Array(10).fill(0);ratings.forEach(r=>counts[r-1]++);const total=ratings.length;const dist=$('distribution');dist.innerHTML='';$('distributionBarsButton').classList.toggle('active',chartMode==='bars');$('distributionPieButton').classList.toggle('active',chartMode==='pie');if(chartMode==='bars'){dist.className='distribution';const labels=document.createElement('div');labels.className='distribution-labels';labels.innerHTML='<span>Ratings</span><span>Occurrences</span>';dist.append(labels);counts.forEach((c,i)=>{const row=document.createElement('div');row.className='distribution-row';row.innerHTML=`<span>${i+1}/10</span><div class="bar-track"><div class="bar-fill" style="width:${total?c/total*100:0}%;background:${ratingColor(i+1)}"></div></div><span>${c}</span>`;dist.append(row);});}else{dist.className='distribution pie-layout';const chart=document.createElement('div');chart.className='pie-chart';let cursor=0;const stops=[];counts.forEach((c,i)=>{const start=cursor;cursor+=total?c/total*100:0;stops.push(`${getComputedStyle(document.documentElement).getPropertyValue(`--rating-${i+1}`).trim()} ${start}% ${cursor}%`);});chart.style.background=total?`conic-gradient(${stops.join(',')})`:'var(--surface-soft)';dist.append(chart);const legend=document.createElement('div');legend.className='pie-legend';counts.forEach((c,i)=>{const line=document.createElement('span');line.innerHTML=`<i style="background:${ratingColor(i+1)}"></i>${i+1}/10 · ${c}`;legend.append(line);});dist.append(legend);}const tagCounts={};values.forEach(e=>(e.tags||[]).forEach(t=>tagCounts[t]=(tagCounts[t]||0)+1));const sorted=Object.entries(tagCounts).sort((a,b)=>b[1]-a[1]);const top=$('topTags');top.innerHTML='';if(!sorted.length){top.innerHTML='<p class="muted">Your tag patterns will appear here as you add check-ins.</p>';}else sorted.forEach(([tag,count])=>{const b=document.createElement('button');b.type='button';b.className='tag-stat'+(selectedStatsTag===tag?' active':'');b.textContent=tag;const strong=document.createElement('strong');strong.textContent=count;b.append(strong);b.addEventListener('click',()=>{selectedStatsTag=selectedStatsTag===tag?null:tag;renderStatistics();});top.append(b);});renderTagDetail();}
function renderTagDetail(){const panel=$('tagDetail');if(!selectedStatsTag||!Object.values(entries).some(e=>(e.tags||[]).includes(selectedStatsTag))){panel.hidden=true;return;}panel.hidden=false;const rows=Object.values(entries).filter(e=>(e.tags||[]).includes(selectedStatsTag)).sort((a,b)=>b.date.localeCompare(a.date)),avg=rows.reduce((s,e)=>s+e.rating,0)/rows.length;panel.innerHTML=`<div class="tag-detail-head"><h3>${escapeHtml(selectedStatsTag)}</h3><span class="tag-detail-summary">${rows.length} check-ins · average ${avg.toFixed(1)}/10</span></div><div class="tag-entry-list"></div>`;const list=panel.querySelector('.tag-entry-list');rows.forEach(e=>{const b=document.createElement('button');b.className='tag-entry';b.innerHTML=`<span>${formatDate(parseDate(e.date))}</span><span class="tag-entry-rating"><i style="background:${ratingColor(e.rating)}"></i>${e.rating}/10</span>`;b.addEventListener('click',()=>showDetail(e.date));list.append(b);});}

const sharePalettes={
 white:{bg:'#ffffff',panel:'#ffffff',text:'#252b3a',muted:'#788196',empty:'#f8f9fc',colors:['#e65d65','#ed795e','#f09255','#f4ad54','#e9c85c','#b9ce68','#82bd78','#60b7a1','#70b9dc','#6288d8']},
 blue:{bg:'#dceafa',panel:'#ffffff',text:'#252b3a',muted:'#788196',empty:'#f8f9fc',colors:['#e65d65','#ed795e','#f09255','#f4ad54','#e9c85c','#b9ce68','#82bd78','#60b7a1','#70b9dc','#6288d8']},
 green:{bg:'#dceee0',panel:'#ffffff',text:'#252b3a',muted:'#788196',empty:'#f8f9fc',colors:['#e65d65','#ed795e','#f09255','#f4ad54','#e9c85c','#b9ce68','#82bd78','#60b7a1','#70b9dc','#6288d8']},
 pink:{bg:'#f7dfe7',panel:'#ffffff',text:'#252b3a',muted:'#788196',empty:'#f8f9fc',colors:['#e65d65','#ed795e','#f09255','#f4ad54','#e9c85c','#b9ce68','#82bd78','#60b7a1','#70b9dc','#6288d8']},
 purple:{bg:'#e8def7',panel:'#ffffff',text:'#252b3a',muted:'#788196',empty:'#f8f9fc',colors:['#e65d65','#ed795e','#f09255','#f4ad54','#e9c85c','#b9ce68','#82bd78','#60b7a1','#70b9dc','#6288d8']},
 yellow:{bg:'#f7edc9',panel:'#ffffff',text:'#252b3a',muted:'#788196',empty:'#f8f9fc',colors:['#e65d65','#ed795e','#f09255','#f4ad54','#e9c85c','#b9ce68','#82bd78','#60b7a1','#70b9dc','#6288d8']}
};
let shareLayout='classic',sharePalette='white',shareStats=false,shareMood=true;
function shareYearData(){const y=pixelsYearValue,days=[];let logged=0;for(let d=1;d<=31;d++){const row=[];for(let m=0;m<12;m++){const dt=new Date(y,m,d);if(dt.getMonth()!==m){row.push(undefined);continue;}const e=entries[dateKey(dt)];if(e)logged++;row.push(e?Number(e.rating):null);}days.push(row);}return {y,days,logged};}
function roundedRect(ctx,x,y,w,h,r){ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();}
function renderSharePreview(){
 const c=$('sharePixelsPreview');if(!c)return;
 const ctx=c.getContext('2d'),base=sharePalettes[sharePalette],{y,days,logged}=shareYearData(),W=800,H=1000;
 const css=v=>getComputedStyle(document.body).getPropertyValue(v).trim();
 const p={...base,grid:base.text};
 const cellBorder=p.text;
 ctx.clearRect(0,0,W,H);ctx.fillStyle=p.bg;roundedRect(ctx,0,0,W,H,54);ctx.strokeStyle='rgba(37,43,58,.18)';ctx.lineWidth=2;ctx.beginPath();ctx.roundRect(2,2,W-4,H-4,52);ctx.stroke();
 ctx.fillStyle=p.text;ctx.textAlign='left';
 if(shareLayout==='classic'){
  ctx.font='700 34px Arial';ctx.fillText('My Year in Pixels',55,78);ctx.textAlign='right';ctx.font='800 54px Arial';ctx.fillText(y,745,82);
  const left=110,top=166,cw=43,ch=18,gx=9,gy=5;
  if(shareStats){const daysInYear=new Date(y,1,29).getMonth()===1?366:365;ctx.textAlign='center';ctx.font='600 19px Arial';ctx.fillStyle=p.muted;ctx.fillText(`${logged} / ${daysInYear} days`,400,116);}
  ctx.textAlign='center';ctx.font='700 24px Arial';ctx.fillStyle=p.text;'JFMAMJJASOND'.split('').forEach((m,i)=>ctx.fillText(m,left+i*(cw+gx)+cw/2,142));
  for(let d=1;d<=31;d++){
   ctx.textAlign='right';ctx.font='20px Arial';ctx.fillStyle=p.muted;ctx.fillText(d,left-22,top+(d-1)*(ch+gy)+15);
   for(let m=0;m<12;m++){
    if(days[d-1][m]===undefined)continue;
    const x=left+m*(cw+gx),yy=top+(d-1)*(ch+gy),rating=days[d-1][m];
    ctx.fillStyle=rating?p.colors[rating-1]:p.empty;ctx.beginPath();ctx.roundRect(x,yy,cw,ch,5);ctx.fill();
    ctx.strokeStyle='rgba(37,43,58,.24)';ctx.lineWidth=1;ctx.stroke();
   }
  }
 }else{
  ctx.font='700 27px Arial';ctx.fillText('Year in Pixels',55,72);ctx.font='800 64px Arial';ctx.fillText(y,55,138);
  if(shareStats){ctx.font='700 25px Arial';ctx.fillText(`${logged} days logged`,55,190);}
  const panelY=shareStats?220:178;ctx.fillStyle=p.panel;roundedRect(ctx,38,panelY,724,690,28);
  const left=160,top=panelY+62,dx=48,dy=19;ctx.fillStyle=p.text;ctx.textAlign='center';ctx.font='700 19px Arial';'JFMAMJJASOND'.split('').forEach((m,i)=>ctx.fillText(m,left+i*dx,top-18));
  for(let d=1;d<=31;d++){if(d===1||d%5===0){ctx.textAlign='right';ctx.font='18px Arial';ctx.fillStyle=p.muted;ctx.fillText(d,left-30,top+(d-1)*dy+7);}for(let m=0;m<12;m++){if(days[d-1][m]===undefined)continue;ctx.fillStyle=days[d-1][m]?p.colors[days[d-1][m]-1]:p.empty;ctx.beginPath();ctx.roundRect(left+m*dx-19,top+(d-1)*dy-8.5,38,17,4);ctx.fill();ctx.strokeStyle='rgba(37,43,58,.24)';ctx.lineWidth=1;ctx.stroke();}}
 }
 if(shareMood){const y0=shareLayout==='classic'?920:930;ctx.textAlign='center';ctx.font='700 20px Arial';ctx.fillStyle=p.text;ctx.fillText('1',210,y0+10);for(let r=0;r<10;r++){ctx.fillStyle=p.colors[r];roundedRect(ctx,235+r*34,y0-12,27,24,10);}ctx.fillStyle=p.text;ctx.fillText('10',590,y0+10);}

 ctx.fillStyle=p.text;ctx.textAlign='center';ctx.font='700 27px Arial';ctx.fillText('Dolve Daily',400,975);
}
function initShareComposer(){document.querySelectorAll('[data-layout]').forEach(b=>b.addEventListener('click',()=>{shareLayout=b.dataset.layout;document.querySelectorAll('[data-layout]').forEach(x=>{x.classList.toggle('active',x===b);x.setAttribute('aria-pressed',String(x===b));});renderSharePreview();}));document.querySelectorAll('[data-palette]').forEach(b=>b.addEventListener('click',()=>{sharePalette=b.dataset.palette;document.querySelectorAll('[data-palette]').forEach(x=>{x.classList.toggle('selected',x===b);x.setAttribute('aria-pressed',String(x===b));});renderSharePreview();}));document.querySelectorAll('[data-include]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.include==='stats')shareStats=!shareStats;else shareMood=!shareMood;b.classList.toggle('active',b.dataset.include==='stats'?shareStats:shareMood);b.setAttribute('aria-pressed',String(b.dataset.include==='stats'?shareStats:shareMood));renderSharePreview();}));$('sharePixelsButton').addEventListener('click',()=>{const c=document.createElement('canvas');c.width=1600;c.height=2000;c.getContext('2d').drawImage($('sharePixelsPreview'),0,0,1600,2000);const a=document.createElement('a');a.download=`year-in-pixels-${pixelsYearValue}.png`;a.href=c.toDataURL('image/png');a.click();});}

function renderAll(){fillCalendarFilter();renderCalendar();renderWeek();renderPixels();renderStatistics();const today=entries[dateKey(new Date())];$('checkinHeading').textContent=today?'Today is checked in':'How was today?';$('checkinSubheading').textContent=today?'You can edit today’s entry whenever you like.':'Take a second to capture how your day felt.';$('openCheckinButton').innerHTML=today?'Edit today’s check-in <span aria-hidden="true">✎</span>':'Check in today <span aria-hidden="true">＋</span>';}
function initializeApp(){initShareComposer();document.querySelectorAll('[data-password-toggle]').forEach(button=>{button.addEventListener('click',()=>{const input=$(button.dataset.passwordToggle);const show=input.type==='password';input.type=show?'text':'password';button.setAttribute('aria-pressed',String(show));button.setAttribute('aria-label',show?'Hide password':'Show password');button.title=show?'Hide password':'Show password';});});$('accountButton').addEventListener('click',()=>{setAccountSignupMode(false);updateAccountUI();setAccountMessage('');openModal('accountModal');});$('cancelSignUpButton').addEventListener('click',()=>{setAccountSignupMode(false);setAccountMessage('');});$('signInButton').addEventListener('click',()=>signInOrSignUp('signin'));$('signUpButton').addEventListener('click',()=>signInOrSignUp('signup'));$('syncEntriesButton').addEventListener('click',syncEntries);$('signOutButton').addEventListener('click',signOut);$('todayDate').textContent=new Date().toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'});document.querySelectorAll('.nav-button').forEach(b=>b.addEventListener('click',()=>setPage(b.dataset.page)));$('settingsButton').addEventListener('click',()=>{renderQuickTagSettings();openModal('settingsModal');});$('openCheckinButton').addEventListener('click',()=>openCheckin());$('nextMonth').addEventListener('click',()=>{visibleMonth=new Date(visibleMonth.getFullYear(),visibleMonth.getMonth()+1,1);fillCalendarFilter();renderCalendar();});$('previousMonth').addEventListener('click',()=>{visibleMonth=new Date(visibleMonth.getFullYear(),visibleMonth.getMonth()-1,1);fillCalendarFilter();renderCalendar();});$('calendarTagFilter').addEventListener('change',renderCalendar);$('previousWeek').addEventListener('click',()=>{weekOffset--;renderWeek();});$('nextWeek').addEventListener('click',()=>{weekOffset++;renderWeek();});$('previousPixelsYear').addEventListener('click',()=>{pixelsYearValue--;renderPixels();});$('nextPixelsYear').addEventListener('click',()=>{pixelsYearValue++;renderPixels();});$('exportPixels').addEventListener('click',()=>{openModal('sharePixelsModal');renderSharePreview();});$('ratingSlider').addEventListener('input',e=>$('ratingValue').textContent=e.target.value);$('showAllTags').addEventListener('click',()=>{const panel=$('allTagsPanel');panel.hidden=!panel.hidden;if(!panel.hidden){renderAllTags();$('checkinTagSearch').focus();}});$('checkinTagSearch').addEventListener('input',renderAllTags);$('photoInput').addEventListener('change',renderPhotoPreviews);$('saveCheckinButton').addEventListener('click',saveCheckin);$('editEntryButton').addEventListener('click',()=>{closeModal('detailModal');openCheckin(detailDate);});$('deleteDetailEntryButton').addEventListener('click',()=>deleteEntry(detailDate,'detailModal'));$('deleteEditingEntryButton').addEventListener('click',()=>deleteEntry(editingDate,'checkinModal'));$('themeSelect').addEventListener('change',e=>{settings.theme=e.target.value;saveSettings();});$('weekStartSelect').addEventListener('change',e=>{settings.weekStart=Number(e.target.value);saveSettings();});$('quickTagSearch').addEventListener('input',renderTagSearch);$('moreTagsButton').addEventListener('click',()=>{$('moreTagsButton').dataset.expanded=$('moreTagsButton').dataset.expanded==='true'?'false':'true';renderTagSearch();});$('addCustomTagButton').addEventListener('click',addCustomTag);$('customTagInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addCustomTag();}});$('resetQuickTags').addEventListener('click',()=>{settings.quickTags=[...DEFAULT_QUICK_TAGS];saveSettings();renderQuickTagSettings();});$('resetAppearance').addEventListener('click',()=>{settings={theme:'light',background:'white',weekStart:0,quickTags:[...DEFAULT_QUICK_TAGS],customTags:[]};saveSettings();renderQuickTagSettings();});$('distributionBarsButton').addEventListener('click',()=>{chartMode='bars';renderStatistics();});$('distributionPieButton').addEventListener('click',()=>{chartMode='pie';renderStatistics();});document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>closeModal(b.dataset.close)));document.querySelectorAll('.modal-backdrop').forEach(backdrop=>backdrop.addEventListener('click',e=>{if(e.target===backdrop)closeModal(backdrop.id);}));document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('.modal-backdrop:not([hidden])').forEach(m=>closeModal(m.id));});}
async function init(){try{db=await openDatabase();}catch(err){console.error(err);alert('This browser could not open local storage. Please try a current version of Chrome or Edge.');}setupBackgroundChoices();loadSettings();initSupabase();initializeApp();await refreshAuthSession();renderQuickTagSettings();renderAll();}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
