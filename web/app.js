(() => {
  'use strict';

  const WEEKDAYS = [
    null,
    { cn: '周一', en: 'MON', jp: '月' },
    { cn: '周二', en: 'TUE', jp: '火' },
    { cn: '周三', en: 'WED', jp: '水' },
    { cn: '周四', en: 'THU', jp: '木' },
    { cn: '周五', en: 'FRI', jp: '金' },
    { cn: '周六', en: 'SAT', jp: '土' },
    { cn: '周日', en: 'SUN', jp: '日' },
  ];

  const SEASON_CN = { winter: '冬季', spring: '春季', summer: '夏季', fall: '秋季' };
  const CONFIDENCE = {
    high: { label: '多源确认', cls: 'tag-high' },
    medium: { label: '单源收录', cls: 'tag-medium' },
    low: { label: '低可信', cls: 'tag-low' },
    unknown: { label: '待确认', cls: 'tag-unknown' },
  };
  const FILTERS = ['all', 'confirmed', 'pending'];
  const VIEWS = ['day', 'week'];
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

  const byId = (id) => document.getElementById(id);

  const els = {
    clockText: byId('clock-text'),
    seasonSelect: byId('season-select'),
    searchInput: byId('search-input'),
    searchClear: byId('search-clear'),
    filterButtons: Array.from(document.querySelectorAll('.seg-btn')),
    viewButtons: Array.from(document.querySelectorAll('.view-btn')),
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
    nextUp: byId('next-up'),
    timetableHeading: byId('timetable-heading'),
    starfield: byId('starfield'),
  };

  const state = {
    seasons: [],
    latest: null,
    season: null,
    schedule: null,
    query: '',
    filter: 'all',
    view: 'day',
    activeDay: todayJstWeekday(),
    jumpedDay: false,
    loadToken: 0,
  };

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function jstNow() {
    return new Date(Date.now() + JST_OFFSET_MS);
  }

  function todayJstWeekday() {
    const day = jstNow().getUTCDay();
    return day === 0 ? 7 : day;
  }

  function jstMinutesNow() {
    const now = jstNow();
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }

  let lastClockMinute = -1;

  function updateClock() {
    const now = jstNow();
    els.clockText.textContent = `JST ${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}:${pad2(now.getUTCSeconds())}`;
    const minuteKey = now.getUTCHours() * 60 + now.getUTCMinutes();
    if (minuteKey !== lastClockMinute) {
      lastClockMinute = minuteKey;
      if (state.schedule && !els.timetableContent.hidden) renderNextUp();
      return;
    }
    const countdown = els.nextUp.querySelector('[data-countdown]');
    if (countdown && countdown.dataset.minutes) {
      const remain = Number(countdown.dataset.minutes) - jstMinutesNow();
      countdown.textContent = formatCountdown(remain);
    }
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
    return parsed ? `${parsed.year} ${parsed.seasonCn}` : String(raw);
  }

  function jstDateStamp() {
    const now = jstNow();
    return `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}-${pad2(now.getUTCDate())}`;
  }

  function isLiveSeason(schedule) {
    if (!schedule) return false;
    if (state.latest && schedule.season !== state.latest) return false;
    const today = jstDateStamp();
    if (typeof schedule.seasonStart === 'string' && today < schedule.seasonStart) return false;
    if (typeof schedule.seasonEnd === 'string' && today > schedule.seasonEnd) return false;
    return true;
  }

  function cardImageUrl(value) {
    const url = safeImageUrl(value);
    if (!url) return null;
    return url.replace('/pic/cover/l/', '/pic/cover/c/');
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

  function timeToMinutes(value) {
    const time = normalizeTime(value);
    if (!time) return null;
    const match = /^(\d{2}):(\d{2})$/.exec(time);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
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

  function decodeHtml(text) {
    return String(text || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  }

  function preferredTitle(item) {
    const cn = typeof item.nameCn === 'string' ? decodeHtml(item.nameCn).trim() : '';
    if (cn) return cn;
    const original = typeof item.name === 'string' ? decodeHtml(item.name).trim() : '';
    return original || '未命名作品';
  }

  function originalTitle(item, displayTitle) {
    const original = typeof item.name === 'string' ? decodeHtml(item.name).trim() : '';
    return original && original !== displayTitle ? original : '';
  }

  function glyphFor(title) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      try {
        const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
        for (const part of segmenter.segment(title)) {
          if (/[\p{L}\p{N}]/u.test(part.segment)) return part.segment;
        }
      } catch (_) { /* fall through */ }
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

  function isSearching() {
    return tokenize(state.query).length > 0;
  }

  function filterItems(items) {
    const tokens = tokenize(state.query);
    return items.filter((item) => {
      if (state.filter === 'confirmed' && !isConfirmed(item)) return false;
      if (state.filter === 'pending' && isConfirmed(item)) return false;
      if (tokens.length === 0) return true;
      let haystack = `${decodeHtml(item.nameCn || '')} ${decodeHtml(item.name || '')}`;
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

  function groupedItems(items) {
    const byDay = new Map();
    for (let day = 1; day <= 7; day += 1) byDay.set(day, []);
    for (const item of items) byDay.get(normalizeWeekday(item.weekday)).push(item);
    for (const list of byDay.values()) list.sort(compareItems);
    return byDay;
  }

  function formatCountdown(minutes) {
    if (minutes <= 0) return '即将开始';
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    if (hours > 0) return `${hours} 小时 ${mins} 分后`;
    return `${mins} 分钟后`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function fillPoster(poster, item, title) {
    const numericId = Math.abs(Math.trunc(Number(item.subjectId) || 0));
    poster.dataset.tone = String(numericId % 6);

    const fallback = el('div', 'poster-fallback');
    fallback.setAttribute('aria-hidden', 'true');
    fallback.append(el('span', 'fallback-glyph', glyphFor(title)));
    poster.append(fallback);

    const imageSrc = cardImageUrl(item.image);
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
        if (img.src.includes('/pic/cover/c/')) {
          img.src = img.src.replace('/pic/cover/c/', '/pic/cover/m/');
          return;
        }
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
    const shine = el('div', 'poster-shine');
    shine.setAttribute('aria-hidden', 'true');
    poster.append(shine);
  }

  function createShowCard(item, options) {
    const opts = options || {};
    const title = preferredTitle(item);
    const original = originalTitle(item, title);
    const timeText = hasKnownTime(item) ? normalizeTime(item.time) : '时间待定';
    const tags = tagsForItem(item);
    const link = bangumiUrl(item);

    const card = el(link ? 'a' : 'article', 'show-card');
    if (opts.next) card.classList.add('is-next');
    if (opts.aired) card.classList.add('is-aired');
    if (link) {
      card.href = link;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      const spoken = [title, original ? `原名 ${original}` : '', timeText, ...tags.map((tag) => tag.label)].filter(Boolean).join('，');
      card.setAttribute('aria-label', `${spoken}。打开 Bangumi 作品页`);
    }
    card.title = `${title}\n${original || title} · ${timeText}`;

    const poster = el('div', 'poster');
    fillPoster(poster, item, title);
    poster.append(el('span', `air-time${hasKnownTime(item) ? '' : ' is-pending'}`, timeText));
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
    if (opts.next) tagRow.append(el('span', 'tag tag-next', '下一档'));
    if (opts.aired) tagRow.append(el('span', 'tag tag-aired', '已放送'));
    for (const tag of tags) tagRow.append(el('span', `tag ${tag.cls}`, tag.label));
    body.append(tagRow);
    card.append(body);
    return card;
  }

  function showState(name) {
    els.stateLoading.hidden = name !== 'loading';
    els.stateEmpty.hidden = name !== 'empty';
    els.stateError.hidden = name !== 'error';
    els.stateNoResults.hidden = name !== 'no-results';
    els.timetableContent.hidden = name !== 'content';
    if (name !== 'content') {
      els.nextUp.hidden = true;
      els.nextUp.replaceChildren();
    }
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
    els.dayTabs.replaceChildren();
    showState('empty');
  }

  function showError(error) {
    const detail = error && error.message ? error.message : '请稍后再试。';
    els.errorCopy.textContent = `读取时间表时出了点问题：${detail}`;
    els.overview.hidden = true;
    els.dayTabs.replaceChildren();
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
      const liveToday = isLiveSeason(state.schedule) && day === today;
      if (liveToday) button.classList.add('is-today');
      const pressed = (!isSearching() && state.view === 'day' && day === state.activeDay)
        || ((isSearching() || state.view === 'week') && state.jumpedDay && day === state.activeDay);
      button.setAttribute('aria-pressed', String(pressed));
      if (pressed && (isSearching() || state.view === 'week')) button.classList.add('is-current');
      button.setAttribute('aria-label', `${info.cn}${liveToday ? '（今天）' : ''}，${count} 部${filtering ? '符合条件' : ''}作品`);
      button.append(
        el('span', 'tab-jp', info.jp),
        el('span', 'tab-day', info.cn),
        el('span', 'tab-count', `${count} 部`),
      );
      fragment.append(button);
    }
    els.dayTabs.replaceChildren(fragment);
  }

  function dayAirState(item, day, today) {
    if (day !== today || !hasKnownTime(item)) return { aired: false, next: false };
    const minutes = timeToMinutes(item.time);
    if (minutes === null) return { aired: false, next: false };
    return { aired: minutes < jstMinutesNow(), next: false };
  }

  function findNextShow(byDay, today) {
    const now = jstMinutesNow();
    const todayList = byDay.get(today) || [];
    const upcoming = todayList.find((item) => hasKnownTime(item) && timeToMinutes(item.time) >= now);
    if (upcoming) return { kind: 'today', item: upcoming, day: today };
    const pendingToday = todayList.find((item) => !hasKnownTime(item));
    if (todayList.some((item) => hasKnownTime(item))) {
      const tomorrow = today === 7 ? 1 : today + 1;
      const nextDayItem = (byDay.get(tomorrow) || []).find((item) => hasKnownTime(item)) || (byDay.get(tomorrow) || [])[0];
      if (nextDayItem) return { kind: 'tomorrow', item: nextDayItem, day: tomorrow };
      return { kind: 'done', item: null, day: today };
    }
    if (pendingToday) return { kind: 'pending', item: pendingToday, day: today };
    return { kind: 'empty', item: null, day: today };
  }

  function renderNextUp() {
    if (!state.schedule || !isLiveSeason(state.schedule) || isSearching() || state.view !== 'day' || state.activeDay !== todayJstWeekday()) {
      els.nextUp.hidden = true;
      els.nextUp.replaceChildren();
      return;
    }
    const items = filterItems(Array.isArray(state.schedule.items) ? state.schedule.items : []);
    const byDay = groupedItems(items);
    const next = findNextShow(byDay, todayJstWeekday());
    els.nextUp.replaceChildren();
    els.nextUp.classList.toggle('is-done', next.kind !== 'today' && next.kind !== 'tomorrow');

    if (next.kind === 'empty') {
      els.nextUp.hidden = true;
      return;
    }

    if (next.kind === 'done' || next.kind === 'pending') {
      els.nextUp.append(el('span', 'next-up-kicker', next.kind === 'done' ? '今日已播完' : '时刻待确认'));
      els.nextUp.append(el('span', 'next-up-title', next.kind === 'done' ? '能确认时刻的作品已经播完，可切换其他星期或整周查看。' : '今天还有作品，但放送时刻尚未确认。'));
      els.nextUp.hidden = false;
      return;
    }

    const item = next.item;
    const title = preferredTitle(item);
    els.nextUp.append(el('span', 'next-up-kicker', next.kind === 'today' ? '下一档' : `${WEEKDAYS[next.day].cn}第一档`));
    if (hasKnownTime(item)) els.nextUp.append(el('strong', 'next-up-time', normalizeTime(item.time)));
    const titleNode = el('span', 'next-up-title', title);
    els.nextUp.append(titleNode);
    if (next.kind === 'today' && hasKnownTime(item)) {
      const remain = timeToMinutes(item.time) - jstMinutesNow();
      const countdown = el('span', 'next-up-count', formatCountdown(remain));
      countdown.dataset.countdown = '1';
      countdown.dataset.minutes = String(timeToMinutes(item.time));
      els.nextUp.append(countdown);
    } else if (next.kind === 'tomorrow') {
      els.nextUp.append(el('span', 'next-up-count', '明天放送'));
    }
    const link = bangumiUrl(item);
    if (link) {
      const anchor = el('a', 'next-up-link', 'Bangumi');
      anchor.href = link;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      els.nextUp.append(anchor);
    }
    els.nextUp.hidden = false;
  }

  function renderDayPanel(day, list, today, filtering, nextId) {
    const info = WEEKDAYS[day];
    const panel = el('section', 'day-panel');
    panel.dataset.day = String(day);
    panel.id = `day-panel-${day}`;
    if (day === state.activeDay) panel.classList.add('is-active');

    const head = el('div', 'day-panel-head');
    head.append(el('h3', '', `${info.cn} · ${info.jp}`), el('span', '', `${list.length} 部`));
    panel.append(head);

    if (list.length === 0) {
      panel.append(el('p', 'day-empty', filtering ? '这一天暂无符合条件的放送' : '这一天暂无放送'));
      return panel;
    }

    const grid = el('div', 'show-grid');
    for (const item of list) {
      const air = isLiveSeason(state.schedule) ? dayAirState(item, day, today) : { aired: false, next: false };
      const isNext = nextId !== null && Number(item.subjectId) === nextId && day === today;
      grid.append(createShowCard(item, { aired: air.aired && !isNext, next: isNext }));
    }
    panel.append(grid);
    return panel;
  }

  function renderTimetable() {
    const schedule = state.schedule;
    if (!schedule) return;
    const items = Array.isArray(schedule.items) ? schedule.items : [];
    if (items.length === 0) {
      els.weekGrid.replaceChildren();
      els.resultCount.textContent = '共 0 部作品';
      showEmpty('zero-items');
      return;
    }

    const filtered = filterItems(items);
    const filtering = isSearching() || state.filter !== 'all';
    const byDay = groupedItems(filtered);
    const today = todayJstWeekday();
    const searching = isSearching();
    const showWeek = searching || state.view === 'week';
    if (!showWeek) state.jumpedDay = false;

    if (!searching && state.view === 'day' && (byDay.get(state.activeDay) || []).length === 0 && filtered.length > 0 && state.filter !== 'all') {
      const first = [1, 2, 3, 4, 5, 6, 7].find((day) => (byDay.get(day) || []).length > 0);
      if (first) state.activeDay = first;
    }

    setResultCount(filtered.length, items.length, filtering);
    renderDayTabs(byDay, today, filtering);

    const live = isLiveSeason(schedule);
    const next = (live && !searching && state.view === 'day' && state.activeDay === today) ? findNextShow(byDay, today) : null;
    const nextId = next && next.kind === 'today' && next.item ? Number(next.item.subjectId) : null;

    els.weekGrid.className = `week-grid${showWeek ? (searching ? ' is-search' : ' is-week') : ''}`;
    const fragment = document.createDocumentFragment();
    for (let day = 1; day <= 7; day += 1) {
      fragment.append(renderDayPanel(day, byDay.get(day), today, filtering, nextId));
    }
    els.weekGrid.replaceChildren(fragment);

    if (searching) {
      els.timetableHeading.textContent = '搜索结果';
    } else if (state.view === 'week') {
      els.timetableHeading.textContent = '整周放送';
    } else {
      const info = WEEKDAYS[state.activeDay];
      els.timetableHeading.textContent = live && state.activeDay === today ? `今天 · ${info.cn}` : `${info.cn}放送`;
    }

    if (filtered.length === 0) {
      showState('no-results');
    } else {
      showState('content');
      renderNextUp();
    }
  }

  function updateViewButtons() {
    for (const button of els.viewButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
    }
  }

  function updateFilterButtons() {
    for (const button of els.filterButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
    }
  }

  function setControlsEnabled(enabled) {
    els.seasonSelect.disabled = !enabled;
    els.searchInput.disabled = !enabled;
    for (const button of els.filterButtons) button.disabled = !enabled;
    for (const button of els.viewButtons) button.disabled = !enabled;
  }

  function syncUrl(season) {
    try {
      const url = new URL(window.location.href);
      if (season) url.searchParams.set('season', season);
      else url.searchParams.delete('season');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch (_) { /* ignore */ }
  }

  function populateSeasonSelect() {
    const fragment = document.createDocumentFragment();
    for (const season of state.seasons) {
      const option = document.createElement('option');
      option.value = season;
      option.textContent = season === state.latest ? `${seasonOptionLabel(season)} · 最新` : seasonOptionLabel(season);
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
    els.dayTabs.replaceChildren();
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
      state.view = 'day';
      updateViewButtons();
      if (!Array.isArray(schedule.items)) schedule.items = [];
      renderOverview(schedule);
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
    if (state.schedule) renderTimetable();
  }

  function clearSearch() {
    els.searchInput.value = '';
    state.query = '';
    els.searchClear.hidden = true;
    if (state.schedule) renderTimetable();
    els.searchInput.focus();
  }

  function resetFilters() {
    els.searchInput.value = '';
    state.query = '';
    state.filter = 'all';
    state.view = 'day';
    state.activeDay = todayJstWeekday();
    els.searchClear.hidden = true;
    updateFilterButtons();
    updateViewButtons();
    if (state.schedule) renderTimetable();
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

  function startStarfield() {
    const canvas = els.starfield;
    if (!canvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const stars = [];
    let width = 0;
    let height = 0;
    let raf = 0;

    function resize() {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
      stars.length = 0;
      const count = Math.min(90, Math.floor((width * height) / 18000));
      for (let i = 0; i < count; i += 1) {
        stars.push({
          x: Math.random() * width,
          y: Math.random() * height,
          r: Math.random() * 1.3 + 0.2,
          a: Math.random() * 0.6 + 0.15,
          s: Math.random() * 0.25 + 0.05,
        });
      }
    }

    function tick() {
      ctx.clearRect(0, 0, width, height);
      for (const star of stars) {
        star.y += star.s;
        if (star.y > height) star.y = 0;
        ctx.beginPath();
        ctx.fillStyle = `rgba(230, 220, 255, ${star.a})`;
        ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = window.requestAnimationFrame(tick);
    }

    resize();
    tick();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) window.cancelAnimationFrame(raf);
      else tick();
    });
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
        if (state.schedule) renderTimetable();
      });
    }

    for (const button of els.viewButtons) {
      button.addEventListener('click', () => {
        const view = button.dataset.view;
        if (!VIEWS.includes(view) || view === state.view) return;
        state.view = view;
        updateViewButtons();
        if (state.schedule) renderTimetable();
      });
    }

    els.dayTabs.addEventListener('click', (event) => {
      const button = event.target.closest('.day-tab');
      if (!button) return;
      const day = Number(button.dataset.day);
      if (!(day >= 1 && day <= 7)) return;
      state.activeDay = day;
      if (isSearching() || state.view === 'week') {
        state.jumpedDay = true;
        const panel = byId(`day-panel-${day}`);
        if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (state.schedule) {
          const filtering = isSearching() || state.filter !== 'all';
          renderDayTabs(groupedItems(filterItems(state.schedule.items || [])), todayJstWeekday(), filtering);
        }
        return;
      }
      if (state.schedule) renderTimetable();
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
      tabs[index].focus();
      tabs[index].click();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = (event.target && event.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target.isContentEditable) return;
      if (els.searchInput.disabled) return;
      event.preventDefault();
      els.searchInput.focus();
    });

    els.emptyRetry.addEventListener('click', retryLoad);
    els.errorRetry.addEventListener('click', retryLoad);
    els.clearFilters.addEventListener('click', resetFilters);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) updateClock(); });
  }

  updateClock();
  window.setInterval(updateClock, 1000);
  bindEvents();
  startStarfield();
  loadSeasons();
})();
