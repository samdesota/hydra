// Minimal Chrome DevTools Protocol client; Node's built-in WebSocket only.
export class CDP {
  constructor(socket, log) {
    this.socket = socket;
    this.log = log;
    this.next = 0;
    this.pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
        else pending.resolve(message.result);
      } else {
        this.log.write(JSON.stringify({time: Date.now(), ...message}) + '\n');
      }
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Browser connection closed'));
      }
      this.pending.clear();
    });
  }

  static async open(url, log) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, {once: true});
      socket.addEventListener('error', reject, {once: true});
    });
    return new CDP(socket, log);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 20000);
      this.pending.set(id, {resolve, reject, timer});
      this.socket.send(JSON.stringify({id, method, params, sessionId}));
    });
  }

  async attach(targetId) {
    const {sessionId} = await this.send('Target.attachToTarget', {targetId, flatten: true});
    await this.send('Runtime.enable', {}, sessionId);
    await this.send('Log.enable', {}, sessionId).catch(() => {});
    return sessionId;
  }

  async evaluate(session, expression, userGesture = false) {
    const response = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture,
    }, session);
    if (response.exceptionDetails) {
      throw new Error(JSON.stringify(response.exceptionDetails));
    }
    return response.result.value;
  }
}

export async function until(description, condition, milliseconds = 20000) {
  const deadline = Date.now() + milliseconds;
  let error;
  while (Date.now() < deadline) {
    try {
      const result = await condition();
      if (result) return result;
    } catch (caught) { error = caught; }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${description}${error ? ': ' + error.message : ''}`);
}
