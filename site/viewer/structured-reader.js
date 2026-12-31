// Presentation and session state for the existing structured reader. Keep the
// original HUD selectors so the sky, keyboard controls and CSS stay shared.
// A reference has a stable id and load() -> {title, sections: [{id, read()}]}.
// Optional actions are supplied by the adapter, never inferred from the title.
export function createReadingSession() {
  const positions = new Map();
  const history = [];
  let current = null;
  let generation = 0;
  return {
    get current() { return current; },
    get canGoBack() { return history.length > 0; },
    cancel() { generation++; },
    forgetCollection(name) {
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].ref.collection === name) history.splice(i, 1);
      }
      // Positions hold only IDs; the same edition can resume after a remount.
      if (current?.ref.collection === name) current = null;
    },
    *localPages() {
      if (current) yield current;
      yield* history;
    },
    async open(ref, target, push = true, localDoc) {
      const ticket = ++generation;
      const doc = localDoc ?? await ref.load();
      if (ticket !== generation) return null;
      if (push && current && (current.ref.id !== ref.id || current.ref.route !== ref.route)) {
        // Keep the loaded descriptor for lazy sections, not a borrowed room
        // copy. Local libraries can re-resolve their own editions by CID.
        const doc = current.sections[0]?.cached ? current.doc : undefined;
        history.push({ ref: current.ref, target: current.target, doc });
      }
      const sections = doc.sections ?? [];
      const requested = target ?? positions.get(ref.id);
      const selected = sections.find(s => s.id === requested) ?? sections[0];
      current = { ref, doc, sections, target: selected?.id };
      return current;
    },
    back() {
      const page = history.pop();
      return page && { ref: page.ref, target: page.target };
    },
    focus(target) {
      if (!current) return null;
      const found = current.sections.find(s => s.id === target);
      if (!found) return null;
      current.target = found.id;
      positions.set(current.ref.id, found.id);
      return found.id;
    },
    async window(target, localOnly = false) {
      const ticket = ++generation;
      const { sections, ref } = current;
      const index = Math.max(0, sections.findIndex(s => s.id === target));
      let start = Math.max(0, index - 2), end = Math.min(sections.length, index + 10);
      if (localOnly) {
        // Don't fetch an uncached neighbor while following a local address.
        const available = i => sections[i]?.cached?.() !== false;
        if (!available(index)) throw Error('Open this section first.');
        for (let i = index - 1; i >= start; i--) if (!available(i)) { start = i + 1; break; }
        for (let i = index + 1; i < end; i++) if (!available(i)) { end = i; break; }
      }
      let loaded;
      try {
        loaded = await Promise.all(sections.slice(start, end).map(async section => ({
          section, content: await section.read(),
        })));
      } catch (error) {
        // A slow failure must not replace a newer, successfully rendered window.
        if (ticket !== generation) return null;
        throw error;
      }
      if (ticket !== generation) return null;
      current.target = sections[index]?.id;
      positions.set(ref.id, current.target);
      return { start, end, loaded };
    },
  };
}

export function escHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function shortCid(cid) {
  if (!cid || cid.length <= 20) return cid || '—';
  return `${cid.slice(0, 12)}…${cid.slice(-8)}`;
}

export function safeHttpUrl(url) {
  return /^https?:\/\//i.test(String(url ?? '')) ? String(url) : '';
}

export function formatSectionMarkdown(md, inlineMarkers) {
  return String(md ?? '').split('\n').map(raw => {
    const line = raw.trim();
    if (!line) return '';
    let html = escHtml(line);
    if (inlineMarkers) html = html.replace(inlineMarkers, '<span class="civic-amend-tag">$&</span>');
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    if (line.startsWith('### ')) return `<h4 class="civic-sec-h">${html.slice(4)}</h4>`;
    if (line.startsWith('## ')) return `<h3 class="civic-sec-h">${html.slice(3)}</h3>`;
    if (line.startsWith('> ')) return `<blockquote class="civic-sec-quote">${html.slice(2)}</blockquote>`;
    return `<p class="civic-sec-p">${html}</p>`;
  }).join('');
}

export function sourceLink(source, label = source?.label) {
  const url = safeHttpUrl(source?.url);
  if (!url) return '';
  return `<a class="doc-link" href="${escHtml(url)}" target="_blank" rel="noopener">${escHtml(label || url)} ↗</a>`;
}

