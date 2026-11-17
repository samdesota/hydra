import assert from 'node:assert/strict';
import {until} from '../../browser/tools/cdp.mjs';

// UI state fixture only: OAuth/dispatch/security are tested separately against
// the production worker services in connectors.test.mjs. No real account access.
export async function checkAccounts({cdp, shell, evaluate, click, screenshot}) {
  await cdp.evaluate(shell, `window.accountFixture={configured:false,connecting:false,error:'',accounts:[]};
    const original=chrome.send; chrome.send=function(name,args) {
      if(name==='hydraAgentRequest') {const r=JSON.parse(args[1]); let result;
        if(r.path==='/accounts') result=accountFixture;
        if(r.path==='/accounts/configure') {accountFixture.configured=true; result={ok:true};}
        if(r.path==='/accounts/connect') {accountFixture.connecting=true; result={url:'https://accounts.google.com/o/oauth2/v2/auth?fixture=true'};}
        if(r.path==='/accounts/cancel') {accountFixture.connecting=false;result={ok:true};}
        if(r.path.endsWith('/disconnect')) {accountFixture.accounts=accountFixture.accounts.filter(a=>!r.path.includes(a.id));result={ok:true};}
        if(result) {queueMicrotask(()=>cr.webUIResponse(args[0],true,JSON.stringify({result})));return;}
      } return original.apply(this,arguments);
    };`);
  // Integrations open from the composer's More options menu.
  const openIntegrations = async () => {
    await click('.composer-bar [aria-label="More options"]');
    await until('more menu', () => evaluate("return !!root.querySelector('.more-menu-panel:popover-open');"));
    await click('.more-menu-panel:popover-open [role=menuitem]');
  };
  await until('more options control', () => evaluate("return !!root.querySelector('.composer-bar [aria-label=\"More options\"]');"));
  await openIntegrations();
  assert.equal(await evaluate("return root.querySelector('.accounts-control dialog').matches(':modal');"), true);
  await until('client configuration', () => evaluate("return !!root.querySelector('[aria-label=\"Google OAuth client file\"]');"));
  assert.match(await evaluate("return root.querySelector('.accounts-panel').textContent;"), /Sending and changing mail are unavailable/);
  await screenshot('accounts-setup');
  await click('[aria-label="Google OAuth client file"]');
  await cdp.send('Input.insertText', {text: '/Users/test/Downloads/google-client.json'}, shell);
  await click('.account-setup button');
  await until('configured', () => evaluate("return !root.querySelector('.account-setup');"));
  await click('.accounts-panel > button');
  await until('oauth link', () => evaluate("return !!root.querySelector('.accounts-panel a');"));
  await screenshot('accounts-sign-in');
  await cdp.evaluate(shell, `accountFixture.connecting=false;accountFixture.accounts=[{id:'11111111-1111-4111-8111-111111111111',email:'sam@example.com',state:'connected'},{id:'22222222-2222-4222-8222-222222222222',email:'work@example.com',state:'connected'}];`);
  await until('connected accounts', () => evaluate("return root.querySelectorAll('.account-row').length === 2;"));
  assert.equal(await evaluate("return root.querySelectorAll('.account-row input:checked').length;"), 0);
  await click('[aria-label="Use sam@example.com"]');
  await until('selected account', () => evaluate("return root.querySelector('[aria-label=\"Use sam@example.com\"]').checked;"));
  await screenshot('accounts-selected');
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 520, height: 850, deviceScaleFactor: 1, mobile: false}, shell);
  assert.equal(await evaluate("const e=root.querySelector('.accounts-panel');return e.scrollWidth<=e.clientWidth;"), true);
  await screenshot('accounts-narrow');
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, shell);
  await click('.account-row button');
  await until('disconnected', () => evaluate("return root.querySelectorAll('.account-row').length===1 && !root.querySelector('.account-row input:checked');"));
  await screenshot('accounts-disconnected');
  await click('.accounts-control [aria-label="Close dialog"]');
  await until('modal closed', () => evaluate("return !root.querySelector('.accounts-control dialog').open && !root.querySelector('.accounts-panel');"));
  await openIntegrations();
  await until('integrations reopened', () => evaluate("return root.querySelector('.accounts-control dialog').open;"));
  await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27}, shell);
  await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27}, shell);
  await until('modal dismissed by Escape', () => evaluate("return !root.querySelector('.accounts-control dialog').open;"));
  console.log('PASS: account setup, sign-in state, explicit selection, multiple accounts, narrow layout and disconnect');
}
