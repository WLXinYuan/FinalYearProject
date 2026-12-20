1. Download the model into models/ (one time):
   curl -L -o models/face_landmarker.task https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
2. Serve over http (file:// will NOT work):
   python3 -m http.server 8000   ->  open http://localhost:8000
   (camera also works on https:// sites, but not plain http:// on other hosts)
