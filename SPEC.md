# Local-First Pixel Art Studio — Revised Specification

## Overview

An open-source pixel art generation and editing platform powered by the user's hardware. Provides a browser-based studio, automatic hardware qualification, adaptive generation profiles, modular inference engines, and MCP integration.

Free to use without accounts, API keys, credits, mandatory telemetry, or centralized inference servers.

## 1. Deployment Options

| Option | Description |
|---|---|
| Local Engine | Installed native engine that serves the studio through a local browser address. Supports native hardware acceleration and AI models. |
| No Local Engine | Installation-free studio running directly in the browser. Supports procedural generation and pixel processing, with browser-based AI inference introduced after validation. |
| Self-Hosted | Redirects users to the GitHub repository for independent installation, configuration, and deployment. |

Local Engine and Self-Hosted share the same native runtime. No Local Engine uses a separate browser runtime. Both runtimes share the frontend, generation schemas, asset formats, and validation requirements where applicable.

## 2. Hardware Detection and Qualification

Detect hardware and verify runtime compatibility before recommending engine packages.

- Operating system and CPU architecture.
- CPU, GPU, driver, and acceleration backend.
- Available RAM, VRAM, unified memory, and storage.
- Supported precision and quantization formats.
- Estimated model memory requirements.
- Backend initialization and inference benchmarks.

**Qualification process:**

1. Detect available hardware and resources.
2. Initialize compatible acceleration backends.
3. Identify candidate engine configurations.
4. Check download size, storage, and memory requirements.
5. Download the selected engine package.
6. Execute a representative generation benchmark.
7. Record generation time, peak memory, and output validity.
8. Mark the configuration as Verified, Slow, Untested, or Failed.

Browser qualification uses available browser APIs, WebGPU adapter capabilities, storage estimates, and runtime benchmarks rather than assumed hardware specifications.

## 3. Generation Profiles

User-facing presets representing validated computational capabilities rather than fixed hardware categories.

| Profile | Target Capability | Candidate Setup |
|---|---|---|
| Low | Lightweight sprites and procedural assets | Procedural generators, LiliPixel |
| Medium | General sprite generation on constrained hardware | SD 1.5, lightweight or quantized diffusion |
| High | Higher-quality sprites and environments | SDXL + Pixel Art LoRA, optimized diffusion |
| Extra High | Advanced generation and reference editing | FLUX.2 Klein 4B + Pixel Art LoRA |
| Max | Advanced multi-engine workflows | Specialized generation, animation, consistency workflows |

- Profiles are assigned using measured compatibility, performance, and memory consumption.
- Model combinations are provisional until benchmarked.
- Profiles may contain multiple compatible engine configurations.
- Quantization and offloading may enable higher profiles on constrained hardware.
- Users may select lower profiles or attempt unverified configurations with warnings.
- Only validated profiles are offered as recommended options.
- Profiles do not impose artificial feature restrictions.
- No requirement to populate all five profiles at launch.

## 4. User Flow

### Local Engine

1. Select Local Engine on the official website.
2. Download and run the platform-compatible installer or bootstrap.
3. Start the engine and open the locally served browser studio.
4. Detect hardware and recommend generation profiles.
5. Select an engine package and review its requirements, size, and license.
6. Download, configure, and benchmark the engine.
7. Generate, review, edit, save, and export assets.

### No Local Engine

1. Select No Local Engine.
2. Open the browser studio.
3. Detect browser capabilities.
4. Enable compatible generation and processing features.
5. Download browser-compatible models when supported and requested.
6. Generate, edit, and export assets.

### Self-Hosted

1. Select Self-Hosted.
2. Redirect to the GitHub repository.

## 5. System Architecture

A modular native engine service exposing a shared API to the browser studio, MCP clients, CLI, and external integrations.

| Component | Responsibility |
|---|---|
| Studio | Generation controls, previews, editing, asset management |
| Engine Service | API, capabilities, authentication, orchestration |
| Hardware Qualification | Hardware detection, compatibility checks, benchmarks |
| Engine Registry | Model manifests, versions, licenses, requirements |
| Package Manager | Download, verification, installation, updates, removal |
| Engine Selector | Select qualified configurations for generation requests |
| Job Scheduler | Queuing, progress, cancellation, retries, deduplication |
| Inference Adapter | Model loading, generation, unloading |
| Pixel Pipeline | Output reconstruction and normalization |
| Validator | Technical output validation and quality metrics |
| Storage Adapter | Deployment-specific persistence |
| MCP Adapter | External LLM and agent integration |

Components are logical responsibilities within a shared service, not independent microservices.

One inference worker per compute device by default. Additional worker isolation and concurrency require resource-management validation.

## 6. Inference Engines

