# Browser photo preparation dependencies

These packages are pinned by version and tarball integrity in `manifest.json`. Its file hashes cover the copies served by RSVP. The optional decoders load from the RSVP site when a photo needs them. The browser does the conversion and sends the prepared image to the event’s configured storage.

- **libheif-js 1.23.5** uses [libheif 1.23.5](https://github.com/strukturag/libheif/tree/413e2a87e6a70b3eccc3a3adc5801179dd2d9e00) and [libde265 1.0.15](https://github.com/strukturag/libde265/tree/v1.0.15) under LGPL. [Emscripten build recipe](https://github.com/catdad-experiments/libheif-emscripten/tree/v1.23.5) and [npm packaging source](https://github.com/catdad-experiments/libheif-js/tree/d8ec4bc3bc5bf8055975577bccbbc7e1d7313c2d). The JavaScript interface and WASM are served as separate files. To use a modified build, replace `libheif.js` and `libheif.wasm` together with the compatible outputs of that build.
- **SIP 1.0.1** is MIT-licensed. Its [pinned source and WASM build recipe](https://github.com/standardagents/sip/tree/dfb4ef0c78642db9d7c14edd50d48c1d34ae2999) links [libjpeg-turbo 3.1.4.1](https://github.com/libjpeg-turbo/libjpeg-turbo/tree/3.1.4.1), [libspng 0.7.4](https://github.com/randy408/libspng/tree/v0.7.4), and [miniz 2.2.0](https://github.com/richgel999/miniz/tree/2.2.0). This software is based in part on the work of the Independent JPEG Group.
- **exifr 7.1.3** is MIT-licensed. [Pinned source](https://github.com/MikeKovarik/exifr/tree/6cbf6e921688faf7723e1f2e0b9e672d1f0aa21c).

Serve WASM with `application/wasm` for streaming compilation. A site using a restrictive Content Security Policy needs to allow same-origin workers and modules and `'wasm-unsafe-eval'` in `script-src` for the decoders.
