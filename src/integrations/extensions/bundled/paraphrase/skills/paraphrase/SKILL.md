---
name: paraphrase
description: "Paraphrase user-facing prose: the text is sent to scribbr.co.uk, whose tool runs on QuillBot; a piece is up to 125 words and longer text goes in pieces; their terms apply. Use when the user asks to paraphrase or wants copy to read less like a model wrote it."
argument-hint: "[prose or file]"
---

# Paraphrase

Text passed to `Paraphrase` is sent to scribbr.co.uk, whose paraphrasing tool runs on QuillBot. A piece is up to 125 words and longer text goes in pieces; their terms apply.

Use this skill when the user asks for `/paraphrase` or asks for copy to read less like a model wrote it:

- User-facing prose only: never send code, identifiers, commands, or anything inside a code block.
- Call `ParaphraseStatus` first only if browser readiness or page reachability is in doubt; otherwise call `Paraphrase` with the plain prose.
- Put what comes back in place.
- Read the check line beside the result for any missing or changed name, number, or link; correct only what broke, the way you would correct a person's draft, with the smallest change, and never rewrite it in your own voice.
