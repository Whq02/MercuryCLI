import { readFileSync } from 'node:fs'

type SourceLicence = { project: string; version: string; file: string; copyright: ReadonlyArray<string>; text: string }

const PI_LICENCE: SourceLicence = {
  project: 'Pi',
  version: 'v1.6.0',
  file: 'LICENSE',
  copyright: ['Copyright (c) 2025 Mario Zechner'],
  text: `MIT License

Copyright (c) 2025 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
}

const INK_LICENCE: SourceLicence = {
  project: 'Ink',
  version: 'v8.0.0',
  file: 'license',
  copyright: ['Copyright (c) Vadym Demedes <vadimdemedes@hey.com> (https://github.com/vadimdemedes)', 'Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)'],
  text: `MIT License

Copyright (c) Vadym Demedes <vadimdemedes@hey.com> (https://github.com/vadimdemedes)
Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
}

export const SOURCE_LICENCES: ReadonlyArray<SourceLicence> = [PI_LICENCE, INK_LICENCE]

type InlinedCode = { project: string; url: string; licence: string; copyright: string; carrier: string; file: string; mark: string; text: string }

const FORMDATA_POLYFILL: InlinedCode = {
  project: 'formdata-polyfill',
  url: 'https://github.com/jimmywarting/FormData',
  licence: 'MIT',
  copyright: 'Copyright (c) 2016 Jimmy Karl Roland Wärting',
  carrier: 'undici',
  file: 'lib/web/fetch/body.js',
  mark: '/*! formdata-polyfill. MIT License. Jimmy Wärting <https://jimmy.warting.se/opensource> */',
  text: `MIT License

Copyright (c) 2016 Jimmy Karl Roland Wärting

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
}

export const INLINED_CODE: ReadonlyArray<InlinedCode> = [FORMDATA_POLYFILL]

export type PackageLicence = { name: string; version: string; licence: string; copyright: ReadonlyArray<string>; source: string; text: string }

const APACHE_LICENCE_2_0 = readFileSync(new URL('../../sdk/LICENSE', import.meta.url), 'utf8')

const rajlichMit = (copyright: string): string => `(The MIT License)

${copyright}

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`

export const PACKAGE_LICENCES: ReadonlyArray<PackageLicence> = [
  {
    name: '@puppeteer/browsers',
    version: '3.2.1',
    licence: 'Apache-2.0',
    copyright: ['Copyright 2017 Google Inc.', 'Copyright 2023 Google Inc.', 'Copyright 2026 Google Inc.'],
    source: 'the npm package carries no licence file; its sources say SPDX-License-Identifier: Apache-2.0 under these copyright lines, and the repository (https://github.com/puppeteer/puppeteer) holds the Apache License 2.0',
    text: APACHE_LICENCE_2_0,
  },
  {
    name: '@vscode/l10n',
    version: '0.0.18',
    licence: 'MIT',
    copyright: ['Copyright (c) Microsoft Corporation.'],
    source: 'the npm package carries no licence file; the text is the LICENSE of its repository, https://github.com/microsoft/vscode-l10n',
    text: `MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE`,
  },
  {
    name: 'agent-base',
    version: '6.0.2',
    licence: 'MIT',
    copyright: ['Copyright (c) 2013 Nathan Rajlich <nathan@tootallnate.net>'],
    source: 'the npm package carries no licence file; the text is the License section of its own README.md',
    text: rajlichMit('Copyright (c) 2013 Nathan Rajlich <nathan@tootallnate.net>'),
  },
  {
    name: 'https-proxy-agent',
    version: '5.0.1',
    licence: 'MIT',
    copyright: ['Copyright (c) 2013 Nathan Rajlich <nathan@tootallnate.net>'],
    source: 'the npm package carries no licence file; the text is the License section of its own README.md',
    text: rajlichMit('Copyright (c) 2013 Nathan Rajlich <nathan@tootallnate.net>'),
  },
  {
    name: 'isarray',
    version: '1.0.0',
    licence: 'MIT',
    copyright: ['Copyright (c) 2013 Julian Gruber <julian@juliangruber.com>'],
    source: 'the npm package carries no licence file; the text is the License section of its own README.md',
    text: `(MIT)

Copyright (c) 2013 Julian Gruber <julian@juliangruber.com>

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  },
  {
    name: 'proxy-agent-negotiate',
    version: '1.1.0',
    licence: 'MIT',
    copyright: ['Copyright (c) Nathan Rajlich <nathan@tootallnate.net>'],
    source: 'neither the npm package nor its folder in its repository (https://github.com/TooTallNate/proxy-agents, packages/negotiate) carries a licence file; its package.json declares MIT with Nathan Rajlich as author, and the text is the MIT License as the sibling packages of that repository word it (packages/agent-base/LICENSE), under the author named in package.json',
    text: rajlichMit('Copyright (c) Nathan Rajlich <nathan@tootallnate.net>'),
  },
  {
    name: 'puppeteer-core',
    version: '25.9.0',
    licence: 'Apache-2.0',
    copyright: ['Copyright 2017 Google Inc.', 'Copyright 2023 Google Inc.', 'Copyright 2026 Google Inc.'],
    source: 'the npm package carries no licence file; its sources say SPDX-License-Identifier: Apache-2.0 under these copyright lines, and the repository (https://github.com/puppeteer/puppeteer) holds the Apache License 2.0',
    text: APACHE_LICENCE_2_0,
  },
  {
    name: 'saxes',
    version: '5.0.1',
    licence: 'ISC',
    copyright: ['Copyright (c) Contributors', 'Copyright (c) Isaac Z. Schlueter and Contributors'],
    source: 'the npm package carries no licence file; the text is the LICENSE of its repository at v5.0.1, https://github.com/lddubeau/saxes/blob/v5.0.1/LICENSE',
    text: `The ISC License

Copyright (c) Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

====

The following license is the one that governed sax, from which saxes
was forked. Isaac Schlueter is not *directly* involved with saxes so
don't go bugging him for saxes issues.

The ISC License

Copyright (c) Isaac Z. Schlueter and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

====

\`String.fromCodePoint\` by Mathias Bynens is no longer used, but it can
still be found in old commits. It was once used according to terms of
MIT License, as follows:

    Copyright Mathias Bynens <https://mathiasbynens.be/>

    Permission is hereby granted, free of charge, to any person obtaining
    a copy of this software and associated documentation files (the
    "Software"), to deal in the Software without restriction, including
    without limitation the rights to use, copy, modify, merge, publish,
    distribute, sublicense, and/or sell copies of the Software, and to
    permit persons to whom the Software is furnished to do so, subject to
    the following conditions:

    The above copyright notice and this permission notice shall be
    included in all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
    EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
    MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
    NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
    LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
    OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
    WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  },
]

export function inlinedCodeClause(carrier: string): string {
  return INLINED_CODE.filter(code => code.carrier === carrier)
    .map(code => `; it carries code from **${code.project}** (${code.licence}, ${code.copyright}) in \`${code.file}\`, whose licence follows under Source attributions`)
    .join('')
}