export function headerLinksHtml(doc) {
  const raw = doc?.links?.length ? doc.links : (doc?.source ? [doc.source] : []);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const url = safeHttpUrl(item?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(`<a class="civic-head-link" href="${escHtml(url)}" target="_blank" rel="noopener" title="${escHtml(item.action || item.label || url)}">${escHtml(item.label || url)} ↗</a>`);
  }
  return out.join('');
}

export function highlightPassage(body, text, { startUtf16: start, endUtf16: end }) {
  // Render the exact source for a jumped-to passage. Formatted Markdown may
  // have dropped headings, punctuation and whitespace before the selection.
  const p = document.createElement('p');
  p.className = 'civic-sec-p';
  p.style.whiteSpace = 'pre-wrap';
  const mark = document.createElement('mark');
  mark.textContent = text.slice(start, end);
  p.append(text.slice(0, start), mark, text.slice(end));
  body.replaceChildren(p);
  mark.scrollIntoView({ block: 'center' });
}

function outlineItemHtml(s, target) {
  return `<button type="button" class="civic-outline-item${s.id === target ? ' active' : ''}" data-uri="${escHtml(s.id)}">
    <span class="civic-outline-num">${escHtml(s.shortLabel ?? s.label)}</span>
    <span class="civic-outline-txt">${escHtml(s.outlineTitle ?? s.title ?? s.id)}</span></button>`;
}

export function outlineHtml({ doc, sections, target }, query, expandedGroups = null) {
  if (!sections.length) return `<div class="civic-empty">${escHtml(doc.emptyOutline ?? 'No outline')}</div>`;
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? sections.filter(s => [s.shortLabel, s.label, s.title, s.outlineTitle, s.group].some(v => v?.toLowerCase().includes(needle)))
    : sections;
  if (!filtered.length) return `<div class="civic-empty">No matching ${escHtml(doc.unit ?? 'sections')}</div>`;

  // Group contiguous sections by `group` when groups exist.
  const groups = [];
  for (const s of filtered) {
    const g = s.group || '';
    const last = groups[groups.length - 1];
    if (last && last.name === g) last.items.push(s);
    else groups.push({ name: g, items: [s] });
  }
  const hasNamedGroups = groups.some(g => g.name);
  const collapseLarge = !needle && hasNamedGroups && filtered.length > 80;
  const rows = [];

  if (!hasNamedGroups) {
    for (const s of filtered.slice(0, 400)) rows.push(outlineItemHtml(s, target));
    if (filtered.length > 400) rows.push(`<div class="civic-outline-more">+${filtered.length - 400} more ${escHtml(doc.unit ?? 'sections')} — type above to filter</div>`);
    return rows.join('');
  }

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const containsActive = g.items.some(s => s.id === target);
    const first = g.items[0];
    if (!g.name) {
      for (const s of g.items.slice(0, 200)) rows.push(outlineItemHtml(s, target));
      continue;
    }
    // A supplied expansion set is authoritative, including an explicit collapse
    // of the active chapter. Standalone renderers default to showing that chapter.
    const isOpen = !collapseLarge || (expandedGroups?.has(g.name) ?? containsActive);
    const toggle = collapseLarge
      ? `<button type="button" class="civic-outline-toggle" data-group-toggle="${escHtml(g.name)}" aria-expanded="${isOpen ? 'true' : 'false'}" title="${isOpen ? 'Collapse' : 'Expand'}">${isOpen ? '▾' : '▸'}</button>`
      : '';
    rows.push(`<div class="civic-outline-group${containsActive ? ' has-active' : ''}${isOpen ? ' open' : ''}">
      <div class="civic-outline-part-row">
        ${toggle}
        <button type="button" class="civic-outline-part${containsActive ? ' active' : ''}" data-uri="${escHtml(first.id)}" data-group="${escHtml(g.name)}" title="Jump to ${escHtml(g.name)}">
          <span class="civic-outline-part-name">${escHtml(g.name)}</span>
          <span class="civic-outline-part-count">${g.items.length}</span>
        </button>
      </div>
      ${isOpen ? `<div class="civic-outline-group-items">${g.items.map(s => outlineItemHtml(s, target)).join('')}</div>` : ''}
    </div>`);
  }
  return rows.join('');
}

