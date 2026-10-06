import {render} from 'solid-js/web';
import {App} from './app';
import {connect} from './client';
import './styles.css';
const root = document.getElementById('root')!;
connect().then(connection => render(() => <App connection={connection}/>, root)).catch(() => {
  render(() => <div class="startup-error"><h1>Factory is offline</h1><p>Start the local service, then reconnect to your workspace.</p><button class="button primary" onClick={() => location.reload()}>Reconnect</button></div>, root);
});
