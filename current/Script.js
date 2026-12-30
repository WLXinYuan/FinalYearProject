(function(){
  "use strict";

  // ---------- state ----------
  const state = {
    source: null,        // 'camera' | 'upload'
    photoCanvas: null,    // offscreen canvas holding the working (possibly cropped) image, FULL resolution
    points: {},            // calibration points, in FULL-RESOLUTION photoCanvas coordinates
    pointOrder: [
      {key:'hairline', text:'the top of your forehead / hairline'},
      {key:'templeL',  text:'your LEFT temple (forehead edge, left side of frame)'},
      {key:'templeR',  text:'your RIGHT temple (forehead edge, right side of frame)'},
      {key:'cheekL',   text:'the widest point of your LEFT cheekbone'},
      {key:'cheekR',   text:'the widest point of your RIGHT cheekbone'},
      {key:'jawL',     text:'your LEFT jaw corner'},
      {key:'jawR',     text:'your RIGHT jaw corner'},
      {key:'chin',     text:'the bottom-center of your chin'},
      {key:'eyeL',     text:'the center of your LEFT eye (left side of frame)'},
      {key:'eyeR',     text:'the center of your RIGHT eye (right side of frame)'}
    ],
    metrics: null,
    asym: null,
    ranked: null,         // ranked frame list (see rankFrames)
    prefGoal: null,       // 'Classic' | 'Bold' | 'Minimal' | 'Trendy' | null
    prefMaxPrice: null,   // number | null
    scanSamples: null,    // per-frame point sets from an auto scan (for averaging / uncertainty)
    shape: null,
    selectedStyle: null,
    selectedColor: '#1b1b1b',
    stream: null,
    calScale: 1,
    previewScale: 1,
    userPDmm: null,
    scanPDmm: null,        // PD in mm measured from the iris during an auto scan
    scanLight: null,       // main lighting problem during an auto scan: 'dark' | 'glare' | 'backlit' | 'uneven' | null
    crop: null,          // {x,y,w,h} in crop-display pixel coords
    cropNaturalW: 0,
    cropNaturalH: 0
  };

  const FRAME_COLORS = ['#1b1b1b', '#6b4226', '#c9a24b', '#e7e3da', '#2b3a55', '#8a9096', '#5c7a63', '#7a2c3c'];
  const STYLES = ['Round','Square','Cat-Eye','Aviator','Oval','Browline'];

  const RECS = {
    'Round':    {frames:['Square','Browline'], note:'Adds structure and makes the face look longer/thinner, balancing soft curves.'},
    'Oval':     {frames:['Round','Cat-Eye','Square','Aviator','Oval','Browline'], note:'Naturally balanced proportions suit the widest range of styles — almost anything works.'},
    'Square':   {frames:['Round','Oval','Cat-Eye','Browline'], note:'Softens strong jawlines and angular features.'},
    'Heart':    {frames:['Cat-Eye','Oval','Square','Browline'], note:'Balances a wider forehead with a narrower chin.'},
    'Diamond':  {frames:['Cat-Eye','Oval'], note:'Emphasizes cheekbones and softens a narrow forehead/chin — look for frames that sweep up or sit slightly wider than your cheekbones.'},
    'Oblong':   {frames:['Browline','Oval','Square'], note:'Adds width/depth to counter a longer face.'},
    'Triangle': {frames:['Browline','Cat-Eye','Aviator'], note:'Top-heavy frames help balance a wider jawline. (Not covered by the cited research — a general heuristic.)'}
  };
  const STYLE_ALIAS = {};
  function resolveStyleName(name){ return STYLE_ALIAS[name] || name; }

  // ---------- generic helpers ----------
  function clamp(v,min,max){ return Math.max(min, Math.min(max, v)); }

  // Sizes a canvas so its CSS pixel size exactly equals its intrinsic pixel size,
  // fit (never cropped) within the given container's width and a max height.
  // Returns the scale factor from natural image pixels -> this canvas's pixels.
  function sizeCanvasToFit(canvas, naturalW, naturalH, containerEl, maxHCap){
    const avail = (containerEl && containerEl.clientWidth) ? containerEl.clientWidth : Math.min(900, naturalW);
    const maxH = Math.min(maxHCap, Math.max(220, Math.floor(window.innerHeight*0.62)));
    let scale = Math.min(avail/naturalW, maxH/naturalH);
    if(!isFinite(scale) || scale <= 0) scale = 1;
    scale = Math.min(scale, 3); // don't blow up tiny images too much
    const w = Math.max(1, Math.round(naturalW*scale));
    const h = Math.max(1, Math.round(naturalH*scale));
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = w+'px';
    canvas.style.height = h+'px';
    return {scale, w, h};
  }

  // Converts a pointer/touch event to canvas-pixel coordinates, accounting for
  // any residual mismatch between the canvas's CSS box and its pixel buffer.
  function getCanvasPoint(e, canvas){
    const rect = canvas.getBoundingClientRect();
    const clientX = (e.touches && e.touches[0]) ? e.touches[0].clientX : e.clientX;
    const clientY = (e.touches && e.touches[0]) ? e.touches[0].clientY : e.clientY;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return { x: (clientX-rect.left)*scaleX, y: (clientY-rect.top)*scaleY };
  }

  // ---------- screen helpers ----------
  const screens = ['start','capture','crop','calibrate','results'];
  let currentScreen = 'start';
  function showScreen(name, stageNum, stageLabel){
    if(currentScreen === 'results' && name !== 'results') stopCamera();   // also ends live try-on
    currentScreen = name;
    screens.forEach(s=>{
      document.getElementById('screen-'+s).style.display = (s===name)?'':'none';
    });
    document.getElementById('stageBadge').textContent = stageLabel;
    for(let i=1;i<=4;i++){
      document.getElementById('seg'+i).style.width = (i<=stageNum) ? '100%' : '0%';
    }
  }

  // ---------- START screen ----------
  const fileInput = document.getElementById('fileInput');
  const uploadCard = document.getElementById('choiceUpload');
  document.getElementById('choiceCamera').addEventListener('click', startCamera);

  function loadImageFile(f){
    if(!f || !f.type || f.type.indexOf('image/') !== 0){
      document.getElementById('startErr').innerHTML =
        '<div class="err-msg">That did not look like an image file. Please choose a JPG, PNG, or WEBP photo.</div>';
      return;
    }
    document.getElementById('startErr').innerHTML = '';
    const reader = new FileReader();
    reader.onerror = ()=>{
      document.getElementById('startErr').innerHTML =
        '<div class="err-msg">Could not read that file. Try a different photo, or a smaller file size.</div>';
    };
    reader.onload = (ev)=>{
      const img = new Image();
      img.onload = ()=>{
        state.source = 'upload';
        preparePhotoCanvas(img, img.naturalWidth, img.naturalHeight, false);
        goToCrop();
      };
      img.onerror = ()=>{
        document.getElementById('startErr').innerHTML =
          '<div class="err-msg">The image data loaded but could not be decoded. Try re-saving the photo as a JPG and uploading again.</div>';
      };
      img.src = ev.target.result; // data: URI — avoids blob: URL restrictions in sandboxed previews
    };
    reader.readAsDataURL(f);
  }

  fileInput.addEventListener('change', (e)=>{
    loadImageFile(e.target.files[0]);
  });

  ['dragenter','dragover'].forEach(evt=>{
    uploadCard.addEventListener(evt, (e)=>{ e.preventDefault(); e.stopPropagation(); uploadCard.style.borderColor = '#7f5224'; });
  });
  ['dragleave','drop'].forEach(evt=>{
    uploadCard.addEventListener(evt, (e)=>{ e.preventDefault(); e.stopPropagation(); uploadCard.style.borderColor = ''; });
  });
  uploadCard.addEventListener('drop', (e)=>{
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if(f) loadImageFile(f);
  });

  document.addEventListener('paste', (e)=>{
    if(document.getElementById('screen-start').style.display === 'none') return;
    const items = e.clipboardData && e.clipboardData.items;
    if(!items) return;
    for(const item of items){
      if(item.type && item.type.indexOf('image/') === 0){
        loadImageFile(item.getAsFile());
        break;
      }
    }
  });

  async function startCamera(){
    document.getElementById('startErr').innerHTML = '';
    try{
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode:'user' }, audio:false });
      state.stream = stream;
      const video = document.getElementById('video');
      video.srcObject = stream;
      state.source = 'camera';
      showScreen('capture', 1, 'STAGE 01 / SCAN');
      document.dispatchEvent(new Event('scan:start'));
    }catch(err){
      document.getElementById('startErr').innerHTML =
        '<div class="err-msg">Camera access was blocked or unavailable in this window (' + (err.message||err.name) + ').<br>Use "Upload a photo" instead — it works the same way from there on.</div>';
    }
  }

  document.getElementById('btnBackToStart').addEventListener('click', ()=>{
    stopCamera();
    showScreen('start', 1, 'STAGE 01 / INPUT');
  });

  function stopCamera(){
    stopLive();
    document.dispatchEvent(new Event('scan:stop'));
    if(state.stream){
      state.stream.getTracks().forEach(t=>t.stop());
      state.stream = null;
    }
  }

  document.getElementById('btnCapture').addEventListener('click', ()=>{
    const video = document.getElementById('video');
    const w = video.videoWidth, h = video.videoHeight;
    if(!w || !h) return;
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d');
    ctx.translate(w,0); ctx.scale(-1,1); // mirror to match the preview the user saw
    ctx.drawImage(video, 0,0,w,h);
    state.photoCanvas = off;
    stopCamera();
    goToCrop();
  });

  function preparePhotoCanvas(img, w, h, mirror){
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d');
    if(mirror){ ctx.translate(w,0); ctx.scale(-1,1); }
    ctx.drawImage(img, 0,0,w,h);
    state.photoCanvas = off;
  }

  // ---------- CROP screen ----------
  const cropCanvas = document.getElementById('cropCanvas');
  let cropDrag = null;

  function goToCrop(){
    showScreen('crop', 2, 'STAGE 02 / CROP');
    setupCropCanvas();
  }

  function setupCropCanvas(){
    const stageEl = document.getElementById('cropStage');
    const naturalW = state.photoCanvas.width, naturalH = state.photoCanvas.height;
    const fit = sizeCanvasToFit(cropCanvas, naturalW, naturalH, stageEl, 640);
    state.cropScale = fit.scale;
    state.cropNaturalW = naturalW;
    state.cropNaturalH = naturalH;
    const w = fit.w, h = fit.h;
    const cw = Math.round(w*0.62);
    const ch = Math.round(h*0.8);
    state.crop = {
      x: Math.round((w-cw)/2),
      y: Math.round((h-ch)/2),
      w: cw, h: ch
    };
    drawCrop();
  }

  function drawCrop(){
    const ctx = cropCanvas.getContext('2d');
    const w = cropCanvas.width, h = cropCanvas.height;
    const c = state.crop;
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(state.photoCanvas, 0,0,w,h);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0,0,w,h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(c.x, c.y, c.w, c.h);
    ctx.clip();
    ctx.drawImage(state.photoCanvas, 0,0,w,h); // re-paint bright image inside the crop box only
    ctx.restore();
    ctx.strokeStyle = '#c8935a';
    ctx.lineWidth = 2;
    ctx.strokeRect(c.x+1, c.y+1, c.w-2, c.h-2);
    const hs = 12;
    [[c.x,c.y],[c.x+c.w,c.y],[c.x,c.y+c.h],[c.x+c.w,c.y+c.h]].forEach(([hx,hy])=>{
      ctx.fillStyle = '#c8935a';
      ctx.fillRect(hx-hs/2, hy-hs/2, hs, hs);
    });
  }

  function hitTestCropHandle(pt, c){
    const hs = 16;
    const corners = { tl:{x:c.x,y:c.y}, tr:{x:c.x+c.w,y:c.y}, bl:{x:c.x,y:c.y+c.h}, br:{x:c.x+c.w,y:c.y+c.h} };
    for(const key in corners){
      const p = corners[key];
      if(Math.abs(pt.x-p.x) <= hs && Math.abs(pt.y-p.y) <= hs) return key;
    }
    return null;
  }
  function isInsideCrop(pt, c){
    return pt.x >= c.x && pt.x <= c.x+c.w && pt.y >= c.y && pt.y <= c.y+c.h;
  }

  function onCropDown(e){
    const pt = getCanvasPoint(e, cropCanvas);
    const corner = hitTestCropHandle(pt, state.crop);
    if(corner){
      e.preventDefault();
      cropDrag = { mode:'resize', corner, start: pt, orig: Object.assign({}, state.crop) };
    } else if(isInsideCrop(pt, state.crop)){
      e.preventDefault();
      cropDrag = { mode:'move', start: pt, orig: Object.assign({}, state.crop) };
    }
  }
  function onCropMove(e){
    if(!cropDrag) return;
    e.preventDefault();
    const pt = getCanvasPoint(e, cropCanvas);
    const dx = pt.x - cropDrag.start.x, dy = pt.y - cropDrag.start.y;
    const cw = cropCanvas.width, ch = cropCanvas.height;
    const min = 40;
    let {x,y,w,h} = cropDrag.orig;
    if(cropDrag.mode === 'move'){
      x = clamp(x+dx, 0, cw-w);
      y = clamp(y+dy, 0, ch-h);
    } else {
      if(cropDrag.corner === 'tl'){
        const nx = clamp(x+dx, 0, x+w-min), ny = clamp(y+dy, 0, y+h-min);
        w = x+w-nx; h = y+h-ny; x = nx; y = ny;
      } else if(cropDrag.corner === 'tr'){
        const ny = clamp(y+dy, 0, y+h-min), nw = clamp(w+dx, min, cw-x);
        h = y+h-ny; y = ny; w = nw;
      } else if(cropDrag.corner === 'bl'){
        const nx = clamp(x+dx, 0, x+w-min), nh = clamp(h+dy, min, ch-y);
        w = x+w-nx; x = nx; h = nh;
      } else if(cropDrag.corner === 'br'){
        w = clamp(w+dx, min, cw-x);
        h = clamp(h+dy, min, ch-y);
      }
    }
    state.crop = {x,y,w,h};
    drawCrop();
  }
  function onCropUp(){ cropDrag = null; }

  cropCanvas.addEventListener('mousedown', onCropDown);
  window.addEventListener('mousemove', onCropMove);
  window.addEventListener('mouseup', onCropUp);
  cropCanvas.addEventListener('touchstart', onCropDown, {passive:false});
  window.addEventListener('touchmove', onCropMove, {passive:false});
  window.addEventListener('touchend', onCropUp);

  document.getElementById('btnConfirmCrop').addEventListener('click', ()=>{
    const inv = state.cropNaturalW / cropCanvas.width;
    const c = state.crop;
    const sx = Math.round(c.x*inv), sy = Math.round(c.y*inv);
    const sw = Math.max(1, Math.round(c.w*inv)), sh = Math.max(1, Math.round(c.h*inv));
    const off = document.createElement('canvas');
    off.width = sw; off.height = sh;
    off.getContext('2d').drawImage(state.photoCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    state.photoCanvas = off;
    goToCalibrate();
  });
  document.getElementById('btnSkipCrop').addEventListener('click', goToCalibrate);
  document.getElementById('btnBackFromCrop').addEventListener('click', ()=>{
    stopCamera();
    showScreen('start', 1, 'STAGE 01 / INPUT');
  });

  // ---------- CALIBRATE screen ----------
  let calIndex = 0;
  function goToCalibrate(){
    state.points = {};
    state.scanSamples = null;      // hand-placed points have no per-frame data
    state.scanLight = null;        // no lighting check for photos / manual points
    calIndex = 0;
    showScreen('calibrate', 3, 'STAGE 03 / CALIBRATE');
    setupCalCanvas();
    updateCalHint();
  }

  function setupCalCanvas(){
    const canvas = document.getElementById('calCanvas');
    const stageEl = document.getElementById('calStage');
    const fit = sizeCanvasToFit(canvas, state.photoCanvas.width, state.photoCanvas.height, stageEl, 640);
    state.calScale = fit.scale;
    drawCalBase();
  }

  function drawCalBase(){
    const canvas = document.getElementById('calCanvas');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(state.photoCanvas, 0, 0, canvas.width, canvas.height);
    const order = state.pointOrder;
    let prev = null;
    for(let i=0;i<order.length;i++){
      const p = state.points[order[i].key];
      if(!p) break;
      const dx = p.x*state.calScale, dy = p.y*state.calScale;
      ctx.beginPath();
      ctx.arc(dx, dy, Math.max(4, canvas.width*0.008+3), 0, Math.PI*2);
      ctx.fillStyle = '#c8935a';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#10151a';
      ctx.stroke();
      ctx.font = Math.max(12, canvas.width*0.022)+'px monospace';
      ctx.fillStyle = '#eef0ea';
      ctx.fillText(String(i+1), dx+8, dy-8);
      if(prev){
        ctx.beginPath();
        ctx.setLineDash([4,4]);
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(dx, dy);
        ctx.strokeStyle = 'rgba(200,147,90,0.5)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      prev = {x:dx, y:dy};
    }
  }

  function updateCalHint(){
    const hint = document.getElementById('calHint');
    if(calIndex >= state.pointOrder.length){
      hint.innerHTML = 'All points marked — computing your reading…';
      return;
    }
    const item = state.pointOrder[calIndex];
    hint.innerHTML = 'Point <b>'+(calIndex+1)+' / '+state.pointOrder.length+'</b>: click '+item.text;
  }

  document.getElementById('calCanvas').addEventListener('click', (e)=>{
    if(calIndex >= state.pointOrder.length) return;
    const canvas = document.getElementById('calCanvas');
    const pt = getCanvasPoint(e, canvas);
    const fx = pt.x / state.calScale, fy = pt.y / state.calScale; // store in full-res photo coordinates
    const key = state.pointOrder[calIndex].key;
    state.points[key] = {x:fx, y:fy};
    calIndex++;
    drawCalBase();
    updateCalHint();
    if(calIndex >= state.pointOrder.length){
      setTimeout(computeAndShowResults, 350);
    }
  });

  document.getElementById('btnUndo').addEventListener('click', ()=>{
    if(calIndex === 0) return;
    calIndex--;
    delete state.points[state.pointOrder[calIndex].key];
    drawCalBase();
    updateCalHint();
  });

  document.getElementById('btnRestartCal').addEventListener('click', ()=>{
    stopCamera();
    showScreen('start', 1, 'STAGE 01 / INPUT');
  });

  // ---------- metrics + classification ----------
  function dist(a,b){ return Math.hypot(a.x-b.x, a.y-b.y); }

  function computeMetrics(pts){
    return {
      faceLength: dist(pts.hairline, pts.chin),
      foreheadWidth: dist(pts.templeL, pts.templeR),
      cheekboneWidth: dist(pts.cheekL, pts.cheekR),
      jawWidth: dist(pts.jawL, pts.jawR),
      ipd: dist(pts.eyeL, pts.eyeR)
    };
  }

  function classifyShape(m){
    const ratioLW = m.faceLength / m.cheekboneWidth;
    const jawToCheek = m.jawWidth / m.cheekboneWidth;
    const foreheadToCheek = m.foreheadWidth / m.cheekboneWidth;

    if (foreheadToCheek > 1.08 && jawToCheek < 0.88) return 'Heart';
    // Scanner landmarks put the forehead points (temples) narrower than a real forehead, so forehead/cheekbone rarely
    // passes 1.08. Second route to Heart: forehead about as wide as the cheekbones and the jaw clearly narrower than the forehead.
    // The 0.95 and 0.78 limits are my own, tuned on one scan (0.98 / 0.745), not from a paper, so treat them as provisional.
    if (foreheadToCheek >= 0.95 && m.jawWidth / m.foreheadWidth <= 0.78) return 'Heart';
    if (foreheadToCheek < 0.90 && jawToCheek < 0.90) return 'Diamond';
    if (jawToCheek > 1.05 && foreheadToCheek < 0.95) return 'Triangle';
    // Oblong vs Oval (same idea as the Omni face-shape calculator, which the Omni page itself describes only in words):
    // both are longer than wide, but Oblong has the jaw about as wide as the forehead (a "rectangle"), while Oval has
    // a jaw narrower than the forehead (it tapers). The 0.90 cut-off for "about as wide" is my assumption, not from a source.
    const jawToForehead = m.jawWidth / m.foreheadWidth;
    if (ratioLW > 1.35 && jawToForehead >= 0.90) return 'Oblong';
    if (jawToCheek > 0.93 && foreheadToCheek > 0.93 && ratioLW < 1.15) return 'Square';
    // Round upper length raised from 1.05 to 1.18 to match the lightweight landmark paper (Round ~1.00-1.18, same landmarks).
    if (ratioLW < 1.18 && jawToCheek < 0.93) return 'Round';
    return 'Oval';
  }

  // ---------- asymmetry ----------
  // Pose-tolerant: all points are measured relative to the chin->hairline midline,
  // so in-plane head roll cancels out. Sides are "left/right of the photo", matching the click prompts.
  function computeAsymmetry(pts){
    let c, ux, uy;
    if(pts.mid){                          // camera scan: line fitted through the nose/forehead landmarks
      c = { x: pts.mid.x, y: pts.mid.y }; ux = pts.mid.dx; uy = pts.mid.dy;
    } else {                              // manual points: chin -> hairline
      c = pts.chin;
      ux = pts.hairline.x - c.x; uy = pts.hairline.y - c.y;
      const len = Math.hypot(ux, uy) || 1;
      ux /= len; uy /= len;               // unit vector pointing "up" the face
    }
    const vx = -uy, vy = ux;              // perpendicular, pointing to the photo's right
    const along  = p => (p.x-c.x)*ux + (p.y-c.y)*uy;   // height above chin
    const across = p => (p.x-c.x)*vx + (p.y-c.y)*vy;   // offset from midline (+ = photo right)

    const faceW = dist(pts.cheekL, pts.cheekR) || 1;
    const pairs = [
      ['Eyes',        pts.eyeL,    pts.eyeR],
      ['Temples',     pts.templeL, pts.templeR],
      ['Cheekbones',  pts.cheekL,  pts.cheekR],
      ['Jaw corners', pts.jawL,    pts.jawR]
    ];

    const rows = pairs.map(([name, L, R])=>{
      const heightPct = (along(R) - along(L)) / faceW * 100;            // + = right of photo sits higher
      const halfL = -across(L), halfR = across(R);
      const widthRaw  = (halfR - halfL) / ((halfL + halfR) || 1) * 100; // + = right half is wider
      return { name, heightPct, widthRaw };
    });

    // Head turn (yaw) makes every pair look wider on the same side by a similar amount; real
    // asymmetry doesn't. So take the median shift across the 4 pairs as "head turn", subtract it,
    // and treat only what is left as asymmetry.
    const sorted = rows.map(r => r.widthRaw).sort((a,b) => a-b);
    const turnPct = (sorted[1] + sorted[2]) / 2;
    rows.forEach(r => { r.widthPct = r.widthRaw - turnPct; });
    const turned = Math.abs(turnPct) >= 5;   // hypothesis threshold; tune with real data

    // Use the LARGEST single difference, not the average: one clearly uneven feature (e.g. one eye
    // lower) must not get diluted by three level ones.
    const heightScore = Math.max(...rows.map(r=>Math.abs(r.heightPct)));
    const widthScore  = Math.max(...rows.map(r=>Math.abs(r.widthPct)));

    // Thresholds are design hypotheses (click noise is ~1-2%); tune them against real data.
    // Width is held to a looser bar because head yaw also shifts it and 2D can't correct yaw.
    const grade = (v, lo, hi) => v < lo ? 0 : v < hi ? 1 : 2;
    const g = Math.max(grade(heightScore, 3, 6), grade(widthScore, 5, 10));
    const level = ['Minimal', 'Slight', 'Noticeable'][g];

    return { rows, heightScore, widthScore, level, grade: g, turnPct, turned };
  }

  // Runs the asymmetry calculation on every captured frame and reports how much it wobbles.
  function asymmetryWithSpread(points, samples){
    const base = computeAsymmetry(points);
    if(!samples || samples.length < 10) return base;
    const med = a => { const s=[...a].sort((x,y)=>x-y), m=s.length>>1; return s.length%2 ? s[m] : (s[m-1]+s[m])/2; };
    const robustSd = a => { const m = med(a); return 1.4826 * med(a.map(x => Math.abs(x-m))); };   // outlier-resistant SD
    const per = samples.map(computeAsymmetry);
    base.rows.forEach((r,i)=>{
      r.heightSd = robustSd(per.map(p => p.rows[i].heightPct));
      r.widthSd  = robustSd(per.map(p => p.rows[i].widthPct));
    });
    const sds = base.rows.flatMap(r => [r.heightSd, r.widthSd]);
    base.frames = samples.length;
    base.sd = sds.reduce((a,b)=>a+b,0) / sds.length;
    base.stability = base.sd < 0.5 ? 'Stable' : base.sd < 1.0 ? 'Moderate' : 'Unstable';
    return base;
  }

  function computeAndShowResults(){
    const m = computeMetrics(state.points);
    state.metrics = m;
    state.measuredShape = classifyShape(m);
    state.shape = state.measuredShape;     // the AI model may change this once it has answered (fuseWithModel)
    state.asym = asymmetryWithSpread(state.points, state.scanSamples);
    renderResults();
    if(window.__fypModelCheck) window.__fypModelCheck(state.photoCanvas, state.points, state.measuredShape, fuseWithModel);
    showScreen('results', 4, 'STAGE 04 / RESULTS');
    showTab(state.tab || 'overview');                // the preview can only be sized once its tab is visible
    if(state.source === 'camera') startLive();   // uploads keep the still-photo preview
  }

  // Face shape = AI model + measurements.
  //  - Heart, Diamond, Oblong and Triangle: taken from the measurements when they flag one of these.
  //  - Otherwise the AI model chooses between Oval, Round and Square (its highest-scoring of those three).
  //  - If the model is unavailable the measurements decide, as before.
  // Triangle is in the measurement list only because the model has no such class (my addition).
  const MEASURE_DECIDES = ['Heart', 'Diamond', 'Oblong', 'Triangle'];
  const MODEL_DECIDES   = ['Oval', 'Round', 'Square'];
  function fuseWithModel(ranked){
    if(!state.metrics || !state.measuredShape) return {shape: state.shape, why: 'measurements'};
    let shape = state.measuredShape, why = 'measurements';
    if(!MEASURE_DECIDES.includes(shape)){
      const best = ranked.find(r => MODEL_DECIDES.includes(r.name));
      if(best){ shape = best.name; why = 'model'; }
    }
    state.shapeSource = why;
    if(shape !== state.shape && RECS[shape]){ state.shape = shape; renderResults(); }
    return {shape: state.shape, why: why};
  }

  document.getElementById('btnRecalibrate').addEventListener('click', goToCalibrate);
  document.getElementById('btnStartOver').addEventListener('click', ()=>{
    stopCamera();
    state.points = {}; state.metrics=null; state.asym=null; state.scanSamples=null; state.shape=null; state.measuredShape=null; state.shapeSource=null; state.selectedStyle=null; state.userPDmm=null; state.scanPDmm=null; state.scanLight=null;
    const pdInput = document.getElementById('pdInput');
    if(pdInput) pdInput.value = '';
    const pdWrap = document.getElementById('pdInputWrap');
    if(pdWrap) pdWrap.style.display = 'none';
    showScreen('start', 1, 'STAGE 01 / INPUT');
  });

  // ---------- frame catalogue + ranking ----------
  // ILLUSTRATIVE catalogue: invented frames for prototyping, NOT real products or real specifications.
  // Replace with licensed/real data later (30-50+ frames). All sizes in mm.
  //   style  -> one of STYLES (also selects the try-on drawing)
  //   frontMm -> total front width, lensMm -> lens width, bridgeMm -> bridge width
  const FRAMES = [
    {id:'F001', name:'Round · 130 mm wide',    style:'Round',    frontMm:130, lensMm:46, bridgeMm:20, pads:true,  price:79,  tags:['Minimal','Classic']},
    {id:'F002', name:'Round · 136 mm wide',    style:'Round',    frontMm:136, lensMm:49, bridgeMm:20, pads:true,  price:129, tags:['Classic','Trendy']},
    {id:'F003', name:'Round · 142 mm wide',    style:'Round',    frontMm:142, lensMm:52, bridgeMm:19, pads:false, price:159, tags:['Bold']},
    {id:'F004', name:'Square · 134 mm wide',   style:'Square',   frontMm:134, lensMm:50, bridgeMm:18, pads:false, price:89,  tags:['Classic','Bold']},
    {id:'F005', name:'Square · 138 mm wide',   style:'Square',   frontMm:138, lensMm:51, bridgeMm:18, pads:true,  price:169, tags:['Minimal']},
    {id:'F006', name:'Square · 140 mm wide',   style:'Square',   frontMm:140, lensMm:53, bridgeMm:17, pads:true,  price:139, tags:['Bold']},
    {id:'F007', name:'Square · 146 mm wide',   style:'Square',   frontMm:146, lensMm:55, bridgeMm:18, pads:false, price:119, tags:['Classic']},
    {id:'F008', name:'Cat-Eye · 132 mm wide',  style:'Cat-Eye',  frontMm:132, lensMm:50, bridgeMm:17, pads:true,  price:99,  tags:['Trendy','Bold']},
    {id:'F009', name:'Cat-Eye · 138 mm wide',  style:'Cat-Eye',  frontMm:138, lensMm:52, bridgeMm:16, pads:true,  price:149, tags:['Trendy']},
    {id:'F010', name:'Cat-Eye · 144 mm wide',  style:'Cat-Eye',  frontMm:144, lensMm:54, bridgeMm:17, pads:false, price:179, tags:['Bold','Trendy']},
    {id:'F011', name:'Aviator · 136 mm wide',  style:'Aviator',  frontMm:136, lensMm:55, bridgeMm:16, pads:true,  price:109, tags:['Classic']},
    {id:'F012', name:'Aviator · 142 mm wide',  style:'Aviator',  frontMm:142, lensMm:58, bridgeMm:15, pads:true,  price:159, tags:['Classic','Minimal']},
    {id:'F013', name:'Aviator · 148 mm wide',  style:'Aviator',  frontMm:148, lensMm:60, bridgeMm:15, pads:false, price:199, tags:['Bold']},
    {id:'F014', name:'Oval · 130 mm wide',     style:'Oval',     frontMm:130, lensMm:47, bridgeMm:19, pads:true,  price:69,  tags:['Minimal','Classic']},
    {id:'F015', name:'Oval · 134 mm wide',     style:'Oval',     frontMm:134, lensMm:49, bridgeMm:19, pads:false, price:149, tags:['Trendy']},
    {id:'F016', name:'Oval · 136 mm wide',     style:'Oval',     frontMm:136, lensMm:50, bridgeMm:18, pads:true,  price:119, tags:['Minimal']},
    {id:'F017', name:'Oval · 142 mm wide',     style:'Oval',     frontMm:142, lensMm:52, bridgeMm:18, pads:false, price:129, tags:['Classic']},
    {id:'F018', name:'Browline · 134 mm wide', style:'Browline', frontMm:134, lensMm:50, bridgeMm:19, pads:false, price:89,  tags:['Classic']},
    {id:'F019', name:'Browline · 140 mm wide', style:'Browline', frontMm:140, lensMm:52, bridgeMm:18, pads:true,  price:139, tags:['Classic','Trendy']},
    {id:'F020', name:'Browline · 146 mm wide', style:'Browline', frontMm:146, lensMm:54, bridgeMm:18, pads:false, price:189, tags:['Bold']},
    {id:'F021', name:'Round · 126 mm wide',    style:'Round',    frontMm:126, lensMm:44, bridgeMm:20, pads:true,  price:89,  tags:['Minimal']},
    {id:'F022', name:'Square · 130 mm wide',   style:'Square',   frontMm:130, lensMm:48, bridgeMm:18, pads:true,  price:99,  tags:['Minimal','Classic']},
    {id:'F023', name:'Oval · 146 mm wide',     style:'Oval',     frontMm:146, lensMm:54, bridgeMm:18, pads:true,  price:159, tags:['Bold']}
  ];
  const GOALS = ['Classic','Bold','Minimal','Trendy'];
  // Design hypotheses from the project plan: S = 0.30P + 0.25F + 0.20A + 0.15U + 0.10B, each subscore 0-100.
  const WEIGHTS = { P:0.30, F:0.25, A:0.20, U:0.15, B:0.10 };

  // ONE place that decides which pupil distance (PD) is used as the ruler. Both the measurement grid
  // and the frame ranking call this, so they can never disagree.
  //   1) PD the user typed in                      -> used as-is (most accurate)
  //   2) camera-scan iris estimate                 -> blended 50/50 with the 63 mm average, so one noisy
  //                                                   iris reading cannot shrink or stretch the whole face
  //   3) nothing else                              -> 63 mm average (flagged as an estimate)
  // Weight of the PD measured from your own scan (the iris method in scanner.js) when you have not typed a PD:
  //   1 = use the scan's PD as is,  0 = ignore it and use 63 mm,  0.5 = average the two.
  // In early tests four different people all read ~54 mm (real adult PD is ~63), so the iris method may read low.
  // To correct that, measure yourself on calibrate.html (credit card) and set IRIS_MM in scanner.js as it suggests.
  const IRIS_BLEND = 1;
  const PD_WARN_LO = 56, PD_WARN_HI = 72;
  function getPD(){
    const real = state.userPDmm != null && isFinite(state.userPDmm) && state.userPDmm > 0;
    if(real) return { pdMm: state.userPDmm, source:'entered', warn:null };
    if(IRIS_BLEND > 0 && state.scanPDmm != null){
      const iris = state.scanPDmm;
      const pdMm = IRIS_BLEND * iris + (1 - IRIS_BLEND) * DEFAULT_PD_MM;
      const warn = (iris < PD_WARN_LO || iris > PD_WARN_HI)
        ? 'The pupil distance measured from your scan is '+iris.toFixed(1)+' mm, which is unusual and may be too '+(iris < 63 ? 'low' : 'high')+'. Enter your real PD, or measure it with the credit-card page (calibrate.html).'
        : null;
      return { pdMm, source:'scan', iris, warn };
    }
    return { pdMm: DEFAULT_PD_MM, source:'average', warn:null };
  }
  function pdSourceText(p){
    return p.source === 'entered' ? 'the pupil distance you entered'
         : p.source === 'scan'    ? 'the pupil distance measured from your own scan ('+p.iris.toFixed(1)+' mm, from your iris width)'
         : 'the typical adult pupil distance (63 mm)';
  }

  // Millimetres-per-pixel for this photo.
  function getScale(){
    const p = getPD();
    return { pdMm: p.pdMm, mmPerPx: p.pdMm / state.metrics.ipd, source: p.source };
  }

  function scoreFrame(f, ctx){
    // P: how well the frame style suits the face shape (from the RECS table).
    const list = RECS[state.shape].frames.map(resolveStyleName);
    const idx = list.indexOf(f.style);
    let P;
    if(idx < 0) P = 45;
    else if(list.length >= 5) P = 90;           // e.g. Oval: "almost anything works", so order carries no meaning
    else P = 100 - idx * 8;                      // otherwise earlier in the list = better match

    // F: estimated geometric fit. Width: frame front vs cheekbone width (+-3% free, 0 at +-15%).
    // Pupil alignment: lens centre distance (lens + bridge) vs PD (about 4 mm under to 9 mm over is normal).
    const ratio = f.frontMm / ctx.cheekMm;
    const widthFit = 100 - Math.max(0, Math.abs(ratio - 1) - 0.03) / 0.12 * 100;
    const pdDiff = (f.lensMm + f.bridgeMm) - ctx.pdMm;
    const pdFit = 100 - Math.max(0, pdDiff - 9, -4 - pdDiff) / 8 * 100;
    const F = clamp(0.6 * widthFit + 0.4 * pdFit, 0, 100);

    // A: adjustability. Adjustable nose pads matter more as left/right asymmetry grows.
    const A = (f.pads ? [80, 90, 100] : [75, 50, 25])[ctx.grade];

    // U: styling goal (neutral 70 when the person has not chosen one).
    const U = state.prefGoal ? (f.tags.indexOf(state.prefGoal) >= 0 ? 100 : 40) : 70;

    // B: budget. Frames over a chosen budget are filtered out in rankFrames(), so everything that
    // reaches the list is within budget and earns the full 100 (it only matters if you later make it soft).
    const B = 100;

    const sub = { P: clamp(P,0,100), F, A, U, B };
    const score = WEIGHTS.P*sub.P + WEIGHTS.F*sub.F + WEIGHTS.A*sub.A + WEIGHTS.U*sub.U + WEIGHTS.B*sub.B;
    // `ev` keeps the raw evidence so the explanation step can quote exactly what drove the score.
    return { frame:f, score, sub, ev:{ ratio, pdDiff, cheekMm:ctx.cheekMm, grade:ctx.grade, scale:ctx.scale } };
  }

  // ---------- per-frame explanation ----------
  // Turns the evidence scoreFrame() kept (r.ev) into 2-3 plain sentences for one card:
  //   1) why the style suits the face shape   -> worded from the RECS table (same styling sources)
  //   2) fit note                             -> frame width vs cheekbones, lens centres vs pupil distance
  //   3) symmetry note (only if asymmetry is Slight/Noticeable) -> nose pads
  // No new thresholds: it reuses the limits scoreFrame() already scores against.
  function explainFrame(r){
    const f = r.frame, ev = r.ev, shape = state.shape;
    const lines = [];
    const a_ = w => (/^[AEIOU]/.test(w) ? 'an ' : 'a ') + w;   // "an Oval face", "a Round face"
    const cap = t => t.charAt(0).toUpperCase() + t.slice(1);

    // 1) Shape. Short on purpose: the full styling reason is shown once, under "Face shape details".
    const list = RECS[shape].frames.map(resolveStyleName);
    const idx = list.indexOf(f.style);
    if(idx < 0){
      lines.push(f.style+' is not among the usual picks for your '+shape+' face.');
    } else if(list.length >= 5){
      lines.push('Your '+shape+' face suits most styles, '+f.style+' included.');
    } else {
      lines.push((idx === 0 ? 'First-choice style' : 'A recommended style')+' for your '+shape+' face'+
        (shape === 'Triangle' ? ' (general heuristic, not covered by the cited research).' : '.'));
    }

    // 2) Fit: width vs cheekbones (+-3% counts as a match, as in scoreFrame) and lens centres vs PD (-4..+9 mm)
    const est = ev.scale === 'entered' ? '' : 'estimated ';
    const widthDiff = f.frontMm - ev.cheekMm;
    let width;
    if(Math.abs(ev.ratio - 1) <= 0.03){
      width = f.frontMm+' mm wide, matching your '+est+'cheekbone width ('+ev.cheekMm.toFixed(0)+' mm).';
    } else {
      width = f.frontMm+' mm wide, about '+Math.abs(widthDiff).toFixed(0)+' mm '+(widthDiff > 0 ? 'wider' : 'narrower')+
              ' than your '+est+'cheekbones ('+ev.cheekMm.toFixed(0)+' mm)'+(Math.abs(ev.ratio - 1) > 0.15 ? ', so it may look '+(widthDiff > 0 ? 'oversized' : 'tight') : '')+'.';
    }
    const centres = f.lensMm + f.bridgeMm, pd = centres - ev.pdDiff;
    let lens;
    if(ev.pdDiff >= -4 && ev.pdDiff <= 9){
      lens = 'Lens centres ('+centres+' mm apart) suit your '+pd.toFixed(0)+' mm pupil distance.';
    } else if(ev.pdDiff < -4){
      lens = 'Lens centres ('+centres+' mm apart) are '+Math.abs(ev.pdDiff).toFixed(0)+' mm closer than your '+pd.toFixed(0)+' mm pupil distance, so your eyes sit towards the outer edges.';
    } else {
      lens = 'Lens centres ('+centres+' mm apart) are '+ev.pdDiff.toFixed(0)+' mm wider than your '+pd.toFixed(0)+' mm pupil distance, so your eyes sit towards the inner edges.';
    }
    lines.push(width+' '+lens);

    // 3) Symmetry (only when there is something to say)
    if(ev.grade > 0){
      const lvl = ev.grade === 1 ? 'slight' : 'noticeable';
      lines.push(f.pads
        ? 'Adjustable nose pads can level it for your '+lvl+' left/right difference.'
        : 'Fixed nose pads leave less room to level it for your '+lvl+' left/right difference.');
    }
    return lines;
  }

  function rankFrames(anyPrice){
    const sc = getScale();
    const ctx = {
      cheekMm: state.metrics.cheekboneWidth * sc.mmPerPx,
      pdMm: sc.pdMm,
      grade: state.asym ? state.asym.grade : 0,
      scale: sc.source
    };
    return FRAMES
      .filter(f => anyPrice || state.prefMaxPrice == null || f.price <= state.prefMaxPrice)   // budget is a hard limit
      .map(f => scoreFrame(f, ctx))
      .sort((a,b) => b.score - a.score);
  }

  function renderRecommendations(){
    if(!state.metrics || !state.shape) return;
    const ranked = rankFrames();
    state.ranked = ranked;
    const labels = { P:'Proportions', F:'Fit', A:'Adjustability', U:'Style', B:'Budget' };

    const shown = state.recShowAll ? ranked.slice(0,5) : ranked.slice(0,3);
    document.getElementById('recList').innerHTML = !ranked.length
      ? '<div class="rec-note">No frames in the sample catalogue are within that budget.</div>'
      : shown.map((r,i)=>{
      const f = r.frame;
      const bars = Object.keys(labels).map(k =>
        '<div class="rec-sub"><span>'+labels[k]+'</span><div class="rec-bar"><i style="width:'+r.sub[k].toFixed(0)+'%"></i></div><b>'+r.sub[k].toFixed(0)+'</b></div>'
      ).join('');
      const score = r.score.toFixed(0);
      const sel = state.selectedFrameId === f.id;
      return '<div class="rec-card'+(i===0?' top':'')+(sel?' sel':'')+'" data-id="'+f.id+'" data-style="'+f.style+'" role="button" tabindex="0" aria-label="Try on '+f.name+'">'+
        '<div class="rec-rank">'+(i+1)+'</div>'+
        '<div class="rec-main">'+
          '<div class="rec-title"><strong>'+f.name+'</strong> <span class="rec-meta">$'+f.price+'</span></div>'+
          '<ul class="rec-why">'+explainFrame(r).map(t=>'<li>'+t+'</li>').join('')+'</ul>'+
          '<div class="rec-tags">'+(f.pads ? '<em class="yes">Adjustable nose pads</em>' : '<em>Fixed nose pads</em>')+f.tags.map(t=>'<em>'+t+'</em>').join('')+
            '<button type="button" class="rec-whybtn" aria-expanded="false">Why '+score+'?</button></div>'+
          '<div class="rec-subs" hidden>'+bars+'</div>'+
        '</div>'+
        '<div class="rec-side"><div class="rec-score">'+score+'<small>/100</small></div>'+
          '<button type="button" class="btn rec-try">Try on</button></div>'+
      '</div>';
    }).join('');

    const more = document.getElementById('recMore');
    const extra = Math.min(ranked.length, 5) - 3;
    if(extra > 0){
      more.style.display = '';
      more.textContent = state.recShowAll ? 'Show fewer frames' : 'Show '+extra+' more frame'+(extra > 1 ? 's' : '');
    } else {
      more.style.display = 'none';
    }

    document.querySelectorAll('#recList .rec-card').forEach(card=>{
      const pick = ()=>{
        state.selectedFrameId = card.getAttribute('data-id');
        selectStyle(card.getAttribute('data-style'));
        document.querySelectorAll('#recList .rec-card').forEach(c=>c.classList.toggle('sel', c === card));
        showTab('try');
      };
      card.addEventListener('click', e=>{ if(!e.target.closest('.rec-whybtn')) pick(); });
      card.addEventListener('keydown', e=>{
        if((e.key === 'Enter' || e.key === ' ') && e.target === card){ e.preventDefault(); pick(); }
      });
      const why = card.querySelector('.rec-whybtn');
      why.addEventListener('click', ()=>{
        const subs = card.querySelector('.rec-subs');
        subs.hidden = !subs.hidden;
        why.setAttribute('aria-expanded', String(!subs.hidden));
      });
    });

    const sc = getScale();
    const cheekCm = (state.metrics.cheekboneWidth * sc.mmPerPx / 10).toFixed(1);
    const fitNote = 'Fit scores use a pupil distance of '+sc.pdMm.toFixed(1)+' mm ('+pdSourceText(getPD())+') and an estimated cheekbone width of '+cheekCm+' cm.'+
      (sc.source === 'entered' ? '' : ' Enter your real PD in the Details tab for better size matching.');
    const a = state.asym;
    const asymNote = a ? ' Adjustability is weighted by your symmetry level ('+a.level+').' : '';
    document.getElementById('recNote').textContent = fitNote + asymNote;
    renderSummary();
    renderTryInfo();
    if(state.previewScale) drawPreview();             // a changed pupil distance changes the drawn size
    document.dispatchEvent(new Event('fyp:frames'));    // account.js adds the hearts
  }

  // ---------- results page layout (UI version "results page redesign") ----------
  // Size buttons: every catalogue frame of the selected style, narrowest first.
  // "Closest" is simply the width nearest the measured cheekbone width (no invented S/M/L cut-offs).
  function renderSizes(cur){
    const row = document.getElementById('sizeRow');
    row.innerHTML = '';
    if(!cur || !state.metrics) return;
    const cheek = state.metrics.cheekboneWidth * getScale().mmPerPx;
    const same = FRAMES.filter(f => f.style === cur.style).sort((a,b) => a.frontMm - b.frontMm);
    const near = same.reduce((a,b) => Math.abs(b.frontMm - cheek) < Math.abs(a.frontMm - cheek) ? b : a);
    same.forEach(f=>{
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'size-btn';
      b.setAttribute('aria-pressed', String(f === cur));
      b.innerHTML = '<b>'+f.frontMm+' mm</b><span>'+'$'+f.price+(f === near ? ' \u00b7 closest' : '')+'</span>';
      b.addEventListener('click', ()=>{
        window.FYP.tryFrame(f.id);
        const on = row.querySelector('[aria-pressed="true"]');
        if(on) on.focus();
      });
      row.appendChild(b);
    });
  }
  // Try-on heading: the frame's name, plus what its millimetre width means for this person.
  function renderTryInfo(){
    const f = FRAMES.find(x => x.id === state.selectedFrameId);
    document.getElementById('tryName').textContent = f ? f.name : state.selectedStyle+' style';
    let t = '';
    if(f && state.metrics){
      const sc = getScale(), cheek = Math.round(state.metrics.cheekboneWidth * sc.mmPerPx), d = f.frontMm - cheek;
const est = sc.source === 'entered' ? '' : 'estimated ';
      t = f.frontMm+' mm is the full width of the frame, edge to edge. It should be close to your face width at the cheekbones ('+est+cheek+' mm). This one is '+
        (d === 0 ? 'the same width.' : Math.abs(d)+' mm '+(d > 0 ? 'wider.' : 'narrower.'))+
        ' Lens '+f.lensMm+' mm, bridge '+f.bridgeMm+' mm, like the numbers printed inside real glasses. Drawn to size from your '+est+'measurements.';
    }
    document.getElementById('tryInfo').textContent = t;
    renderSizes(f);
  }
  // One place that changes the try-on: used by the frame cards and the style gallery.
  function selectStyle(styleName){
    state.selectedStyle = styleName;
    document.querySelectorAll('#styleGallery .style-card').forEach(card=>{
      card.classList.toggle('active', card.querySelector('.label').textContent === styleName);
    });
    renderTryInfo();
    drawPreview();
    document.dispatchEvent(new Event('fyp:frames'));
  }
  // ---------- tabs (UI version "tabs light") ----------
  // Overview / Frames / Try-on / Details. The try-on preview is ONE canvas: it is moved into the
  // Overview or Try-on tab, whichever is open, and refitted to that tab's width.
  const TABS = ['overview', 'frames', 'try', 'details'];
  function showTab(name, noRefit){
    if(TABS.indexOf(name) < 0) name = 'overview';
    state.tab = name;
    TABS.forEach(t=>{
      const on = t === name;
      document.getElementById('pane-'+t).hidden = !on;
      const tab = document.getElementById('tab-'+t);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
    });
    const slot = document.getElementById(name === 'try' ? 'slotTry' : 'slotOverview');
    const stage = document.getElementById('previewStage');
    if(stage && slot && stage.parentNode !== slot) slot.appendChild(stage);
    if(!noRefit && state.photoCanvas && (name === 'overview' || name === 'try')){
      if(liveRunning) fitLiveCanvas();
      else { fitPreviewToPhoto(); drawPreview(); }
    }
  }
  document.querySelector('.tabbar').addEventListener('click', e=>{
    const t = e.target.closest('[data-tab]');
    if(t) showTab(t.getAttribute('data-tab'));
  });
  // arrow keys move between tabs (standard tab-list keyboard pattern)
  document.querySelector('.tabbar').addEventListener('keydown', e=>{
    const k = e.key;
    if(['ArrowRight','ArrowLeft','Home','End'].indexOf(k) < 0) return;
    e.preventDefault();
    let i = TABS.indexOf(state.tab || 'overview');
    i = k === 'Home' ? 0 : k === 'End' ? TABS.length-1 : (i + (k === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
    showTab(TABS[i]);
    document.getElementById('tab-'+TABS[i]).focus();
  });
  // any [data-goto] button on the results screen switches tab ("See details", "See all matches", ...)
  document.getElementById('screen-results').addEventListener('click', e=>{
    const g = e.target.closest('[data-goto]');
    if(!g) return;
    if(g.hasAttribute('data-frame')){
      const card = document.querySelector('#recList .rec-card[data-id="'+g.getAttribute('data-frame')+'"]');
      state.selectedFrameId = g.getAttribute('data-frame');
      selectStyle(g.getAttribute('data-style'));
      document.querySelectorAll('#recList .rec-card').forEach(c=>c.classList.toggle('sel', c === card));
    }
    if(g.hasAttribute('data-pd')){
      document.getElementById('pdInputWrap').style.display = '';
    }
    showTab(g.getAttribute('data-goto'));
    if(g.hasAttribute('data-pd')) document.getElementById('pdInput').focus();
  });
  // Saved with a rating, only if the person ticks the box: what was measured, and how this frame was ranked for them.
  // Numbers and labels only, never the photo. Bump `version` whenever the scoring rules change, so old and new
  // ratings are not mixed up in the analysis.
  function ratingContext(id){
    if(!state.metrics || !state.shape) return null;
    const round = v => (typeof v === 'number' && isFinite(v)) ? Math.round(v*1000)/1000 : null;
    const m = state.metrics, a = state.asym || {}, sc = getScale();
    const all = rankFrames(true), r = all.find(x => x.frame.id === id);
    if(!r) return null;
    const place = list => { const i = list.findIndex(x => x.frame.id === id); return i < 0 ? null : i+1; };
    const sub = {};
    Object.keys(r.sub).forEach(k => { sub[k] = round(r.sub[k]); });
    return {
      version: 1, scanId: state.scanId, source: state.source,
      face: {
        shape: state.shape, measuredShape: state.measuredShape, shapeFrom: state.shapeSource || 'measurements',
        lengthToCheek: round(m.faceLength / m.cheekboneWidth), foreheadToCheek: round(m.foreheadWidth / m.cheekboneWidth),
        jawToCheek: round(m.jawWidth / m.cheekboneWidth), cheekMm: round(m.cheekboneWidth * sc.mmPerPx),
        pdMm: round(sc.pdMm), pdFrom: sc.source
      },
      asymmetry: { level: a.level || null, height: round(a.heightScore), width: round(a.widthScore),
                   turn: round(a.turnPct), stability: a.stability || null },
      prefs: { goal: state.prefGoal, maxPrice: state.prefMaxPrice },
      // rank: place in the list the person saw (null = over their budget). rankAll: place in the whole catalogue.
      ranking: { rank: place(rankFrames()), rankAll: place(all), outOf: all.length, score: round(r.score), sub: sub, weights: WEIGHTS }
    };
  }

  // What account.js (favourites and ratings) needs from this file.
  window.FYP = {
    ratingContext: ratingContext,
    scanId: () => state.scanId || '',
    frames: FRAMES,
    hasResults: () => currentScreen === 'results',
    currentFrame: () => FRAMES.find(f => f.id === state.selectedFrameId) || null,
    tryFrame: id => {
      const f = FRAMES.find(x => x.id === id);
      if(!f || currentScreen !== 'results') return;
      state.selectedFrameId = f.id;
      selectStyle(f.style);
      document.querySelectorAll('#recList .rec-card').forEach(c=>c.classList.toggle('sel', c.getAttribute('data-id') === f.id));
      showTab('try');
    }
  };
  document.getElementById('recMore').addEventListener('click', ()=>{
    state.recShowAll = !state.recShowAll;
    renderRecommendations();
  });

  // Overview: subtitle, three facts, the top-pick card, and one alert line for any warning in Details.
  function renderSummary(){
    if(!state.metrics || !state.shape) return;
    const esc = t => String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    const pd = getPD();
    const a = state.asym;
    const pdTxt = pd.pdMm.toFixed(1)+' mm'+(pd.source === 'entered' ? '' : ' (est.)');
    document.getElementById('resultsSub').textContent =
      state.shape+' face \u00b7 '+(a ? a.level+' asymmetry \u00b7 ' : '')+'PD '+pdTxt+
      (state.shapeSource === 'model' ? ' \u00b7 shape from AI model + measurements' : '');
    document.getElementById('factShape').textContent = state.shape;
    document.getElementById('factAsym').textContent = a ? a.level : '\u2014';
    document.getElementById('factPd').innerHTML = '<button type="button" class="linkbtn" data-goto="details" data-pd="1">'+esc(pdTxt)+'</button>';

    const ranked = state.ranked || [];
    const top = ranked[0];
    const tp = document.getElementById('topPick');
    if(top){
      const f = top.frame;
      tp.innerHTML =
        '<div class="tp-k">Your top pick</div>'+
        '<div class="tp-head"><span class="tp-name">'+esc(f.name)+'</span><span class="tp-score">'+top.score.toFixed(0)+'<small>/100</small></span></div>'+
        '<ul class="tp-why">'+explainFrame(top).map(t=>'<li>'+t+'</li>').join('')+
          '<li>'+(f.pads ? 'Adjustable nose pads' : 'Fixed nose pads')+' \u00b7 $'+f.price+'</li></ul>'+
        '<div class="tp-actions">'+
          '<button type="button" class="btn primary" data-goto="try" data-frame="'+f.id+'" data-style="'+esc(f.style)+'" data-name="'+esc(f.name)+'">Try it on</button>'+
          '<button type="button" class="btn secondary" data-goto="frames">See all '+Math.min(ranked.length, 5)+' matches</button>'+
        '</div>';
    } else {
      tp.innerHTML = '<div class="tp-k">No frames in the sample catalogue are within that budget.</div>'+
        '<div class="tp-actions"><button type="button" class="btn secondary" data-goto="frames">Change filters</button></div>';
    }

    // Warnings that live in Details: say so on Overview and mark the Details tab, so they are never missed.
    const warns = [];
    if(document.getElementById('asymTurn').style.display !== 'none') warns.push('a retake tip for your photo');
    if(pd.warn) warns.push('an unusual pupil distance');
    if(state.ratioWarn) warns.push('measurements that look unusual');
    const al = document.getElementById('ovAlert');
    al.hidden = !warns.length;
    if(warns.length) document.getElementById('ovAlertMsg').textContent = 'Check Details for '+warns.join(' and ')+'.';
    document.getElementById('detailsDot').hidden = !warns.length;
  }

  document.getElementById('recGoal').addEventListener('change', e=>{
    state.prefGoal = e.target.value || null;
    renderRecommendations();
  });
  document.getElementById('recBudget').addEventListener('change', e=>{
    state.prefMaxPrice = e.target.value ? parseFloat(e.target.value) : null;
    renderRecommendations();
  });

  // ---------- results rendering ----------
  const DEFAULT_PD_MM = 63; // population-average adult pupillary distance, used when the user doesn't know their own

  function renderMeasurementGrid(){
    const m = state.metrics;
    const grid = document.getElementById('measureGrid');
    const pd = getPD();
    const pdMm = pd.pdMm;
    const mmPerPx = pdMm / m.ipd;

    function toCm(px){ return ((px*mmPerPx)/10).toFixed(1)+' cm'; }

    grid.innerHTML = [
      ['Face length', toCm(m.faceLength)],
      ['Forehead width', toCm(m.foreheadWidth)],
      ['Cheekbone width', toCm(m.cheekboneWidth)],
      ['Jaw width', toCm(m.jawWidth)],
      ['Pupil distance (PD)', pdMm.toFixed(1)+' mm'+(pd.source==='entered' ? '' : ' (est.)')]
    ].map(([k,v])=>'<div class="measure-cell"><div class="k">'+k+'</div><div class="v">'+v+'</div></div>').join('');

    const info = document.getElementById('pdSource');
    if(info){
      info.textContent = 'Sizes in cm use ' + pdSourceText(pd) + '.' + (pd.warn ? ' ' + pd.warn : '');
      info.classList.toggle('warn', !!pd.warn);
      if(pd.warn) document.getElementById('foldMeasure').open = true;   // a PD warning should not stay hidden
    }
  }

  document.getElementById('pdInput').addEventListener('input', (e)=>{
    const val = parseFloat(e.target.value);
    state.userPDmm = (e.target.value.trim() !== '' && isFinite(val) && val > 0) ? val : null;
    renderMeasurementGrid();
    renderRecommendations();
  });

  // The real-PD input is collapsed by default — most customers never need it,
  // since PD is already derived from points 9/10 and the population average.
  document.getElementById('pdEditToggle').addEventListener('click', ()=>{
    const wrap = document.getElementById('pdInputWrap');
    wrap.style.display = (wrap.style.display === 'none') ? '' : 'none';
    if(wrap.style.display !== 'none') document.getElementById('pdInput').focus();
  });
  document.getElementById('pdClear').addEventListener('click', ()=>{
    const pdInput = document.getElementById('pdInput');
    pdInput.value = '';
    state.userPDmm = null;
    document.getElementById('pdInputWrap').style.display = 'none';
    renderMeasurementGrid();
    renderRecommendations();
  });

  // "Retake" button inside the asymmetry panel: go back to a fresh camera scan (or the photo picker for uploads).
  document.getElementById('asymRetake').addEventListener('click', ()=>{
    const wasCamera = (state.source === 'camera');
    document.getElementById('btnStartOver').click();   // stops the camera, clears results, shows the start screen
    if(wasCamera) startCamera();                       // then reopen the camera (errors show on the start screen)
  });

  function renderAsymmetry(){
    const a = state.asym;
    if(!a) return;
    const side  = v => Math.abs(v) < 0.5 ? 'level' : (v > 0 ? 'right of photo higher' : 'left of photo higher');
    const sideW = v => Math.abs(v) < 0.5 ? 'even'  : (v > 0 ? 'right half wider'      : 'left half wider');
    const bar = v => Math.min(100, Math.abs(v) / 10 * 100).toFixed(0);
    const pm  = sd => (sd == null) ? '' : ' \u00b1'+sd.toFixed(1);

    const lvl = document.getElementById('asymLevel');
    lvl.textContent = a.level;
    lvl.dataset.grade = a.grade;
    // Retake prompt: shown when the head was turned or the frames were too unsteady to trust.
    const turnEl = document.getElementById('asymTurn');
    const unstable = a.stability === 'Unstable';
    // Lighting problem recorded during the camera scan (scanner.js). Shadows on one side move the detected
    // edge points, so uneven light in particular can show up here as false asymmetry.
    const LIGHT_MSG = {
      dark:    'The scan was taken in quite dark conditions, so the points may be less precise.',
      glare:   'There was strong glare on your face during the scan, which can hide the face edges.',
      backlit: 'There was bright light behind you during the scan, which leaves your face in shadow.',
      uneven:  'One side of your face was lit more than the other during the scan. Shadows can shift the detected points and look like asymmetry.'
    };
    const lightMsg = LIGHT_MSG[state.scanLight] || null;
    if(a.turned || unstable || lightMsg){
      const msgs = [];
      if(a.turned) msgs.push('Your head looks slightly turned in this photo (the '+(a.turnPct > 0 ? 'right' : 'left')+
        ' half of the photo looks '+Math.abs(a.turnPct).toFixed(1)+'% wider overall). Width readings below are corrected for that, '+
        'but for the best accuracy retake the photo facing the camera straight on.');
      if(unstable) msgs.push('The readings fluctuated between camera frames, so they are less reliable. Try again in even lighting and hold very still.');
      if(lightMsg) msgs.push(lightMsg + ' For a more reliable reading, retake it facing a window or lamp.');
      document.getElementById('asymTurnMsg').textContent = msgs.join(' ');
      document.getElementById('asymRetake').textContent = (state.source === 'camera') ? 'Retake with camera \u203a' : 'Choose another photo \u203a';
      turnEl.style.display = '';
      document.getElementById('foldAsym').open = true;   // retake advice should not stay hidden
    } else {
      turnEl.style.display = 'none';
    }
    document.getElementById('asymRows').innerHTML = a.rows.map(r =>
      '<div class="asym-row"><div class="asym-name">'+r.name+'</div>'+
      '<div class="asym-cell"><div class="asym-bar"><i style="width:'+bar(r.heightPct)+'%"></i></div>'+
      '<span>Height '+Math.abs(r.heightPct).toFixed(1)+'%'+pm(r.heightSd)+' \u00b7 '+side(r.heightPct)+'</span></div>'+
      '<div class="asym-cell"><div class="asym-bar"><i style="width:'+bar(r.widthPct)+'%"></i></div>'+
      '<span>Width '+Math.abs(r.widthPct).toFixed(1)+'%'+pm(r.widthSd)+' \u00b7 '+sideW(r.widthPct)+'</span></div></div>'
    ).join('');

    const notes = [
      'Minimal: your left and right sides are very close \u2014 most frames will sit evenly.',
      'Slight: a small left/right difference. Frames with adjustable nose pads give extra fitting flexibility.',
      'Noticeable: a clear left/right difference in this photo. Adjustable nose pads and an in-person fitting are worth prioritising.'
    ];
    let stab = '';
    if(a.frames){
      stab = ' Averaged over '+a.frames+' camera frames \u2014 stability: '+a.stability+' (typical \u00b1'+a.sd.toFixed(1)+'%).';
    }
    document.getElementById('asymNote').textContent = notes[a.grade] + stab +
      ' This is a fitting indicator from one photo, not a medical assessment.';
  }

  // Random label for one scan. It only links the ratings given after the same scan; it does not identify anyone.
  function newScanId(){ return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }

  function renderResults(){
    const m = state.metrics;
    // fresh layout state for each new reading (fuseWithModel re-renders: keep the choice it can keep)
    if(state.resultsFor !== state.photoCanvas){ state.resultsFor = state.photoCanvas; state.scanId = newScanId(); state.recShowAll = true; state.selectedFrameId = null; showTab('overview', true); }
    renderMeasurementGrid();
    renderAsymmetry();
    renderRecommendations();

    document.getElementById('shapeName').textContent = state.shape;
    const rec = RECS[state.shape];
    document.getElementById('shapeNote').textContent = rec.note + ' Best-fit styles: ' + rec.frames.join(', ') + '.';

    // Show the three ratios the shape is decided from, so thresholds can be checked against real data.
    // Ratios are scale-free: PD does not matter.
    const rLW = m.faceLength / m.cheekboneWidth, rFH = m.foreheadWidth / m.cheekboneWidth, rJ = m.jawWidth / m.cheekboneWidth;
    const rJF = m.jawWidth / m.foreheadWidth;
    const near = (state.measuredShape === 'Oblong' && rLW < 1.40) ? ' Borderline: close to Oval.'
               : (state.measuredShape === 'Oval'   && rLW > 1.35) ? ' Long face, but the jaw is narrower than the forehead, so it counts as Oval rather than Oblong.'
               : (state.measuredShape === 'Oval'   && rLW > 1.30) ? ' Borderline: close to Oblong.'
               : (state.measuredShape === 'Oval'   && rLW < 1.25) ? ' Borderline: close to Round.' : '';
    document.getElementById('shapeRatios').textContent =
      'Length \u00f7 cheekbone '+rLW.toFixed(2)+'  \u00b7  forehead \u00f7 cheekbone '+rFH.toFixed(2)+'  \u00b7  jaw \u00f7 cheekbone '+rJ.toFixed(2)+'  \u00b7  jaw \u00f7 forehead '+rJF.toFixed(2)+
      near;

    // Sanity check: ratios far outside what a real face gives usually mean a point was clicked in the wrong place.
    // The ranges are my own wide limits (a real face, scanned or clicked, should sit well inside them), not from a paper.
    const odd = [];
    if(rJ  < 0.60 || rJ  > 1.15) odd.push('jaw width');
    if(rFH < 0.60 || rFH > 1.30) odd.push('forehead width');
    if(rLW < 0.90 || rLW > 1.90) odd.push('face length');
    const ratioEl = document.getElementById('shapeRatios');
    if(odd.length){
      ratioEl.textContent += '  Some measurements look unusual ('+odd.join(', ')+'), so this face shape may be wrong. Check that each point sits on the right spot (cheekbones at the widest part of the face, jaw corners at the angle of the jaw), then press Recalibrate points.';
      ratioEl.style.color = '#8a5a00';
      state.ratioWarn = true;
      document.getElementById('foldShape').open = true;   // "check your points" should not stay hidden
    } else {
      ratioEl.style.color = '';
      state.ratioWarn = false;
    }

    const colorRow = document.getElementById('colorRow');
    colorRow.innerHTML = '';
    FRAME_COLORS.forEach(c=>{
      const sw = document.createElement('div');
      sw.className = 'swatch' + (c===state.selectedColor?' active':'');
      sw.style.background = c;
      sw.addEventListener('click', ()=>{
        state.selectedColor = c;
        renderColorActive();
        drawPreview();
      });
      colorRow.appendChild(sw);
    });

    const recommendedSet = new Set(rec.frames.map(resolveStyleName));
    const gallery = document.getElementById('styleGallery');
    gallery.innerHTML = '';
    STYLES.forEach(styleName=>{
      const card = document.createElement('div');
      card.className = 'style-card' + (recommendedSet.has(styleName) ? ' recommended':'');
      card.innerHTML = '<canvas width="130" height="56"></canvas><div class="label">'+styleName+'</div>';
      card.addEventListener('click', ()=>{
        // A style tile picks the best-matching catalogue frame of that style, so it can still be saved and rated.
        const ofStyle = r => r.frame.style === styleName;
        const best = ((state.ranked || []).find(ofStyle) || rankFrames(true).find(ofStyle)).frame;
        state.selectedFrameId = best.id;
        document.querySelectorAll('#recList .rec-card').forEach(c=>c.classList.toggle('sel', c.getAttribute('data-id') === best.id));
        selectStyle(styleName);
      });
      gallery.appendChild(card);
      const c = card.querySelector('canvas');
      drawGlassesIcon(c.getContext('2d'), styleName, 65, 30, 90, state.selectedColor);
    });

    state.selectedStyle = resolveStyleName(rec.frames[0]);
    [...gallery.children].forEach(c=>{
      if(c.querySelector('.label').textContent === state.selectedStyle) c.classList.add('active');
    });

    // Start the try-on on the frame the summary calls "Top pick" (or keep the frame already chosen).
    const ranked = state.ranked || [];
    let pick = ranked.find(r => r.frame.id === state.selectedFrameId) || ranked[0] || null;
    if(pick){
      state.selectedFrameId = pick.frame.id;
      state.selectedStyle = pick.frame.style;
      [...gallery.children].forEach(c=>c.classList.toggle('active', c.querySelector('.label').textContent === state.selectedStyle));
      document.querySelectorAll('#recList .rec-card').forEach(c=>c.classList.toggle('sel', c.getAttribute('data-id') === pick.frame.id));
    }
    fitPreviewToPhoto();
    renderTryInfo();
    drawPreview();
    renderSummary();
    document.dispatchEvent(new Event('fyp:results'));   // lets eval.js reset its form for the new scan
  }

  function renderColorActive(){
    const colorRow = document.getElementById('colorRow');
    [...colorRow.children].forEach((sw,i)=>{
      sw.classList.toggle('active', FRAME_COLORS[i] === state.selectedColor);
    });
    const gallery = document.getElementById('styleGallery');
    [...gallery.children].forEach(card=>{
      const styleName = card.querySelector('.label').textContent;
      const cctx = card.querySelector('canvas').getContext('2d');
      cctx.clearRect(0,0,130,56);
      drawGlassesIcon(cctx, styleName, 65, 30, 90, state.selectedColor);
    });
  }

  function currentFrame(){ return FRAMES.find(f => f.id === state.selectedFrameId) || null; }
  // Width to draw the glasses at, in photo pixels: the frame's real width in mm, converted with the
  // same mm-per-pixel scale as the measurements. (Without a frame: 85% of temple width.)
  function tryWidthPx(){
    const f = currentFrame();
    return f ? f.frontMm / getScale().mmPerPx : state.metrics.foreheadWidth * 0.85;
  }

  function drawPreview(){
    if(liveRunning) return;   // the live loop redraws every frame with the current style/colour
    const canvas = document.getElementById('previewCanvas');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(state.photoCanvas, 0, 0, canvas.width, canvas.height);
    if(!state.selectedStyle) return;

    const s = state.previewScale;
    const p = state.points;
    const cx = (p.eyeL.x + p.eyeR.x)/2 * s;
    const cy = (p.eyeL.y + p.eyeR.y)/2 * s;
    const angle = Math.atan2(p.eyeR.y - p.eyeL.y, p.eyeR.x - p.eyeL.x);
    const totalWidth = tryWidthPx() * s;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    drawGlasses(ctx, state.selectedStyle, 0, 0, totalWidth, state.selectedColor, false, { frame:currentFrame() });
    ctx.restore();
  }

  // ---------- glasses drawing ----------
  // frame proportions shared by the static preview and the live renderer
  // With a catalogue frame, lens and bridge use its own mm sizes; the rest of the front (up to `half`)
  // is the end pieces. Lens height is not in the catalogue, so it follows the style's proportions.
  function lensDims(style, totalWidth, frame){
    const k = frame ? totalWidth / frame.frontMm : 0;
    const bridge = frame ? frame.bridgeMm * k : totalWidth * 0.14;
    const lensW = frame ? frame.lensMm * k : (totalWidth - bridge) / 2;
    let lensH;
    switch(style){
      case 'Aviator': lensH = lensW * 0.92; break;
      case 'Cat-Eye': lensH = lensW * 0.68; break;
      case 'Browline': lensH = lensW * 0.62; break;
      case 'Oval': lensH = lensW * 0.72; break;
      default: lensH = lensW * 0.66;
    }
    return {bridge, lensW, lensH, half: frame ? totalWidth/2 : bridge/2 + lensW*0.98};
  }

  function drawGlasses(ctx, style, cx, cy, totalWidth, color, isIcon, opts){
    opts = opts || {};
    const {bridge, lensW, lensH, half} = lensDims(style, totalWidth, opts.frame);
    const leftCx = cx - (bridge/2 + lensW/2);
    const rightCx = cx + (bridge/2 + lensW/2);
    const lensY = cy;
    const rimW = Math.max(1.3, totalWidth*0.022);

    ctx.save();

    // ---- pass 1: soft shadow cast by the frame's rim onto the face ----
    if(!isIcon){
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.4)';
      ctx.shadowBlur = Math.max(5, totalWidth*0.035);
      ctx.shadowOffsetY = Math.max(3, totalWidth*0.02);
      ctx.strokeStyle = 'rgba(10,10,10,0.85)';
      ctx.lineWidth = rimW*1.3;
      buildLensPath(ctx, style, leftCx, lensY, lensW, lensH); ctx.stroke();
      buildLensPath(ctx, style, rightCx, lensY, lensW, lensH); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(leftCx + lensW*0.42, lensY - lensH*0.12);
      ctx.quadraticCurveTo(cx, lensY - lensH*0.34, rightCx - lensW*0.42, lensY - lensH*0.12);
      ctx.lineWidth = rimW*1.6;
      ctx.strokeStyle = 'rgba(10,10,10,0.85)';
      ctx.stroke();
      ctx.restore(); // shadow settings cleared
    }

    // ---- pass 1.5: real lens refraction — samples and subtly warps the actual
    // photo behind each lens, like light bending through glass, instead of a
    // flat tinted shape. This is the main thing that reads as "photographic"
    // rather than illustrated.
    if(!isIcon && !opts.noRefraction){
      applyLensRefraction(ctx, style, leftCx, lensY, lensW, lensH);
      applyLensRefraction(ctx, style, rightCx, lensY, lensW, lensH);
    }

    // ---- pass 2: color-matched tint + glass sheen inside each lens ----
    [leftCx, rightCx].forEach(lx=>{
      ctx.save();
      buildLensPath(ctx, style, lx, lensY, lensW, lensH);
      ctx.clip();
      ctx.fillStyle = hexToRgba(color, 0.09);
      ctx.fillRect(lx-lensW, lensY-lensH*1.6, lensW*2, lensH*3.2);
      ctx.fillStyle = glassFill(ctx, lx, lensY, lensW, lensH);
      ctx.fillRect(lx-lensW, lensY-lensH*1.6, lensW*2, lensH*3.2);
      drawReflectionStreak(ctx, lx, lensY, lensW, lensH);
      ctx.restore();
    });

    // ---- pass 3: frame rim, material-graded ----
    ctx.lineWidth = rimW;
    [leftCx, rightCx].forEach(lx=>{
      buildLensPath(ctx, style, lx, lensY, lensW, lensH);
      ctx.strokeStyle = frameGradient(ctx, color, lx, lensY, lensW, lensH);
      ctx.stroke();
    });

    // bridge
    ctx.beginPath();
    ctx.moveTo(leftCx + lensW*0.42, lensY - lensH*0.12);
    ctx.quadraticCurveTo(cx, lensY - lensH*0.34, rightCx - lensW*0.42, lensY - lensH*0.12);
    ctx.strokeStyle = frameGradient(ctx, color, cx, lensY-lensH*0.2, lensW*0.6, lensH*0.6);
    ctx.lineWidth = rimW*0.85;
    ctx.stroke();

    // nose pads intentionally omitted — they rendered as a distracting
    // floating blob against skin tone rather than a subtle detail.

    if(!isIcon){
      // end pieces: from each lens out to the full width of the frame
      if(opts.frame){
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineWidth = rimW*1.3;
        [-1, 1].forEach(sg=>{
          const x0 = cx + sg*(bridge/2 + lensW*0.98), x1 = cx + sg*(half - rimW*0.65);
          ctx.strokeStyle = frameGradient(ctx, color, (x0+x1)/2, lensY - lensH*0.15, lensW*0.4, lensH*0.4);
          ctx.beginPath(); ctx.moveTo(x0, lensY - lensH*0.17); ctx.lineTo(x1, lensY - lensH*0.15); ctx.stroke();
        });
        ctx.restore();
      }
      // hinges
      const hingeSize = Math.max(3, totalWidth*0.022);
      drawHinge(ctx, cx - half + hingeSize*0.5, lensY - lensH*0.15, hingeSize, color);
      drawHinge(ctx, cx + half - hingeSize*0.5, lensY - lensH*0.15, hingeSize, color);

      // curved temple arms, angled back toward the ears (live mode draws its own 3-D arms)
      if(!opts.skipArms){
      ctx.lineCap = 'round';
      ctx.lineWidth = rimW*0.8;
      ctx.strokeStyle = frameGradient(ctx, color, leftCx-lensW*0.8, lensY, lensW*0.6, lensH*0.6);
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      const armX = opts.frame ? totalWidth*0.03 : lensW*0.7;      // seen from the front, real arms run straight back
      ctx.moveTo(cx - half, lensY - lensH*0.15);
      ctx.quadraticCurveTo(cx - half - armX*0.6, lensY - lensH*0.02, cx - half - armX, lensY + lensH*0.32);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx + half, lensY - lensH*0.15);
      ctx.quadraticCurveTo(cx + half + armX*0.6, lensY - lensH*0.02, cx + half + armX, lensY + lensH*0.32);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineCap = 'butt';
      }
    }

    if(style === 'Browline'){
      ctx.lineWidth = Math.max(2.4, totalWidth*0.055);
      ctx.lineCap = 'round';
      [leftCx, rightCx].forEach(lx=>{
        ctx.beginPath();
        ctx.moveTo(lx - lensW*0.5, lensY - lensH*0.42);
        ctx.quadraticCurveTo(lx, lensY - lensH*0.62, lx + lensW*0.5, lensY - lensH*0.42);
        ctx.strokeStyle = frameGradient(ctx, color, lx, lensY-lensH*0.5, lensW, lensH*0.4);
        ctx.stroke();
      });
      ctx.lineCap = 'butt';
    }
    ctx.restore();
  }

  // material-graded stroke style: gives each frame color a believable finish
  // (metal shine for gold, mottled depth for tortoise, acetate sheen for black, subtle tint for crystal)
  function frameGradient(ctx, color, cx, cy, w, h){
    const g = ctx.createLinearGradient(cx-w/2, cy-h/2, cx+w/2, cy+h/2);
    if(color === '#1b1b1b'){
      g.addColorStop(0, '#5a5a5a'); g.addColorStop(0.45, '#1b1b1b'); g.addColorStop(1, '#040404');
    } else if(color === '#6b4226'){
      g.addColorStop(0, '#9c6a3e'); g.addColorStop(0.35, '#3c2716'); g.addColorStop(0.65, '#6b4226'); g.addColorStop(1, '#26160c');
    } else if(color === '#c9a24b'){
      g.addColorStop(0, '#f6e6ae'); g.addColorStop(0.45, '#c9a24b'); g.addColorStop(0.55, '#7d5f28'); g.addColorStop(1, '#dcb768');
    } else if(color === '#e7e3da'){
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.5, '#e7e3da'); g.addColorStop(1, '#b9b3a4');
    } else if(color === '#2b3a55'){
      g.addColorStop(0, '#6c7fa3'); g.addColorStop(0.45, '#2b3a55'); g.addColorStop(1, '#0d1522');
    } else if(color === '#8a9096'){
      g.addColorStop(0, '#e8eaec'); g.addColorStop(0.45, '#9aa0a6'); g.addColorStop(0.55, '#5b6066'); g.addColorStop(1, '#c7cbd1');
    } else if(color === '#5c7a63'){
      g.addColorStop(0, '#8fae95'); g.addColorStop(0.45, '#5c7a63'); g.addColorStop(1, '#2c3f31');
    } else if(color === '#7a2c3c'){
      g.addColorStop(0, '#ab5a6a'); g.addColorStop(0.45, '#7a2c3c'); g.addColorStop(1, '#2c0f16');
    } else {
      g.addColorStop(0, color); g.addColorStop(1, color);
    }
    return g;
  }

  // subtle radial glass sheen for the lens interior, independent of frame color
  function glassFill(ctx, cx, cy, w, h){
    const g = ctx.createRadialGradient(cx-w*0.18, cy-h*0.3, w*0.05, cx, cy, w*0.85);
    g.addColorStop(0, 'rgba(255,255,255,0.20)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.04)');
    g.addColorStop(1, 'rgba(0,0,0,0.10)');
    return g;
  }

  // a soft diagonal highlight suggesting a reflection off the lens
  function drawReflectionStreak(ctx, cx, cy, w, h){
    ctx.save();
    ctx.globalAlpha = 0.30;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx - w*0.32, cy - h*0.55);
    ctx.lineTo(cx - w*0.12, cy - h*0.55);
    ctx.lineTo(cx - w*0.32, cy + h*0.18);
    ctx.lineTo(cx - w*0.52, cy + h*0.18);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function hexToRgba(hex, alpha){
    const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
    return 'rgba('+r+','+g+','+b+','+alpha+')';
  }

  // Samples the real photo pixels sitting behind a lens and redraws them with a
  // subtle radial warp (magnified near the center, like a real prescription
  // lens bending light), clipped to the lens shape. This is what makes the
  // preview read as photographic rather than a flat illustrated overlay.
  // Uses ctx.getTransform() so it works correctly regardless of the rotation
  // already applied by the caller (getImageData/putImageData always operate
  // in raw device pixels, ignoring the current transform).
  function applyLensRefraction(ctx, style, localCx, localCy, lensW, lensH){
    const rx = lensW/2, ry = lensH/2;
    const canvasW = ctx.canvas.width, canvasH = ctx.canvas.height;
    let m;
    try{ m = ctx.getTransform(); } catch(e){ return; }
    const world = m.transformPoint({x:localCx, y:localCy});
    const W = Math.min(500, Math.max(4, Math.ceil(rx*2)+6));
    const H = Math.min(500, Math.max(4, Math.ceil(ry*2)+6));
    if(W > canvasW || H > canvasH) return; // photo too small to sample safely — skip, tint/sheen still show
    const sx = Math.round(Math.max(0, Math.min(world.x - W/2, canvasW-W)));
    const sy = Math.round(Math.max(0, Math.min(world.y - H/2, canvasH-H)));
    let src;
    try{ src = ctx.getImageData(sx, sy, W, H); } catch(e){ return; }
    const dst = ctx.createImageData(W,H);
    const sD = src.data, dD = dst.data;
    const centerX = world.x - sx, centerY = world.y - sy;
    for(let j=0;j<H;j++){
      for(let i=0;i<W;i++){
        const dx = i-centerX, dy = j-centerY;
        const nx = dx/rx, ny = dy/ry;
        const r2 = nx*nx + ny*ny;
        const di = (j*W+i)*4;
        if(r2 > 1.1){ dD[di+3] = 0; continue; }
        const r = Math.sqrt(r2);
        const warp = 1 + 0.16*(1 - Math.min(r,1)); // magnify slightly toward the lens center
        let sxf = centerX + dx*warp, syf = centerY + dy*warp;
        sxf = Math.max(0, Math.min(W-1.001, sxf));
        syf = Math.max(0, Math.min(H-1.001, syf));
        const x0 = Math.floor(sxf), y0 = Math.floor(syf);
        const x1 = Math.min(W-1, x0+1), y1 = Math.min(H-1, y0+1);
        const fx = sxf-x0, fy = syf-y0;
        for(let c=0;c<4;c++){
          const p00 = sD[(y0*W+x0)*4+c], p10 = sD[(y0*W+x1)*4+c];
          const p01 = sD[(y1*W+x0)*4+c], p11 = sD[(y1*W+x1)*4+c];
          const top = p00 + (p10-p00)*fx, bot = p01 + (p11-p01)*fx;
          dD[di+c] = top + (bot-top)*fy;
        }
      }
    }
    const tmp = document.createElement('canvas');
    tmp.width = W; tmp.height = H;
    tmp.getContext('2d').putImageData(dst, 0, 0);

    ctx.save();
    buildLensPath(ctx, style, localCx, localCy, lensW, lensH);
    ctx.clip(); // clip is fixed in device space now, survives the transform reset below
    ctx.setTransform(1,0,0,1,0,0);
    ctx.drawImage(tmp, sx, sy);
    ctx.restore();
  }

  function drawNosePad(ctx, x, y, size){
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, size, size*1.5, 0, 0, Math.PI*2);
    ctx.fillStyle = 'rgba(225,225,225,0.4)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.3)';
    ctx.lineWidth = 0.6;
    ctx.stroke();
    ctx.restore();
  }

  function drawHinge(ctx, x, y, size, color){
    ctx.save();
    ctx.fillStyle = frameGradient(ctx, color, x, y, size*2, size*2);
    roundRectPath(ctx, x-size/2, y-size/2, size, size, size*0.3);
    ctx.fill();
    ctx.restore();
  }

  // builds the lens outline path without filling/stroking, so it can be reused
  // for shadows, clipping, and the visible stroke
  function buildLensPath(ctx, style, cx, cy, w, h){
    const rx = w/2, ry = h/2;
    ctx.beginPath();
    if(style === 'Round' || style === 'Oval'){
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI*2);
    } else if(style === 'Square' || style === 'Browline'){
      const r = Math.min(rx,ry)*0.28;
      roundRectPath(ctx, cx-rx, cy-ry, w, h, r);
    } else if(style === 'Aviator'){
      ctx.moveTo(cx-rx, cy-ry*0.15);
      ctx.bezierCurveTo(cx-rx, cy-ry*1.15, cx-rx*0.25, cy-ry*1.2, cx, cy-ry*1.1);
      ctx.bezierCurveTo(cx+rx*0.25, cy-ry*1.2, cx+rx, cy-ry*1.15, cx+rx, cy-ry*0.15);
      ctx.bezierCurveTo(cx+rx, cy+ry*0.55, cx+rx*0.35, cy+ry*1.05, cx, cy+ry*1.1);
      ctx.bezierCurveTo(cx-rx*0.35, cy+ry*1.05, cx-rx, cy+ry*0.55, cx-rx, cy-ry*0.15);
    } else if(style === 'Cat-Eye'){
      ctx.moveTo(cx-rx, cy);
      ctx.bezierCurveTo(cx-rx, cy-ry*0.9, cx-rx*0.5, cy-ry*1.05, cx+rx*0.55, cy-ry*1.35);
      ctx.bezierCurveTo(cx+rx*1.15, cy-ry*1.5, cx+rx*1.15, cy-ry*0.5, cx+rx, cy-ry*0.15);
      ctx.bezierCurveTo(cx+rx*0.85, cy+ry*0.85, cx-rx*0.2, cy+ry*1.05, cx-rx*0.7, cy+ry*0.85);
      ctx.bezierCurveTo(cx-rx*1.0, cy+ry*0.65, cx-rx, cy+ry*0.35, cx-rx, cy);
    } else {
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI*2);
    }
    ctx.closePath();
  }

  function roundRectPath(ctx, x, y, w, h, r){
    ctx.moveTo(x+r, y);
    ctx.arcTo(x+w, y, x+w, y+h, r);
    ctx.arcTo(x+w, y+h, x, y+h, r);
    ctx.arcTo(x, y+h, x, y, r);
    ctx.arcTo(x, y, x+w, y, r);
  }

  function drawGlassesIcon(ctx, style, cx, cy, totalWidth, color){
    drawGlasses(ctx, style, cx, cy, totalWidth, color, true);
  }

  // Read-only summary of the current result, used by eval.js (research mode).
  window.__fypSnapshot = function(){
    if(!state.metrics || !state.shape) return null;
    const m = state.metrics, a = state.asym || {};
    return {
      source: state.source, shape: state.shape,
      lw: m.faceLength / m.cheekboneWidth, fh: m.foreheadWidth / m.cheekboneWidth, jw: m.jawWidth / m.cheekboneWidth,
      asymLevel: a.level || '', heightScore: a.heightScore, widthScore: a.widthScore, turnPct: a.turnPct,
      frames: a.frames || 0, stability: a.stability || '', pdSource: getPD().source,
      topFrame: (state.ranked && state.ranked[0]) ? state.ranked[0].frame.name : ''
    };
  };

  // Called by scanner.js when an automatic face scan succeeds.
  // Points are already in photoCanvas pixel coordinates, in the same 10-key shape as manual calibration.
  window.__fypAcceptScan = function(canvas, pts, extra){
    state.scanPDmm = (extra && extra.pdMm) || null;
    state.photoCanvas = canvas;
    state.points = pts;
    state.scanSamples = (extra && extra.samples) || null;
    state.scanLight = (extra && extra.light) || null;
    if(!(extra && extra.live && state.stream)) stopCamera();   // live camera scan keeps the stream open
    computeAndShowResults();
  };

  // ---------- LIVE try-on (camera source only) ----------
  // After a camera scan we keep the stream open and, every frame, re-detect the face
  // (scanner.js exposes window.__fypDetect) and redraw the glasses on it, so the user
  // can turn their head freely. Uploaded photos never enter this path.
  const liveVideo  = document.getElementById('liveVideo');
  const liveHint   = document.getElementById('liveHint');
  const liveToggle = document.getElementById('liveToggle');
  let liveRunning = false, liveRaf = 0, liveLastT = -1;
  let livePose = null, livePoseAt = 0, liveHintText = null;

  // tiny 3-vector helpers
  function vadd(a,b){ return {x:a.x+b.x, y:a.y+b.y, z:a.z+b.z}; }
  function vsub(a,b){ return {x:a.x-b.x, y:a.y-b.y, z:a.z-b.z}; }
  function vscale(a,k){ return {x:a.x*k, y:a.y*k, z:a.z*k}; }
  function vdot(a,b){ return a.x*b.x + a.y*b.y + a.z*b.z; }
  function vlen(a){ return Math.hypot(a.x, a.y, a.z); }
  function vnorm(a){ const l = vlen(a) || 1; return {x:a.x/l, y:a.y/l, z:a.z/l}; }
  function vcross(a,b){ return {x:a.y*b.z-a.z*b.y, y:a.z*b.x-a.x*b.z, z:a.x*b.y-a.y*b.x}; }

  function liveSupported(){
    return state.source === 'camera' && typeof window.__fypDetect === 'function' &&
           typeof window.__fypLiveReady === 'function' && window.__fypLiveReady();
  }

  function showLiveHint(text){
    if(text === liveHintText) return;
    liveHintText = text;
    liveHint.style.display = text ? '' : 'none';
    liveHint.innerHTML = text || '';
  }

  function fitPreviewToPhoto(){
    const canvas = document.getElementById('previewCanvas');
    const fit = sizeCanvasToFit(canvas, state.photoCanvas.width, state.photoCanvas.height, document.getElementById('previewStage'), 480);
    state.previewScale = fit.scale;
  }
  function fitLiveCanvas(){
    const canvas = document.getElementById('previewCanvas');
    sizeCanvasToFit(canvas, liveVideo.videoWidth, liveVideo.videoHeight, document.getElementById('previewStage'), 480);
  }

  // Head pose from landmarks, in canvas pixels, on the MIRRORED frame (what the user sees).
  //   ex = face "right" axis, ey = face "down" axis, ez = face "backwards" axis (into the head).
  // Projecting ex/ey onto the screen gives roll + yaw foreshortening + pitch shear in one go,
  // and ez tells us where the temple arms point on screen.
  // Size comes from 3-D distances (x,y,z), so it doesn't shrink when the head turns.
  function computeLivePose(lm, cw, ch, m){
    const P = i => ({ x:(1-lm[i].x)*cw, y:lm[i].y*ch, z:lm[i].z*cw });
    const sideDir = (a,b)=>{ let v = vsub(P(a),P(b)); if(v.x < 0) v = vscale(v,-1); return vnorm(v); };
    const ex = vnorm(vadd(vadd(sideDir(234,454), sideDir(127,356)), sideDir(21,251)));
    const down = vsub(P(152), P(10));
    const ey = vnorm(vsub(down, vscale(ex, vdot(down, ex))));
    const ez = vcross(ex, ey);
    const e1 = P(468), e2 = P(473);
    const mid = vscale(vadd(e1, e2), 0.5);
    // how much bigger/smaller is the face now than in the calibrated photo?
    const f1 = vlen(vsub(e1, e2)) / m.ipd;
    const f2 = vlen(vsub(P(234), P(454))) / m.cheekboneWidth;
    const W  = tryWidthPx() * (f1 + f2) / 2;               // same real-size rule as the static preview
    const d  = W * 0.09;                                    // frame front sits a little ahead of the eyes
    return { cx: mid.x - ez.x*d, cy: mid.y - ez.y*d, W, ex, ey, ez };
  }

  function smoothPose(prev, next, a){
    if(!prev) return next;
    const mix  = (p,n)=> p + (n-p)*a;
    const mixV = (p,n)=> ({x:mix(p.x,n.x), y:mix(p.y,n.y), z:mix(p.z,n.z)});
    const ex = vnorm(mixV(prev.ex, next.ex));
    const ey = vnorm(vsub(mixV(prev.ey, next.ey), vscale(ex, vdot(mixV(prev.ey, next.ey), ex))));
    return { cx:mix(prev.cx,next.cx), cy:mix(prev.cy,next.cy), W:mix(prev.W,next.W), ex, ey, ez:vcross(ex,ey) };
  }

  function drawLiveGlasses(ctx, pose, style, color){
    const W = pose.W, ex = pose.ex, ey = pose.ey, ez = pose.ez;
    if(!isFinite(W) || W <= 0) return;
    const frame = currentFrame();
    const {lensH, half} = lensDims(style, W, frame);
    const hx = half, hy = -lensH*0.15;      // hinge position, matches drawGlasses()
    const at = (lx,ly,lz)=>({ x: pose.cx + lx*ex.x + ly*ey.x + lz*ez.x, y: pose.cy + lx*ex.y + ly*ey.y + lz*ez.y });
    const rimW = Math.max(1.3, W*0.022);

    // temple arms in 3-D, drawn first so the frame overlaps the hinge.
    // The arm on the far side of a turned head is hidden behind the head, so it fades out.
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    [-1, 1].forEach(sg=>{
      const zSide = sg * ex.z;                                // > 0  ->  this side is farther from the camera
      const alpha = zSide > 0 ? clamp(1 - zSide*5, 0, 1) : 1;
      if(alpha < 0.04) return;
      const p0 = at(sg*hx, hy, 0);
      const p1 = at(sg*hx*1.08, hy, W*0.62);
      const c  = at(sg*hx*1.12, hy, W*0.82);
      const p2 = at(sg*hx*1.12, hy + lensH*0.4, W*0.95);
      ctx.globalAlpha = alpha * 0.95;
      ctx.lineWidth = rimW * 0.85;
      ctx.strokeStyle = frameGradient(ctx, color, p0.x, p0.y, W*0.5, W*0.5);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.quadraticCurveTo(c.x, c.y, p2.x, p2.y);
      ctx.stroke();
    });
    ctx.restore();

    // front frame: the normal 2-D drawing, mapped through the head's orientation
    ctx.save();
    ctx.transform(ex.x, ex.y, ey.x, ey.y, pose.cx, pose.cy);
    drawGlasses(ctx, style, 0, 0, W, color, false, { skipArms:true, noRefraction:true, frame });
    ctx.restore();
  }

  function liveLoop(){
    if(!liveRunning) return;
    liveRaf = requestAnimationFrame(liveLoop);
    const v = liveVideo;
    if(v.readyState < 2 || !v.videoWidth) return;
    const canvas = document.getElementById('previewCanvas');
    const ctx = canvas.getContext('2d');
    const cw = canvas.width, ch = canvas.height;

    if(v.currentTime !== liveLastT){                          // only run the model on new camera frames
      liveLastT = v.currentTime;
      let res = null;
      try{ res = window.__fypDetect(v); }catch(e){ res = null; }
      const lm = res && res.faceLandmarks && res.faceLandmarks[0];
      if(lm && state.metrics){
        const now = performance.now();
        const raw = computeLivePose(lm, cw, ch, state.metrics);
        const stale = now - livePoseAt > 400;
        livePose = smoothPose(stale ? null : livePose, raw, 0.55);
        livePoseAt = now;
      }
    }

    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,cw,ch);
    ctx.save(); ctx.translate(cw,0); ctx.scale(-1,1);         // mirror, same as the scan preview
    ctx.drawImage(v, 0, 0, cw, ch);
    ctx.restore();

    if(livePose && performance.now() - livePoseAt < 400){
      if(state.selectedStyle) drawLiveGlasses(ctx, livePose, state.selectedStyle, state.selectedColor);
      showLiveHint('Live — turn your head slowly to check the side profile');
    } else {
      showLiveHint('Face not found — look at the camera');
    }
  }

  async function startLive(){
    if(!liveSupported()){ liveToggle.style.display = 'none'; return; }
    try{
      if(!state.stream){                                      // manual-capture / recalibrate paths closed the camera
        state.stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:'user' }, audio:false });
      }
    }catch(err){
      liveToggle.style.display = 'none';
      showLiveHint('Live view unavailable (' + (err.message || err.name) + ') — showing your captured photo.');
      return;
    }
    if(currentScreen !== 'results'){ stopCamera(); return; }  // user left while the camera was starting
    liveVideo.srcObject = state.stream;
    try{ await liveVideo.play(); }catch(e){}
    if(!liveVideo.videoWidth) await new Promise(r=>liveVideo.addEventListener('loadeddata', r, { once:true }));
    if(currentScreen !== 'results') return;
    fitLiveCanvas();
    liveToggle.style.display = '';
    liveToggle.textContent = 'Show captured photo instead';
    livePose = null; liveLastT = -1; liveHintText = null;
    liveRunning = true;
    liveLoop();
  }

  function stopLive(){
    liveRunning = false;
    cancelAnimationFrame(liveRaf);
    livePose = null;
    if(liveVideo) liveVideo.srcObject = null;
    if(liveToggle) liveToggle.style.display = 'none';
    showLiveHint('');
  }

  liveToggle.addEventListener('click', ()=>{
    if(liveRunning){                                          // freeze on the captured photo
      liveRunning = false;
      cancelAnimationFrame(liveRaf);
      fitPreviewToPhoto();
      drawPreview();
      showLiveHint('');
      liveToggle.textContent = 'Back to live camera';
    } else {                                                  // resume live
      fitLiveCanvas();
      livePose = null; liveLastT = -1;
      liveRunning = true;
      liveToggle.textContent = 'Show captured photo instead';
      liveLoop();
    }
  });

  // ---------- responsive re-fit on resize / orientation change ----------
  // Canvases are sized once when a screen is entered, so without this a phone
  // rotation (or the on-screen keyboard resizing the viewport) leaves them
  // stuck at the old, wrong size instead of reflowing like the rest of the page.
  let resizeTimer = null;
  function onViewportResize(){
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(()=>{
      if(!state.photoCanvas) return;
      if(document.getElementById('screen-calibrate').style.display !== 'none'){
        setupCalCanvas();
      } else if(document.getElementById('screen-crop').style.display !== 'none'){
        // rescale the existing crop box proportionally so it stays put visually
        const oldW = cropCanvas.width, oldH = cropCanvas.height;
        const fit = sizeCanvasToFit(cropCanvas, state.cropNaturalW, state.cropNaturalH, document.getElementById('cropStage'), 640);
        state.cropScale = fit.scale;
        if(oldW && oldH){
          const rx = fit.w/oldW, ry = fit.h/oldH;
          state.crop = { x:state.crop.x*rx, y:state.crop.y*ry, w:state.crop.w*rx, h:state.crop.h*ry };
        }
        drawCrop();
      } else if(document.getElementById('screen-results').style.display !== 'none'){
        if(liveRunning){ fitLiveCanvas(); }
        else { fitPreviewToPhoto(); drawPreview(); }
      }
    }, 150);
  }
  window.addEventListener('resize', onViewportResize);
  window.addEventListener('orientationchange', onViewportResize);

})();