export function sourceAttributionLines(): string[] {
  return [
    '- Parts of the agent runtime (the turn loop in `src/engine/loop/` and `src/engine/tool-dispatch/`, and the undo history of the typing box in `src/screen/composer/useInputUndo.ts`) derive from **Pi**, ' + PI_LICENCE.copyright.join(' and ') + ', MIT (https://github.com/earendil-works/pi), forked at v1.6.0 (`faac5858`) and changed by Mercury; the changes are listed in `src/engine/loop/DIVERGENCE.tsv`.',
    '',
    '- Parts of the terminal runtime (`src/screen/renderer/` — reconciler, DOM, styles, component shells) derive from the **Ink** project — ' + INK_LICENCE.copyright.join(' and ') + ', MIT (https://github.com/vadimdemedes/ink); the parts written again are re-derived from v8.0.0 (`26d2c3f8`). The layout engine, termio tokenizer, input byte layer and frame writer are Mercury-native.',
    '',
    '- The extensions estate: archive sources are decompressed with **fflate** (MIT; a direct dependency) through the hardened reader at `src/platform/archive/zip.ts`; the extensions estate reads no bundle files — an extension declares its servers in its own manifest.',
    ...INLINED_CODE.flatMap(code => ['', `- Code inlined by a bundled package: **${code.carrier}** carries code from **${code.project}**, ${code.copyright}, ${code.licence} (${code.url}), in \`${code.file}\`, credited there by \`${code.mark}\`; it ships in the bundle with ${code.carrier}.`]),
    ...SOURCE_LICENCES.flatMap(licence => ['', `### ${licence.project} ${licence.version} — ${licence.file}`, '', '```text', licence.text, '```']),
    ...INLINED_CODE.flatMap(code => ['', `### ${code.project} — LICENSE`, '', '```text', code.text, '```']),
  ]
}
