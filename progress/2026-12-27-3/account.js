// Account, favourites and rating UI. Uses window.backend (backend.js) and window.FYP (script.js).
(function(){
  "use strict";
  const $ = id => document.getElementById(id);
  const api = window.backend;
  const FYP = window.FYP;
  let user = null;
  let favs = new Set();
  let pendingFav = null;        // heart pressed while signed out: saved right after sign-in
  let mode = 'in';              // 'in' | 'up'
  let score = 0;
  let ratedFrame = null;        // frame the rating box is currently showing
  const rated = new Map();      // frames already rated in this scan -> what was saved, so it can be changed
  let editing = false;          // true while changing a saved rating
  let ratedScan = '';           // a new scan may be a new person, so it starts with fresh ratings and an unticked box
  const busy = new Set();       // frames whose heart is being saved

  function explain(e){
    const code = e && e.code, msg = (e && e.message) || '';
    if(code === 'PGRST205' || code === '42P01') return 'The database tables have not been created yet.';
    if(code === '42501') return 'The database refused this. Check its access rules.';
    if(code === 'invalid_credentials') return 'Wrong email or password.';
    if(code === 'user_already_exists') return 'That email already has an account. Sign in instead.';
    if(code === 'email_not_confirmed') return 'This email has not been confirmed yet.';
    if(/fetch|network/i.test(msg)) return 'Could not reach the server. Check your internet connection.';
    return msg || 'Something went wrong. Please try again.';
  }
  let toastTimer;
  function toast(text){
    $('toast').textContent = text;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(()=>{ $('toast').hidden = true; }, 4000);
  }

  // ---------- header ----------
  function renderHeader(){
    $('acctBtn').textContent = user ? 'Sign out' : 'Sign in';
    $('acctBtn').title = user ? 'Signed in as '+user.email : '';
    $('favBtn').textContent = '\u2665 Favourites'+(user ? ' ('+favs.size+')' : '');
  }

  // ---------- hearts ----------
  function paintHeart(b){
    const id = b.getAttribute('data-fav'), on = favs.has(id), f = FYP.frames.find(x => x.id === id);
    b.textContent = on ? '\u2665' : '\u2661';
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', 'Favourite '+(f ? f.name : id));
    b.title = on ? 'Remove from favourites' : 'Save to favourites';
    b.disabled = busy.has(id);
  }
  function heart(id){
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'heart'; b.setAttribute('data-fav', id);
    b.addEventListener('click', e=>{ e.stopPropagation(); toggleFav(b.getAttribute('data-fav')); });
    paintHeart(b);
    return b;
  }
  function refresh(){
    document.querySelectorAll('#recList .rec-card').forEach(card=>{
      if(!card.querySelector('.heart')) card.querySelector('.rec-side').insertBefore(heart(card.getAttribute('data-id')), card.querySelector('.rec-try'));
    });
    const cur = FYP.currentFrame();
    const slot = $('tryHeart');
    if(!cur) slot.innerHTML = '';
    else if(!slot.firstChild) slot.appendChild(heart(cur.id));
    else slot.firstChild.setAttribute('data-fav', cur.id);
    document.querySelectorAll('.heart').forEach(paintHeart);
    renderHeader();
    if($('favDialog').open) renderFavList();
    renderRating(cur);
  }
  async function toggleFav(id){
    if(!user){ pendingFav = id; openAuth('Sign in to save this frame.'); return; }
    if(busy.has(id)) return;
    const owner = user.id, add = !favs.has(id);
    busy.add(id);
    add ? favs.add(id) : favs.delete(id);
    refresh();
    try{
      await (add ? api.addFavourite(id) : api.removeFavourite(id));
    }catch(e){
      if(user && user.id === owner) add ? favs.delete(id) : favs.add(id);      // put it back: it was not saved
      toast(explain(e));
    }
    busy.delete(id);
    refresh();
  }

  // ---------- favourites list ----------
  function renderFavList(){
    const list = $('favList'), canTry = FYP.hasResults();
    list.innerHTML = '';
    const saved = FYP.frames.filter(f => favs.has(f.id));
    saved.forEach(f=>{
      const row = document.createElement('div');
      row.className = 'fav-row';
      row.innerHTML = '<div><strong></strong><span></span></div>';
      row.querySelector('strong').textContent = f.name;
      row.querySelector('span').textContent = '$'+f.price;
      if(canTry){
        const t = document.createElement('button');
        t.type = 'button'; t.className = 'btn'; t.textContent = 'Try on';
        t.addEventListener('click', ()=>{ $('favDialog').close(); FYP.tryFrame(f.id); });
        row.appendChild(t);
      }
      row.appendChild(heart(f.id));
      list.appendChild(row);
    });
    $('favNote').textContent = !saved.length ? 'No favourites yet. Tap the heart on a frame to save it.'
      : canTry ? '' : 'Scan your face or upload a photo to try these on.';
  }

  // ---------- sign in / create account ----------
  function setMode(m){
    mode = m;
    $('authTitle').textContent = m === 'in' ? 'Sign in' : 'Create an account';
    $('authSubmit').textContent = m === 'in' ? 'Sign in' : 'Create account';
    $('authSwitch').textContent = m === 'in' ? 'New here? Create an account' : 'Already have an account? Sign in';
    $('authPass').autocomplete = m === 'in' ? 'current-password' : 'new-password';
    $('authErr').textContent = '';
  }
  function openAuth(note){
    setMode('in');
    $('authNote').textContent = note || 'Sign in to see your favourites on any device.';
    $('authDialog').showModal();
  }
  $('authSwitch').addEventListener('click', ()=> setMode(mode === 'in' ? 'up' : 'in'));
  $('authDialog').addEventListener('close', ()=>{ $('authPass').value = ''; if(!user) pendingFav = null; });
  $('authForm').addEventListener('submit', async e=>{
    e.preventDefault();
    $('authErr').textContent = '';
    $('authSubmit').disabled = true;
    try{
      const email = $('authEmail').value.trim(), pass = $('authPass').value;
      const r = await (mode === 'in' ? api.signIn(email, pass) : api.signUp(email, pass));
      if(r.session){ await setUser(r.session.user); $('authDialog').close(); }
      else $('authErr').textContent = 'Account created. Open the link in your email, then sign in.';
    }catch(err){ $('authErr').textContent = explain(err); }
    $('authSubmit').disabled = false;
  });
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', ()=> b.closest('dialog').close()));

  async function setUser(u){
    if((u && u.id) === (user && user.id)) return;
    user = u;
    favs = new Set();
    refresh();
    if(!u){ if($('favDialog').open) $('favDialog').close(); return; }
    const want = pendingFav; pendingFav = null;
    try{
      const ids = await api.getFavourites();
      if(!user || user.id !== u.id) return;       // signed out or switched account meanwhile
      ids.forEach(id => favs.add(id));
    }catch(e){ toast(explain(e)); }
    refresh();
    if(want && !favs.has(want)) toggleFav(want);
  }

  $('acctBtn').addEventListener('click', async ()=>{
    if(!user){ openAuth(); return; }
    try{ await api.signOut(); await setUser(null); toast('Signed out.'); }catch(e){ toast(explain(e)); }
  });
  $('favBtn').addEventListener('click', ()=>{
    if(!user){ openAuth(); return; }
    renderFavList();
    $('favDialog').showModal();
  });

  // ---------- rating ----------
  function paintStars(){
    document.querySelectorAll('#rateStars button').forEach((b,i)=>{
      b.textContent = i < score ? '\u2605' : '\u2606';
      b.setAttribute('aria-pressed', String(i+1 === score));
    });
    $('rateSend').disabled = !score;
  }
  function renderRating(cur){
    if(ratedScan !== FYP.scanId()){
      ratedScan = FYP.scanId(); rated.clear(); ratedFrame = null;
      $('rateShare').checked = false;
    }
    $('rateBox').hidden = !cur;
    if(!cur) { ratedFrame = null; return; }
    if(ratedFrame !== cur.id){
      ratedFrame = cur.id; score = 0; editing = false;
      $('rateComment').value = ''; $('rateMsg').textContent = '';
      paintStars();
    }
    $('rateTitle').textContent = 'Rate '+cur.name;
    const saved = rated.get(cur.id);
    $('rateForm').hidden = !!saved && !editing;
    $('rateSend').textContent = editing ? 'Update rating' : 'Send rating';
    $('rateCancel').hidden = !editing;
    $('rateEdit').hidden = !saved || editing || !saved.canEdit;
    if(saved && !editing) $('rateMsg').textContent = 'You gave this '+saved.score+' out of 5. '+saved.msg;
  }
  $('rateEdit').addEventListener('click', ()=>{
    const saved = rated.get(ratedFrame);
    if(!saved) return;
    editing = true; score = saved.score;
    $('rateComment').value = saved.comment; $('rateMsg').textContent = '';
    paintStars(); refresh();
    $('rateStars').children[score-1].focus();
  });
  $('rateCancel').addEventListener('click', ()=>{ editing = false; refresh(); $('rateEdit').focus(); });
  for(let i=1;i<=5;i++){
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('aria-label', i+' out of 5');
    b.addEventListener('click', ()=>{ score = i; paintStars(); });
    $('rateStars').appendChild(b);
  }
  $('rateForm').addEventListener('submit', async e=>{
    e.preventDefault();
    const id = ratedFrame;
    if(!id || !score) return;
    const scan = ratedScan, before = rated.get(id), given = score, comment = $('rateComment').value.trim();
    const key = before ? before.key : Date.now().toString(36)+'-'+Math.random().toString(36).slice(2, 10);
    const revision = before ? before.revision + 1 : 1;
    $('rateSend').disabled = $('rateCancel').disabled = true;
    $('rateMsg').textContent = '';
    try{
      const context = $('rateShare').checked ? FYP.ratingContext(id) : null;
      const missing = await api.rate({ id, score:given, comment, context, key, revision });
      if(ratedScan === scan){
        rated.set(id, { score:given, comment, key, revision,
          canEdit: !missing.includes('rating_key') && !missing.includes('revision'),
          msg: missing.includes('context') ? 'Your rating was saved, but not your scan results: the database is not set up for them yet.'
             : before ? 'Your new rating was saved.' : 'Thanks, your rating was saved.' });
        if(ratedFrame === id) editing = false;
      }
    }catch(err){ if(ratedFrame === id) $('rateMsg').textContent = explain(err); }
    $('rateSend').disabled = !score; $('rateCancel').disabled = false;
    refresh();
  });

  // ---------- start ----------
  if(!api){                                       // library blocked: the rest of the site still works
    $('acctBar').hidden = true;
    return;
  }
  document.addEventListener('fyp:frames', refresh);
  document.addEventListener('fyp:results', refresh);
  paintStars();
  refresh();
  api.onUser(setUser);
})();
