# ComfyUI-jvXimage-editor upstream snapshot

The part of ComfyUI-jvXimage-editor that SiraGPT adapted to put a repainted change back on the original picture.

- Source repository: https://github.com/javawock7618/comfyui-jvximage-editor
- Source commit: `011d3cd926cb44071d3865b3351ea026d44efdcd`
- Copied files: `core/align.py`, `core/layout.py`
- License: MIT, preserved in `./LICENSE`

Nothing here runs. The adaptation is `backend/src/workers/exact-edit.worker.js`: the same ideas (one picture laid
over the other by what did not change, a difference that forgives a small shift, the light read around the change, a
change that only grows from its own zone) written for Node.js with OpenCV.js.
