# License matrix

NgenSprite source code: **Apache-2.0** (`LICENSE`). No model weights are distributed with the project.
Weights are downloaded from their upstream repositories only when you explicitly request them. The
studio and CLI show each license before the download starts.

## Engine weights

| Engine | Component | License | OSI open source | Notes |
|---|---|---|---|---|
| procedural | NgenSprite generators | Apache-2.0 | yes | built in |
| lilipixel-v1 | LiliPixel-V1-190M weights | OpenMDW-1.1 | open model license | training data credits on the model card |
| lilipixel-v1 | voyage-4-nano text encoder | Apache-2.0 | yes | |
| lilipixel-v1-onnx (browser) | ONNX export of both of the above | OpenMDW-1.1 / Apache-2.0 | open model license | unofficial export by CharlZKP |
| sd15-pixel | Stable Diffusion v1.5 | CreativeML OpenRAIL-M | **no** (use-based restrictions) | |
| sd15-pixel | PixelArtRedmond 1.5 LoRA | bespoke Civitai-style license | **no** | commercial rent and derivatives allowed; relicensing not allowed |
| sdxl-pixel | SDXL 1.0 base | CreativeML OpenRAIL++-M | **no** | |
| sdxl-pixel | SDXL VAE fp16 fix | MIT | yes | |
| sdxl-pixel | Pixel Art XL LoRA | CreativeML OpenRAIL-M | **no** | |
| flux2-klein-4b-pixel | FLUX.2 [klein] 4B | Apache-2.0 | yes | |
| flux2-klein-4b-pixel | Pixel Art LoRA (adirik) | Apache-2.0 | yes | trained on klein-base-4B |
| z-image-turbo-pixel | Z-Image Turbo | Apache-2.0 | yes | experimental |
| z-image-turbo-pixel | pixel_art_style LoRA (tarn59) | Apache-2.0 | yes | experimental |

**Restricted (non-OSI) weights:** SD 1.5, SDXL and their LoRAs carry use-based restrictions
(OpenRAIL) or bespoke terms. Review them before commercial use. A fully OSI-licensed path exists:
procedural, LiliPixel, FLUX.2 klein + adirik LoRA, and Z-Image Turbo + tarn59 LoRA.

## Runtime dependencies (direct)

| Package | License |
|---|---|
| FastAPI, Starlette, Uvicorn, Pydantic, httpx, Typer, platformdirs | MIT / BSD-3-Clause |
| NumPy, Pillow (MIT-CMU), psutil | BSD-3-Clause / MIT-CMU / BSD-3-Clause |
| mcp (Python MCP SDK) | MIT |
| PyTorch | BSD-3-Clause |
| Diffusers, Transformers, Accelerate, PEFT, safetensors, tokenizers | Apache-2.0 |
| React, Vite | MIT |
| onnxruntime-web | MIT |
| @huggingface/tokenizers | Apache-2.0 |
| idb, fflate | ISC / MIT |

All are compatible with distributing NgenSprite under Apache-2.0. Pinned versions are in `uv.lock`
and `web/package-lock.json`.
