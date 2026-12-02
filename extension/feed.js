(() => {
  const sample = location.href === chrome.runtime.getURL('sample.html');
  if (!sample && location.origin !== 'https://x.com') return;
  const articleSelector = 'article[data-testid="tweet"]';
  const revealed = new Set();
  const choices = new Map();
  const inFlight = new Set();
  const texts = new Map();   // post id -> text sent to Jev
  const labels = new Map();  // post id -> 'show' | 'hide' | 'error', the reader's own feedback
  const whys = new Map();    // post id -> Jev's reason for its decision, e.g. "Clickbait or engagement bait · 98% sure"
  let enabled = false;
  let timer;
  let retryAfter = 0;
  function onForYou() {
    if (sample) return true;
    if (location.pathname !== '/home') return false;
    const tab = document.querySelector('main [role="tablist"] [role="tab"][aria-selected="true"]');
    return tab?.textContent.trim().toLowerCase() === 'for you';
  }
  function postId(article) {
    const link = article.querySelector('time')?.closest('a');
    return link?.pathname.match(/\/status\/(\d+)(?:\/|$)/)?.[1];
  }
  function makeButton(text, action) {
    const button = document.createElement('button');
    button.textContent = text;
    button.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    return button;
  }
  function removeBar(article) {
    article.removeAttribute('data-jev-bar');
    article.querySelector(':scope > .jev-bar')?.remove();
  }
  // Feedback strip under a visible post: tell Jev to show more or fewer posts like it.
  function addBar(article, id) {
    const state = labels.get(id) || '';
    const why = whys.get(id) || '';
    const current = article.querySelector(':scope > .jev-bar');
    if (current?.dataset.id === id && current.dataset.state === state && current.dataset.why === why) return;
    current?.remove();
    const bar = document.createElement('div');
    bar.className = 'jev-bar';
    bar.dataset.id = id;
    bar.dataset.state = state;
    bar.dataset.why = why;
    const note = document.createElement('span');
    bar.append(note);
    if (state === 'show' || state === 'hide') {
      note.textContent = state === 'show' ? 'Jev will show more like this' : 'Jev will show less like this';
      bar.append(makeButton('Undo', () => sendFeedback(id, 'none')));
    } else {
      note.textContent = state === 'error' ? 'Jev could not save that' : why ? 'Jev kept this · ' + why : 'Jev';
      bar.append(
        makeButton('More like this', () => sendFeedback(id, 'show')),
        makeButton('Less like this', () => sendFeedback(id, 'hide'))
      );
    }
    article.append(bar);
    article.dataset.jevBar = id;
  }
  async function sendFeedback(id, choice) {
    const text = texts.get(id);
    if (!text) return;
    try {
      const result = await chrome.runtime.sendMessage({type:'feedback', id, text, choice});
      if (!result?.ok) throw Error('Unavailable');
      // Earlier votes were made without this example, so ask again for what is on screen.
      choices.clear();
      whys.clear();
      if (choice === 'none') labels.delete(id);
      else { labels.set(id, choice); choices.set(id, choice); whys.set(id, 'Your feedback'); }
      if (choice === 'hide') revealed.delete(id);
      else revealed.add(id);
    } catch {
      labels.set(id, 'error');
    }
    schedule();
  }
  function restore(article) {
    article.removeAttribute('data-jev-folded');
    article.removeAttribute('data-jev-peek');
    article.querySelector(':scope > .jev-row')?.remove();
  }
  // Preview a folded post: resting on its row for a moment opens it, leaving closes it after a short grace.
  let hovered = null;
  let openTimer;
  let closeTimer;
  function hover(article) {
    if (article === hovered) return;
    hovered = article;
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    const open = document.querySelector('article[data-jev-peek]');
    if (open && open !== article) closeTimer = setTimeout(() => open.removeAttribute('data-jev-peek'), 300);
    if (article && !article.hasAttribute('data-jev-peek')) {
      openTimer = setTimeout(() => { if (article.dataset.jevFolded) article.dataset.jevPeek = ''; }, 450);
    }
  }
  document.addEventListener('mouseover', event => hover(event.target.closest?.('article[data-jev-folded]') || null));
  document.documentElement.addEventListener('mouseleave', () => hover(null));
  function fold(article, id) {
    if (article.dataset.jevFolded === id) return;
    removeBar(article);
    const row = document.createElement('div');
    row.className = 'jev-row';
    const note = document.createElement('span');
    note.className = 'jev-note';
    note.textContent = 'Filtered by Jev' + (whys.get(id) ? ' · ' + whys.get(id) : '');
    row.append(
      note,
      makeButton('Show post', () => { revealed.add(id); restore(article); schedule(); }),
      makeButton('Show more like this', () => sendFeedback(id, 'show'))
    );
    article.append(row);
    article.dataset.jevFolded = id;
  }
  function schedule() {
    if (!timer) timer = setTimeout(() => { timer = null; scan(); }, 80);
  }
  async function requestVote(id, text) {
    inFlight.add(id);
    try {
      const result = await chrome.runtime.sendMessage({type:'vote', id, text});
      if (!['show','hide'].includes(result?.choice)) throw Error('Unavailable');
      choices.set(id, result.choice);
      const sure = Number.isFinite(result.confidence) ? result.confidence + '% sure' : '';
      whys.set(id, [result.reason, sure].filter(Boolean).join(' · '));
    } catch {
      retryAfter = Date.now() + 60000;
      setTimeout(schedule, 61000);
    } finally {
      inFlight.delete(id);
      schedule();
    }
  }
  function scan() {
    const active = enabled && onForYou();
    for (const article of document.querySelectorAll('article[data-jev-folded]')) {
      const id = postId(article);
      if (!active || id !== article.dataset.jevFolded || revealed.has(id)) restore(article);
    }
    for (const article of document.querySelectorAll('article[data-jev-bar]')) {
      if (!active || postId(article) !== article.dataset.jevBar) removeBar(article);
    }
    if (!active) return;
    for (const article of document.querySelectorAll('main ' + articleSelector)) {
      const id = postId(article);
      if (!id) continue;
      const hidden = choices.get(id) === 'hide' && !revealed.has(id);
      if (hidden) { fold(article, id); continue; }
      if (texts.has(id)) addBar(article, id);
      if (revealed.has(id) || choices.has(id) || inFlight.has(id) || inFlight.size >= 3 || Date.now() < retryAfter) continue;
      const bounds = article.getBoundingClientRect();
      if (bounds.bottom < 0 || bounds.top > innerHeight * 2) continue;
      const parts = Array.from(article.querySelectorAll('[data-testid="tweetText"]'), el => el.innerText.trim()).filter(Boolean);
      if (!parts.length) continue;
      const text = parts[0] + (parts.length > 1 ? '\nQuoted context: ' + parts.slice(1).join('\n') : '');
      texts.set(id, text);
      requestVote(id, text);
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) { enabled = changes.enabled.newValue !== false; scan(); }
  });
  chrome.storage.local.get({enabled:true}).then(settings => { enabled = settings.enabled; schedule(); });
  new MutationObserver(schedule).observe(document.body, {
    subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['aria-selected','href']
  });
  addEventListener('scroll', schedule, {passive:true});
  addEventListener('popstate', schedule);
})();
