# Marxists Internet Archive (MIA) Reader Extension

An unofficial browser extension that improves the reading experience on
[Marxists Internet Archive](https://www.marxists.org). It isn't affiliated with the archive.

The archive's pages stay as they are. The extension only changes how they're displayed in your
own browser, and you can switch back to the original page at any time.

My hope is to make it more convenient for everyone to read the MIA and thus promote educating ourselves together. Have fun reading!

-November

## Features

- Clean typography with adjustable text size and page width; data tables and pictures that stand on their own line are centred in the column
- Light, sepia and dark themes (follows your system setting by default)
- Footnotes open in a popover next to the text instead of jumping to the bottom of the page
- A contents panel built from the page's sections
- Keeps your place when you switch the reader on or off, and briefly highlights the sentence you were reading
- Remembers where you stopped reading each text. When you come back, a card offers to take you there. It doesn't appear when you follow a link to a specific section, and scrolling back to the start of a text clears the saved place
- Highlight passages in five colours (yellow, green, orange, pink, purple): select text and pick a colour in the menu that opens above the pointer, or press Alt+M (Option+M on Mac) or click the toolbar's highlight button to use the last colour you picked. With nothing selected, the toolbar button opens a panel: until your first highlight it explains how highlighting works, and after that it shows how many highlights the page has, arrows that scroll to the previous or next one, and a link to the highlights page, with the explanation behind an info button. Click a highlight to change its colour, write a note or add tags (short labels such as "imperialism", with tags you have used before offered as you type), or remove it. The Note button in the menu also works on a selection: it highlights in the last colour you picked and opens the note box. Notes are saved as you type. A highlight with a note gets a dotted underline, and resting the pointer on a highlight with a note or tags shows them in a small card, like a footnote. In the note box, "Delete note" removes just the note; "Remove highlight" removes the highlight and its note. Pointing at a colour in the menu shows its name. Highlights are saved for each page in your browser and shown again when you come back. This needs a browser with the CSS Custom Highlight API (Chrome 105 or later); where it is missing, the option doesn't appear
- A highlights page lists all your highlights by text, with their notes and tags, search (which also finds words in notes and tags), a filter by colour and by tag, adding and editing notes, links back to each passage ("Open in text" switches the reader on for that page and scrolls to the highlight, even if the reader is switched off), folding a text down to its heading, chapters of one work shown together (pages in the same folder whose titles begin with the same author and work; a chapter can be shown separately again), renaming works and texts (title and author, taken from the page title until you change them, with authors and titles already in your library suggested as you type) and chapters (the names are kept apart from the highlights, and "Use the original" brings back the page's own), and deleting (it asks first, and can be undone). It exports them, notes and tags included (as #tags in Markdown), by copying formatted text to paste into a document or email, as a Word document (.docx), through the browser's print window (which can save a PDF), as plain text, as Markdown, or as a .ris file for Zotero and other reference managers. In Zotero (File, then Import), each text becomes a web page item with its highlights, colour names and notes as child notes; a work shown with its chapters becomes one item, and works and texts carry the author from their Rename dialog. Its Backup menu saves all highlights, notes and colour names to a .json file, and restores them from that file later, for example after reinstalling or in another browser; restoring only adds, and deletes nothing. You can give colours names there, such as "Definition" for purple; the names show on the highlights page, in the reader's colour picker, in exports and in backups, and search finds them. Before your first highlight, it shows a button to marxists.org and the three steps to making one. Open it with the extension's icon in the browser toolbar, or from the highlight button's panel in the reader
- Works with right-to-left languages (Arabic, Farsi) and Chinese, Japanese and Korean text
- Only turns on for texts. On index and library pages a small pill shows it's waiting for a text, with an option to use the reader on that page anyway
- Keyboard shortcuts: Alt+R (Option+R on Mac) switches the reader on and off, and Alt+M (Option+M on Mac) highlights the selected text in the last colour you picked, or removes the highlight it is in

## Install

- **Chrome:** install [Marxists Internet Archive Reader](https://chromewebstore.google.com/detail/marxists-internet-archive/dcmkmcgdkkkhbgbocbbiahokpgkcijbg) from the Chrome Web Store. It updates by itself. Other browsers that can install from the Chrome Web Store, such as Brave or Edge, should work the same way, but haven't been tested.
- **Firefox:** not in Firefox's add-on store yet. To try it, open `about:debugging#/runtime/this-firefox`, click "Load Temporary Add-on" and choose `extension/manifest.json`. Firefox removes temporary add-ons when it restarts.

To run your own copy of the code in Chrome instead: open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and choose the `extension` folder. Turn off the store version first, since both would run on marxists.org at once.

## Privacy

The extension runs only on marxists.org and sends nothing anywhere. It stores your reading
settings (text size, width, theme), where you stopped reading each text, and any highlights you make
in your browser, on your own device.

## Privacy policy

See [PRIVACY.md](PRIVACY.md).

## License

GNU General Public License v3.0. See [LICENSE](LICENSE).
