# Packed contour kernel

MIT-licensed marching-squares source from autumnplot-gl v4.1.0, commit
`caec7b55a6153babe2d9bf72f571fc99e9a6cb78`. See LICENSE and provenance.json.
The host renderer remains npm autumnplot-gl 4.1.1. Only the contour kernel is
vendored; installed packages and the rest of the renderer are not replaced.

The modification in `main.cpp` returns owned Float32 contour values, Uint32
path offsets, and interleaved Float32 coordinates. Three bulk copies replace
one JS array allocation and several binding calls per vertex. The worker
transfers these buffers; `PackedContours.js` reconstructs the existing public
contour representation and transforms each vertex once, on the main thread.

Normal frontend builds consume the checked-in generated CJS/WASM artifacts.
To rebuild the kernel, activate Emscripten 4.0.9 and run `bash build.sh` here.
The original prototype's compiler/link flags are preserved. Update artifact
checksums in provenance.json when rebuilding. Object files are temporary.

Two lazily created workers service contour requests. Field-owned weak caches
share one request between lines and labels. Input arrays are copied by worker
messaging and remain attached. Worker errors reject waiters; the adapter falls
back to the original upstream method. Disposing the adapter rejects pending
work and restores the upstream method. Inactive frames follow the existing
frame ring and disposal lifecycle.

`installPackedContours(RawScalarField, options)` installs one application-wide
adapter at initialization. It replaces just `RawScalarField.getContours`; the
method's input/output interface is preserved. This is an explicit integration
point to review when upgrading the pinned upstream package. Computed scalar
fields continue to materialize a raw field through upstream's existing path.

Application opt-out for a comparison: set
`localStorage.setItem('webnmap.packedContours', 'off')` and reload. Remove the
key and reload to restore the default. No re-ingest or storage change is needed.

`contour-prepared` diagnostic events report worker round-trip, kernel call,
unpack/transform, dimensions, vertex/path counts, and transferred output bytes.
Round-trip includes worker queueing and message copies; it is not pure CPU time.
Line/label collection creation and GPU work remain downstream.
