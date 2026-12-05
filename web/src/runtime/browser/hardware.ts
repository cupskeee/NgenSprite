// Browser capability probe: everything is measured through browser APIs, nothing is assumed.
export interface BrowserHardware {
  runtime: 'browser';
  user_agent: string;
  user_agent_data: unknown;
  hardware_concurrency: number | null;
  device_memory_gb: number | null;
  cross_origin_isolated: boolean;
  wasm: { supported: boolean; simd: boolean; threads: boolean };
  webgpu: {
    available: boolean;
    adapter: null | { vendor: string; architecture: string; device: string; description: string; is_fallback_adapter: boolean };
    features: string[];
    limits: Record<string, number>;
    shader_f16: boolean;
    error?: string;
  };
  storage: { quota_bytes: number | null; usage_bytes: number | null; persisted: boolean | null; opfs: boolean };
  detected_at: string;
}

const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

export async function probeBrowser(): Promise<BrowserHardware> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: { getHighEntropyValues?(h: string[]): Promise<unknown>; brands?: unknown; platform?: string };
    gpu?: { requestAdapter(o?: object): Promise<null | { features: Set<string>; limits: Record<string, number>; info?: Record<string, unknown>; requestAdapterInfo?(): Promise<Record<string, unknown>>; isFallbackAdapter?: boolean }> };
  };
  let uaData: unknown = null;
  try {
    uaData = nav.userAgentData?.getHighEntropyValues
      ? await nav.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'model', 'platformVersion'])
      : nav.userAgentData ?? null;
  } catch {
    uaData = nav.userAgentData ?? null;
  }
  const webgpu: BrowserHardware['webgpu'] = { available: false, adapter: null, features: [], limits: {}, shader_f16: false };
  if (nav.gpu) {
    try {
      const a = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (a) {
        const info = a.info ?? (a.requestAdapterInfo ? await a.requestAdapterInfo() : {});
        webgpu.available = true;
        webgpu.features = [...a.features].sort();
        webgpu.shader_f16 = a.features.has('shader-f16');
        const lim: Record<string, number> = {};
        for (const k of ['maxBufferSize', 'maxStorageBufferBindingSize', 'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup']) {
          const v = (a.limits as Record<string, number>)[k];
          if (typeof v === 'number') lim[k] = v;
        }
        webgpu.limits = lim;
        webgpu.adapter = {
          vendor: String(info.vendor ?? ''), architecture: String(info.architecture ?? ''),
          device: String(info.device ?? ''), description: String(info.description ?? ''),
          is_fallback_adapter: Boolean(a.isFallbackAdapter ?? info.isFallbackAdapter ?? false),
        };
      } else webgpu.error = 'no adapter';
    } catch (e) {
      webgpu.error = (e as Error).message;
    }
  } else webgpu.error = 'navigator.gpu unavailable';
  let quota: number | null = null;
  let usage: number | null = null;
  let persisted: boolean | null = null;
  try {
    const est = await navigator.storage?.estimate?.();
    quota = est?.quota ?? null;
    usage = est?.usage ?? null;
    persisted = (await navigator.storage?.persisted?.()) ?? null;
  } catch {
    // unavailable
  }
  const simd = typeof WebAssembly !== 'undefined' && WebAssembly.validate(SIMD_PROBE);
  return {
    runtime: 'browser',
    user_agent: navigator.userAgent,
    user_agent_data: uaData,
    hardware_concurrency: navigator.hardwareConcurrency ?? null,
    device_memory_gb: nav.deviceMemory ?? null,
    cross_origin_isolated: typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
    wasm: { supported: typeof WebAssembly !== 'undefined', simd, threads: typeof SharedArrayBuffer !== 'undefined' && typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated },
    webgpu,
    storage: { quota_bytes: quota, usage_bytes: usage, persisted, opfs: !!navigator.storage?.getDirectory },
    detected_at: new Date().toISOString(),
  };
}
