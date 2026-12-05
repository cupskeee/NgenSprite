// Browser engine manifests. Model files are pinned to an upstream revision with sizes + SHA-256.
export interface BrowserModelFile {
  path: string;
  size: number;
  sha256: string;
}

export interface BrowserEngineManifest {
  id: string;
  name: string;
  version: string;
  role: string;
  qualification_class: 'baseline' | 'benchmark' | 'experimental';
  profiles: string[];
  asset_types: string[];
  resolutions: { native: boolean; min: number; max: number; sizes: number[] };
  features: Record<string, unknown>;
  defaults: Record<string, unknown>;
  variants: { id: string; precision: string; backends: string[]; est_memory_mb: number; offload?: boolean }[];
  repo?: string;
  revision?: string;
  files: BrowserModelFile[];
  licenses: { component: string; license: string; open_source: boolean; url?: string | null; restrictions?: string | null }[];
  known_limitations: string[];
}

export const PROCEDURAL: BrowserEngineManifest = {
  id: 'procedural',
  name: 'Procedural generators',
  version: '1.0.0',
  role: 'Geometric assets, textures, tiles, tilesets, environments, simple animation',
  qualification_class: 'baseline',
  profiles: ['low'],
  asset_types: ['sprite', 'character', 'object', 'item', 'icon', 'tile', 'tileset', 'environment', 'animation'],
  resolutions: { native: true, min: 8, max: 512, sizes: [] },
  features: { txt2img: true, reference: false, img2img: false, transparency: 'native', seamless: 'native', deterministic: true },
  defaults: {},
  variants: [{ id: 'cpu', precision: 'n/a', backends: ['cpu'], est_memory_mb: 64 }],
  files: [],
  licenses: [{ component: 'NgenSprite procedural generators', license: 'Apache-2.0', open_source: true, url: 'LICENSE' }],
  known_limitations: [
    'Keyword-driven templates: prompt adherence is limited to recognised subjects, materials and colours.',
    'Bit-identical with the native engine for the same seed.',
  ],
};

const REV = 'e3c59e863716baba809d75e1a949a4269162e38e';

export const LILIPIXEL_ONNX: BrowserEngineManifest = {
  id: 'lilipixel-v1-onnx',
  name: 'LiliPixel V1 190M (ONNX, in-browser)',
  version: '1.0.0',
  role: 'Native-resolution sprites and icons (16, 32, 64 px) running in the browser',
  qualification_class: 'experimental',
  profiles: ['medium'],
  asset_types: ['sprite', 'character', 'object', 'item', 'icon', 'environment'],
  resolutions: { native: true, min: 16, max: 64, sizes: [16, 32, 64] },
  features: { txt2img: true, reference: false, img2img: false, transparency: 'native-16-32', seamless: 'post', steps: true, guidance: true, deterministic: true },
  defaults: { steps: 30, steps_64: 50, guidance: 3.0 },
  variants: [
    { id: 'webgpu-f16', precision: 'fp16', backends: ['webgpu'], est_memory_mb: 1500 },
    { id: 'webgpu-f32', precision: 'fp32', backends: ['webgpu'], est_memory_mb: 2200 },
    { id: 'wasm-f32', precision: 'fp32', backends: ['wasm'], est_memory_mb: 2600 },
  ],
  repo: 'CharlZKP/LiliPixel-V1-190M-ONNX',
  revision: REV,
  files: [
    { path: 'onnx/dit.data0', size: 267988992, sha256: '4d496c858bbfd54ca37d6d7a72fb26547eb2c0de904ba4206466a581f51418fb' },
    { path: 'onnx/dit.data1', size: 113110528, sha256: 'a3e2278abc6d09f0c754ec9c3035ca62cc6185bc629014dbd340514c5a5a730c' },
    { path: 'onnx/dit_f16.onnx', size: 149966, sha256: 'ee57ad6b91ab9971b9e10f8445c905926ba64751d56b65abe961c4528cf13c25' },
    { path: 'onnx/dit_f32.onnx', size: 147650, sha256: 'b877482c61f61e44bd22f228f768d183971b28463d100e66082cab6d6df7297e' },
    { path: 'onnx/embed_tokens.f16', size: 311164928, sha256: '11e4f8eb1e4b261ede4b62b0e6edd2e3cca2b22ad5c790896434b615f7126640' },
    { path: 'onnx/text_encoder.data0', size: 262182912, sha256: '07a69be87ff204fac2890699a913d76a55d3cd1a97de1550fc222a42f7ca78cd' },
    { path: 'onnx/text_encoder.data1', size: 119556096, sha256: '6b171746051a19085656ae5d9ce5eadb3e07cc7b651ba63ccce92ca31e4e5f4e' },
    { path: 'onnx/text_encoder_f16.onnx', size: 179572, sha256: '01d5bac1a747ae43052313b8df67a10e286667103523221f2fe3076e99f4771f' },
    { path: 'onnx/text_encoder_f32.onnx', size: 177751, sha256: '0b7249119705064b5aead73bc8a47eb4fd2a9deb934949748290f4ac38883570' },
    { path: 'patch_io.bin', size: 122960, sha256: '54c34d797a78f49ef38fb7468c8b829c8f8d95673054d15b039e47932d220ecf' },
    { path: 'patch_io.json', size: 800, sha256: '90409b73d85ff56b64e80903cd13577371c8134202f51dc81d143e0435e8e6a7' },
    { path: 'tokenizer.json', size: 7031645, sha256: 'c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539' },
    { path: 'tokenizer_config.json', size: 7228, sha256: '58c4abbc36eeccd8b3c8453f262225e8f2803855c88790760b618f4cd9e43be9' },
  ],
  licenses: [
    { component: 'LiliPixel-V1-190M weights (ONNX export by CharlZKP)', license: 'OpenMDW-1.1', open_source: true, url: 'https://huggingface.co/CharlZKP/LiliPixel-V1-190M-ONNX' },
    { component: 'voyage-4-nano text encoder + tokenizer', license: 'Apache-2.0', open_source: true, url: 'https://huggingface.co/MongoDB/voyage-4-nano' },
    { component: 'ONNX Runtime Web', license: 'MIT', open_source: true, url: 'https://github.com/microsoft/onnxruntime' },
  ],
  known_limitations: [
    'Experimental browser inference: WebGPU strongly recommended; the WASM fallback is very slow at 32/64 px.',
    'Square outputs at 16, 32 or 64 px; transparency only at 16/32 px.',
    'Unofficial ONNX conversion of the upstream PyTorch model.',
    'Browser storage may be evicted; the ~1.1 GB download is re-fetched (with integrity checks) if that happens.',
  ],
};

export const BROWSER_ENGINES = [PROCEDURAL, LILIPIXEL_ONNX];

export const downloadSize = (m: BrowserEngineManifest) => m.files.reduce((a, f) => a + f.size, 0);
