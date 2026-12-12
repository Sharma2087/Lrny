# Third-party notices

The [MIT License](LICENSE) covers original Lrny code and documentation. Third-party components retain their own licenses and copyright notices. The public source archive excludes installed dependencies, model weights, recordings and packaged applications.

## Source and desktop releases

The GitHub source archive includes Lrny code, documentation and the notices for artwork and code adapted from other projects. Installed npm dependencies and optional model weights are separate downloads.

**Check every packaged desktop app before publishing it.** sherpa-onnx before 2.0.0 compiled the eSpeak NG synthesiser (GPL 3 or later) into its speech library, and the app packaged with 1.13.8 carried it. Lrny now pins sherpa-onnx 2.0.4. Upstream removed eSpeak NG and piper-phonemize in 2.0.0 ([change](https://github.com/k2-fsa/sherpa-onnx/pull/4055)), and the macOS arm64 library defines none of their functions. Packaging runs [a check](scripts/native-licenses.ts) on every compiled file and stops if it finds eSpeak NG code or an FFmpeg built with GPL, version 3 or non-free parts. On 9 December 2026 that check passed on the Apple silicon package. The Windows, Linux and Intel Mac libraries have not been checked. Run the check on each of those packages before publishing its installer. The source-only archive contains no such binaries.

The illustrated guide uses Instrument Serif, copyright 2022 The Instrument Serif Project Authors. Its unmodified regular and italic fonts are included with the [SIL Open Font License 1.1](docs/guide/fonts/OFL.txt). The guide uses them offline.

## Media processing

Lrny runs FFmpeg 8.1.2 as a separate process. The build verifies pinned SHA-256 digests and checks the host executable’s license report before use. Desktop packages include the executable, matching source, LGPL 2.1 text and [build instructions](build/FFmpeg.md) in the media folder. Windows packages also include zlib and its license. Processing does not require a codec download at runtime.

Do not publish older app builds that contain FFmpeg 6.0 configured with `--enable-nonfree`. The development-only `ffmpeg-static` package is used to generate synthetic test inputs. Its downloaded binaries must stay out of source archives and installers. See the [upstream FFmpeg licensing guidance](https://ffmpeg.org/legal.html) and review any codec patent obligations for your distribution.

## Desktop and speech dependencies

| Component | Use and terms |
| --- | --- |
| Electron, Chromium and related libraries | Electron is MIT. The package includes Electron’s license and the Chromium third-party notices. |
| Preact, Dagre, Anthropic SDK, Model Context Protocol SDK, Zod | Bundled interface, layout, integration and schema code. MIT notices are preserved. |
| get-windows, Koffi, uiohook-napi | Native integration. These wrappers use MIT. The libuiohook library linked into the input hook is LGPL 3 or later. |
| sherpa-onnx and ONNX Runtime | On-device inference. sherpa-onnx 2.0.4 is Apache 2.0. The prebuilt library also carries OpenFst, the Kaldi-derived libraries, simple-sentencepiece, JSON for Modern C++, utf8proc, hclust-cpp, darts-clone, KISS FFT, ThreadPool and Eigen, under Apache 2.0, MIT, BSD, Zlib and MPL 2.0 terms. [Their notices](build/licenses/sherpa-onnx-components.txt) list each version, licence and copyright line. ONNX Runtime is MIT and includes third-party components. The licenses folder includes all of these notices and ONNX Runtime’s third-party notices. |

The interface adapts [Feather icons](https://github.com/feathericons/feather/tree/v4.29.2) to Preact. The source archive includes [Cole Bemis’s original MIT notice](build/licenses/feather.txt). The desktop license folder also carries upstream notices for [Standard Webhooks](build/licenses/standardwebhooks.txt), [tr46](build/licenses/tr46.txt) and [eastasianwidth](build/licenses/eastasianwidth.txt).

The shortcut keycode table in [keys.ts](src/main/capture/keys.ts) uses values from uiohook-napi. Copyright (c) 2020 Alexander Drozdov. See the [original MIT notice](build/licenses/uiohook-napi.txt).

The desktop package includes a licenses folder with dependency notices, a package inventory, and the source and build recipe for the input-hook module. To rebuild that module, use its included source, binding.gyp and a node-gyp toolchain for your platform. A source checkout can use your rebuilt module. To distribute a modified desktop app, package and sign your own build.

When updating dependencies, inspect the actual platform artifacts, preserve their notices, and update source and build materials as needed. See the [manifest](package.json) and [lockfile](package-lock.json) for versions.

## Optional model downloads and services

| Optional download | Upstream terms |
| --- | --- |
| Cohere Transcribe 2 and Nano | Both model cards specify Apache 2.0. The pinned ONNX conversions download a license and a conversion notice. [Full model](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) · [Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) |
| Parakeet TDT v3 | NVIDIA uses CC BY 4.0. When sharing the quantized model, credit NVIDIA, identify the conversion and retain the license link. [Model card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) · [Attribution terms](https://creativecommons.org/licenses/by/4.0/) |
| Silero VAD | The upstream project specifies MIT. [Silero license](https://github.com/snakers4/silero-vad/blob/master/LICENSE) |
| Speaker separation | The upstream pyannote segmentation model is MIT and its original download has access conditions. NVIDIA’s TitaNet-S model card directs users to the NeMo Toolkit license. Check the terms and provenance of both converted artifacts before mirroring them. [pyannote](https://huggingface.co/pyannote/segmentation-3.0) · [TitaNet-S](https://catalog.ngc.nvidia.com/orgs/nvidia/teams/nemo/models/titanet_small) · [NeMo license](https://github.com/NVIDIA/NeMo/blob/main/LICENSE) |

[Speech model definitions](src/core/asr/models.ts) and [Cohere file manifests](src/core/asr/cohere-files.ts) identify the downloads. Review the original models and converted artifacts, including voice activity detection, segmentation and speaker embeddings, for the intended use. Installation of a model does not grant permission to redistribute its weights.

Cloud providers and external agents have separate terms. See the [provider policy review](docs/PROVIDER_POLICY.md) and check the current requirements of each service before deployment.
