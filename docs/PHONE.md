# Your phone

`/phone` makes your phone a second window onto the sessions on this
computer. From the Mercury app on your phone you can see your chats, read what
each one is doing, say a line into one, start a new one and answer what a
session asks, while this computer does the work. A chat you begin or speak
into from the phone keeps working with no window open here.

## What you need

- **Tailscale on this computer and on your phone**, signed in to the same
  account on both. Tailscale is a free app that links your devices privately;
  your phone reaches Mercury only through it. Get it at
  <https://tailscale.com/download>.
- **MagicDNS turned on** in Tailscale, which gives this computer a name your
  phone can reach (<https://login.tailscale.com/admin/dns>).
- **The phone app's built files**, named in your user settings:
  `"phone": { "app": "<the folder of the phone app's built files>" }`.
  `/phone on` copies that folder and the door serves the copy. Type
  `/phone on` again after you rebuild the app.

The door listens on this computer at port 4126; `"phone": { "port": … }` in
your user settings moves it.

## The four words

`/phone` alone changes nothing. It says whether the door is on and, asking
Tailscale at that moment, whether your phone can reach it; it lists the
phones that are paired and since when, and names the four words.

**`/phone on`** turns on everything a phone needs in one go: Mercury's
daemon, the door, and a private https address for this computer in your
Tailscale network that points at the door. Only devices signed in to your
Tailscale can open that address. When it is on, `/phone on` says the address,
opens the set-up page in your browser, and shows a pairing code in groups of
four. The code works once, for 10 minutes (2 when a phone is already paired),
so you can type it on a phone that cannot scan the page. While the door is on
and a phone is paired, Mercury's daemon stays up after the last window closes.

`/phone on` never turns off a door that is already on. Typed again (to take a
rebuilt app, say) while Tailscale cannot be reached, it says that your phone
cannot reach Mercury right now, why, and what to do; the door, its paired
phones and every chat it holds stay as they were, and the app's files are
taken anew.

The first time, before anything is turned on, a card asks you. It says what
turning it on does, and that the name of this computer's Tailscale address
(it ends in `.ts.net`) will be listed in public certificate records, as the
name of every https address is. Press `y` or Enter to turn it on, `n` or Esc
to leave everything off. The card is not shown again once you have said yes.

**`/phone off`** turns the door off and takes its Tailscale address off. If a
chat the phone was holding still had work running and no window is open on
its project, `/phone off` stops it and names it; what it had done is kept.

**`/phone pair`** makes a new pairing code and opens the set-up page again
with it. The code from before stops working. If your phone cannot reach
Mercury at that moment, it says so and to type `/phone on` to see what is
missing. With the door off it says to type `/phone on` first.

**`/phone unpair`** lists the paired phones. `/phone unpair <name>` removes
that phone: it can no longer reach Mercury, and a connection it has open is
closed at once.

The pairing code is shown in the window only. It is not written into the
session's history, into any file, or into anything sent to a model.

## When something is missing

A fresh `/phone on` that cannot be reached leaves nothing on: it says in one
sentence what is missing and what to do, and you type `/phone on` again once
it is fixed. A door that is already on stays on: `/phone on` and `/phone`
alone then say that your phone cannot reach it right now, and the same
sentence.

| What it says | What to do |
| --- | --- |
| Tailscale is not on this computer | Install it from <https://tailscale.com/download> here and on your phone, and sign in on both. |
| Tailscale is not running | Open the Tailscale app and connect. |
| Tailscale is not signed in | Open the Tailscale app and sign in. |
| Tailscale gives this computer no name your phone can reach | Turn on MagicDNS at <https://login.tailscale.com/admin/dns>. |
| Tailscale asks you to allow this computer to share a private web address | The page is open in your browser (or its link is shown); allow it there. |
| Another service already uses this computer's Tailscale address | Mercury leaves that service's settings alone. Stop the other service in Tailscale, or keep it and leave the phone off. |
| Tailscale did not publish the phone's address | Wait a moment and type `/phone on` again. |

## What is not there

- **Windows:** every word of `/phone` says that the door stays closed on
  Windows for now, because Mercury cannot yet tell there which program is on
  the other end of a connection.
- **A local model on the phone:** a chat on a local engine keeps the model it
  is on; another local model cannot be chosen from the phone.
