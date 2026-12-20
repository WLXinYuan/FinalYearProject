import { FaceLandmarker, FilesetResolver } from "./vendor/vision_bundle.mjs";

// ---- config -------------------------------------------------------------
const MODEL_URL = "models/face_landmarker.task"; // you download this once (see README)
const WASM_DIR  = "vendor/wasm";
const READY_MS  = 4000;   // grace period after the camera opens (time to get into position)
const HOLD_MS   = 2500;   // how long the face must stay steady before auto-capture
// Face height as a fraction of frame height. It used to be 0.48 (forcing people ~45 cm from the camera).
// Close up, the face edges are further away than the forehead/chin, so the face looks longer and narrower
// (perspective distortion, roughly +10% on length/width at 45 cm). Sitting further back reduces that.
const FACE_MIN  = 0.30;   // too small -> move closer
const FACE_MAX  = 0.66;   // too big -> move back (keeps everyone at the same distance)
const IRIS_MM   = 11.7;   // average human iris diameter, used as a ruler for real-world size
// How far to push the hairline point above MediaPipe's landmark 10, as a fraction of landmark-10-to-chin.
// It was 0.12, but real scans then gave length/cheekbone ~1.48 for everyone (-> everybody "Oblong").
// Without it the ratio is ~1.32, a normal face. Set to 0 = use landmark 10 as is. Raise it only if the
// "Hairline" dot on the scan clearly sits below your real hairline.
const HAIRLINE_EXT = 0;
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

// Landmarks running down the middle of the face (forehead -> nose base). A line fitted through
// these is a much steadier midline than "chin to estimated hairline". The chin is left out on purpose.
const MID_IDX = [10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 2];
const MIN_SAMPLES = 10;   // need at least this many frames to average

const video   = document.getElementById("video");
const overlay = document.getElementById("scanOverlay");
const stage   = document.getElementById("stage");
const hint    = document.getElementById("scanHint");

let landmarker = null, loading = null, running = false, rafId = 0;
let steadySince = 0, lastNose = null, lastTs = -1, readyUntil = 0;
let samples = [], pdSamples = [];   // one entry per steady frame, averaged at capture time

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

// Used by script.js for live try-on: run the same landmarker on any <video> element.
window.__fypLiveReady = () => !!landmarker;
window.__fypDetect = (vid) => landmarker ? landmarker.detectForVideo(vid, performance.now()) : null;

