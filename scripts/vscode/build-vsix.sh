#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
. scripts/lib/python3.sh

SRC=integrations/vscode
OUT=dist/mercury-vscode.vsix
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/mercury-vsix.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT

VERSION=$(node -p "require('./package.json').version")

mkdir -p "$STAGE/extension"
cp "$SRC/extension.js" "$SRC/README.md" "$SRC/LICENSE.txt" "$STAGE/extension/"
cp NOTICE "$STAGE/extension/NOTICE"
node -e '
const fs = require("node:fs")
const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
manifest.version = process.argv[2]
fs.writeFileSync(process.argv[3], JSON.stringify(manifest, null, 2) + "\n")
' "$SRC/package.json" "$VERSION" "$STAGE/extension/package.json"
mkdir -p "$STAGE/extension/media"
cp "$SRC/media/mercury.svg" "$STAGE/extension/media/"

cat > "$STAGE/extension.vsixmanifest" <<XML
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="mercury-vscode" Version="$VERSION" Publisher="mercury"/>
    <DisplayName>Mercury</DisplayName>
    <Description xml:space="preserve">Mercury in VS Code over the Agent Client Protocol (thin bridge, no second agent runtime).</Description>
    <Categories>Other</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
  </Assets>
</PackageManifest>
XML

cat > "$STAGE/[Content_Types].xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="js" ContentType="application/javascript"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="txt" ContentType="text/plain"/>
  <Default Extension="svg" ContentType="image/svg+xml"/>
  <Override PartName="/extension/NOTICE" ContentType="text/plain"/>
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
</Types>
XML

find "$STAGE" -exec touch -t 202601010000 {} +
mkdir -p dist
rm -f "$OUT"
if command -v zip >/dev/null 2>&1; then
  (cd "$STAGE" && zip -X -q -r -o "$OLDPWD/$OUT" "[Content_Types].xml" extension.vsixmanifest extension)
elif command -v 7z >/dev/null 2>&1; then
  (cd "$STAGE" && 7z a -tzip -bso0 -bsp0 "$OLDPWD/$OUT" "[Content_Types].xml" extension.vsixmanifest extension >/dev/null)
else
  "$(python3_door)" - "$STAGE" "$OUT" <<'PY'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
members = ["[Content_Types].xml", "extension.vsixmanifest"]
for root, dirs, files in os.walk(os.path.join(stage, "extension")):
    dirs.sort()
    for f in sorted(files):
        members.append(os.path.relpath(os.path.join(root, f), stage))
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for rel in members:
        zf.write(os.path.join(stage, rel), rel)
PY
fi
echo "built $OUT ($(du -h "$OUT" | cut -f1 | tr -d ' '))"
