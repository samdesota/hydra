// Invented websites for README screenshots (readme-screenshots.mjs). Served
// locally under *.example hostnames so captures never depend on the network.
const style = (accent, background) => `<style>
  *{box-sizing:border-box} body{margin:0;font:16px/1.55 -apple-system,system-ui,sans-serif;color:#24262b;background:${background}}
  header{display:flex;align-items:center;gap:12px;padding:18px 40px;border-bottom:1px solid #0001;background:#fffc}
  header b{font-size:18px;color:${accent}} nav{margin-left:auto;display:flex;gap:22px;color:#555;font-size:14px}
  main{max-width:760px;margin:0 auto;padding:40px} h1{font-size:34px;line-height:1.2;margin:0 0 12px} h2{font-size:20px;margin:28px 0 8px}
  .lede{font-size:18px;color:#555} .tag{display:inline-block;padding:3px 10px;border-radius:99px;background:${accent}1a;color:${accent};font-size:13px;font-weight:600}
  table{width:100%;border-collapse:collapse;margin:18px 0;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px #0001}
  td,th{padding:12px 16px;text-align:left;border-bottom:1px solid #0000000d} th{font-size:13px;color:#777;font-weight:600}
  .hero{height:220px;border-radius:16px;margin:22px 0;background:linear-gradient(135deg,${accent},${accent}88 60%,#f5c86a)}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px} .day{background:#fff;border-radius:14px;padding:18px;box-shadow:0 1px 3px #0001}
  .day strong{font-size:28px;display:block}
</style>`;

const pages = {
  ferries: {
    '/': ['Ferry timetable', '#1f6f8b', '#f3f7f8', `
      <span class="tag">Island route</span><h1>Ferry timetable</h1>
      <p class="lede">Sailings between Harbour Point and North Isle.</p>
      <table><tr><th>Departs</th><th>Arrives</th><th>Vessel</th><th>Seats</th></tr>
      <tr><td>07:40</td><td>08:35</td><td>Northern Tern</td><td>Few left</td></tr>
      <tr><td>10:15</td><td>11:10</td><td>Harbour Star</td><td>Available</td></tr>
      <tr><td>13:30</td><td>14:25</td><td>Northern Tern</td><td>Available</td></tr>
      <tr><td>16:30</td><td>17:25</td><td>Harbour Star</td><td>Available</td></tr></table>`],
  },
  trails: {
    '/coastal': ['Coastal trail guide', '#3c7a3f', '#f4f6ef', `
      <span class="tag">9 km · moderate</span><h1>The coastal trail</h1>
      <p class="lede">Cliff-top paths, sheltered coves and the old lighthouse, best walked clockwise from the harbour.</p>
      <div class="hero"></div>
      <h2>Before you go</h2><p>Allow three hours. The northern section is exposed, so check the wind forecast and carry water: there are no cafés between the harbour and the lighthouse.</p>
      <h2>Highlights</h2><p>Seal colony at Gull Rock, tide pools below the lighthouse at low water, and wildflower meadows in early summer.</p>`],
  },
  weather: {
    '/': ['Weekend forecast', '#c2671d', '#fbf6f0', `
      <span class="tag">North Isle</span><h1>Weekend forecast</h1>
      <p class="lede">Mostly dry with a fresh westerly breeze on the cliffs.</p>
      <div class="grid"><div class="day">Friday<strong>19°</strong>Sunny spells</div>
      <div class="day">Saturday<strong>16°</strong>Light showers</div><div class="day">Sunday<strong>18°</strong>Bright, breezy</div></div>`],
  },
  gardens: {
    '/': ['Field notes: urban gardens', '#7a4fb5', '#f7f4fb', `
      <span class="tag">Field notes</span><h1>What makes a shared garden thrive?</h1>
      <p class="lede">We visited twelve community plots over a season. Proximity mattered more than size.</p>
      <div class="hero"></div>
      <h2>Water on a timer</h2><p>Plots with drip lines on timers used 40% less water and lost fewer seedlings during the August heatwave.</p>
      <h2>Ten minutes from home</h2><p>Gardeners living within a ten-minute walk visited three times as often as those who drove.</p>`],
  },
};

export function demoPage(host, pathname) {
  const site = pages[host?.replace(/\.example$/, '')];
  const entry = site?.[pathname];
  if (!entry) return undefined;
  const [title, accent, background, body] = entry;
  const name = host.replace(/\.example$/, '');
  return {type: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><title>${title}</title>${style(accent, background)}
    <header><b>● ${name[0].toUpperCase() + name.slice(1)}</b><nav><span>Guides</span><span>Maps</span><span>About</span></nav></header><main>${body}</main>`};
}