| Candidate | Primary Role | Qualification |
|---|---|---|
| Procedural generators | Geometric assets, textures, variations | Baseline |
| LiliPixel 190M | Native-resolution sprites and icons | Benchmark |
| Stable Diffusion 1.5 | Lightweight general-purpose generation | Benchmark |
| SDXL + Pixel Art XL | Detailed sprites, objects, environments | Benchmark |
| FLUX.2 Klein 4B + Pixel Art LoRA | Advanced generation and reference editing | Benchmark |
| Z-Image Turbo | Alternative high-quality diffusion | Experimental |
| stable-diffusion.cpp | Quantized and cross-vendor inference | Experimental |
| Blender / video models | Directional sprites and animation | Deferred |

Initial native inference uses a minimal PyTorch/Diffusers-based implementation. Additional runtimes are introduced when benchmarks demonstrate a meaningful compatibility, performance, or quality improvement.

ComfyUI remains an optional integration candidate, subject to architectural and licensing review.

### Engine Adapter Interface

Each adapter implements:

- Capability discovery.
- Compatibility verification.
- Model loading and unloading.
- Generation request translation.
- Inference execution.
- Progress reporting and cancellation.
- Resource usage reporting.
- Structured error handling.

Community contributions are reviewed and versioned. Arbitrary third-party executable plugins are not installed automatically.

## 7. Engine Package Management

Each engine manifest defines:

- Engine identifier and version.
- Runtime and model dependencies.
- Supported operating systems and acceleration backends.
- Supported asset types, resolutions, and generation features.
- Precision, quantization, and offloading configurations.
- Download URLs, file sizes, and SHA-256 checksums.
- Measured resource requirements and performance results.
- Model and dependency licenses.
- Compatibility status and known limitations.

Downloads support interruption recovery, integrity verification, disk-space preflight, staged installation, and rollback.

Model weights use reviewed data-only formats such as safetensors or GGUF. Required executable model code must be audited, version-pinned, and distributed through trusted releases.

## 8. Generation Capabilities

### Initial Release

- Text-to-pixel art.
- Character and object sprites.
- Inventory items and icons.
- Procedural asset generation.
- Image-to-pixel art conversion.
- Palette-constrained generation.
- Background transparency.
- Batch generation.
- Reference-based generation where validated.

### Extended Capabilities

- Environment assets and backgrounds.
- Image editing and character variations.
- Seamless textures and tiles.
- Complete terrain tilesets.
- Directional character sprites.
- Sprite sheets and animations.
- Equipment and character layering.
- Custom models and LoRAs.
- Custom model training.

Extended capabilities require independent quality benchmarks before release.

## 9. Generation Controls

Common request parameters:

- Prompt.
- Asset type and art style.
- Output width and height.
- Palette or maximum color count.
- Background transparency.
- Seed.
- Variant count.
- Reference images.
- Generation mode.
- Optional engine override.

Engine-specific controls, including negative prompts, sampling steps, guidance, and precision, are exposed only where supported.

| Generation Mode | Priority |
|---|---|
| Auto | Appropriate qualified engine |
| Fast | Generation speed |
| Quality | Artistic quality |
| Precision | Pixel and palette accuracy |
| Consistency | Reference adherence |
| Custom | Supported engine-specific configuration |

Generation modes are separate from hardware profiles. A Max-profile machine can use a lightweight engine for simple assets.

## 10. Pixel Processing

Shared processing pipeline for AI-generated, procedural, and imported images.

- Pixel grid detection and reconstruction.
- Pixel-aware downsampling.
- Native-resolution normalization.
- Palette extraction, quantization, and mapping.
- Background removal.
- Alpha cleanup.
- Optional outline correction and dithering.
- Seamless tile processing.
- Animation frame alignment.
- Sprite sheet packing.

Processing operations are selected according to the source image, asset type, and requested output contract.

Native-resolution generators bypass unnecessary grid reconstruction.

## 11. Output Quality Contract

Every generated asset is validated before being marked as compliant.

### Technical Validity

| Property | Requirement |
|---|---|
| Dimensions | Exact requested native pixel dimensions |
| Pixel grid | One color value per logical pixel |
| Palette | Requested maximum color count or supplied palette |
| Alpha | Configurable binary or graded transparency |
| Format | Valid PNG or another explicitly supported format |
| Scaling | Nearest-neighbor previews without modifying native output |
| Tile continuity | Measured wrap-around edge compatibility |
| Frame consistency | Consistent dimensions, alignment, palette, and reference identity |
| Metadata | Generation parameters, seed, model version, pipeline version, validation results |

Tile and animation thresholds require benchmark validation. Dithering, isolated pixels, and partial transparency are style-dependent rather than universally invalid.

### Artistic Quality

Evaluate independently from technical validity:

