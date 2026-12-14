# The phone's wire

The six TypeScript files here are copied whole from the phone app. The
SHA-256 of the app's source manifest for this snapshot is
`a40906919127fc20f4898771485748e45074016ecc3c86e60da2396b3ee1fe95`.

The SHA-256 of the six wire checksums is
`5ae1bd97d7861f93766ed86ba690993f52b14395815ccdb5e2afd62f065d2951`.
To check it, run this in the app's root or in `src/daemon/phone-door`:

```sh
shasum -a 256 wire/directory.ts wire/frames.ts wire/pairing.ts \
  wire/reach.ts wire/session.ts wire/shape.ts | shasum -a 256
```

Change the wire in the phone app, then copy all six files here and update
the two checksums together.
