# Images and video

<!-- answers: how to make an image or a video with Mercury, which provider and key it needs, what it costs, where the file goes, how to start a video from a picture, and if a model for images can run on your own computer. -->

Mercury can make a video from your words with MiniMax. For images, it can use an MCP server or a script. To show a picture to the model, see [The chat](CHAT.md#add-a-file-a-picture-or-a-long-text).

## Make a video

You need an API key of the MiniMax Open Platform with credit. A plan for the chat models is not sufficient. MiniMax charges for each video.

1. Type `/logins minimax` and paste the key.
2. Add a generator to `settings.json` in Mercury's home folder:

   ```json
   { "videoProvider": { "studio": { "kind": "minimax", "model": "MiniMax-H3" } } }
   ```

3. Start a new chat. Ask for the video: `Make a video of five seconds, 16:9: a paper boat moves across a quiet pond`.

In Default mode, a card shows the provider, the model, your words, the length and the folder before Mercury sends the request. In Flow and Sovereign mode there is no card: Mercury sends the request immediately, and MiniMax charges for it.

Then Mercury waits for the video, for a maximum of 20 minutes. The file goes into the folder `videos` of your project. If `ffmpeg` is installed, the chat also shows one picture of it.

| Option | Values |
| --- | --- |
| length | seconds. The default is 5. |
| form | `16:9` is the default. You can also write a different one, for example `9:16`. |
| resolution | `768P` is the default. `MiniMax-H3` also has `480P` and `2K`. |

To start the video from a picture, write the name of the file: `Use boat.png as the first picture`. The picture must be in your project.

If you press `esc` before you have the video, MiniMax can still make it and charge for it. Before you ask again, examine your account on the site of MiniMax.

## Make an image

Mercury has no image model of its own. Use one of these methods:

- **An MCP server of an image service.** [MCP servers, extensions and skills](KIT.md) tells how to add one.
- **A script.** Set the key of the service in your environment. Then ask Mercury for a short program that calls the service.
- **An SVG file.** Mercury can write simple pictures as SVG text. This needs no key.

## Models for images on your own computer

This version of Mercury cannot install models for images or video on your computer. The row `Local media` in `/config` needs a model on your computer, so leave it `off`.
