chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({installed: true});
  chrome.contextMenus.create({id: 'hydra-probe', title: 'Hydra probe', contexts: ['all']});
  // A toolbar-button submenu, like 1Password's Help, for the shell's extension menu.
  chrome.contextMenus.create({id: 'hydra-probe-help', title: 'Probe help', contexts: ['action']});
  for (const title of ['Probe docs', 'Probe feedback']) chrome.contextMenus.create({id: title, parentId: 'hydra-probe-help', title, contexts: ['action']});
  await chrome.action.setBadgeText({text: 'OK'});
  await chrome.action.setBadgeBackgroundColor({color: '#174f46'});
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type === 'probe') {
    chrome.storage.local.get('installed').then(state => reply({
      installed: !!state.installed,
      tabId: sender.tab?.id,
      windowId: sender.tab?.windowId,
      shellAccessible: typeof globalThis.hydra !== 'undefined',
    }));
    return true;
  }
});
chrome.commands.onCommand.addListener(command => chrome.storage.local.set({command}));
chrome.contextMenus.onClicked.addListener(info => chrome.storage.local.set({contextMenu: info.menuItemId}));
