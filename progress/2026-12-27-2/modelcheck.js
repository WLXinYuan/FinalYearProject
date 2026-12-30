// AI face-shape step. Runs a pretrained classifier (fahd9999/model_85_nn_, converted to ONNX by convert_model.py)
// in the browser. script.js then combines it with the measurements (see fuseWithModel in script.js).
//
// Needs the file  face_shape.onnx  next to index.html. If the file or the library can't be loaded, the panel says so
// and the rest of the site works as before.
//
// Facts taken from the model's own inference.py: input 224x224 RGB, ImageNet mean/std, classes in this order:
// Heart, Oblong, Oval, Round, Square. There is NO Diamond or Triangle class.
(function(){
  'use strict';
  const MODEL_URL = 'face_shape.onnx';
  const ORT_URL   = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.1/dist/ort.min.js';
  const CLASSES   = ['Heart', 'Oblong', 'Oval', 'Round', 'Square'];
  const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
  const SIZE = 224;

  let ortPromise = null, sessionPromise = null;
  let lastKey = null, lastResult = null, runId = 0;

  function loadOrt(){
    if(window.ort) return Promise.resolve(window.ort);
    if(!ortPromise) ortPromise = new Promise((res, rej)=>{
      const s = document.createElement('script');
      s.src = ORT_URL; s.onload = ()=>res(window.ort); s.onerror = ()=>rej(new Error('onnxruntime-web could not be loaded'));
      document.head.appendChild(s);
    });
    return ortPromise;
  }
  function getSession(){
    if(!sessionPromise) sessionPromise = loadOrt().then(ort => ort.InferenceSession.create(MODEL_URL, {executionProviders:['wasm']}));
    return sessionPromise;
  }

  // Square crop around the face (hairline to chin, cheekbone to cheekbone, plus a margin), resized to 224x224.
  // The margin is my choice; the model card doesn't say how its training photos were cropped.
  function cropFace(canvas, pts, k){
    const xs = ['templeL','templeR','cheekL','cheekR','jawL','jawR','chin','hairline'].map(k => pts[k].x);
    const ys = ['templeL','templeR','cheekL','cheekR','jawL','jawR','chin','hairline'].map(k => pts[k].y);
    const minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    const minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const side = Math.max((maxY - minY) * 1.25, (maxX - minX) * 1.45) * (k || 1);
    const out = document.createElement('canvas'); out.width = SIZE; out.height = SIZE;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.drawImage(canvas, cx - side/2, cy - side/2, side, side, 0, 0, SIZE, SIZE);   // outside the photo stays black
    return out;
  }

  function toTensorData(canvas){
    const d = canvas.getContext('2d').getImageData(0, 0, SIZE, SIZE).data;
    const f = new Float32Array(3 * SIZE * SIZE), plane = SIZE * SIZE;
    for(let i = 0; i < plane; i++){
      for(let c = 0; c < 3; c++) f[c * plane + i] = (d[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    }
    return f;
  }
  function softmax(a){
    const m = Math.max.apply(null, a), e = a.map(v => Math.exp(v - m)), s = e.reduce((x, y) => x + y, 0);
    return e.map(v => v / s);
  }

  async function classifyCrop(ort, session, crop){
    const input = new ort.Tensor('float32', toTensorData(crop), [1, 3, SIZE, SIZE]);
    const out = await session.run({[session.inputNames[0]]: input});
    const probs = softmax(Array.from(out[session.outputNames[0]].data));
    return CLASSES.map((name, i) => ({name, p: probs[i]})).sort((a, b) => b.p - a.p);
  }

  // The model's answer moves with the crop and from frame to frame, so the final probabilities are the average over
  // three crops (tighter, normal, looser) of the same photo. This steadies the answer; it does not remove any bias.
  async function classify(canvas, pts){
    const [ort, session] = await Promise.all([loadOrt(), getSession()]);
    const sum = CLASSES.map(() => 0);
    let thumb = '';
    for(const k of [0.8, 1, 1.3]){
      const crop = cropFace(canvas, pts, k);
      if(k === 1) thumb = crop.toDataURL('image/jpeg', 0.8);
      const input = new ort.Tensor('float32', toTensorData(crop), [1, 3, SIZE, SIZE]);
      const out = await session.run({[session.inputNames[0]]: input});
      softmax(Array.from(out[session.outputNames[0]].data)).forEach((p, i) => { sum[i] += p / 3; });
    }
    const ranked = CLASSES.map((name, i) => ({name, p: sum[i]})).sort((x, y) => y.p - x.p);
    return {ranked, thumb};
  }

  function esc(s){ return String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

  function render(el, res, measured, fused){
    const line = res.ranked.slice(0, 3).map(r => esc(r.name) + ' ' + Math.round(r.p * 100) + '%').join(' \u00b7 ');
    const who = fused.why === 'model'
      ? 'decided by the AI model'
      : 'from the measurements, which decide Heart, Diamond, Oblong and Triangle';
    el.innerHTML = '<div class="mc-title">Face shape: AI model + measurements</div>' +
      '<div style="display:flex;gap:10px;align-items:flex-start"><img src="' + res.thumb + '" width="72" height="72" alt="crop the model saw" style="border-radius:6px"><div>' +
      '<div>Final: <b>' + esc(fused.shape) + '</b> (' + who + ')</div>' +
      '<div>AI model: ' + line + ' (average of 3 crops)</div>' +
      '<div>Measurements: ' + esc(measured) + '</div></div></div>';
  }

  // Called by script.js after the results are shown. `measured` is the shape currently used for recommendations.
  window.__fypModelCheck = async function(canvas, pts, measured, fuse){
    const el = document.getElementById('modelCheck');
    if(!el || !canvas || !pts) return;
    const key = canvas.width + 'x' + canvas.height + '|' + JSON.stringify(pts);
    const myRun = ++runId;
    if(key === lastKey && lastResult){ render(el, lastResult, measured, fuse(lastResult.ranked)); return; }
    el.innerHTML = '<div class="mc-title">Face shape: AI model + measurements</div><div>Checking with the AI model… (measurements shown above for now)</div>';
    try{
      const ranked = await classify(canvas, pts);
      if(myRun !== runId) return;                 // a newer check has started
      lastKey = key; lastResult = ranked;
      render(el, ranked, measured, fuse(ranked.ranked));
    }catch(err){
      if(myRun !== runId) return;
      console.warn('AI model check failed:', err);
      el.innerHTML = '<div class="mc-title">Face shape: AI model + measurements</div><div>AI model not available (' + esc(err && err.message ? err.message : 'unknown error') + '), so the measurements decide the face shape.</div>';
    }
  };
})();