- Prompt adherence.
- Silhouette readability.
- Shape and proportion.
- Color composition.
- Shading and pixel cluster quality.
- Style consistency.
- Reference identity.
- Game asset usability.

Use human evaluation as the primary artistic benchmark, with optional automated visual assessment.

Failed technical checks trigger a supported repair pass or a visible validation warning. Technical compliance does not guarantee artistic quality.

## 12. Pixel Art Editor

Lightweight editing tools for reviewing and correcting generated assets.

### Initial Release

- Pencil, eraser, fill, and color picker.
- Palette selection and replacement.
- Grid and nearest-neighbor zoom.
- Basic selection and transformation.
- Transparency editing.
- Undo and redo.
- Image import and export.

### Extended Capabilities

- Layers.
- Animation timeline.
- Sprite sheet editing.
- Tilemap editing.
- Advanced selection and drawing tools.

Support interoperability with existing editors such as Pixelorama, LibreSprite, and Aseprite through portable formats and optional integrations.

## 13. Storage

Deployment-dependent persistence through a shared storage interface.

| Data | Local Engine | No Local Engine | Self-Hosted |
|---|---|---|---|
| Models | Filesystem cache | OPFS / Cache API | Host filesystem or configured cache |
| Assets | Project filesystem | Browser workspace with file export | Host-configured project storage |
| Metadata | JSON sidecars, SQLite index | IndexedDB | Host-configured storage |
| Preferences | Local configuration | IndexedDB / localStorage | Host configuration |

### Storage Requirements

- Portable project directories and asset formats.
- PNG assets and JSON metadata as native project sources of truth.
- Rebuildable database indexes.
- Shared model cache separated from project data.
- Relative project paths.
- Import, export, backup, and cache management.
- Storage usage monitoring.

Browser storage is treated as potentially evictable. User-created assets must support explicit file export and recovery rather than relying exclusively on browser persistence.

Self-hosted storage uses the native defaults unless overridden by the operator.

## 14. MCP Integration

Built-in Model Context Protocol server enabling external LLMs, coding agents, IDE assistants, and automated workflows to operate the generation engine without the browser UI.

### Transports

- stdio for local MCP clients.
- Streamable HTTP for local and authorized remote integrations.

The stdio adapter proxies requests to the shared engine service rather than loading a separate inference model.

### Core Tools

| Tool | Function |
|---|---|
| `get_capabilities` | Retrieve qualified engines, models, limits, and supported features |
| `generate` | Submit generation or reference-based editing jobs |
| `convert_image` | Convert, process, repair, or validate imported images |
| `get_job` | Retrieve job status, progress, results, and errors |
| `cancel_job` | Cancel queued or active jobs |
| `find_assets` | Search and retrieve workspace assets and metadata |

Additional tools are introduced when distinct workflows justify them.

### Integration Requirements

- Structured input and output schemas.
- Shared engine API, scheduler, and storage.
- Headless execution.
- Asynchronous jobs with immediate identifiers.
- Progress reporting and cancellation.
- Idempotent request handling.
- Image previews, asset identifiers, metadata, and resource references.
- Hardware-aware engine selection.
- Workspace-scoped asset access and exports.
- Client configuration templates and documentation.

MCP does not expose unrestricted filesystem access, shell execution, arbitrary package installation, or destructive operations by default.

Available for Local Engine and Self-Hosted. No Local Engine requires a separately validated integration bridge.

## 15. Security and Privacy

- Local inference and asset processing.
- Native API bound to loopback by default.
- Locally served, same-origin browser interface.
- Explicit authorization for remote access.
- Authenticated API and MCP requests.
- Host and origin validation.
- TLS for network-accessible deployments.
- Workspace-scoped filesystem permissions.
- Path traversal and symlink escape prevention.
- Request validation and resource limits.
- Package checksum and release integrity verification.
- Reviewed, version-pinned dependencies.
- No unaudited remote model code execution.
- No mandatory telemetry.
- User-initiated external downloads.
- Offline inference after required resources are installed.

External MCP clients may transmit prompts or assets according to their own configurations.

## 16. Error Handling and Recovery

| Failure | Recovery |
|---|---|
| Unsupported acceleration backend | Attempt a compatible backend or CPU fallback |
| Insufficient memory | Retry with a validated lower-memory configuration |
| Inference failure | Release resources, report error, offer compatible alternatives |
| Interrupted download | Resume partial download |
| Corrupt package | Reject failed integrity check and redownload |
| Insufficient storage | Block installation and report required capacity |
| Failed output validation | Repair when supported or flag the result |
| Worker crash | Recover the service and terminate or restore affected jobs |
| Duplicate request | Deduplicate using idempotency keys |
| Missing project index | Rebuild from project files |
| Browser cache eviction | Restore available backups or redownload models |

