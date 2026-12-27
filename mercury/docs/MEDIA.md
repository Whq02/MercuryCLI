# Images and video

<!-- answers: how to make an image or a video with Mercury, how to install an image model on your own computer (/imagesetup), how to make an image with the API key of a provider, which key video needs, what it costs, where the file goes, how to start a video from a picture. -->

Mercury can make images and video with a model on your own computer. It can also make video with MiniMax, which charges for it. To show a picture to the model, see [The chat](CHAT.md#add-a-file-a-picture-or-a-long-text).

## Make images on your own computer

This needs no account and costs nothing. It needs disk space, memory and time. It operates on a Mac with Apple silicon, and on Windows and Linux computers with an Intel or AMD processor.

1. In a chat, type `/imagesetup`. A card shows the space on your disk and one row for each model.
2. The first row is `stable-diffusion.cpp`, the program that runs the models. Press `p`. Then press `y`. Mercury downloads approximately 40 MB, or 900 MB on Windows with an NVIDIA card.
3. Select a model with `↑` and `↓`. Press `p`. Then press `y`.
4. When the row shows `installed`, press `t`. Mercury makes a test image and shows it with its path.
5. Press `esc`. Then ask in the chat: `Make an image of a heron in the rain`.

The image is a file in the folder `media` of your project. In Default mode, Mercury first shows a card with the model, the size of the image, the folder and your words. In Flow mode, it starts immediately.

| Model | Use it for | Download | Memory |
| --- | --- | --- | --- |
| `z-image-turbo` | Images. This is the default. | 11.2 GB | 16.4 GiB |
| `flux2-klein-4b` | Images, in less time | 8.9 GB | 11.3 GiB |
| `qwen-image-21-turbo` | Images, but not for commercial use | 14.1 GB | 18.7 GiB |
| `pixel-party-xl` | Pixel art | 7.1 GB | 11.3 GiB |
| `wan22-ti2v-5b` | Video. This is the default. | 12.9 GB | 15.9 GiB |
| `minimax-h3-fl2va` | Video with sound | 35.5 GB | 33.0 GiB |

- **Memory:** A row shows `fits` if the computer has this memory and 8 GiB more for your other programs. If not, it shows `needs more memory`.
- **Time:** The row shows the seconds that one image took on a different computer. Without a graphics card, one image can take many minutes.
- **Rows that start with `realesrgan` or `controlnet`:** These are helpers for the other models. They do not make an image alone.
- **To stop while Mercury downloads:** Press `esc`. Mercury keeps the part that it has, and `p` continues from there.
- **To change the default model:** Select an installed row. Then press `d`. In a prompt, you can also name a model: `Make the image with flux2-klein-4b`.

To change a picture, write its name in the prompt: `Make boat.png look like a painting`.

## Add your own image model

Type `/imagesetup add` and the path or the address of a model file. The file must be a complete `Stable Diffusion` model in the format `.safetensors` or `.gguf`:

```text
/imagesetup add ~/Downloads/my-model.safetensors
```

Mercury copies the file and shows a new row with `your own file`. For an address at Hugging Face or Civitai, it first shows the size and asks. To use the new model without its name in each prompt, select its row. Then press `d`.

A small model is the right choice for a computer with 16 GB of memory, because the models in the table need more.

## An image does not come

| Message | What to do |
| --- | --- |
| `Missing or incomplete weight: <file>` | In `/imagesetup`, select a row that shows `installed`. Then press `d`. The default model is not on your disk. |
| `The runtime is not installed` | In `/imagesetup`, select the first row. Then press `p`. |
| `Turn on Local media in /config` | Open `/config`, type `Local media` and set the row to `on`. |

## Use a rented GPU for images and video

If a row shows `needs more memory`, you can rent a machine. First see [Rent a GPU for a model](LLM-HOST.md#rent-a-gpu-for-a-model). Then:

1. Open `/imagesetup`. Select the first row. Press `↵`.
2. Select the machine. The rows of `/imagesetup` are then for that machine. It keeps the models and makes the images.

The cost of the machine continues until you delete it. To use your own computer again, select `Local images and video` in the same list.

## Remove the image models

- To switch the feature off, open `/config`, type `Local media` and set the row to `off`.
- To delete the models, delete the folder `media` in Mercury's home folder: `~/.quicksilver/media`, on Windows `%LOCALAPPDATA%\Quicksilver\media`. The first line of `/imagesetup` shows the folder.

## Make an image with the API key of a provider

Mercury has no image tool for the key of a provider. The agent can write a small program that calls the image service, and run it.

1. Set the key in the terminal before you start Mercury, for example `export OPENAI_API_KEY=<key>`. In PowerShell, use `$env:OPENAI_API_KEY = "<key>"`.
2. Start `mercury` in the same terminal.
3. Ask: `Write a small program that makes an image with the image API of OpenAI. Read the key from OPENAI_API_KEY. Save the image as heron.png.`

The provider charges for each image. The key must be in the terminal, also if you saved it with `/logins`.

Two other methods:

- An MCP server of an image service. See [MCP servers](KIT.md).
- An SVG file. Ask for a simple picture as SVG. This needs no key and no image model.

## Make a video with MiniMax

You need an API key of the MiniMax Open Platform with credit. A plan for the chat models is not sufficient. MiniMax charges for each video.

1. Type `/logins minimax` and paste the key.
2. Add a generator to `settings.json` in Mercury's home folder:

   ```json
   { "videoProvider": { "studio": { "kind": "minimax", "model": "MiniMax-H3" } } }
   ```

3. Start a new chat. Ask for the video: `Make a video of five seconds, 16:9: a paper boat moves across a quiet pond`.

In Flow mode, Mercury asks MiniMax for the video immediately, and MiniMax charges for it. In Default mode, Mercury first shows a card with the provider, the model, your words, the duration and the folder. To change the mode, press `shift+tab`. See [Select when Mercury asks](TRUST.md#select-when-mercury-asks).

Then Mercury waits for the video, for a maximum of 20 minutes. The file goes into the folder `videos` of your project. If `ffmpeg` is installed, Mercury also saves one picture from the video.

| Option | Values |
| --- | --- |
| Duration | Seconds. The default is 5. |
| Form | `16:9` is the default. You can also write a different one, for example `9:16`. |
| Resolution | `768P` is the default. `MiniMax-H3` also has `480P` and `2K`. |

To start the video from a picture, write the name of the file: `Use boat.png as the first picture`. The picture must be in your project. The video then has the form of the picture, and you cannot select a different one.

If you press `esc` before you have the video, MiniMax can still make it and charge for it. Before you ask again, examine your account on the site of MiniMax.
