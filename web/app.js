(() => {
  'use strict';

  const WEEKDAYS = [
    null,
    { cn: '周一', en: 'MON' },
    { cn: '周二', en: 'TUE' },
    { cn: '周三', en: 'WED' },
    { cn: '周四', en: 'THU' },
    { cn: '周五', en: 'FRI' },
    { cn: '周六', en: 'SAT' },
    { cn: '周日', en: 'SUN' },
  ];

  const SEASON_CN = { winter: '冬季', spring: '春季', summer: '夏季', fall: '秋季' };
  const CONFIDENCE = {
    high: { label: '多源确认', cls: 'tag-high' },
    medium: { label: '单源收录', cls: 'tag-medium' },
    low: { label: '低可信', cls: 'tag-low' },
    unknown: { label: '待确认', cls: 'tag-unknown' },
  };
  const FILTERS = ['all', 'confirmed', 'pending'];
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

  const byId = (id) => document.getElementById(id);

  const els = {
    clockText: byId('clock-text'),
    seasonSelect: byId('season-select'),
    searchInput: byId('search-input'),
    searchClear: byId('search-clear'),
    filterButtons: Array.from(document.querySelectorAll('.seg-btn')),
    resultCount: byId('result-count'),
    overview: byId('overview'),
    seasonTitle: byId('season-title'),
    seasonBadge: byId('season-badge'),
    seasonRange: byId('season-range'),
    statTotal: byId('stat-total'),
    statConfirmed: byId('stat-confirmed'),
    statPending: byId('stat-pending'),
    statUpdatedDate: byId('stat-updated-date'),
    statUpdatedTime: byId('stat-updated-time'),
    stateLoading: byId('state-loading'),
    stateEmpty: byId('state-empty'),
    emptyRetry: byId('empty-retry'),
    stateError: byId('state-error'),
    errorCopy: byId('error-copy'),
    errorRetry: byId('error-retry'),
    stateNoResults: byId('state-no-results'),
    clearFilters: byId('clear-filters'),
    timetableContent: byId('timetable-content'),
    dayTabs: byId('day-tabs'),
    weekGrid: byId('week-grid'),
  };

  const state = {
    seasons: [],
    latest: null,
    season: null,
    schedule: null,
    query: '',
    filter: 'all',
    activeDay: todayJstWeekday(),
    dayPicked: false,
    loadToken: 0,
  };

  /* ---------- Formatting helpers (all display times are JST, UTC+9) ---------- */

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function todayJstWeekday() {
    const jst = new Date(Date.now() + JST_OFFSET_MS);
    const day = jst.getUTCDay();
    return day === 0 ? 7 : day;
  }

  function updateClock() {
    const now = new Date(Date.now() + JST_OFFSET_MS);
    els.clockText.textContent = `JST ${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}`;
  }

  function parseSeason(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4})-(winter|spring|summer|fall)$/i.exec(value.trim());
    if (!match) return null;
    const season = match[2].toLowerCase();
    return { year: match[1], season, seasonCn: SEASON_CN[season] };
  }

  function seasonTitle(raw) {
    const parsed = parseSeason(raw);
    return parsed ? `${parsed.year} ${parsed.seasonCn}新番` : String(raw || '新番放送');
  }

  function seasonOptionLabel(raw) {
    const parsed = parseSeason(raw);
    return parsed ? `${parsed.year} 年 · ${parsed.seasonCn}` : String(raw);
  }

  function formatRange(start, end) {
    const first = typeof start === 'string' ? start : '';
    const last = typeof end === 'string' ? end : '';
    if (!first && !last) return '放送日程';
    let lastText = last;
    if (first.length === 10 && last.length === 10 && first.slice(0, 4) === last.slice(0, 4)) {
      lastText = last.slice(5);
    }
    const left = first ? first.replaceAll('-', '.') : '—';
    const right = lastText ? lastText.replaceAll('-', '.') : '—';
    return `${left} — ${right}`;
  }

  function formatJst(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return { dateLabel: '--', timeLabel: '更新时间未知' };
    const jst = new Date(date.getTime() + JST_OFFSET_MS);
    return {
      dateLabel: `${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日`,
      timeLabel: `${pad2(jst.getUTCHours())}:${pad2(jst.getUTCMinutes())} JST 更新`,
    };
  }

  function normalizeTime(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (!match) return value.trim() || null;
    return `${match[1].padStart(2, '0')}:${match[2]}`;
  }

  function hasKnownTime(item) {
    return item.timeKnown !== false && normalizeTime(item.time) !== null;
  }

  function isConfirmed(item) {
    return hasKnownTime(item) && item.disputed !== true;
  }

  function normalizeWeekday(value) {
    const day = Number(value);
    return Number.isInteger(day) && day >= 1 && day <= 7 ? day : 7;
  }

  function preferredTitle(item) {
    const cn = typeof item.nameCn === 'string' ? item.nameCn.trim() : '';
    if (cn) return cn;
    const original = typeof item.name === 'string' ? item.name.trim() : '';
    return original || '未命名作品';
  }

  function originalTitle(item, displayTitle) {
    const original = typeof item.name === 'string' ? item.name.trim() : '';
    return original && original !== displayTitle ? original : '';
  }

  function glyphFor(title) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      try {
        const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
        for (const part of segmenter.segment(title)) {
          if (/[\p{L}\p{N}]/u.test(part.segment)) return part.segment;
        }
      } catch (_) { /* fall through to the simple picker */ }
    }
    const chars = Array.from(title);
    return chars.find((ch) => /[\p{L}\p{N}]/u.test(ch)) || chars[0] || '番';
  }

  function safeImageUrl(value) {
    if (typeof value !== 'string') return null;
    let text = value.trim();
    if (!text) return null;
    if (text.startsWith('//')) text = `https:${text}`;
    if (text.startsWith('http://')) text = `https://${text.slice('http://'.length)}`;
    try {
      const url = new URL(text);
      return url.protocol === 'https:' ? url.href : null;
    } catch (_) {
      return null;
    }
  }

  function bangumiUrl(item) {
    const id = Number(item.subjectId);
    return Number.isInteger(id) && id > 0 ? `https://bgm.tv/subject/${id}` : null;
  }

  function tagsForItem(item) {
    const tags = [];
    if (item.confidence === 'unknown' && !hasKnownTime(item)) {
      tags.push({ label: '仅知星期', cls: 'tag-unknown' });
    } else {
      tags.push(CONFIDENCE[item.confidence] || CONFIDENCE.unknown);
    }
    if (item.disputed === true) tags.push({ label: '来源存疑', cls: 'tag-disputed' });
    return tags;
  }

  /* ---------- Data access ---------- */

  function translateApiError(code, status) {
    switch (code) {
      case 'no_schedule_data': return '还没有已发布的放送时间表。';
      case 'season_not_found': return '这个季度还没有发布放送时间表。';
      case 'invalid_season': return '季度参数不被识别。';
      case 'internal_error': return '服务暂时出了点问题，请稍后再试。';
      default: return `请求失败（HTTP ${status}）。`;
    }
  }

  async function fetchJson(url) {
    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    } catch (_) {
      throw new Error('无法连接到 AirRadar 服务，请检查网络后重试。');
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      payload = null;
    }
    if (!response.ok) {
      const code = payload && typeof payload.error === 'string' ? payload.error : '';
      const error = new Error(translateApiError(code, response.status));
      error.code = code;
      error.status = response.status;
      throw error;
    }
    if (payload === null || typeof payload !== 'object') {
      throw new Error('服务返回了无法解析的数据。');
    }
    return payload;
  }

  function tokenize(query) {
    let text = String(query || '');
    try { text = text.normalize('NFKC'); } catch (_) { /* keep raw text */ }
    return text.toLowerCase().split(/\s+/).filter(Boolean);
  }

  function filterItems(items) {
    const tokens = tokenize(state.query);
    return items.filter((item) => {
      if (state.filter === 'confirmed' && !isConfirmed(item)) return false;
      if (state.filter === 'pending' && isConfirmed(item)) return false;
      if (tokens.length === 0) return true;
      let haystack = `${item.nameCn || ''} ${item.name || ''}`;
      try { haystack = haystack.normalize('NFKC'); } catch (_) { /* keep raw text */ }
      haystack = haystack.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }

  function compareItems(a, b) {
    const aTime = hasKnownTime(a) ? normalizeTime(a.time) : '99:99';
    const bTime = hasKnownTime(b) ? normalizeTime(b.time) : '99:99';
    if (aTime !== bTime) return aTime.localeCompare(bTime);
    return preferredTitle(a).localeCompare(preferredTitle(b), 'zh-Hans-CN');
  }

  /* ---------- DOM construction ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createShowCard(item) {
    const title = preferredTitle(item);
    const original = originalTitle(item, title);
    const timeText = hasKnownTime(item) ? normalizeTime(item.time) : '时间待定';
    const tags = tagsForItem(item);
    const link = bangumiUrl(item);

    const card = el(link ? 'a' : 'article', 'show-card');
    if (link) {
      card.href = link;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      const spoken = [title, original ? `原名 ${original}` : '', timeText, ...tags.map((tag) => tag.label)].filter(Boolean).join('，');
      card.setAttribute('aria-label', `${spoken}。打开 Bangumi 作品页`);
    }

    const subtitle = original || title;
    card.title = `${title}\n${subtitle} · ${timeText}`;

    const poster = el('div', 'poster');
    const numericId = Math.abs(Math.trunc(Number(item.subjectId) || 0));
    poster.dataset.tone = String(numericId % 6);

    const fallback = el('div', 'poster-fallback');
    fallback.setAttribute('aria-hidden', 'true');
    fallback.append(el('span', 'fallback-glyph', glyphFor(title)));
    poster.append(fallback);

    const imageSrc = safeImageUrl(item.image);
    if (imageSrc) {
      const img = document.createElement('img');
      img.className = 'poster-img';
      img.alt = '';
      img.width = 300;
      img.height = 400;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('load', () => {
        if (img.naturalWidth > 0) {
          img.classList.add('is-loaded');
          poster.classList.remove('no-image');
        }
      });
      img.addEventListener('error', () => {
        img.classList.remove('is-loaded');
        poster.classList.add('no-image');
      });
      img.src = imageSrc;
      if (img.complete && img.naturalWidth > 0) img.classList.add('is-loaded');
      poster.append(img);
    } else {
      poster.classList.add('no-image');
    }

    const shade = el('div', 'poster-shade');
    shade.setAttribute('aria-hidden', 'true');
    poster.append(shade);

    const airTime = el('span', `air-time${hasKnownTime(item) ? '' : ' is-pending'}`, timeText);
    poster.append(airTime);
    card.append(poster);

    const body = el('div', 'card-body');
    body.append(el('h4', 'show-title', title));
    if (original) {
      const originalLine = el('p', 'show-original', original);
      originalLine.lang = 'ja';
      originalLine.title = original;
      body.append(originalLine);
    }
    const tagRow = el('div', 'show-tags');
    for (const tag of tags) tagRow.append(el('span', `tag ${tag.cls}`, tag.label));
    body.append(tagRow);
    card.append(body);
    return card;
  }

  /* ---------- Rendering ---------- */

  function showState(name) {
    els.stateLoading.hidden = name !== 'loading';
    els.stateEmpty.hidden = name !== 'empty';
    els.stateError.hidden = name !== 'error';
    els.stateNoResults.hidden = name !== 'no-results';
    els.timetableContent.hidden = name !== 'content';
  }

  function showEmpty(kind) {
    const eyebrow = els.stateEmpty.querySelector('.eyebrow-sm');
    const heading = els.stateEmpty.querySelector('h3');
    const copy = els.stateEmpty.querySelector('.state-copy');
    if (kind === 'season-missing') {
      eyebrow.textContent = 'SEASON NOT FOUND';
      heading.textContent = '这个季度还未发布';
      copy.textContent = '该季度暂时没有已发布的放送时间表。可以在上方切换其他季度，或稍后重新检查。';
    } else if (kind === 'zero-items') {
      eyebrow.textContent = 'CLEAR SKIES';
      heading.textContent = '本季暂无放送安排';
      copy.textContent = '已发布的季度数据里暂时没有作品。等下一轮收集整理完成后，这里会出现带封面与中文标题的时间表。';
    } else {
      eyebrow.textContent = 'NO SIGNAL YET';
      heading.textContent = '时间表还在路上';
      copy.textContent = '还没有已发布的放送时间表。等收集任务完成并发布数据后，这里就会出现带 Bangumi 封面和中文标题的每周时刻表。';
    }
    showState('empty');
  }

  function showError(error) {
    const detail = error && error.message ? error.message : '请稍后再试。';
    els.errorCopy.textContent = `读取时间表时出了点问题：${detail}`;
    els.overview.hidden = true;
    showState('error');
  }

  function renderOverview(schedule) {
    const items = Array.isArray(schedule.items) ? schedule.items : [];
    const confirmed = items.filter(isConfirmed).length;
    els.seasonTitle.textContent = seasonTitle(schedule.season);
    els.seasonRange.textContent = formatRange(schedule.seasonStart, schedule.seasonEnd);
    const isLatest = state.latest !== null && schedule.season === state.latest;
    els.seasonBadge.textContent = isLatest ? '最新发布' : '历史季度';
    els.seasonBadge.classList.toggle('is-history', !isLatest);
    els.statTotal.textContent = String(items.length);
    els.statConfirmed.textContent = String(confirmed);
    els.statPending.textContent = String(items.length - confirmed);
    const updated = formatJst(schedule.generatedAt);
    els.statUpdatedDate.textContent = updated.dateLabel;
    els.statUpdatedTime.textContent = updated.timeLabel;
    els.statUpdatedTime.title = typeof schedule.generatedAt === 'string' ? `generatedAt: ${schedule.generatedAt}` : '';
    document.title = `${seasonTitle(schedule.season)} · AirRadar 放送时刻表`;
    els.overview.hidden = false;
  }

  function setResultCount(shown, total, filtering) {
    els.resultCount.replaceChildren();
    if (filtering) {
      els.resultCount.append('显示 ', el('strong', '', String(shown)), ` / ${total} 部`);
    } else {
      els.resultCount.append('共 ', el('strong', '', String(total)), ' 部作品');
    }
  }

  function renderDayTabs(byDay, today, filtering) {
    const fragment = document.createDocumentFragment();
    for (let day = 1; day <= 7; day += 1) {
      const info = WEEKDAYS[day];
      const count = byDay.get(day).length;
      const button = el('button', 'day-tab');
      button.type = 'button';
      button.dataset.day = String(day);
      if (day === today) button.classList.add('is-today');
      button.setAttribute('aria-pressed', String(day === state.activeDay));
      button.setAttribute('aria-label', `${info.cn}${day === today ? '（今天）' : ''}，${count} 部${filtering ? '符合条件' : ''}作品`);
      button.append(el('span', 'tab-day', info.cn), el('span', 'tab-count', String(count)));
      fragment.append(button);
    }
    els.dayTabs.replaceChildren(fragment);
  }

  function renderWeekGrid(byDay, today, filtering) {
    const fragment = document.createDocumentFragment();
    for (let day = 1; day <= 7; day += 1) {
      const info = WEEKDAYS[day];
      const list = byDay.get(day);
      const column = el('section', 'day-column');
      column.dataset.day = String(day);
      if (day === today) column.classList.add('is-today');
      if (day === state.activeDay) column.classList.add('is-active');
      const titleId = `day-title-${day}`;
      column.setAttribute('aria-labelledby', titleId);

      const head = el('header', 'day-head');
      const nameWrap = el('div', 'day-name');
      const heading = el('h3', '', info.cn);
      heading.id = titleId;
      nameWrap.append(heading, el('span', 'day-en', info.en));
      const headRight = el('div', 'day-head-right');
      const todayBadge = el('span', 'day-today', '今天');
      const count = el('span', 'day-count', `${list.length} 部`);
      headRight.append(todayBadge, count);
      head.append(nameWrap, headRight);
      column.append(head);

      const listWrap = el('div', 'day-list');
      if (list.length === 0) {
        listWrap.append(el('p', 'day-empty', filtering ? '本日暂无符合条件的放送' : '本日暂无放送'));
      } else {
        for (const item of list) listWrap.append(createShowCard(item));
      }
      column.append(listWrap);
      fragment.append(column);
    }
    els.weekGrid.replaceChildren(fragment);
  }

  function renderTimetable() {
    const schedule = state.schedule;
    if (!schedule) return;
    const items = Array.isArray(schedule.items) ? schedule.items : [];
    if (items.length === 0) {
      els.dayTabs.replaceChildren();
      els.weekGrid.replaceChildren();
      els.resultCount.textContent = '共 0 部作品';
      showEmpty('zero-items');
      return;
    }

    const filtered = filterItems(items);
    const filtering = tokenize(state.query).length > 0 || state.filter !== 'all';
    const byDay = new Map();
    for (let day = 1; day <= 7; day += 1) byDay.set(day, []);
    for (const item of filtered) byDay.get(normalizeWeekday(item.weekday)).push(item);
    for (const list of byDay.values()) list.sort(compareItems);

    const today = todayJstWeekday();
    setResultCount(filtered.length, items.length, filtering);
    renderDayTabs(byDay, today, filtering);
    renderWeekGrid(byDay, today, filtering);
    if (filtered.length === 0) {
      showState('no-results');
    } else {
      showState('content');
    }
  }

  function updateActiveDayUI() {
    for (const button of els.dayTabs.querySelectorAll('.day-tab')) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.day) === state.activeDay));
    }
    for (const column of els.weekGrid.querySelectorAll('.day-column')) {
      column.classList.toggle('is-active', Number(column.dataset.day) === state.activeDay);
    }
  }

  function applyFilters() {
    if (!state.schedule) return;
    const items = Array.isArray(state.schedule.items) ? state.schedule.items : [];
    const filtered = filterItems(items);
    if (filtered.length > 0) {
      const counts = new Map([1, 2, 3, 4, 5, 6, 7].map((day) => [day, 0]));
      for (const item of filtered) {
        const day = normalizeWeekday(item.weekday);
        counts.set(day, (counts.get(day) || 0) + 1);
      }
      if ((counts.get(state.activeDay) || 0) === 0) {
        const firstWithResults = [1, 2, 3, 4, 5, 6, 7].find((day) => counts.get(day) > 0);
        if (firstWithResults) state.activeDay = firstWithResults;
      }
    }
    renderTimetable();
  }

  /* ---------- Loading & controls ---------- */

  function setControlsEnabled(enabled) {
    els.seasonSelect.disabled = !enabled;
    els.searchInput.disabled = !enabled;
    for (const button of els.filterButtons) button.disabled = !enabled;
  }

  function syncUrl(season) {
    try {
      const url = new URL(window.location.href);
      if (season) url.searchParams.set('season', season);
      else url.searchParams.delete('season');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch (_) { /* history is a convenience; ignore failures */ }
  }

  function populateSeasonSelect() {
    const fragment = document.createDocumentFragment();
    for (const season of state.seasons) {
      const option = document.createElement('option');
      option.value = season;
      option.textContent = season === state.latest ? `${seasonOptionLabel(season)}（最新）` : seasonOptionLabel(season);
      fragment.append(option);
    }
    els.seasonSelect.replaceChildren(fragment);
  }

  async function loadSeasons() {
    const token = ++state.loadToken;
    state.schedule = null;
    state.seasons = [];
    state.latest = null;
    state.season = null;
    setControlsEnabled(false);
    els.overview.hidden = true;
    showState('loading');
    els.resultCount.textContent = '正在读取季度列表…';
    try {
      const data = await fetchJson('/api/seasons');
      if (token !== state.loadToken) return;
      const rawSeasons = Array.isArray(data.seasons) ? data.seasons : [];
      const seasons = rawSeasons.filter((season, index) => typeof season === 'string' && parseSeason(season) && rawSeasons.indexOf(season) === index);
      const latest = typeof data.latest === 'string' && parseSeason(data.latest) ? data.latest : null;
      if (latest && !seasons.includes(latest)) seasons.unshift(latest);
      state.seasons = seasons;
      state.latest = latest;
      populateSeasonSelect();
      if (seasons.length === 0) {
        els.seasonSelect.replaceChildren(el('option', '', '暂无已发布季度'));
        setControlsEnabled(false);
        els.resultCount.textContent = '暂无可展示的放送安排';
        showEmpty('no-data');
        return;
      }
      let requested = null;
      try { requested = new URLSearchParams(window.location.search).get('season'); } catch (_) { requested = null; }
      const chosen = [requested, latest, seasons[0]].find((candidate) => candidate && seasons.includes(candidate));
      if (!chosen) {
        setControlsEnabled(false);
        els.resultCount.textContent = '暂无可展示的放送安排';
        showEmpty('no-data');
        return;
      }
      state.season = chosen;
      els.seasonSelect.value = chosen;
      setControlsEnabled(true);
      await loadSchedule(chosen);
    } catch (error) {
      if (token !== state.loadToken) return;
      state.schedule = null;
      setControlsEnabled(false);
      els.resultCount.textContent = '季度列表读取失败';
      showError(error);
    }
  }

  async function loadSchedule(season) {
    const token = ++state.loadToken;
    state.schedule = null;
    state.season = season;
    state.dayPicked = false;
    els.overview.hidden = true;
    showState('loading');
    els.resultCount.textContent = '正在读取时间表…';
    const endpoint = season === state.latest ? '/api/schedule/latest' : `/api/schedule?season=${encodeURIComponent(season)}`;
    try {
      const schedule = await fetchJson(endpoint);
      if (token !== state.loadToken) return;
      state.schedule = schedule;
      const canonical = typeof schedule.season === 'string' && schedule.season ? schedule.season : season;
      if (canonical !== state.season) {
        state.season = canonical;
        if (state.seasons.includes(canonical)) els.seasonSelect.value = canonical;
      }
      syncUrl(state.season);
      state.activeDay = todayJstWeekday();
      state.dayPicked = false;
      if (!Array.isArray(schedule.items)) schedule.items = [];
      renderOverview(schedule);
      const items = schedule.items;
      if (items.length > 0) {
        const filtered = filterItems(items);
        if (filtered.length > 0) {
          const daysWithItems = new Set(filtered.map((item) => normalizeWeekday(item.weekday)));
          if (!daysWithItems.has(state.activeDay)) {
            const first = [1, 2, 3, 4, 5, 6, 7].find((day) => daysWithItems.has(day));
            if (first) state.activeDay = first;
          }
        }
      }
      renderTimetable();
    } catch (error) {
      if (token !== state.loadToken) return;
      state.schedule = null;
      els.overview.hidden = true;
      if (error && (error.code === 'no_schedule_data' || error.code === 'season_not_found')) {
        els.resultCount.textContent = '暂无可展示的放送安排';
        showEmpty(error.code === 'season_not_found' ? 'season-missing' : 'no-data');
      } else {
        els.resultCount.textContent = '时间表读取失败';
        showError(error);
      }
    }
  }

  function handleSearchChange() {
    state.query = els.searchInput.value;
    els.searchClear.hidden = state.query.length === 0;
    applyFilters();
  }

  function clearSearch() {
    els.searchInput.value = '';
    state.query = '';
    els.searchClear.hidden = true;
    applyFilters();
    els.searchInput.focus();
  }

  function updateFilterButtons() {
    for (const button of els.filterButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
    }
  }

  function resetFilters() {
    els.searchInput.value = '';
    state.query = '';
    state.filter = 'all';
    state.activeDay = todayJstWeekday();
    state.dayPicked = false;
    els.searchClear.hidden = true;
    updateFilterButtons();
    applyFilters();
    els.searchInput.focus();
  }

  function retryLoad() {
    if (state.seasons.length === 0) {
      loadSeasons();
      return;
    }
    const season = state.season || state.latest || state.seasons[0];
    if (season) loadSchedule(season);
    else loadSeasons();
  }

  function bindEvents() {
    els.seasonSelect.addEventListener('change', () => {
      const season = els.seasonSelect.value;
      if (!season || season === state.season) return;
      syncUrl(season);
      loadSchedule(season);
    });

    let composing = false;
    els.searchInput.addEventListener('compositionstart', () => { composing = true; });
    els.searchInput.addEventListener('compositionend', () => { composing = false; handleSearchChange(); });
    els.searchInput.addEventListener('input', () => { if (!composing) handleSearchChange(); });
    els.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && els.searchInput.value) {
        event.preventDefault();
        clearSearch();
      }
    });
    els.searchClear.addEventListener('click', clearSearch);

    for (const button of els.filterButtons) {
      button.addEventListener('click', () => {
        const filter = button.dataset.filter;
        if (!FILTERS.includes(filter) || filter === state.filter) return;
        state.filter = filter;
        updateFilterButtons();
        applyFilters();
      });
    }

    els.dayTabs.addEventListener('click', (event) => {
      const button = event.target.closest('.day-tab');
      if (!button) return;
      const day = Number(button.dataset.day);
      if (!(day >= 1 && day <= 7)) return;
      state.activeDay = day;
      state.dayPicked = true;
      updateActiveDayUI();
    });

    els.dayTabs.addEventListener('keydown', (event) => {
      const current = event.target.closest('.day-tab');
      if (!current) return;
      const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      const tabs = Array.from(els.dayTabs.querySelectorAll('.day-tab'));
      if (tabs.length === 0) return;
      let index = tabs.indexOf(current);
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') index = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') index = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') index = 0;
      else index = tabs.length - 1;
      event.preventDefault();
      state.activeDay = Number(tabs[index].dataset.day);
      state.dayPicked = true;
      updateActiveDayUI();
      tabs[index].focus();
    });

    els.emptyRetry.addEventListener('click', retryLoad);
    els.errorRetry.addEventListener('click', retryLoad);
    els.clearFilters.addEventListener('click', resetFilters);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) updateClock(); });
  }

  updateClock();
  window.setInterval(updateClock, 15000);
  bindEvents();
  loadSeasons();
})();