Fallbacks must be reported explicitly. Unsupported features must not silently produce incompatible assets.

## 17. Proposed Technical Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Pixel Editor | Canvas API, WebGL where needed |
| Native Service | Python, FastAPI |
| Native Inference | PyTorch, Diffusers |
| Quantized Inference | stable-diffusion.cpp — candidate |
| Browser Runtime | JavaScript, WASM, WebGPU |
| Browser AI | ONNX Runtime Web — experimental |
| Acceleration | CUDA, MPS, CPU; Vulkan, ROCm, and other backends after qualification |
| Pixel Processing | PixelOE, Pillow, OpenCV, NumPy |
| Communication | REST, SSE |
| MCP | Python MCP SDK, stdio, Streamable HTTP |
| Native Storage | Filesystem, JSON, SQLite |
| Browser Storage | OPFS, IndexedDB, Cache API |
| Distribution | GitHub Releases, upstream model repositories |
| Website | Static hosting |
| Self-Hosting | Native runtime; Docker when validated |

Start with the smallest maintainable stack. Introduce a native launcher, additional languages, inference backends, or process isolation only when justified by implementation requirements.

## 18. Benchmark and Evaluation

Maintain a reproducible benchmark suite covering engines, hardware configurations, asset categories, and processing workflows.

### Test Categories

- Small sprites and inventory icons.
- Characters and monsters.
- Objects and equipment.
- Environments.
- Single seamless tiles.
- Reference-based variations.
- Animation and directional sets when supported.

### Metrics

| Metric | Measurement |
|---|---|
| Technical pass rate | Percentage satisfying the output contract |
| Artistic acceptance rate | Percentage accepted through visual review |
| Prompt adherence | Accuracy against requested content |
| Reference consistency | Identity and style preservation |
| Generation latency | End-to-end time per candidate |
| Time per usable asset | Generation, review, retries, and cleanup |
| Peak memory | RAM, VRAM, or unified-memory usage |
| Installation footprint | Runtime, dependencies, and model storage |
| Installation reliability | Successful clean-machine installations |
| Runtime reliability | Failure, crash, and recovery rates |

Benchmark engines using consistent prompts, output dimensions, evaluation criteria, and documented configurations.

Hardware profiles and default engine selections are derived from measured results rather than theoretical requirements alone.

Community benchmark submissions are optional and anonymized.

## 19. Open-Source Requirements

- Public source code, documentation, and issue tracking.
- Proposed Apache 2.0 project license, subject to dependency review.
- Explicit model, runtime, and dependency license matrix.
- Separate disclosure of restricted or non-open-source model weights.
- Reviewed community contributions.
- Documented engine adapter interfaces.
- Documented API and MCP schemas.
- Reproducible builds and dependency environments.
- Versioned engine manifests and releases.
- Published compatibility and benchmark results.
- Configurable model download sources.
- No mandatory project-operated infrastructure for installed inference.

## 20. Development Roadmap

| Phase | Scope |
|---|---|
| Proof of Concept | CLI, candidate engine benchmarking, pixel pipeline, output validation, license review |
| MVP | Native service, local browser studio, hardware qualification, validated profiles, package management, procedural browser mode, basic editing, MCP, portable storage |
| Stable Release | Installation reliability, cross-vendor acceleration, reference editing, seamless tiles, additional qualified engines, upgrade and recovery workflows |
| Advanced | Browser AI inference, full tilesets, directional sprites, animation, custom models, training, expanded editor, community engine SDK |

Features advance only after compatibility, quality, security, and performance requirements are demonstrated.

## 21. Acceptance Criteria

- At least one validated AI generation configuration and a procedural fallback.
- Repeatable hardware qualification and engine selection.
- Successful clean-machine installation on every declared supported platform.
- Resumable and integrity-verified model downloads.
- Generation without centralized inference.
- Every output passes technical validation or carries an explicit warning.
- Published artistic acceptance rates and performance benchmarks.
- Functional generation, cancellation, and error recovery.
- Functional MCP integration through supported transports.
- Shared inference resources across UI, CLI, API, and MCP.
- Portable projects and recoverable asset storage.
- Independent self-hosting.
- Security tests covering unauthorized requests, path traversal, package integrity, and workspace isolation.
- No unresolved critical security findings at release.

Numerical performance and quality thresholds must be established through proof-of-concept benchmarks before becoming release requirements.

## 22. Technical Qualification

Model selections, hardware profiles, acceleration backends, browser compatibility, licensing, performance thresholds, and advanced generation capabilities remain provisional until verified.

The specification defines the intended product architecture and development boundaries. It does not claim that all candidate engines or features are currently compatible, benchmarked, or implemented.