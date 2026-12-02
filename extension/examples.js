const service = 'http://127.0.0.1:48731';
const headers = { 'Content-Type': 'application/json', 'X-Jev-Client': 'feed-v1' };
const $ = id => document.getElementById(id);
async function post(path, body) {
  const response = await fetch(service + path, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw Error('Service unavailable');
  return response.json();
}
// Cached votes were made with the old examples, so drop them whenever the examples change.
async function clearVotes() {
  const stored = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(stored).filter(key => key.startsWith('vote:')));
}
function fill(list, items, empty) {
  list.replaceChildren(...items);
  if (!items.length) { const li = document.createElement('li'); li.textContent = empty; li.style.opacity = .6; list.append(li); }
}
function example(entry) {
  const li = document.createElement('li');
  li.className = 'example';
  const text = document.createElement('span');
  text.textContent = entry.text;
  const remove = document.createElement('button');
  remove.textContent = 'Remove';
  remove.onclick = async () => {
    try { await post('/feedback', { text: entry.text, choice: 'none' }); await clearVotes(); load(); }
    catch { $('status').textContent = 'Could not remove that. Is the local service running?'; }
  };
  li.append(text, remove);
  return li;
}
function reason(label) {
  const li = document.createElement('li');
  li.className = 'reason';
  li.textContent = label;
  return li;
}
async function load() {
  try {
    const { feedback, rules, reasons } = await post('/examples', {});
    const newest = feedback.slice().reverse();
    fill($('wanted'), newest.filter(entry => entry.choice === 'show').map(example), 'Nothing yet. Click "More like this" under a post.');
    fill($('unwanted'), newest.filter(entry => entry.choice === 'hide').map(example), 'Nothing yet. Click "Less like this" under a post.');
    $('who').textContent = rules.instructions;
    $('show').textContent = rules.criteria.show;
    $('hide').textContent = rules.criteria.hide;
    fill($('showReasons'), Object.values(reasons.show).map(reason), '');
    fill($('hideReasons'), Object.values(reasons.hide).map(reason), '');
    $('status').textContent = '';
  } catch {
    $('status').textContent = 'Local service offline.';
  }
}
load();
