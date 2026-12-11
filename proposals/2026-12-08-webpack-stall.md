Yes. **The strongest finding is that compilation currently blocks access to static files and the API proxy too.**

I confirmed this with an isolated dev server using your configuration: while I deliberately paused compilation for 1.2 seconds, `/`, a CSS file, and an API request all waited. The event loop remained responsive—the requests were queued by Webpack’s middleware. A stuck compilation could therefore explain your hanging `curl`.

Other things I found:

- **County GeoJSON is read synchronously on every compilation.** [webpack.config.cjs:13](/home/gblumberg/dev/web-nmap/frontend/webpack.config.cjs:13) reads and emits an **18.9 MB** file, including during development when it could be served directly from `public/`. This adds unnecessary disk I/O, hashing, and memory work. It isn’t proven to cause prolonged stalls.
- **Preview generation still delays compilation.** Moving it into a child process prevents it from blocking Node’s event loop, but Webpack still awaits completion. Its current timeout is 60 seconds, during which requests behind the compilation middleware could wait.
- **Startup runs two WASM builds before opening the server.** [package.json:15](/home/gblumberg/dev/web-nmap/frontend/package.json:15) runs these every `npm run dev`. A delay or failure there means port 5173 never starts listening.
- **Ordinary API proxy requests have no explicit timeout.** A stalled backend request can remain pending. This explains hanging `/api/...` requests, though it would not by itself explain a hanging `/`.

My recommended next changes are:

1. Add `/__dev/health` **before** compilation middleware, so we can distinguish a blocked event loop from a pending build.
2. Route API requests and public static assets before compilation middleware.
3. Emit county GeoJSON through Webpack only for production builds.
4. Log rebuild duration, invalidating filenames, and excessive event-loop delays.

The isolated server compiled in about **1.1 seconds**, with a maximum measured event-loop delay of **40 ms**, so I haven’t reproduced the intermittent stall itself.

At inspection time, nothing was listening on 5173. Next time it happens, this distinguishes connection failure from an accepted request waiting for a response:

```bash
curl --noproxy '*' -v --max-time 5 http://127.0.0.1:5173/
```

No repository files were changed during this investigation.