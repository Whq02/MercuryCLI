# Browser

<!-- answers: which browser does Mercury use and is it mine, how do I install it, how do I let it use my signed-in Chrome, does it see my passwords, which sites it asks for, and what to do when a page does not open. -->

Mercury can use a web browser. It opens pages, reads them, clicks, fills in forms, takes pictures, downloads and uploads files. The model does this with a tool that has the name `Browser`. It is not your browser: Mercury uses its own Chrome for Testing, which has no window. To let it use the Chrome where you are signed in, see [Use your own Chrome](#use-your-own-chrome).

Mercury sends the text and the pictures of a page to the provider of your model.

## Install the browser

Mercury never starts the Chrome, Edge or Firefox that you installed. It downloads Chrome for Testing one time, after your yes.

1. In a chat, type `/browser install`. It shows the version and the size. It downloads nothing.
2. Type `/browser install confirm`.

Mercury downloads approximately 200 MB, and the installed browser uses approximately 410 MB. It is in `browsers` in Mercury's home folder. If the model needs a browser and there is none, a card asks `Download this browser build?`.

- `/browser` shows which browser Mercury uses, and the versions that are installed.
- `/browser remove 159.0.8154.112` removes that version.
- In a terminal, run `mercury run "/browser install"`. Then run `mercury run "/browser install confirm"`.
- To use a different Chromium program, set the environment variable `MERCURY_BROWSER_PATH` to its path.

On Linux, Chrome for Testing needs system libraries. On Debian and Ubuntu, Mercury puts each missing library in the folder of the browser, and you do not need `sudo`. On a different Linux, the message `this machine lacks … shared libraries it loads` names them: install them with the package manager.

## Tell it what to do

Write it in plain words, for example:

- `open http://localhost:3000, make an account with a test address and tell me what fails`
- `take a picture of the start page as an iPhone 15 Pro, in dark mode`
- `click Save and show me the errors in the console of the page`

Mercury can show a page as on a phone, in a different time zone, language or colour scheme. It can also use a page with a `slow3g` network. It can have more than one page open, each in a tab with a name.

Mercury can run JavaScript in a page of its own browser, for example to read what the page keeps in `localStorage`. In Flow and in Default mode, it does not do this in the Chrome where you are signed in.

After five minutes without use, the browser closes. At the next request, Mercury opens the same page again. The sign-in and the text in the forms are still there. If a page must stay open, tell Mercury to keep it open. It then stays open until the chat ends, with one exception. After 30 minutes without use, it closes if less than one in eight bytes of memory is available on your computer.

If the chat itself stops, for example when you close the window, Mercury opens the page again at the next request in that chat. The sign-in and the text that Mercury wrote in a form are still there. All other data of the page is new.

To read one public page, Mercury does not need this tool: see [WebFetch](WEBFETCH.md).

## Which sites it asks for

| What occurs | Mode `Default` | Mode `Flow` | Sovereign mode |
| --- | --- | --- | --- |
| Mercury opens a site by its address for the first time | asks | does not ask | does not ask |
| The browser goes to a different site, and Mercury clicks, types or runs JavaScript there | asks | asks | does not ask |
| The browser goes to a different site, and Mercury only reads there | does not ask | does not ask | does not ask |
| Mercury fills in a password that you registered | asks | asks | does not ask |

The card asks `Do you want to allow Mercury to drive this page?`. `Yes` is for this site until Mercury closes its last tab or the chat ends. `Yes, and don't ask again for https://example.com in this project` writes a rule in `.mercury/settings.local.json` of the project.

You can also write the rules in `settings.json`:

```json
{
  "guardrails": {
    "allow": ["Browser(origin:http://localhost:3000)"],
    "deny": ["Browser(origin:https://example.com)"]
  }
}
```

A rule is for one address with its scheme and port. To turn the browser off, put `Browser` in `deny`. [Trust and permissions](TRUST.md) tells more about rules.

## Passwords and sign-ins

A password field gives the model only `•••••`. If a page shows a password as plain text, the model can read it. For a password that you registered it gets only `[redacted:SHOP_PASSWORD]`.

The model cannot type plain text into a password field. The message is `type refused: input is a credential field`. To sign in, use one of these two methods.

**Your own Chrome.** You are already signed in there. See [Use your own Chrome](#use-your-own-chrome).

**A registered password.** The model sees only its name, not the password.

1. In Mercury's home folder, make the file `browser-secrets.json`. Give each password a name in uppercase letters: `{ "SHOP_PASSWORD": "the password" }`.
2. On macOS and Linux, run `chmod 600` on the file. If other users can read it, Mercury refuses it.
3. Tell Mercury: `sign in to the shop with the secret SHOP_PASSWORD`.

A card asks before the first use on each site. After the first use, Mercury moves the password from the file to its own store of secrets. An environment variable can replace the file. Its name is `MERCURY_BROWSER_SECRET_` and then the name of the password.

For a one-time code, register the setup key that the site shows: `{ "SHOP_CODE": { "origin": "https://shop.example.com", "totp": "JBSWY3DPEHPK3PXP" } }`.

The browser of Mercury has its own cookies. It keeps them in `browser-profiles` in Mercury's home folder, in one folder for each site. A sign-in is still there in the next chat. To sign out of a site, delete its folder, for example `https-example.com`.

Two chats or crewmates can use the same site at the same time. The second browser gets its own folder, for example `https-example.com+2`. It starts with the same sign-in as the first browser. If you sign in to the site in the second browser, that sign-in is also there in the next chat. To sign out, delete this folder also.

## Use your own Chrome

Mercury can connect to a Chrome that is open on your computer. Then it can use the sites where you are signed in.

1. In Chrome 144 or later, open `chrome://inspect/#remote-debugging`.
2. Select `Allow remote debugging for this browser instance`.
3. Tell Mercury: `attach to my Chrome`.
4. A card asks `Attach Mercury to this browser?`. Select `Yes`.
5. Chrome asks `Allow remote debugging?`. Select `Allow`.

- Mercury sees the titles and addresses of all open tabs. Before it reads or uses a site there for the first time, a card asks you. In Sovereign mode there is no card.
- On a site that you allow, Mercury works as you. It can send messages and delete items in your name.
- To stop, tell Mercury: `close the browser`. That ends the connection. Your Chrome and your tabs stay open. Then clear the box of step 2.
- Chrome keeps the files that you download there in its own folder.

You can also start a second Chrome with the options `--remote-debugging-port=9222` and `--user-data-dir=` with a new folder. Sign in there. Then tell Mercury: `attach to http://127.0.0.1:9222`. Mercury refuses a browser on a different computer.

## Downloads and uploads

A file that Mercury downloads goes to a temporary folder of the chat. The chat shows the path. To keep the file, tell Mercury to copy it to your project.

Mercury can put a file of your computer in a form. The rules for `Read` apply: if Mercury cannot read a file, it cannot upload it. The site gets the file only when Mercury sends the form.

The pictures of pages are in `browser-shots` in Mercury's home folder. Mercury keeps the last 200. It deletes a picture after 30 days, or after the number of days in `records.retentionDays`. When all pictures together use more than 256 MB, it deletes the oldest pictures.

## When something goes wrong

| Message | What to do |
| --- | --- |
| `no managed browser` | Type `/browser install`, then `/browser install confirm`. |
| `this machine lacks … shared libraries it loads` | Install the libraries that the message names. |
| `net::ERR_CONNECTION_REFUSED` | Start your server first. There is no server at this address. |
| `net::ERR_NAME_NOT_RESOLVED` | Correct the address, or examine your network. This host name does not exist for your computer. |
| `open requires an http(s) url` | Tell Mercury to start a local server for the folder. It cannot open a `file://` address. |
| `the site asks for basic credentials` | Give Mercury the user name, and the password as a registered secret. |
| `no running Chrome has remote debugging on` | Do steps 1 and 2 of [Use your own Chrome](#use-your-own-chrome). |
| `a browser session is open` | Tell Mercury to close its own browser first. It uses one of the two at a time. |
| `Browsing … is denied by the rule …` | Remove the rule from the settings that the message names. |
| `MERCURY_BROWSER_PATH is set to …, which does not exist` | Correct the variable or remove it. |

If a site asks whether you are human, use your own Chrome for that site.

Each crewmate has a browser of its own. `MERCURY_BROWSER_MAX_SESSIONS` sets how many crewmates can have one at the same time. A script can also use the browser. In mode `Default`, allow it after the prompt: `mercury run "…" --allowed-tools "Browser"`.
