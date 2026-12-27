// Service worker. Small on purpose: the side panel does the work.
//  - clicking the toolbar icon opens the side panel
//  - right-click "Explain" and Alt+Shift+E open the panel and hand it the selection
import { migrate } from './lib/store.js';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.removeAll(() => chrome.contextMenus.create({ id: 'explain', title: 'Explain “%s”', contexts: ['selection'] }));
  await migrate(); // v1 data → v2, once
});

chrome.contextMenus.onClicked.addListener((info, tab) => info.menuItemId === 'explain' && handOff(tab, info.selectionText));
chrome.commands.onCommand.addListener((command, tab) => command === 'explain-selection' && handOff(tab));

async function handOff(tab, fallbackText = '') {
  if (!tab?.id) return;
  // Open first: the user's click or key press only counts during this call.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  const sel = await chrome.tabs.sendMessage(tab.id, { type: 'get-selection' }).catch(() => null);
  const text = sel?.text || fallbackText.trim();
  if (!text) return;
  await chrome.storage.session.set({ pendingLookup: { ...sel, text, windowId: tab.windowId, at: Date.now() } });
}
