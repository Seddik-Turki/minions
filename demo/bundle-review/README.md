# Review a Webpack dependency

A bundle analyzer shows which assets contain a dependency. A reviewer also needs to know which import to inspect and what to measure before proposing a change. This example prepares line-citable evidence for a short pull request comment from two public Webpack builds.

From a Minions checkout, save one packet in your project. Each output line is a JSON record. The helper downloads a pinned stats file and joins module and asset chunk IDs within the same compilation. The worker reads only the resulting packet. [Webpack stats reference](https://webpack.js.org/api/stats/)

```sh
python demo/bundle-review/evidence.py with-worker-loader > worker-bundle.jsonl
```

Open Codex or Claude Code in the directory containing the packet and ask:

```text
Use Minions to draft a short PR comment explaining why Lodash is in this build. Give the worker only worker-bundle.jsonl. Cite the packet lines for the importing source location and affected asset. Use the exact byte count: assetBytes is the size reported for the output asset, and moduleStatBytes is the module statistic. These inputs do not measure gzip, transfer size, load timing, or savings. If the module is in a worker compilation, ask when the app starts that worker. If there are several importers, name them and ask which would still need the module after changing one import. Leave proposed library substitutions and refactors out of the comment. Return the draft in chat.
```

Check the comment against the packet. The import comes from `src/timeout.worker.js` at `1:10-27`. The worker compilation emits `bundle.worker.js` at 72,438 bytes; the root `main` entry lists `bundle.js`. The 542,563-byte figure belongs to the Lodash module stat. Ask when the application starts the worker before attributing any of those bytes to initial page load. [Pinned worker build](https://github.com/webpack/webpack-bundle-analyzer/blob/a90b30c6dedae8343acaed2b0f7857c95ec89bd1/test/stats/with-worker-loader/stats.json)

For the second build, run the helper with `with-multiple-entrypoints`, save to a new file, and use that filename in the prompt. The affected asset is `other-vendors.js` (79,779 bytes). The reason records identify active imports from `app.js`, `lazy.js`, and `other-vendors.js`. A proposal to defer the lazy import should account for the other two importers. Neither fixture measures compressed transfer size or bytes saved by a future edit. [Pinned multiple-entrypoint build](https://github.com/webpack/webpack-bundle-analyzer/blob/a90b30c6dedae8343acaed2b0f7857c95ec89bd1/test/stats/with-multiple-entrypoints/stats.json)


## Review your own build

Generate a JSON stats file with your project's Webpack build and copy the exact module name from its module records. From your project, run:

```sh
python "/path/to/minions/demo/bundle-review/evidence.py" --stats stats.json --module "./node_modules/lodash/lodash.js" > bundle-evidence.jsonl
```

This command reads the saved file locally. Inspect the packet before sharing it with a worker: module and importer names, source locations, entrypoint names, and asset filenames can identify your project. In the prompt above, substitute `bundle-evidence.jsonl` and the name of the module you selected. To keep the packet local during delegation, request `onlyRoute: local`.

The helper searches listed modules in the root build, child compilations, and nested module records. If the exact name is absent from a compilation's module list, the helper also checks its chunk module lists and labels each occurrence with `listedInChunk`. A repeated occurrence can describe the same module; avoid summing module sizes across these rows. It reports asset associations only when the module and asset explicitly share chunk IDs in the same compilation. If that join is unavailable, the packet says so. Missing or filtered reasons limit what the review can conclude about importers. If the module is unlisted, regenerate stats with module details or check its exact name. [Webpack stats options](https://webpack.js.org/configuration/stats/)
