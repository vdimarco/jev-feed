// Bump the version when the server's criteria or the cached shape change.
const prefix = 'vote:v3:';
const service = 'http://127.0.0.1:48731';
const headers = { 'Content-Type': 'application/json', 'X-Jev-Client': 'feed-v1' };
const pending = new Map();
// A vote is {choice, reason, confidence}: Jev's decision, its main reason, and how sure it was (0-100).
async function getVote(id, text) {
  const key = prefix + id;
  const cached = (await chrome.storage.local.get(key))[key];
  if (cached) return cached;
  const response = await fetch(service + '/classify', {
    method: 'POST', signal: AbortSignal.timeout(15000), headers, body: JSON.stringify(text)
  });
  if (!response.ok) throw Error('Service unavailable');
  const {choice, reason, confidence} = await response.json();
  if (!['hide','show'].includes(choice)) throw Error('Unexpected choice');
  const vote = {choice, reason: typeof reason === 'string' ? reason : '', confidence: Number.isFinite(confidence) ? confidence : null};
  await chrome.storage.local.set({[key]: vote});
  return vote;
}
// Saves the reader's label, then drops cached votes: they were made without this example.
async function sendFeedback(id, text, choice) {
  const response = await fetch(service + '/feedback', {
    method: 'POST', signal: AbortSignal.timeout(5000), headers, body: JSON.stringify({text, choice})
  });
  if (!response.ok) throw Error('Service unavailable');
  const change = await response.json();
  const stored = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(stored).filter(key => key.startsWith('vote:')));
  if (choice !== 'none') await chrome.storage.local.set({[prefix + id]: {choice, reason: 'Your feedback', confidence: null}});
  return change;
}
// Everything Jev is told: the written rules, the reader's picks and the exact text sent.
async function getRules() {
  const response = await fetch(service + '/examples', {method: 'POST', signal: AbortSignal.timeout(5000), headers, body: '{}'});
  if (!response.ok) throw Error('Service unavailable');
  return response.json();
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const sample = sender.url === chrome.runtime.getURL('sample.html');
  if (!sample && new URL(sender.url).origin !== 'https://x.com') return;
  if (message.type === 'rules') {
    getRules().then(reply, () => reply({unavailable: true}));
    return true;
  }
  if (message.type === 'open') { chrome.tabs.create({url: chrome.runtime.getURL('examples.html')}); return; }
  if (!/^\d{1,24}$/.test(message.id) || typeof message.text !== 'string') return;
  const id = (sample ? 'sample:' : '') + message.id;
  const text = message.text.slice(0,6000);
  if (message.type === 'feedback' && ['show','hide','none'].includes(message.choice)) {
    sendFeedback(id, text, message.choice).then(change => reply({ok: true, change}), () => reply({ok: false}));
    return true;
  }
  if (message.type !== 'vote') return;
  if (!pending.has(id)) {
    pending.set(id, getVote(id, text).finally(() => pending.delete(id)));
  }
  pending.get(id).then(vote => reply(vote), () => reply({unavailable: true}));
  return true;
});
