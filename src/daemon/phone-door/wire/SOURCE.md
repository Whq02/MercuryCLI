# The phone's wire

The six TypeScript files here are copied whole from the phone app. Change
the wire in the phone app, then copy all six files here.

## The bundled app

`../phoneApp.json` is the phone app's production build: one entry per file,
compressed with brotli and written as base64, which `../phoneApp.ts` reads.
