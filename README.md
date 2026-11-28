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
- Highlight passages: select text and click "Highlight" (next to the selection or in the toolbar), or press Alt+M (Option+M on Mac). With nothing selected, the toolbar button explains how highlighting works. Click a highlight to remove it. Highlights are saved for each page in your browser and shown again when you come back. This needs a browser with the CSS Custom Highlight API (Chrome 105 or later); where it is missing, the option doesn't appear
- A highlights page lists all your highlights by text, with search, links back to each passage, and deleting (it asks first, and can be undone). It exports them by copying formatted text to paste into a document or email, as a Word document (.docx), through the browser's print window (which can save a PDF), as plain text or as Markdown. It also backs them up to a file you can import again, for example after reinstalling. Open it with the extension's icon in the browser toolbar, or from the highlight button's panel in the reader
- Works with right-to-left languages (Arabic, Farsi) and Chinese, Japanese and Korean text
- Only turns on for texts. On index and library pages a small pill shows it's waiting for a text, with an option to use the reader on that page anyway
- Keyboard shortcuts: Alt+R (Option+R on Mac) switches the reader on and off, and Alt+M (Option+M on Mac) highlights the selected text or removes the highlight it is in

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
