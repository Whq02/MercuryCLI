# Your phone

<!-- answers: can I use Mercury from my phone, how to pair a phone with /phone and Tailscale, how to see the screen of the computer on the phone, what the phone can and cannot do, does it work away from home, how to end it, a lost phone, who else can open it, what is encrypted, and what each message about the phone means -->

`/phone` opens your chats on your phone. You can read them, send a prompt, give an answer and stop the agent. The agent runs on your computer, so the computer must be on. The phone connects through Tailscale, an application that puts your own devices in one private network.

## Pair your phone

1. Install Tailscale on the computer and on the phone, from <https://tailscale.com/download>. Sign in to the same Tailscale account on both.
2. In a chat on the computer, type `/phone on`. The first time, a card asks `Let your phone reach Mercury?`. Press `y`. If you press `n`, Mercury turns nothing on.
3. Mercury opens the set-up page in your browser. Open its QR code with the camera of the phone. The phone opens Mercury, and it is paired.

If you cannot use the QR code, open the address on the phone. It ends with `.ts.net`. Then enter the code of 12 characters. The chat shows both. The code works once, for 10 minutes. `/phone pair` makes a new one.

You pair a phone once. For each other phone, type `/phone pair`. The set-up page also shows how to put an icon on the home screen of the phone.

## Use Mercury on the phone

Press `Agents` to see your chats. Then press a chat.

| You want to | Do this on the phone |
| --- | --- |
| Send a prompt | Write in `Message`. Then press the button that sends it. If the agent works, the phone says `Queued for the next step`. `Take back` gives you the words again. `Send now` gives the prompt to the agent immediately. The command that the agent started then continues in `Background`. |
| Say a prompt | Type `/voice on` on the computer. The phone then has a microphone button. The computer writes your words into the message box. Read them before you send them. |
| Stop the agent | Press the button that stops the agent. It is in the message box. The chat says `Stopped.` |
| Give an answer to a question | Press the answer on the card. `Other` takes your own words. If the card has more than one question, it shows them one after the other. Then it shows all your answers. Press `Send`. |
| Permit a command or a change | The card says `Wants to use Bash` and shows the command, or the file and its change. Press `Allow` or `Deny`. To tell the agent what to do, press `Deny and say what to do instead`. |
| Sign in again | Press `Sign in` below the failed turn, or below the line of a crewmate that paused. The next button opens the page of the provider. If the page asks for a code, the phone shows it and copies it. If the page shows a code, paste it below the button. If the last page does not open, paste its address there. The chat and its crewmates then continue. |
| Give a new API key | Press `Sign in` below the failed turn. If the phone does not ask for a key, press `Use an API key`. Paste the key. The computer keeps it, and the phone does not. |
| Start a chat | Press `New chat`. Select a folder. The folders of your chats are first. A row below them opens the other folders in which you used Mercury. |
| Select a different model or effort | Press the picture above the chat. Then press `Model` or `Effort`. `Model` lists the models that your accounts can use now. The latest models are first, and a line like `12 more models` opens the other models. If the agent works, the change applies when the turn ends. This page also shows the context and the cost. |
| Give a chat a different name | Press the picture above the chat. Then press `Rename`. Write the name. Then press the check mark. |
| Set what the agent can do without a question | Press the picture above the chat. Then press `Permissions`. The change applies immediately. You see `Sovereign` there only if you started the chat with `--sovereign` or `--allow-sovereign`. |
| Stop a crewmate, or let it continue | Press the picture above the chat. Then press `Crewmates` and the crewmate. Press `Stop` or `Resume`. `Stop all` is below the crewmates. |
| Stop a background command | Press the picture above the chat. Then press `Background` and the command. Press `Stop`. |
| See the goal of a chat, or clear it | Press the picture above the chat. Then press `Background` and the goal. To clear the goal, press `Stop`. |
| Stop a schedule for a time, or remove it | Press the picture above the chat. Then press `Background` and the schedule. Press `Pause`, `Resume` or `Delete`. |
| See the schedules that you set with `/schedule` | Press the title above your chats, for example `Agents`. Then press `Scheduled`. Each row shows when the schedule runs next, or `Paused`. To change a schedule, type `/schedule` on the computer. |
| Make the context smaller | Press the picture above the chat. Then press `Compact now`. Mercury keeps a summary of the chat. |
| Send photos | Press the photo button. One message takes 8 photos. They go to the provider of the model. |
| See a picture | The chat shows each picture that the agent gets from a tool, for example a screenshot. It also shows the photos that you sent. Press a picture to see it on the full screen. Use two fingers to make it larger. To close it, move it down. |
| Start Mercury on the computer again | The first screen shows `Not running` when Mercury stopped on the computer. Press `Start`. |
| Get notifications | Press the name of the computer on the first screen. Then press `Notifications`. An iPhone permits this only from the icon on its home screen. |
| Remove a chat from your chats, or stop its notifications | Move the row of the chat to the left. The trash button removes the chat. `Archive on` keeps its history on the computer. The bell stops its notifications. |

