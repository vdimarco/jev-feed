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
  const previews = new Map(); // post id -> {choice, rules}: a pick the reader has not confirmed yet
  const receipts = new Map(); // post id -> what the confirmed pick changed
  const sideName = choice => choice === 'show' ? 'WANTED' : 'UNWANTED';
  const shorten = (text, n) => text.length > n ? text.slice(0, n).trimEnd() + '…' : text;
  // Step 1 of a pick: show exactly what it would add to the algorithm. Nothing is saved until the reader confirms.
  async function openPreview(id, choice) {
    try {
      const rules = await chrome.runtime.sendMessage({type:'rules'});
      if (!Array.isArray(rules?.feedback)) throw Error('Unavailable');
      previews.set(id, {choice, rules});
    } catch {
      labels.set(id, 'error');
    }
    schedule();
  }
  function previewBox(id) {
    const {choice, rules} = previews.get(id);
    const text = texts.get(id).trim().slice(0, 500);
    const others = rules.feedback.filter(entry => entry.choice === choice && entry.text !== text);
    const existing = rules.feedback.find(entry => entry.text === text);
    const limit = rules.limit || 20;
    const box = document.createElement('div');
    box.className = 'jev-preview';
    const line = content => { const p = document.createElement('div'); p.textContent = content; box.append(p); return p; };
    line('This will add to the ' + sideName(choice) + ' list Jev reads with every post:').className = 'jev-title';
    line('+ ' + JSON.stringify(shorten(text, 220))).className = 'jev-added';
    line('Jev is told this outweighs the written rules, so it shows posts like it' + (choice === 'show' ? '' : ' less') + '. ' + sideName(choice) + ' goes from ' + others.length + ' to ' + (others.length + 1) + ' of ' + limit + ' examples.');
    if (existing && existing.choice !== choice) line('It is currently in ' + sideName(existing.choice) + ' and would move.');
    if (others.length >= limit) line('The list is full, so the oldest example drops out: ' + JSON.stringify(shorten(others[0].text, 120)));
    box.append(
      makeButton('Confirm', () => { previews.delete(id); sendFeedback(id, choice); }),
      makeButton('Cancel', () => { previews.delete(id); schedule(); }),
      makeButton('See full algorithm', () => openPanel())
    );
    return box;
  }
  // Feedback strip under a visible post: tell Jev to show more or fewer posts like it.
  function addBar(article, id) {
    const state = labels.get(id) || '';
    const why = whys.get(id) || '';
    const sig = [state, why, previews.get(id)?.choice || '', receipts.get(id) || ''].join('|');
    const current = article.querySelector(':scope > .jev-bar');
    if (current?.dataset.id === id && current.dataset.sig === sig) return;
    current?.remove();
    const bar = document.createElement('div');
    bar.className = 'jev-bar';
    bar.dataset.id = id;
    bar.dataset.state = state;
    bar.dataset.sig = sig;
    const note = document.createElement('span');
    bar.append(note);
    if (state === 'show' || state === 'hide') {
      note.textContent = receipts.get(id) || (state === 'show' ? 'Jev will show more like this' : 'Jev will show less like this');
      bar.append(makeButton('Undo', () => sendFeedback(id, 'none')));
    } else {
      note.textContent = state === 'error' ? 'Jev could not save that' : why ? 'Jev kept this · ' + why : 'Jev';
      bar.append(
        makeButton('More like this', () => openPreview(id, 'show')),
        makeButton('Less like this', () => openPreview(id, 'hide'))
      );
      if (previews.has(id)) bar.append(previewBox(id));
    }
    article.append(bar);
    article.dataset.jevBar = id;
  }
  // The receipt shown after a confirmed pick, built from what the server reports it changed.
  function receipt(choice, change) {
    if (choice === 'none') return 'Removed from your picks';
    const size = change?.counts?.[choice];
    let text = 'Added to ' + sideName(choice) + (size ? ' (' + size + ' of ' + (change.limit || 20) + ')' : '');
    const gone = change?.dropped?.[0];
    if (gone) text += ' · oldest dropped: ' + JSON.stringify(shorten(gone.text, 50));
    return text;
  }
  async function sendFeedback(id, choice) {
    const text = texts.get(id);
    if (!text) return;
    try {
      const result = await chrome.runtime.sendMessage({type:'feedback', id, text, choice});
      if (!result?.ok) throw Error('Unavailable');
      previews.delete(id);
      receipts.set(id, receipt(choice, result.change));
      if (panelOpen) loadPanel();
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
    const sig = id + '|' + (previews.get(id)?.choice || '');
    if (article.dataset.jevFolded === id && article.dataset.jevSig === sig) return;
    removeBar(article);
    article.querySelector(':scope > .jev-row')?.remove();
    const row = document.createElement('div');
    row.className = 'jev-row';
    const note = document.createElement('span');
    note.className = 'jev-note';
    note.textContent = 'Filtered by Jev' + (whys.get(id) ? ' · ' + whys.get(id) : '');
    row.append(
      note,
      makeButton('Show post', () => { revealed.add(id); restore(article); schedule(); }),
      makeButton('Show more like this', () => openPreview(id, 'show'))
    );
    if (previews.has(id)) row.append(previewBox(id));
    article.append(row);
    article.dataset.jevFolded = id;
    article.dataset.jevSig = sig;
  }
  // The algorithm panel: a button on X that shows everything Jev is told, live from the local service.
  let panelOpen = false;
  let panel = null;
  let launcher = null;
  function section(title, body) {
    const wrap = document.createElement('div');
    wrap.className = 'jev-section';
    const heading = document.createElement('h4');
    heading.textContent = title;
    wrap.append(heading, body);
    return wrap;
  }
  function textBlock(text) {
    const p = document.createElement('div');
    p.className = 'jev-block';
    p.textContent = text;
    return p;
  }
  function pickList(entries, empty) {
    const list = document.createElement('div');
    list.className = 'jev-block';
    if (!entries.length) list.textContent = empty;
    for (const entry of entries.slice().reverse()) {
      const item = document.createElement('div');
      item.className = 'jev-pick';
      item.textContent = '• ' + shorten(entry.text, 160);
      list.append(item);
    }
    return list;
  }
  async function loadPanel() {
    if (!panel) return;
    let rules;
    try { rules = await chrome.runtime.sendMessage({type:'rules'}); } catch {}
    const body = panel.querySelector('.jev-panel-body');
    if (!Array.isArray(rules?.feedback)) { body.textContent = 'Local service offline.'; return; }
    const wanted = rules.feedback.filter(entry => entry.choice === 'show');
    const unwanted = rules.feedback.filter(entry => entry.choice === 'hide');
    const limit = rules.limit || 20;
    body.replaceChildren(
      section('How it works', textBlock('Every post you scroll past is sent to Jev with the rules below. Jev answers show or hide, with a reason and how sure it is. Your picks are added to the rules as examples, and Jev is told they outweigh the written text.')),
      section('Who you are', textBlock(rules.rules.instructions)),
      section('Show these', textBlock(rules.rules.criteria.show)),
      section('Hide these', textBlock(rules.rules.criteria.hide)),
      section('WANTED: your "more like this" (' + wanted.length + ' of ' + limit + ')', pickList(wanted, 'Nothing yet.')),
      section('UNWANTED: your "less like this" (' + unwanted.length + ' of ' + limit + ')', pickList(unwanted, 'Nothing yet.')),
      section('Exact text sent to Jev with every post', textBlock(rules.prompt))
    );
  }
  function openPanel() {
    panelOpen = true;
    if (!panel) {
      panel = document.createElement('aside');
      panel.className = 'jev-panel';
      const head = document.createElement('div');
      head.className = 'jev-panel-head';
      const title = document.createElement('strong');
      title.textContent = 'Jev feed algorithm';
      head.append(title, makeButton('Edit and remove picks', () => chrome.runtime.sendMessage({type:'open'})), makeButton('Close', closePanel));
      const body = document.createElement('div');
      body.className = 'jev-panel-body';
      body.textContent = 'Loading…';
      panel.append(head, body);
      document.body.append(panel);
    }
    panel.hidden = false;
    loadPanel();
  }
  function closePanel() { panelOpen = false; if (panel) panel.hidden = true; }
  // The launcher shows only while the filter is on and the For You tab is open.
  function syncLauncher(active) {
    if (!active) { launcher?.remove(); launcher = null; closePanel(); return; }
    if (launcher?.isConnected) return;
    launcher = makeButton('Jev algorithm', () => panelOpen ? closePanel() : openPanel());
    launcher.className = 'jev-launcher';
    document.body.append(launcher);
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
    syncLauncher(active);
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
