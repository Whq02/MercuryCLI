# Documents: PDF, Word, Excel, PowerPoint, scans and recordings

<!-- answers: can Mercury read a PDF, a Word, Excel or PowerPoint file, a scan, an audio file, a video or a database, how the model sees a video, how to search in documents, and how to make a report, a spreadsheet or slides. -->

Mercury reads documents as text and can make new documents. You need no office program and no account for this. All of it runs on your computer. Only the text that the model reads goes to the provider of your model.

## Read a document

Write the name of the file in your prompt, for example `What does contract.pdf say about the end date?`. You can also type `@` and select the file.

| File | What the model gets |
| --- | --- |
| PDF (`.pdf`) | the text of each page, with the page number |
| Word `.docx`, PowerPoint `.pptx`, Excel `.xlsx` | the text, with tables, slides and sheets |
| EPUB, RTF | the text |
| Jupyter notebook `.ipynb` | the cells with their output |
| PNG, JPEG, GIF, WebP, BMP | the picture, if the model accepts images |
| HEIC (the photos of an iPhone), HEIF, AVIF, TIFF | the picture, on macOS and Windows 11. On Linux and Windows 10, the model gets the picture if the system can load that type of file. |
| Audio and video | the words with their time. See [Voice](VOICE.md#get-the-text-of-a-recording). For the pictures of a video, see [Look at a video](#look-at-a-video). |
| SQLite database | the tables and their rows |
| `.zip` and `.tar` archives | which files they contain, and one file at a time |

The model reads the text, not the layout of a page.

- **Word:** the model gets the automatic number of each clause and heading. You can ask `What does clause 7.3 say?`.
- **Excel:** the model gets the number of each row and the letter of each column. You can ask `What is in B12?`. It gets a date as `2025-01-21`. It also sees which sheets, rows and columns are hidden. It gets the comments and notes of a cell below the row of that cell, with the names and the replies.

## Search in documents

Ask for the words, for example `Which file in docs/ names the heron?`. Mercury also searches in PDF and office files. The result names the file and the page.

## Read a scan or a photo of text

If a PDF page or a picture has no text in it, Mercury needs a program that finds the text in it (OCR):

- **macOS:** `brew install tesseract`
- **Linux:** install the package `tesseract-ocr` of your system.
- **Windows:** Mercury uses the OCR of Windows. If your language is missing, add it in `Settings`, then `Time & language`, then `Language & region`.

`mercury health` has the row `OCR`. If a model accepts images, it can also read the picture itself.

## Look at a video

Give Mercury the name of the file, for example `What goes wrong in clip.mov?`. The model gets a maximum of eight pictures from the times when the video changes, and the time of each picture. You can also ask for one time or for a part, for example `What is on the screen in clip.mov after 1 minute and 30 seconds?`.

On macOS, MP4 and MOV need no other program. For other formats and systems, install `ffmpeg`. To get the words from the audio, you also need `ffmpeg`.

## Make a document

Tell Mercury the format and the content:

- `Write the results of the tests into report.docx, with one table for each package`
- `Make data.xlsx with one sheet for each month from sales.csv`
- `Make six slides about this change in talk.pptx`

Mercury can write `.docx`, `.pdf`, `.pptx`, `.xlsx`, `.html` and `.md`. It can also:

- fill in a Word template that you have
- put PDF files together, divide one, or take pages out of one
- convert a document into a different format

A `.pdf` with letters from outside Western Europe, for example Polish, Russian or Chinese, needs the browser of Mercury. The same applies to signs like `→` and `✓`. Type `/browser install` one time (approximately 185 MB). On Linux, your computer must also have a font with these letters. If not, they are missing in the file. Without the browser, ask for `.docx`.

Before Mercury replaces a file that exists, it reads the file first. If the file changed after that, Mercury does not write.

Before you send a new document, open it yourself. Mercury cannot see how an office program shows the pages.
