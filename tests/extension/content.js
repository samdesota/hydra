chrome.runtime.sendMessage({type: 'probe'}).then(result => {
  document.documentElement.dataset.hydraExtension = JSON.stringify(result);
});