If a chat is open in the same folder on the computer, a new chat from the phone gets its own copy of the project. Its changes are then not in your folder. The first line of the chat on the computer names its branch, for example `mercury/41369d6c`. To get the changes, tell the agent to commit them. Then type `git merge mercury/41369d6c` in your project folder.

## See the screen of the computer

Press the name of the computer on the first screen. Then press `Screen`. The phone shows the main screen of the computer. It gets a new picture each second.

- Press a part two times to make it larger. The phone then gets this part with all its details.
- While the phone shows the screen, a bar on the computer says `Your phone sees this screen`. To stop it there, press `Stop` on the bar.
- To stop it on the phone, close the picture or go to a different application.
- Only a paired phone can do this. Mercury does not save the pictures.
- One minute uses approximately 2 MB of mobile data while small parts of the screen change. If the full screen changes all the time, it uses approximately 8 MB.

On a Mac, your terminal application must have the `Screen Recording` permission. See [Mercury has no permission on the Mac](COMPUTER-USE.md#mercury-has-no-permission-on-the-mac). If this application stops, the phone cannot see the screen.

## What the phone cannot do

- It cannot work without the computer. If the computer is off or without a network, the phone says `Not answering`. If the computer goes into sleep mode while the phone shows it, the phone says `Asleep`.
- It cannot open the screens of Mercury. A command that needs one, for example `/config`, tells you that it works only in the window of Mercury on the computer. `/usage`, `/context` and `/compact` write their result in the chat.
- It does not remove the old messages after `/clear`. A new conversation starts, and the agent does not get the messages before it.
- Its card has no `don't ask again`. Make a permission rule on the computer.
- It does not show the files of the project.

## Away from home, or with the window closed

The phone can be on a different network, for example on mobile data. Tailscale must be on, on both devices. Without Tailscale there is no connection, also not on the same Wi-Fi.

While a phone is paired and `/phone` is on, the phone can start Mercury when no Mercury window is open: select `Start`. While the phone is connected, the chats continue after you close the last window on the computer. By default, the chats stop 30 seconds after the connection to the phone ends. To let them continue, set `Work with all windows closed` to `on` in `/config`.

A computer on mains power does not go into sleep mode by itself while a phone is paired and `/phone` is on.

If a chat works or has a question when the computer goes into sleep mode, your phone gets one notification. The notification shows the name of the computer and `is asleep`. It goes when the computer answers again.

If Mercury stops on the computer while `/phone` is on, the phone shows `Not running` for that computer. Mercury does not start again by itself. Press `Start` on the phone, or open Mercury on the computer.

After the computer starts again, start Mercury once. The phone needs no new code.

## Who else can open it

`/phone on` publishes one address, the name of your computer in Tailscale.

| Who opens the address | What Mercury gives |
| --- | --- |
| A device on your Wi-Fi or on the internet | Nothing. Mercury accepts connections only from your computer itself and from Tailscale. |
| A device of a different Tailscale account | A page that says `This address is for the computer owner’s devices.` |
| A device of your account that is not paired | An empty application that asks for the code. It shows no chat. After 20 incorrect codes, the code does not work. |
| Your paired phone, if a different user has it | All that you can do there. This user can start work and permit commands on your computer. |

- Tailscale encrypts the connection between the phone and your computer. No server of Mercury is between them.
- A pairing does not expire. It stays until you remove the phone.
- A notification goes through Apple, Google or Mozilla. They see its size and the time, but only your phone can read its words. It shows the name of the chat and the first words of the reply. For a question, it shows the question. To hide these words, change the notification settings of the phone. If a reply has no words, the notification says `A reply is ready.` or `A picture is ready.`
- The name of the address goes into public lists of certificates, as the name of each `https` address does. Your chats do not.

## End it

| You want to | Type |
| --- | --- |
| Stop it | `/phone off`. Mercury says `The phone’s door is closed.` The address no longer exists. The phones stay paired for the next `/phone on`. |
| Remove a phone, for example a missing one | `/phone unpair`, which shows the names. Then type `/phone unpair` and the name, for example `/phone unpair pixel`. Its connection stops immediately. |

If a chat from the phone works and no window is open on its project, `/phone off` stops the chat and shows its name. To continue, open it and write `continue`.

## Messages on the computer

`/phone` alone shows the address and the paired phones. If something is missing, `/phone on` tells you what, and says `Nothing was turned on.` Correct it. Then type `/phone on` again.

| The message contains | What to do |
| --- | --- |
| `needs approval from a network administrator` | Ask the administrator of your Tailscale network. |
| `no name your phone can reach` | Turn on MagicDNS at <https://console.tailscale.com/admin/dns>. |
| `HTTPS certificates are off` | On the same page, below `HTTPS Certificates`, select `Enable HTTPS`. |
| `Tailscale asks you to allow this computer` | Permit it on the page that opened in your browser. |
| `Tailscale did not publish` | Wait for one minute. Then type `/phone on` again. |
| `Tailscale forwards` | If a different program has the address, the message tells you how to stop it. |
| `could not be reached to remove` | Start Tailscale. Then type `/phone off` again. |
| `Port 4126 on this computer` | If a different program uses the port, set `phone.port` in `settings.json` to a different number. |

## Messages on the phone

| The phone says | What it means |
| --- | --- |
| `Not paired here.` | No code is active. Type `/phone pair` on the computer. |
| `Code not accepted.` | Mercury refused the code: it is incorrect or expired, or a different device used it. |
| `This computer is not paired here.` | You removed this phone with `/phone unpair`. |
| `Not answering` | Mercury does not reply: the computer or `/phone` is off, or Tailscale is off on one of the devices. |
| `Asleep` | Mercury told the phone that the computer goes into sleep mode. |
| `Mercury is not running for Profile 2` | Start Mercury in this [profile](SESSIONS.md#profiles). The phone shows the chats of all profiles. |
| `The screen is locked.` | Unlock the computer. Then the phone shows the screen. |
| `No screen is on.` | Your computer has no screen, or its screen is off. |
| `Stopped at the computer.` | You or a different user pressed `Stop` on the computer. To start again, press `Look again`. |
| `Another phone looks now.` | Only one phone at a time can see the screen. To see it here, press `Look again`. |
| `This computer does not let Mercury see its screen.` | On a Mac, your terminal application does not have the `Screen Recording` permission. |
| `The screen cannot be shown.` | Mercury cannot get a picture of the screen or show the bar. In a Wayland session on Linux, Mercury can do this only with GNOME and KDE Plasma. |
| `gives this key` | Mercury gets this key from an environment variable or from a command. The phone shows its name. Correct it on the computer. |
| `This sign-in is over.` | You pressed `Sign in` on a different phone, or the 10 minutes for the code ended. Press `Sign in` again. |
| `Delivery not confirmed` | Mercury did not confirm the message for 20 seconds. Press `Send again`. The chat does not get it twice. |

If you have more computers with the same Tailscale account and `/phone on`, pair the phone with one. The other computers accept it without a code. `/phone unpair` removes it from all of them.
