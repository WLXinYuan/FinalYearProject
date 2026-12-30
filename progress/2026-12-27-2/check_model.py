"""
Cross-check of the scan's face shape against a pretrained model (fahd9999/model_85_nn_).

Run this in Google Colab, not on your own computer (see the warning below).

    !pip install torch torchvision huggingface_hub pillow
    # upload your photos into a folder called photos/ (clear, front-facing, face fills most of the frame)
    !python check_model.py photos

It writes model_results.csv with the model's top 3 guesses for each photo. Then add one column by hand,
"scan_shape", copied from what the website said for the same person, and count how often they agree.

WARNING: the weights file is a whole pickled PyTorch model (the repo's own inference.py loads it with torch.load).
Loading a pickle can run code hidden inside it. Colab is a throwaway machine, so that is an acceptable risk there.
The model card doesn't state a licence.

CLASS ORDER comes from the repo's inference.py: Heart, Oblong, Oval, Round, Square.
There is NO Diamond class, even though the README says there is. This model cannot confirm or deny Diamond.
"""
import csv
import sys
from pathlib import Path

import torch
import torchvision.transforms as T
from huggingface_hub import hf_hub_download
from PIL import Image

CLASSES = ["Heart", "Oblong", "Oval", "Round", "Square"]   # from inference.py, in this order
EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def main(folder):
    folder = Path(folder)
    photos = sorted(p for p in folder.iterdir() if p.suffix.lower() in EXTS) if folder.is_dir() else []
    if not photos:
        sys.exit(f"No photos found in '{folder.resolve()}'. Create that folder and put .jpg/.png/.webp face photos in it, "
                 f"or pass the folder path: python check_model.py <folder>")

    path = hf_hub_download("fahd9999/model_85_nn_", "model_85_nn_.pth")
    # weights_only=False because the file is a full pickled model (needed to load it; see warning above)
    model = torch.load(path, map_location="cpu", weights_only=False)
    model.eval()

    prep = T.Compose([
        T.Resize((224, 224)),
        T.ToTensor(),
        T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])

    rows = []
    for p in photos:
        img = Image.open(p).convert("RGB")
        with torch.no_grad():
            probs = torch.softmax(model(prep(img).unsqueeze(0)), dim=1)[0]
        order = probs.argsort(descending=True)[:3].tolist()
        row = {"file": p.name}
        for i, k in enumerate(order, 1):
            row[f"guess{i}"] = CLASSES[k]
            row[f"guess{i}_pct"] = round(float(probs[k]) * 100, 1)
        rows.append(row)
        print(row)

    with open("model_results.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["file", "guess1", "guess1_pct", "guess2", "guess2_pct", "guess3", "guess3_pct"])
        w.writeheader()
        w.writerows(rows)
    print("saved model_results.csv with", len(rows), "photos")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "photos")