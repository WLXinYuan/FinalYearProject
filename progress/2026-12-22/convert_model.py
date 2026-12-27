"""
One-time conversion of the face-shape model to ONNX so the website can run it in the browser.

    pip install torch torchvision huggingface_hub onnx onnxruntime numpy
    python convert_model.py

Creates face_shape.onnx (about the same size as the original, ~70 MB). Put it next to index.html.

WARNING: the original weights file is a whole pickled PyTorch model. Loading it can run code hidden inside it.
It comes from a public repo by an unknown author with no stated licence. Run this in a throwaway environment
such as Google Colab if you can. The ONNX file it produces is plain data and is safe to use.

Class order (from the repo's inference.py): Heart, Oblong, Oval, Round, Square. No Diamond class.
"""
import sys

import numpy as np
import torch
from huggingface_hub import hf_hub_download


def main(src=None, out="face_shape.onnx"):
    path = src or hf_hub_download("fahd9999/model_85_nn_", "model_85_nn_.pth")
    model = torch.load(path, map_location="cpu", weights_only=False)
    if isinstance(model, dict):
        sys.exit("This file holds only weights (a dict), not a full model, so I don't know the architecture. "
                 "Tell me and I'll adapt the script.")
    model.eval()

    dummy = torch.zeros(1, 3, 224, 224)
    kwargs = dict(input_names=["input"], output_names=["logits"], opset_version=17)
    try:
        torch.onnx.export(model, dummy, out, dynamo=False, **kwargs)    # classic exporter: one plain file
    except TypeError:                                                    # older torch has no `dynamo` option
        torch.onnx.export(model, dummy, out, **kwargs)

    # Check that the ONNX file gives the same answer as the original on a random input.
    import onnxruntime as ort
    x = np.random.RandomState(0).randn(1, 3, 224, 224).astype("float32")
    with torch.no_grad():
        ref = model(torch.from_numpy(x)).numpy()
    got = ort.InferenceSession(out, providers=["CPUExecutionProvider"]).run(None, {"input": x})[0]
    diff = float(np.abs(ref - got).max())
    print("output shape:", got.shape, "| max difference vs original:", diff)
    if got.shape[-1] != 5:
        print("WARNING: expected 5 outputs (Heart, Oblong, Oval, Round, Square), got", got.shape[-1])
    if diff > 1e-3:
        print("WARNING: the converted model differs from the original more than expected.")
    print("saved", out)


if __name__ == "__main__":
    main(*(sys.argv[1:3]))
