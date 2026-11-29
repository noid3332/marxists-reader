# Marxists Internet Archive (MIA) Reader Extension

An unofficial browser extension that makes it improves the reading experience on
[Marxists Internet Archive](https://www.marxists.org). It isn't affiliated with the archive.

The archive's pages stay as they are. The extension only changes how they're displayed in your
own browser, and you can switch back to the original page at any time.

My hope is to make it more convenient for everyone to read the MIA and thus promote educating ourselves together. Have fun reading!

-November

## Features

- Clean typography with adjustable text size and page width
- Light, sepia and dark themes (follows your system setting by default)
- Footnotes open in a popover next to the text instead of jumping to the bottom of the page
- A contents panel built from the page's sections
- Keeps your place when you switch the reader on or off, and briefly highlights the sentence you were reading
- Remembers where you stopped reading each text. When you come back, a card offers to take you there. It doesn't appear when you follow a link to a specific section, and scrolling back to the start of a text clears the saved place
- Highlight passages in five colours (yellow, green, blue, pink, purple): select text and pick a colour in the menu that opens above the pointer, or press Alt+M (Option+M on Mac) or click the toolbar's highlight button to use the last colour you picked. With nothing selected, the toolbar button opens a panel: until your first highlight it explains how highlighting works, and after that it shows how many highlights the page has and a link to the highlights page, with the explanation behind an info button. Click a highlight to change its colour or remove it. Highlights are saved for each page in your browser and shown again when you come back. This needs a browser with the CSS Custom Highlight API (Chrome 105 or later); where it is missing, the option doesn't appear
- A highlights page lists all your highlights by text, with search, a filter by colour, links back to each passage, and deleting (it asks first, and can be undone). It exports them by copying formatted text to paste into a document or email, as a Word document (.docx), through the browser's print window (which can save a PDF), as plain text or as Markdown. It also backs them up to a file you can import again, for example after reinstalling. You can give colours names there, such as "Definition" for purple; the names show on the highlights page, in the reader's colour picker, in exports and in backups, and search finds them. Open it with the extension's icon in the browser toolbar, or from the highlight button's panel in the reader
- Works with right-to-left languages (Arabic, Farsi) and Chinese, Japanese and Korean text
- Only turns on for texts. On index and library pages a small pill shows it's waiting for a text, with an option to use the reader on that page anyway
- Keyboard shortcuts: Alt+R (Option+R on Mac) switches the reader on and off, and Alt+M (Option+M on Mac) highlights the selected text in the last colour you picked, or removes the highlight it is in

## Install

The extension isn't in the browser stores yet. To try it:

- **Chrome:** open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and choose the `extension` folder.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, click "Load Temporary Add-on" and choose `extension/manifest.json`. Firefox removes temporary add-ons when it restarts.

## Privacy

The extension runs only on marxists.org and sends nothing anywhere. It stores your reading
settings (text size, width, theme), where you stopped reading each text, and any highlights you make
in your browser, on your own device.

## Privacy policy

See [PRIVACY.md](PRIVACY.md).

## License

GNU General Public License v3.0. See [LICENSE](LICENSE).
