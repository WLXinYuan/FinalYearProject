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
    shape: null,
    selectedStyle: null,
    selectedColor: '#1b1b1b',
    stream: null,
    calScale: 1,
    previewScale: 1,
    userPDmm: null,
    scanPDmm: null,        // PD in mm measured from the iris during an auto scan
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
    uploadCard.addEventListener(evt, (e)=>{ e.preventDefault(); e.stopPropagation(); uploadCard.style.borderColor = '#c8935a'; });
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
    if (foreheadToCheek < 0.90 && jawToCheek < 0.90) return 'Diamond';
    if (jawToCheek > 1.05 && foreheadToCheek < 0.95) return 'Triangle';
    if (ratioLW > 1.35) return 'Oblong';
    if (jawToCheek > 0.93 && foreheadToCheek > 0.93 && ratioLW < 1.15) return 'Square';
    if (ratioLW < 1.05 && jawToCheek < 0.93) return 'Round';
    return 'Oval';
  }

  function computeAndShowResults(){
    const m = computeMetrics(state.points);
    state.metrics = m;
    state.shape = classifyShape(m);
    renderResults();
    showScreen('results', 4, 'STAGE 04 / RESULTS');
    if(state.source === 'camera') startLive();   // uploads keep the still-photo preview
  }

  document.getElementById('btnRecalibrate').addEventListener('click', goToCalibrate);
  document.getElementById('btnStartOver').addEventListener('click', ()=>{
    stopCamera();
    state.points = {}; state.metrics=null; state.shape=null; state.selectedStyle=null; state.userPDmm=null; state.scanPDmm=null;
    const pdInput = document.getElementById('pdInput');
    if(pdInput) pdInput.value = '';
    const pdWrap = document.getElementById('pdInputWrap');
    if(pdWrap) pdWrap.style.display = 'none';
    showScreen('start', 1, 'STAGE 01 / INPUT');
  });

  // ---------- results rendering ----------
  const DEFAULT_PD_MM = 63; // population-average adult pupillary distance, used when the user doesn't know their own

  function renderMeasurementGrid(){
    const m = state.metrics;
    const grid = document.getElementById('measureGrid');
    const usingReal = state.userPDmm != null && isFinite(state.userPDmm) && state.userPDmm > 0;
    // Pupil distance in pixels comes straight from points 9 & 10 (eyeL/eyeR).
    // We only need a real-world mm value to turn that pixel measurement into cm:
    // use the customer's entered PD if they gave one, otherwise the population
    // average — no need to ask by default.
    const usingScan = !usingReal && state.scanPDmm != null;
    const pdMm = usingReal ? state.userPDmm : (usingScan ? state.scanPDmm : DEFAULT_PD_MM);
    const mmPerPx = pdMm / m.ipd;

    function toCm(px){ return ((px*mmPerPx)/10).toFixed(1)+' cm'; }

    grid.innerHTML = [
      ['Face length', toCm(m.faceLength)],
      ['Forehead width', toCm(m.foreheadWidth)],
      ['Cheekbone width', toCm(m.cheekboneWidth)],
      ['Jaw width', toCm(m.jawWidth)],
      ['Pupil distance (PD)', pdMm.toFixed(1)+' mm'+(usingReal?'':(usingScan?'':' (est.)'))]
    ].map(([k,v])=>'<div class="measure-cell"><div class="k">'+k+'</div><div class="v">'+v+'</div></div>').join('');
  }

  document.getElementById('pdInput').addEventListener('input', (e)=>{
    const val = parseFloat(e.target.value);
    state.userPDmm = (e.target.value.trim() !== '' && isFinite(val) && val > 0) ? val : null;
    renderMeasurementGrid();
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
  });

  function renderResults(){
    const m = state.metrics;
    renderMeasurementGrid();

    document.getElementById('shapeName').textContent = state.shape;
    const rec = RECS[state.shape];
    document.getElementById('shapeNote').textContent = rec.note + ' Best-fit styles: ' + rec.frames.join(', ') + '.';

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
        state.selectedStyle = styleName;
        [...gallery.children].forEach(c=>c.classList.remove('active'));
        card.classList.add('active');
        drawPreview();
      });
      gallery.appendChild(card);
      const c = card.querySelector('canvas');
      drawGlassesIcon(c.getContext('2d'), styleName, 65, 30, 90, state.selectedColor);
    });

    state.selectedStyle = resolveStyleName(rec.frames[0]);
    [...gallery.children].forEach(c=>{
      if(c.querySelector('.label').textContent === state.selectedStyle) c.classList.add('active');
    });

    fitPreviewToPhoto();
    drawPreview();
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
    // Sizing guideline from face-shape research: frames should cover ~85% of
    // temple width, regardless of face shape.
    const totalWidth = state.metrics.foreheadWidth * 0.85 * s;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    drawGlasses(ctx, state.selectedStyle, 0, 0, totalWidth, state.selectedColor, false);
    ctx.restore();
  }

  // ---------- glasses drawing ----------
  // frame proportions shared by the static preview and the live renderer
  function lensDims(style, totalWidth){
    const bridge = totalWidth * 0.14;
    const lensW = (totalWidth - bridge) / 2;
    let lensH;
    switch(style){
      case 'Aviator': lensH = lensW * 0.92; break;
      case 'Cat-Eye': lensH = lensW * 0.68; break;
      case 'Browline': lensH = lensW * 0.62; break;
      case 'Oval': lensH = lensW * 0.72; break;
      default: lensH = lensW * 0.66;
    }
    return {bridge, lensW, lensH};
  }

  function drawGlasses(ctx, style, cx, cy, totalWidth, color, isIcon, opts){
    opts = opts || {};
    const {bridge, lensW, lensH} = lensDims(style, totalWidth);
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
      // hinges
      const hingeSize = Math.max(3, totalWidth*0.022);
      drawHinge(ctx, leftCx - lensW*0.48, lensY - lensH*0.15, hingeSize, color);
      drawHinge(ctx, rightCx + lensW*0.48, lensY - lensH*0.15, hingeSize, color);

      // curved temple arms, angled back toward the ears (live mode draws its own 3-D arms)
      if(!opts.skipArms){
      ctx.lineCap = 'round';
      ctx.lineWidth = rimW*0.8;
      ctx.strokeStyle = frameGradient(ctx, color, leftCx-lensW*0.8, lensY, lensW*0.6, lensH*0.6);
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.moveTo(leftCx - lensW*0.48, lensY - lensH*0.15);
      ctx.quadraticCurveTo(leftCx - lensW*0.9, lensY - lensH*0.02, leftCx - lensW*1.2, lensY + lensH*0.32);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rightCx + lensW*0.48, lensY - lensH*0.15);
      ctx.quadraticCurveTo(rightCx + lensW*0.9, lensY - lensH*0.02, rightCx + lensW*1.2, lensY + lensH*0.32);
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

  // Called by scanner.js when an automatic face scan succeeds.
  // Points are already in photoCanvas pixel coordinates, in the same 10-key shape as manual calibration.
  window.__fypAcceptScan = function(canvas, pts, extra){
    state.scanPDmm = (extra && extra.pdMm) || null;
    state.photoCanvas = canvas;
    state.points = pts;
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
    const W  = m.foreheadWidth * 0.85 * (f1 + f2) / 2;     // same 85%-of-temple-width rule as the static preview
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
    const {bridge, lensW, lensH} = lensDims(style, W);
    const hx = bridge/2 + lensW*0.98, hy = -lensH*0.15;      // hinge position, matches drawGlasses()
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
    drawGlasses(ctx, style, 0, 0, W, color, false, { skipArms:true, noRefraction:true });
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