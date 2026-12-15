# Your phone

`/phone on` lets you use your chats in every profile from a phone paired
through Tailscale. Read a reply, send a line, start a chat or answer a
request in the Mercury app. This computer does the work, even when no
window is open here.

## What you need

- **Tailscale on this computer and on your phone**, signed in to the same
  account on both. Tailscale is a free app that links your devices privately;
  your phone reaches Mercury only through it. Get it at
  <https://tailscale.com/download>. On Windows, use Tailscale's own
  installer, which runs Tailscale as a Windows service.
- **MagicDNS turned on** in Tailscale, which gives this computer a name your
  phone can reach (<https://login.tailscale.com/admin/dns>).

Mercury includes the phone app. You do not need to download it separately
or point Mercury at a folder. Updating Mercury updates the app too.

The door listens on port 4126. To use a different port, set `phone.port` in
your user settings.

## The phone in the side rail

When the door is on, look for **phone** below **schedule** (or below
**files** if there is no schedule). With the door off, the whole section
disappears.

- **tailscale** in green means Tailscale is connected and publishes this
  door’s private address. It does not mean a phone is paired or online.
- **tailscale /phone** in ordinary text means Mercury has not confirmed
  that address. Select **tailscale** or type `/phone` to check now and see
  what to do.
- **remote** in grey is not available. It has no action.

## The four words

`/phone` alone tells you whether the door is on and which address Tailscale
publishes for it. It lists the paired
phones and the four commands below. It does not change your settings or
issue a pairing code.

**`/phone on`** starts Mercury’s daemon if needed, opens the door and asks
Tailscale to publish a private HTTPS address for it.

The first time, Tailscale may need a minute to get a certificate before your
phone can open the address. Leave the door on; you don’t need to turn it off
and on again.

Mercury opens the set-up page in your browser or gives you a link to open
on this computer. It also shows a pairing code in groups of four. If you
can’t scan the page, enter the code on your phone. It works once, for 10
minutes. While the door is on and a phone is paired, Mercury’s daemon stays
up after the last window closes.

**Pair the phone once.** Open the private address in any browser on that
phone or from its Home Screen. Tailscale tells Mercury which device is
connecting, so you need no second code and need not change your default
browser. Another device needs its own code. If you remove a phone from
Tailscale and add it again, it is a new device. If a paired phone forwards
another machine’s traffic to Mercury, that machine can use the phone’s place.

If the phone connects with a different Tailscale account, it says:

> This address is for the computer owner’s devices. Sign this device in to the same Tailscale account as the computer, then open the address again.

If you paired with an earlier version, type `/phone on` once on this
computer, then open the address in the browser you paired before. Mercury
recognises that pairing and the other browsers on the phone can use it too.
An **earlier browser** in the list is a pairing Mercury has not seen on a
phone yet. If Mercury says the earlier address still works but could not
be upgraded, each browser still needs its own code. A browser on this
computer keeps its own pairing.

If you type `/phone on` again while Tailscale is unavailable, an open door
stays open. Mercury keeps the pairings and the chats the phone holds.

If you build your own phone app, you can set `phone.app` in your user settings
to the folder containing `index.html` and `install.html`. Type `/phone on` again
after a rebuild. Mercury checks the folder before replacing the served copy.
To switch back to the included app, remove `phone.app` from the profiles
that use the custom folder, then type `/phone on` again.

The first time, before anything is turned on, a card asks you. It says what
turning it on does, and that the name of this computer’s Tailscale address
(it ends in `.ts.net`) will be listed in public certificate records, as the
name of every https address is. Press `y` or Enter to turn it on, `n` or Esc
to leave everything off. The card is not shown again once you have said yes.

**`/phone off`** closes the door and takes down its private address. Normally
Mercury says “The phone’s door is closed.” This does not unpair your phone.
If a chat the phone holds still has work running and no window is open on
its project, Mercury stops the work and names the chat. It keeps what the
chat has done.

If Tailscale can’t take down Mercury’s address right away, the door is closed
on this computer. Mercury tells you what remains. You can type `/phone off`
again, or let the daemon finish the request the next time it starts.

If you moved your Mercury home, `/phone on` can reuse a private address that
still points to this door. If the port is free, `/phone off` takes down that
old address and says so. If another program answers there, Mercury tells you
it left the address alone. `/phone off` leaves unrelated services alone and
never tells you to stop them. If one of them now holds the phone’s old
address, Mercury says where that address points and that it left it alone.

**`/phone pair`** gives you a new pairing code and opens the set-up page again
or prints its link. The previous code stops working. If Tailscale is
unavailable, type `/phone on` to see what’s missing. If the door is off,
type `/phone on` first.

**`/phone unpair`** lists the paired phones by their Tailscale names.
`/phone unpair <name>` removes the whole phone. All of its open connections
close at once, and every browser on it needs the phone to be paired again.
Your other computers unpair it too; see [More than one
computer](#more-than-one-computer). An unused code you made for another
phone still works. `/phone off` cancels it.

Mercury does not put the pairing code in your chat history or send it to a
model.

## More than one computer

Pair the phone with one of your computers and your other computers take it
too. Each computer needs its door on (`/phone on`) and Tailscale signed in
to the same account as the phone.

The phone lists every one of your computers that runs Mercury, by name.
Choose one to read and drive its chats. A computer it has listed before
that is asleep or out of reach stays in the list, marked as not answering.
The computer whose address you opened has to stay reachable while you use
another one.

You need no second code. A computer that has not seen the phone asks your
other computers whether one of them paired it. Tailscale tells each computer
which device and which computer is calling, and only computers signed in to
your Tailscale account are asked or answered. A device that none of them
paired still needs a code.

`/phone unpair <name>` on one computer unpairs the phone on all of them and
names the computers that did. A computer it could not reach is named too, if
this computer has listed it before. That computer drops the phone when the
phone next connects to it while a computer that unpaired it is on. Type
`/phone unpair` on it as well to be sure. Pairing the phone again with a
code on one computer brings it back on all of them.

## More than one profile

This computer has one phone’s door, shared by every Mercury profile on it.
`/phone on`, `/phone off`, `/phone pair` and `/phone unpair` typed in a window
of any profile act on that one door, and a phone paired once stays paired
whichever profile you are in.

On the phone, each profile is listed by name with its own chats. You can
start a chat, send a line or answer a question in one profile while another
profile keeps the door open. The chat’s title, last line and unread count
stay the same whichever profile serves the door.

When you start a chat or send it a line, its own profile’s daemon holds it
for the phone while it works. Even with no window open on the project,
requests for approval wait for you on the phone. Turning the door off or
unpairing the last phone releases those chats. Without a window on the
project, pending requests are withdrawn and the work stops.

The door is kept open by the Mercury daemon of one profile. When that daemon
ends, the running daemon of another profile takes the door over by itself.
Your phone reconnects with no new code, and its chats read as they did before.

**Unread** on the phone counts the replies that arrived in a chat after the
last line one of your phones was shown there. Listing your chats, or clearing
a card on the phone’s home screen, does not mark anything read.

If the door is kept by another profile’s daemon, `/phone` names that profile:

> The phone’s door is open on this computer, kept by profile 2’s Mercury daemon: type /phone in a moment to see where it stands.

If a profile’s daemon is still running the version before this one, `/phone`
says so. Type `/daemon restart` in a window of that profile to move it to
this version. A door that daemon keeps moves with it, and your phone stays
paired.

If you type `/phone off` and another profile’s daemon does not close the
door, Mercury names the profile and tells you to type `/daemon restart` in a
window of it.

If a profile’s daemon is not running, the phone still lists its chats but
cannot start one or deliver a line. The phone names the profile. Open
Mercury in that profile and send the line again.

If Mercury cannot verify a send, the phone names the profile. The reply
starts with `Not delivered.` or, for a new chat, `Chat not started.`

A Mercury home that is not on the list of profiles neither opens nor keeps
the door. `/phone` typed in a window of it says so and names the profiles the
door belongs to. `/phone off` typed there still turns the door off.

## Chat actions and usage

You can take back a queued line until the chat takes it, or stop the current
turn. A model change takes effect at once in an idle chat or at the end of
the running turn. A chat on a local engine keeps its model. You cannot
choose another local model from the phone.

If the phone cannot show the input for a call, you can deny the request
there or answer it at the computer.

In a phone app that supports these actions, swipe left on a chat to reveal
its controls. Swiping alone changes nothing.

- **Mute** silences notifications for this chat on this phone. Messages,
  unread counts, other phones and the terminal are unchanged. **Unmute**
  restores alerts for new requests.
- **Archive** asks you to confirm. The computer checks that the chat is idle
  before archiving it. The chat leaves the list on all paired phones, but
  its history stays on the computer. Open it again on the computer to
  resume it. If it is still working or waiting for an answer, finish that
  first. Archiving from the phone never interrupts a turn.

If older messages are missing from the computer, you can still send a new
line from the phone. Mercury checks the available history and its record of
what the phone sent. If it cannot tell whether the chat already took the
line, it leaves the send unanswered rather than send it twice. Check the
chat on the computer before trying again.

The chat and its crewmates can show different accounts. The phone shows
usage and reset times when the account reports them. Only metered accounts
show spend. A subscription shows its usage limits instead. A missing
reading is not zero. Opening the phone makes no request to your model
provider.

## Send photos

Open a chat on the computer you want to use. Tap **Add photos** and choose
your pictures. Check the previews, remove any you do not want, and tap
**Send**. You can add a message or send just the photos. The selected computer
receives them and may send them to the chat’s model provider.

The phone accepts JPEG, PNG and WebP. It turns each picture upright, removes
camera details such as its location, and makes it smaller if needed. The
computer sets the limits. Mercury 1.1.8 accepts up to eight photos in one
message, each a JPEG or PNG up to 1 MiB with neither side over 2,000
pixels. If a photo cannot be prepared, retry or remove it. The other photos
and your text stay in the draft.

Unsent photos stay in memory. Closing or reloading the page loses them.
Once you send a photo, it becomes part of the chat. Choose a model that
accepts images. In a long chat, the computer may leave older photos out of
a request to stay within the model’s limits. If delivery is not confirmed,
check the chat and use **Send again** for the same message rather than
composing a second copy.

## Dictate from your phone

To set up the speech model, run `/voice on` on the selected computer in the
profile that serves the phone app. The recording goes to that computer for
local transcription. It is not sent to a chat model or kept as an audio file.

Tap **Dictate**, allow microphone access and speak. Tap **Stop recording**
when you finish. A recording stops after two minutes. You can cancel while
recording or during transcription. Only one recording can be transcribed
at a time on a computer.

The words appear after any text in your draft. Check them, make any changes
you want, then tap **Send**. Recording alone never sends a chat message.

Both controls need a compatible phone app and computer. Dictation also
needs a secure connection and microphone access. If you switch computers,
the controls reflect what the new computer offers.

## When something is missing

If Tailscale stops or signs out while the door is on, connect or sign in
again. Mercury takes its address back by itself if Tailscale still publishes
it for this door and account. If the address was removed from Tailscale,
only `/phone on` publishes it again. To use another account, type
`/phone off` and then `/phone on`.

If the door was off and Tailscale **could not publish** the address, the
door stays off. Follow the instruction below, then type `/phone on` again.

| What you see | What to do |
| --- | --- |
| Tailscale is not on this computer | Install it from <https://tailscale.com/download> here and on your phone, and sign in on both. |
| Tailscale is not running | Open the Tailscale app and connect. |
| Tailscale is not signed in | Open Tailscale and sign in to the same account on both devices. |
| This computer is signed in but needs approval | Ask a Tailscale network administrator to approve this computer. |
| Tailscale gives this computer no name your phone can reach | Turn on MagicDNS at <https://login.tailscale.com/admin/dns>. |
| HTTPS certificates are off | On the DNS page of the Tailscale admin console, under **HTTPS Certificates**, select **Enable HTTPS**. |
| Tailscale asks you to allow this computer to share a private web address | The page is open in your browser (or its link is shown); allow it there. |
| Another service uses the address | `/phone on` tells you what uses it. Keep that service and leave the door off, or follow the instructions to free the address. |
| Tailscale did not publish the phone's address | Wait a moment and type `/phone on` again. |
