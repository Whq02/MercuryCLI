# Your phone

<!-- answers: can I use Mercury from my phone, how to pair a phone with /phone and Tailscale, what the phone can and cannot do, does it work away from home, how to end it, a lost phone, who else can open it, what is encrypted, and what each message about the phone means -->

`/phone` opens your chats on your phone. You can read them, send a prompt, give an answer and stop the agent. The agent runs on your computer, so the computer must be on. The phone connects through Tailscale, an app that connects your own devices in a private network.

## Pair your phone

1. Install Tailscale on the computer and on the phone, from <https://tailscale.com/download>. Sign in to the same Tailscale account on both.
2. In a chat on the computer, type `/phone on`. The first time, a card asks `Let your phone reach Mercury?`. Press `y`. If you press `n`, Mercury turns nothing on.
3. Mercury opens the set-up page in your browser. Open its QR code with the camera of the phone. The phone opens Mercury, and it is paired.

The set-up page also shows how to put an icon on the home screen of an iPhone or an Android phone.

If you cannot use the QR code, open the address on the phone. It ends with `.ts.net`. Then enter the code of 12 characters. The chat shows the address and the code. The code works once, for 10 minutes. `/phone pair` makes a new one.

You pair a phone once. To use it again, open the same address or the icon. A second phone needs its own code, so type `/phone pair`.

## Use Mercury on the phone

Press `Agents` to see your chats. Then press a chat.

| You want to | Do this on the phone |
| --- | --- |
| Send a prompt | Write in `Message`. Then press the send button. If the agent works, the phone says `Queued for the next step`. `Take back` gives you the words again. |
| Stop the agent | Press the stop button in the message box. The chat says `Stopped.` |
| Give an answer to a question | Press the answer on the card. |
| Permit a command | The card says `Wants to use Bash` and shows the command. Press `Allow` or `Deny`. |
| Start a chat | Press `New chat`. Select a folder. Then write your prompt. |
| Select a different model or effort | Press the picture above the chat. This page also shows the context, the cost and the crewmates. |
| Send photos | Press the photo button. One message takes 8 photos. They go to the provider of the model. |
| Stop the notifications of a chat | Move the chat in the list to the left. Then press the bell. |
| Remove a chat from the list | Move the chat to the left. Then press the trash button. `Archive on` keeps its history on the computer. `Hide on this phone only` does nothing on the computer. |

A chat that you start on the phone is also in the [Session Manager](SESSIONS.md) of the computer.

## What the phone cannot do

- It cannot work without the computer. If the computer is off, in sleep mode or without a network, the phone says `Not answering`.
- It does not show the result of a command. `/compact` or `/clear` from the phone runs in the chat, but you see nothing. Use commands only on the computer.
- It cannot set the permission mode, and its card has no `don't ask again`.
- It does not show the files of the project.

## Away from home, or with the window closed

The phone can be on a different network, for example on mobile data. Tailscale must be on, on both devices. Without Tailscale there is no connection, also not on the same Wi-Fi.

You can close all Mercury windows. While a phone is paired and `/phone` is on, Mercury continues in the background, and the phone can start new work. After the computer starts again, start Mercury once. The phone then connects again without a new code.

## Who else can open it

`/phone on` publishes one address, the name of your computer in Tailscale. The table shows what each device gets there:

| Who opens the address | What Mercury gives |
| --- | --- |
| A device on your Wi-Fi or on the internet | Nothing. Mercury accepts connections only from your computer itself and from Tailscale. |
| A device of a different Tailscale account | A page that says `This address is for the computer owner’s devices.` |
| A device of your account that is not paired | An empty app that asks for the code. It shows no chat. After 20 incorrect codes, the code does not work. |
| Your paired phone, if a different user has it | All that you can do there. This user can start work and permit commands on your computer. |

- Tailscale encrypts the connection between the phone and your computer. Only the last part, inside the computer, is not encrypted. No server of Mercury is between them.
- A pairing does not expire. It stays until you remove the phone. `/phone` shows the paired phones.
- A notification goes through a service of Apple, Google or Mozilla, as the browser of the phone selects. It says only `A session needs you.` or `A reply is ready.`
- The name of the address goes into public lists of certificates, as the name of each `https` address does. Your chats do not.

## End it

| You want to | Type |
| --- | --- |
| Turn it off | `/phone off`. Mercury says `The phone’s door is closed.` The address no longer exists. The phones stay paired for the next `/phone on`. |
| Remove a phone, for example a missing one | `/phone unpair`, which shows the names. Then type `/phone unpair` and the name, for example `/phone unpair pixel`. Its connection stops immediately. |

If a chat from the phone works and no Mercury window is open on its project, `/phone off` stops the chat. Mercury shows its name. To continue, open it and write `continue`.

## Messages on the computer

`/phone` alone shows the address, the paired phones and if a phone can connect. If something is missing, `/phone on` tells you what, and says `Nothing was turned on.` Correct it. Then type `/phone on` again.

| The message contains | What to do |
| --- | --- |
| `it is not on this computer` | Install Tailscale on this computer. |
| `is not running on this computer` | Open Tailscale and connect. |
| `is not signed in on this computer` | Open Tailscale and sign in. |
| `needs approval from a network administrator` | Ask the administrator of your Tailscale network. |
| `no name your phone can reach` | Turn on MagicDNS at <https://console.tailscale.com/admin/dns>. |
| `HTTPS certificates are off` | On the same page, below `HTTPS Certificates`, select `Enable HTTPS`. |
| `Tailscale asks you to allow this computer` | Permit it on the page that opened in your browser. |
| `Tailscale forwards` or `Tailscale Funnel uses` | A different program uses the address. The message tells you how to stop it. |
| `Tailscale did not publish` | Wait for one minute. Then type `/phone on` again. |
| `Port 4126 on this computer` | If a different program uses the port, set `phone.port` in `settings.json` to a different number. |
| `your phone cannot reach it right now` | `/phone` is on, but Tailscale is not. The next line tells you why. |

## Messages on the phone

| The phone says | What it means |
| --- | --- |
| `Enter the 12-character code to pair here.` | You did not pair this phone. Write the code of the set-up page there. |
| `Not paired here. Type /phone pair on your computer.` | No code is active. Type `/phone pair` on the computer. |
| `Code not accepted.` | Mercury refused the code: it is incorrect or expired, or a different device used it. |
| `This computer is not paired here.` | You removed this phone with `/phone unpair`. |
| `Not answering` | Mercury does not reply: the computer or `/phone` is off, or Tailscale is off on one of the devices. |
| `Tailscale before 1.106 cannot` | Update Tailscale on the computer. |
| `Delivery not confirmed` | Mercury did not confirm the message before the connection stopped. Read the chat before you press `Send again`. |

## More computers and profiles

Pair the phone with one computer. Your other computers accept it without a code if they have the same Tailscale account and `/phone on`. Select the computer on the first screen of the phone. `/phone unpair` removes the phone from all of them.

The phone shows the chats of all [profiles](SESSIONS.md#profiles) of the computer.
