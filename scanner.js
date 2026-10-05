import { FaceLandmarker, FilesetResolver } from "./vendor/vision_bundle.mjs";

// ---- config -------------------------------------------------------------
const MODEL_URL = "models/face_landmarker.task"; // you download this once (see README)
const WASM_DIR  = "vendor/wasm";
const HOLD_MS   = 1200;   // how long the face must stay steady before auto-capture
const MOVE_TOL  = 0.012;  // max nose movement (fraction of frame width) between frames

// MediaPipe landmark indices for the 10 points your measurement code expects.
// Pairs are sorted by x at capture time, so "L" = left side of the (mirrored) photo.
const IDX = {
  top: 10, chin: 152,
  temple: [21, 251],
  cheek:  [234, 454],
  jaw:    [172, 397],
  eye:    [468, 473]       // iris centres
};

const video   = document.getElementById("video");
const overlay = document.getElementById("scanOverlay");
const stage   = document.getElementById("stage");
const hint    = document.getElementById("scanHint");

let landmarker = null, loading = null, running = false, rafId = 0;
let steadySince = 0, lastNose = null, lastTs = -1;

function setHint(html, ok = false) {
  hint.innerHTML = html;
  stage.classList.toggle("scan-ok", ok);
}

async function loadModel() {
  if (landmarker) return landmarker;
  if (!loading) {
    loading = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(WASM_DIR);
      try {
        return await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
          runningMode: "VIDEO", numFaces: 1
        });
      } catch (e) {            // GPU not available -> CPU
        return await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
          runningMode: "VIDEO", numFaces: 1
        });
      }
    })();
  }
  landmarker = await loading;
  return landmarker;
}

// ---- quality checks -----------------------------------------------------
function checkFace(lm) {
  const xs = lm.map(p => p.x), ys = lm.map(p => p.y);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  const nose = lm[1];
  if (Math.min(...xs) < 0.02 || Math.max(...xs) > 0.98 || Math.min(...ys) < 0.02 || Math.max(...ys) > 0.98)
    return { ok: false, msg: "Keep your whole face inside the frame" };
  if (w < 0.25 && h < 0.4) return { ok: false, msg: "Move a little closer" };
  if (w > 0.75 || h > 0.95) return { ok: false, msg: "Move a little back" };
  // yaw: nose should sit midway between the two cheek edges
  const l = lm[IDX.cheek[0]].x, r = lm[IDX.cheek[1]].x;
  const t = (nose.x - Math.min(l, r)) / Math.abs(r - l);
  if (t < 0.42 || t > 0.58) return { ok: false, msg: "Face the camera straight on" };
  // roll: eyes roughly level
  const e1 = lm[IDX.eye[0]], e2 = lm[IDX.eye[1]];
  if (Math.abs(Math.atan2(e2.y - e1.y, e2.x - e1.x)) > 0.14)
    return { ok: false, msg: "Keep your head level" };
  return { ok: true, nose };
}

// ---- draw guide + key points -------------------------------------------
function drawOverlay(lm, ok) {
  const w = overlay.width = video.videoWidth, h = overlay.height = video.videoHeight;
  const ctx = overlay.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  if (!lm) return;
  const keys = [IDX.top, IDX.chin, ...IDX.temple, ...IDX.cheek, ...IDX.jaw, ...IDX.eye];
  ctx.fillStyle = ok ? "#6f9a8d" : "#c8935a";
  keys.forEach(i => {
    ctx.beginPath();
    ctx.arc(lm[i].x * w, lm[i].y * h, Math.max(3, w * 0.006), 0, Math.PI * 2);
    ctx.fill();
  });
  if (ok && steadySince) {                 // progress bar along the bottom
    const p = Math.min(1, (performance.now() - steadySince) / HOLD_MS);
    ctx.fillStyle = "#6f9a8d";
    ctx.fillRect(0, h - 6, w * p, 6);
  }
}

// ---- convert landmarks -> your 10 manual points -------------------------
function buildPoints(lm, w, h) {
  // work on the MIRRORED frame (same as the preview the user saw)
  const P = i => ({ x: (1 - lm[i].x) * w, y: lm[i].y * h });
  const pair = ([a, b]) => { const A = P(a), B = P(b); return A.x <= B.x ? [A, B] : [B, A]; };

  const chin = P(IDX.chin), top = P(IDX.top);
  // landmark 10 sits slightly below the true hairline; extend along chin->top by ~12%
  const hairline = { x: top.x + (top.x - chin.x) * 0.12, y: top.y + (top.y - chin.y) * 0.12 };

  const [templeL, templeR] = pair(IDX.temple);
  const [cheekL, cheekR]   = pair(IDX.cheek);
  const [jawL, jawR]       = pair(IDX.jaw);
  const [eyeL, eyeR]       = pair(IDX.eye);
  return { hairline, templeL, templeR, cheekL, cheekR, jawL, jawR, chin, eyeL, eyeR };
}

function captureNow(lm) {
  const w = video.videoWidth, h = video.videoHeight;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.translate(w, 0); ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, w, h);
  const pts = buildPoints(lm, w, h);
  stop();
  window.__fypAcceptScan(c, pts);
}

// ---- main loop ----------------------------------------------------------
function loop() {
  if (!running) return;
  rafId = requestAnimationFrame(loop);
  if (video.readyState < 2 || video.currentTime === lastTs) return;
  lastTs = video.currentTime;

  const res = landmarker.detectForVideo(video, performance.now());
  const lm = res.faceLandmarks && res.faceLandmarks[0];

  if (!lm) {
    steadySince = 0; lastNose = null;
    drawOverlay(null);
    return setHint("No face found — look at the camera and make sure the lighting is even");
  }
  const q = checkFace(lm);
  if (!q.ok) {
    steadySince = 0; lastNose = null;
    drawOverlay(lm, false);
    return setHint(q.msg);
  }
  const moved = lastNose ? Math.hypot(q.nose.x - lastNose.x, q.nose.y - lastNose.y) : 0;
  lastNose = { x: q.nose.x, y: q.nose.y };
  if (moved > MOVE_TOL || !steadySince) {
    steadySince = performance.now();
    drawOverlay(lm, true);
    return setHint("Good — hold still…", true);
  }
  drawOverlay(lm, true);
  setHint("Scanning… hold still", true);
  if (performance.now() - steadySince >= HOLD_MS) captureNow(lm);
}

async function start() {
  setHint("Loading face model…");
  try {
    await loadModel();
  } catch (e) {
    console.error(e);
    return setHint("Couldn't load the face model (" + (e.message || e) + "). Use “Capture manually instead”.");
  }
  if (!video.videoWidth) await new Promise(r => video.addEventListener("loadeddata", r, { once: true }));
  // show the WHOLE camera frame (no cropping); cap height to 70% of the screen so it never overflows
  stage.style.maxWidth = Math.round(window.innerHeight * 0.7 * video.videoWidth / video.videoHeight) + "px";
  running = true; steadySince = 0; lastNose = null; lastTs = -1;
  setHint("Look straight at the camera");
  loop();
}

function stop() {
  running = false;
  cancelAnimationFrame(rafId);
  const ctx = overlay.getContext("2d");
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  stage.classList.remove("scan-ok");
}

document.addEventListener("scan:start", start);
document.addEventListener("scan:stop", stop);
