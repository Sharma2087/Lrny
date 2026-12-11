# FFmpeg in Lrny

This folder contains the unmodified FFmpeg 8.1.2 command-line program and its matching source archive. Copyright belongs to the FFmpeg developers. The program reports GNU LGPL version 2.1 or later. See COPYING.LGPLv2.1 and the licensing files inside the source archive.

Lrny starts FFmpeg as a separate process. To use a compatible build you compiled, set the VL_FFMPEG environment variable to the absolute path of that executable before starting Lrny. You may examine, modify and rebuild this component under its own license.

## Rebuilding

The [release](https://github.com/mt-mograph/ffmpeg-lgpl/releases/tag/8.1.2) and [build workflow](https://github.com/mt-mograph/ffmpeg-lgpl/blob/8.1.2/.github/workflows/build.yml) identify the binaries and their build instructions. Use the included ffmpeg-8.1.2.tar.xz, or obtain [the same source from FFmpeg](https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz). Its SHA-256 is 464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c.

Unpack the archive and run its configure script with the following common flags.

```sh
./configure --disable-autodetect --enable-zlib --enable-runtime-cpudetect --disable-doc --disable-ffplay --disable-ffprobe --disable-debug
```

Append the target's flags to that command before executing it.

| Target | Additional flags |
| --- | --- |
| macOS arm64 | `--enable-videotoolbox --enable-audiotoolbox` |
| macOS Intel on the upstream arm64 builder | `--enable-videotoolbox --enable-audiotoolbox --enable-cross-compile --arch=x86_64 --target-os=darwin --cc="clang -arch x86_64"` |
| Windows x64 from Linux | `--enable-cross-compile --cross-prefix=x86_64-w64-mingw32- --target-os=mingw32 --arch=x86_64` |

Run `make` in the configured source tree. The upstream macOS jobs install nasm and use the Apple SDK. The Windows job uses MinGW-w64, nasm and its target zlib development package. Lrny supplies the Windows zlib1.dll from [MSYS2](https://repo.msys2.org/mingw/mingw64/mingw-w64-x86_64-zlib-1.3.2-3-any.pkg.tar.zst) with its license. macOS uses system frameworks and zlib.

Review codec patents and other obligations applicable to your distribution. Lrny’s MIT license applies to its own software.