export function sectionHtml(doc, target, { section: s, content }) {
  const citations = (content.citations ?? []).slice(0, 10).map(id =>
    `<button type="button" class="civic-cite-chip" data-act="${escHtml(id)}">${escHtml(id)}</button>`).join('');
  const notes = (content.notes ?? []).map(note =>
    `<div class="civic-note-line"><span class="civic-amend-tag">${escHtml(note.type)}</span> ${escHtml(note.text.slice(0, 220))}${note.text.length > 220 ? '…' : ''}</div>`).join('');
  const text = content.text != null
    ? `<p class="civic-sec-p" style="white-space:pre-wrap">${escHtml(content.text)}</p>`
    : formatSectionMarkdown(content.markdown, doc.inlineMarkers);
  return `<article class="civic-clause${s.id === target ? ' focused' : ''}" data-uri="${escHtml(s.id)}">
    <header class="civic-clause-head"><div class="civic-clause-id">
      <span class="civic-clause-num">${escHtml(s.label)}</span>
      <span class="civic-clause-title">${escHtml(s.title)}</span>
    </div><div class="civic-clause-actions">
      ${s.cid ? `<span class="civic-cid-tag" title="Section IPLD CIDv1: ${escHtml(s.cid)}">${escHtml(shortCid(s.cid))}</span>` : ''}
      ${doc.edition && typeof (content.text ?? content.markdown) === 'string' ? `
        <button type="button" class="btn small civic-copy-btn">Copy reference</button>
        <button type="button" class="btn small civic-discuss-btn" title="Discuss this section without sharing its text">Discuss</button>` : ''}
      ${doc.receipt ? `<button type="button" class="btn small emerald civic-receipt-btn" data-uri="${escHtml(s.id)}" title="Export self-verifying IPLD CAR v1 proof receipt for this section">⤓ Receipt .car</button>` : ''}
    </div></header>
    <div class="civic-clause-body">${text}</div>
    ${citations ? `<div class="civic-sec-refs"><span class="civic-ref-label">Cites:</span>${citations}</div>` : ''}
    ${notes ? `<div class="civic-sec-notes">${notes}</div>` : ''}</article>`;
}

export function windowHtml({ doc, sections, target }, { start, end, loaded }) {
  const unit = escHtml(doc.unit ?? 'sections');
  return [
    !start && doc.introduction ? `<div class="civic-long-title">${escHtml(doc.introduction)}</div>` : '',
    start ? `<div class="civic-win-nav"><button type="button" class="btn small" id="civicPrevWinBtn">↑ Previous ${unit} (${start} earlier)</button></div>` : '',
    ...loaded.map(row => sectionHtml(doc, target, row)),
    end < sections.length ? `<div class="civic-win-nav"><button type="button" class="btn small" id="civicNextWinBtn">↓ Load next ${unit} (${sections.length - end} remaining)</button></div>` : '',
  ].join('');
}

export function provenanceHtml(doc) {
  let hasLinkedSource = false;
  const rows = (doc.provenance ?? []).map(([label, value, shorten, url]) => {
    const safe = safeHttpUrl(url);
    if (safe && doc.source?.url === safe) hasLinkedSource = true;
    const cell = safe
      ? `<a class="doc-link" href="${escHtml(safe)}" target="_blank" rel="noopener">${escHtml(shorten ? shortCid(value) : value || safe)} ↗</a>`
      : `<code title="${escHtml(value)}">${escHtml(shorten ? shortCid(value) : value || '—')}</code>`;
    return `<div class="civic-kv-row"><span>${escHtml(label)}</span>${cell}</div>`;
  });
  if (!hasLinkedSource) {
    const link = sourceLink(doc.source);
    if (link) rows.push(`<div class="civic-kv-row"><span>Source</span>${link}</div>`);
  }
  return rows.join('');
}

export function relationsHtml(doc) {
  return (doc.relations ?? []).map(group => {
    const links = group.items.slice(0, 28).map(item => `<button type="button" class="civic-graph-link" data-act="${escHtml(item.id)}">
      <span class="civic-graph-id">${escHtml(group.arrow)} ${escHtml(item.id)}</span>
      <span class="civic-graph-title">${escHtml(item.title)}</span></button>`).join('');
    return `<div class="civic-graph-sec"><h4>${escHtml(group.title)}</h4>${links || `<div class="civic-muted">${escHtml(group.empty)}</div>`}</div>`;
  }).join('');
}
