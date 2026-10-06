document.querySelector('#panel').addEventListener('click', async () => {
  try {
    const window = await chrome.windows.getCurrent();
    await chrome.sidePanel.open({windowId: window.id});
    document.querySelector('#status').textContent = 'opened';
  } catch (error) {
    document.querySelector('#status').textContent = error.message;
  }
});
