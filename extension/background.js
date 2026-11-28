// Opens the highlights page: from the extension's toolbar icon, and from the reader's highlight panel
// (content scripts can't open extension pages themselves). Needs no permissions.
const api = globalThis.browser ?? globalThis.chrome;

function openHighlights(tab) {
  const props = { url: api.runtime.getURL("highlights.html") };
  if (tab?.id !== undefined && tab.index !== undefined) {
    props.index = tab.index + 1; // next to the tab it was opened from
    props.openerTabId = tab.id;
  }
  api.tabs.create(props);
}

api.action.onClicked.addListener((tab) => openHighlights(tab));
api.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "open-highlights") openHighlights(sender.tab);
});
