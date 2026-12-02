const service = 'http://127.0.0.1:48731';
const toggle = document.querySelector('#enabled');
const learned = document.querySelector('#learned');
const reset = document.querySelector('#reset');
chrome.storage.local.get({enabled:true}).then(settings => { toggle.checked = settings.enabled; });
toggle.onchange = () => chrome.storage.local.set({enabled:toggle.checked});
function showExamples(count) {
  learned.textContent = count ? 'Learning from ' + count + ' of your picks' : 'No feedback yet · use the buttons under a post';
  reset.hidden = !count;
}
fetch(service + '/health', {signal: AbortSignal.timeout(2000)})
  .then(res => { if (!res.ok) throw Error(); return res.json(); })
  .then(health => { document.querySelector('#status').textContent = 'Local service connected'; showExamples(health.examples || 0); })
  .catch(() => { document.querySelector('#status').textContent = 'Local service offline · posts stay visible'; });
reset.onclick = async () => {
  const res = await fetch(service + '/feedback', {method: 'DELETE', headers: {'X-Jev-Client': 'feed-v1'}, signal: AbortSignal.timeout(5000)});
  if (!res.ok) return;
  const stored = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(stored).filter(key => key.startsWith('vote:')));
  showExamples(0);
};