// ---- quality checks -----------------------------------------------------
function checkFace(lm) {
  const xs = lm.map(p => p.x), ys = lm.map(p => p.y);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  const nose = lm[1];
  if (Math.min(...xs) < 0.02 || Math.max(...xs) > 0.98 || Math.min(...ys) < 0.02 || Math.max(...ys) > 0.98)
    return { ok: false, msg: "Keep your whole face inside the frame" };
  if (h < FACE_MIN) return { ok: false, msg: "Move a little closer" };
  if (h > FACE_MAX) return { ok: false, msg: "Move a little back — fit inside the oval" };
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  if (Math.abs(cx - 0.5) > 0.08 || Math.abs(cy - 0.5) > 0.10) return { ok: false, msg: "Center your face in the oval" };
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

// ---- draw face mesh + labelled key points ---------------------------------
const LABELS = [
  [IDX.top, "Hairline", "#ffd166"], [IDX.chin, "Chin", "#ffd166"],
  [IDX.temple[0], "Temple", "#ef476f"], [IDX.temple[1], "Temple", "#ef476f"],
  [IDX.cheek[0], "Cheekbone", "#06d6a0"], [IDX.cheek[1], "Cheekbone", "#06d6a0"],
  [IDX.jaw[0], "Jaw", "#118ab2"], [IDX.jaw[1], "Jaw", "#118ab2"],
  [IDX.eye[0], "Pupil", "#c77dff"], [IDX.eye[1], "Pupil", "#c77dff"]
];

function drawGuide(ctx, w, h, ok) {
  const rx = 0.25 * h, ry = 0.35 * h;
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.35)";               // dim everything outside the oval
  ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.ellipse(w / 2, h / 2, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill("evenodd");
  ctx.lineWidth = Math.max(2, w / 220); ctx.setLineDash([12, 9]);
  ctx.strokeStyle = ok ? "#6f9a8d" : "rgba(255,255,255,0.8)";
  ctx.beginPath(); ctx.ellipse(w / 2, h / 2, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

function drawOverlay(lm, ok) {
  const w = overlay.width = video.videoWidth, h = overlay.height = video.videoHeight;
  const ctx = overlay.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  drawGuide(ctx, w, h, ok);
  if (!lm) return;
  // the video is shown mirrored, so mirror x here (keeps text readable, unlike a CSS flip)
  const X = p => (1 - p.x) * w, Y = p => p.y * h;

  // 1) full mesh as small dots
  const r = Math.max(1, w / 450);
  ctx.fillStyle = ok ? "rgba(111,154,141,0.85)" : "rgba(255,255,255,0.65)";
  lm.forEach(p => ctx.fillRect(X(p) - r / 2, Y(p) - r / 2, r, r));

  // 2) sweeping scan line across the face while holding steady
  if (ok && steadySince) {
    const xs = lm.map(X), ys = lm.map(Y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const t = ((performance.now() - steadySince) % 1500) / 1500;
    const y = y0 + (y1 - y0) * (t < 0.5 ? t * 2 : 2 - t * 2);   // down and back up
    const g = ctx.createLinearGradient(0, y - 14, 0, y + 14);
    g.addColorStop(0, "rgba(111,154,141,0)"); g.addColorStop(0.5, "rgba(111,154,141,0.9)"); g.addColorStop(1, "rgba(111,154,141,0)");
    ctx.fillStyle = g; ctx.fillRect(x0 - 10, y - 14, x1 - x0 + 20, 28);
  }

  // 3) the 10 measurement points, labelled
  const fs = Math.max(12, w / 52);
  ctx.font = "600 " + fs + "px ui-monospace, Consolas, monospace";
  LABELS.forEach(([i, name, col]) => {
    let x = X(lm[i]), y = Y(lm[i]);
    if (i === IDX.top) {                       // draw the hairline where it is actually measured (extended estimate)
      const cx = X(lm[IDX.chin]), cy = Y(lm[IDX.chin]);
      x += (x - cx) * HAIRLINE_EXT; y += (y - cy) * HAIRLINE_EXT;
    }
    ctx.beginPath(); ctx.arc(x, y, Math.max(4, w / 110), 0, 7);
    ctx.fillStyle = col; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.7)";
    const left = x < w / 2;                    // label goes outward so it doesn't cover the face
    ctx.textAlign = left ? "right" : "left";
    ctx.strokeText(name, x + (left ? -9 : 9), y - 6);
    ctx.fillStyle = col; ctx.fillText(name, x + (left ? -9 : 9), y - 6);
  });

  // 4) progress bar along the bottom
  if (ok && steadySince) {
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
  // landmark 10 sits slightly below the true hairline; extend along chin->top by HAIRLINE_EXT
  const hairline = { x: top.x + (top.x - chin.x) * HAIRLINE_EXT, y: top.y + (top.y - chin.y) * HAIRLINE_EXT };

  const [templeL, templeR] = pair(IDX.temple);
  const [cheekL, cheekR]   = pair(IDX.cheek);
  const [jawL, jawR]       = pair(IDX.jaw);
  const [eyeL, eyeR]       = pair(IDX.eye);
  return { hairline, templeL, templeR, cheekL, cheekR, jawL, jawR, chin, eyeL, eyeR, mid: fitMidline(lm, w, h) };
}

// Best-fit straight line through the midline landmarks (total least squares).
// Returns a point on the line plus a unit direction pointing UP the face.
function fitMidline(lm, w, h) {
  const pts = MID_IDX.map(i => ({ x: (1 - lm[i].x) * w, y: lm[i].y * h }));
  const n = pts.length;
  const cx = pts.reduce((a, p) => a + p.x, 0) / n, cy = pts.reduce((a, p) => a + p.y, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  pts.forEach(p => { const dx = p.x - cx, dy = p.y - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; });
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let dx = Math.cos(ang), dy = Math.sin(ang);
  const top = pts[0], bot = pts[n - 1];
  if ((top.x - bot.x) * dx + (top.y - bot.y) * dy < 0) { dx = -dx; dy = -dy; }   // point toward the forehead
  return { x: cx, y: cy, dx, dy };
}

// ---- averaging over many frames -------------------------------------------
function median(a) {
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function medianPoints(list) {
  const out = {};
  Object.keys(list[0]).forEach(k => {
    if (k === "mid") return;
    out[k] = { x: median(list.map(s => s[k].x)), y: median(list.map(s => s[k].y)) };
  });
  let dx = median(list.map(s => s.mid.dx)), dy = median(list.map(s => s.mid.dy));
  const len = Math.hypot(dx, dy) || 1;
  out.mid = { x: median(list.map(s => s.mid.x)), y: median(list.map(s => s.mid.y)), dx: dx / len, dy: dy / len };
  return out;
}

// Pupil distance in mm, measured using the iris as a ruler (iris diameter is ~11.7 mm in most adults).
function scaleFromIris(lm, w, h) {
  const d = (a, b) => Math.hypot((lm[a].x - lm[b].x) * w, (lm[a].y - lm[b].y) * h);
  const irisA = d(469, 471), irisB = d(474, 476);
  const iris = (irisA + irisB) / 2;                  // horizontal iris width, both eyes averaged
  // If the two irises disagree by more than 12%, the head is turned, an eye is squinting/blinking or the
  // landmarks are off: this frame's size estimate can't be trusted, so skip it.
  if (!iris || Math.abs(irisA - irisB) / iris > 0.12) return null;
  const pd = d(468, 473) / iris * IRIS_MM;
  return (pd >= 45 && pd <= 80) ? pd : null;         // reject nonsense, fall back to the default estimate
}

function captureNow(lm) {
  const w = video.videoWidth, h = video.videoHeight;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.translate(w, 0); ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, w, h);
  const enough = samples.length >= MIN_SAMPLES;
  const pts = enough ? medianPoints(samples) : buildPoints(lm, w, h);       // average of all steady frames
  const pd  = pdSamples.length >= MIN_SAMPLES ? median(pdSamples) : scaleFromIris(lm, w, h);
  const used = enough ? samples.slice() : null;
  stop();
  window.__fypAcceptScan(c, pts, { pdMm: pd, live: true, samples: used });
}

// ---- main loop ----------------------------------------------------------
function loop() {
  if (!running) return;
  rafId = requestAnimationFrame(loop);
  if (video.readyState < 2 || video.currentTime === lastTs) return;
  lastTs = video.currentTime;

  const res = landmarker.detectForVideo(video, performance.now());
  const lm = res.faceLandmarks && res.faceLandmarks[0];

  if (performance.now() < readyUntil) {      // get-ready period: show points, but don't start scanning yet
    steadySince = 0; lastNose = null; samples = []; pdSamples = [];
    drawOverlay(lm, false);
    const sec = Math.ceil((readyUntil - performance.now()) / 1000);
    return setHint("Get ready… look straight at the camera <b>" + sec + "</b>");
  }
  if (!lm) {
    steadySince = 0; lastNose = null; samples = []; pdSamples = [];
    drawOverlay(null);
    return setHint("No face found — look at the camera and make sure the lighting is even");
  }
  const q = checkFace(lm);
  if (!q.ok) {
    steadySince = 0; lastNose = null; samples = []; pdSamples = [];
    drawOverlay(lm, false);
    return setHint(q.msg);
  }
  const moved = lastNose ? Math.hypot(q.nose.x - lastNose.x, q.nose.y - lastNose.y) : 0;
  lastNose = { x: q.nose.x, y: q.nose.y };
  if (moved > MOVE_TOL || !steadySince) {
    steadySince = performance.now();
    samples = []; pdSamples = [];
    drawOverlay(lm, true);
    return setHint("Good — hold still…", true);
  }
  if (samples.length < 150) {                 // keep every steady frame; they are averaged when the scan completes
    samples.push(buildPoints(lm, video.videoWidth, video.videoHeight));
    const pdNow = scaleFromIris(lm, video.videoWidth, video.videoHeight);
    if (pdNow) pdSamples.push(pdNow);
  }
  drawOverlay(lm, true);
  const left = Math.max(1, Math.ceil((HOLD_MS - (performance.now() - steadySince)) / 1000));
  setHint("Scanning… hold still <b>" + left + "</b>", true);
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
  running = true; steadySince = 0; lastNose = null; lastTs = -1; samples = []; pdSamples = [];
  readyUntil = performance.now() + READY_MS;   // countdown starts once the camera is actually showing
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