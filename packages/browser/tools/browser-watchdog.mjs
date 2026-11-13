// Detached watchdog: kills a test browser when the process that launched it dies.
// Usage: node browser-watchdog.mjs <owner-pid> <browser-pid>
const [owner, browser] = process.argv.slice(2).map(Number);
const alive = pid => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
const timer = setInterval(() => {
  if (!alive(browser)) process.exit(0);
  if (alive(owner)) return;
  clearInterval(timer);
  try { process.kill(browser, 'SIGTERM'); } catch {}
  const deadline = Date.now() + 5000;
  const reap = setInterval(() => {
    if (!alive(browser)) process.exit(0);
    if (Date.now() < deadline) return;
    try { process.kill(browser, 'SIGKILL'); } catch {}
    process.exit(0);
  }, 200);
}, 500);
