(() => {
  const { PILLARS, DAILY_CUES, MODULES, PROMPTS, CARDS } = window.GRAVITAS_DATA;
  const STORAGE_KEY = 'gravitas_v1_data';

  function getLocalDateKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addDaysKey(dateKey, days) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + days);
    return getLocalDateKey(dt);
  }

  function formatShortDate(dateKey) {
    if (!dateKey) return '';
    const [y, m, d] = dateKey.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, m => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          daily: p.daily || {},
          modChecks: p.modChecks || {},
          modNotes: p.modNotes || {},
          srs: p.srs || {},       // { cardId: { due: 'YYYY-MM-DD', interval: 1, reps: 0 } }
          openMod: p.openMod || 'g01',
          promptIdx: typeof p.promptIdx === 'number' ? p.promptIdx : 0
        };
      }
    } catch (e) {}
    return { daily: {}, modChecks: {}, modNotes: {}, srs: {}, openMod: 'g01', promptIdx: 0 };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast('Storage full — export backup');
    }
  }

  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const cueIndex = Math.floor(now.getTime() / (1000 * 60 * 60 * 24)) % DAILY_CUES.length;

  let state = loadState();
  let activeTab = 'daily';
  let activePillar = 'all';
  let revPillar = 'All';
  let cardRevealed = false;
  let currentCardId = null;

  function getTodayDaily() {
    if (!state.daily[todayKey]) {
      state.daily[todayKey] = {
        speakDone: false,
        noFillers: false,
        downTone: false,
        clearStruct: false,
        readDone: false,
        postureCue: false,
        reviseDone: false,
        macroBrief: ''
      };
    }
    return state.daily[todayKey];
  }

  function getDueCards(filterPillar = 'All') {
    return CARDS.filter(c => {
      if (filterPillar !== 'All' && c.pillar !== filterPillar) return false;
      const rec = state.srs[c.id];
      if (!rec) return true; // unseen card is due
      return rec.due <= todayKey;
    });
  }

  function getMasteredCount() {
    return CARDS.filter(c => (state.srs[c.id]?.interval || 0) >= 7).length;
  }

  function getDailyStreak() {
    let streak = 0;
    let checkKey = todayKey;
    const isDayActive = (k) => {
      const d = state.daily[k];
      if (!d) return false;
      return d.speakDone || d.readDone || d.reviseDone || d.postureCue;
    };
    if (!isDayActive(checkKey)) {
      checkKey = addDaysKey(todayKey, -1);
    }
    while (isDayActive(checkKey)) {
      streak++;
      checkKey = addDaysKey(checkKey, -1);
    }
    return streak;
  }

  function getModuleStats(mod) {
    const total = mod.points.length + 1; // points + practical drill
    let done = 0;
    mod.points.forEach((_, i) => { if (state.modChecks[`${mod.id}_p${i}`]) done++; });
    if (state.modChecks[`${mod.id}_d`]) done++;
    return { done, total, complete: done === total };
  }

  // Toast
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // --- Speaking / Reading Timer (Timestamp-based) ---
  let timer = { active: false, paused: false, endAt: 0, remainingMs: 0, label: 'Speaking Drill', id: null };

  function beepDone() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const tone = (freq, start, dur) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.14, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
      };
      const t = ctx.currentTime;
      tone(880, t, 0.16);
      tone(1174, t + 0.18, 0.24);
    } catch (e) {}
    if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
  }

  function formatMMSS(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateTimerUI() {
    const bar = document.getElementById('timerBar');
    const clock = document.getElementById('timerClock');
    const label = document.getElementById('timerLabel');
    const toggle = document.getElementById('timerToggle');

    if (!timer.active) {
      bar.classList.remove('visible', 'finished');
      return;
    }
    bar.classList.add('visible');
    const rem = timer.paused ? timer.remainingMs : Math.max(0, timer.endAt - Date.now());
    clock.textContent = formatMMSS(rem);
    label.textContent = rem <= 0 ? 'Time — wrap your closing line' : timer.label;
    toggle.textContent = timer.paused ? 'Resume' : 'Pause';

    if (rem <= 0 && !bar.classList.contains('finished')) {
      bar.classList.add('finished');
      clearInterval(timer.id);
      timer.id = null;
      beepDone();
    } else if (rem > 0) {
      bar.classList.remove('finished');
    }
  }

  function startTimer(seconds, label = 'Speaking Drill') {
    clearInterval(timer.id);
    timer = {
      active: true,
      paused: false,
      endAt: Date.now() + seconds * 1000,
      remainingMs: seconds * 1000,
      label,
      id: setInterval(updateTimerUI, 200)
    };
    updateTimerUI();
  }

  function adjustTimer(deltaSec) {
    if (!timer.active) return;
    if (timer.paused) {
      timer.remainingMs = Math.max(0, timer.remainingMs + deltaSec * 1000);
    } else {
      const rem = Math.max(0, timer.endAt - Date.now()) + deltaSec * 1000;
      timer.endAt = Date.now() + Math.max(0, rem);
      if (rem > 0 && !timer.id) timer.id = setInterval(updateTimerUI, 200);
    }
    updateTimerUI();
  }

  function toggleTimer() {
    if (!timer.active) return;
    if (timer.paused) {
      timer.paused = false;
      timer.endAt = Date.now() + timer.remainingMs;
      timer.id = setInterval(updateTimerUI, 200);
    } else {
      timer.remainingMs = Math.max(0, timer.endAt - Date.now());
      timer.paused = true;
      clearInterval(timer.id);
      timer.id = null;
    }
    updateTimerUI();
  }

  function stopTimer() {
    clearInterval(timer.id);
    timer.active = false;
    timer.id = null;
    updateTimerUI();
  }

  document.getElementById('quickSpeakBtn').addEventListener('click', () => startTimer(90, '90s Impromptu Drill'));
  document.getElementById('timerMinus').addEventListener('click', () => adjustTimer(-15));
  document.getElementById('timerPlus').addEventListener('click', () => adjustTimer(15));
  document.getElementById('timerToggle').addEventListener('click', toggleTimer);
  document.getElementById('timerClose').addEventListener('click', stopTimer);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer.active) updateTimerUI(); });

  // Header & Tabs
  document.getElementById('todayDateLabel').textContent = now.toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric'
  });

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderMain();
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
  });

  const checkSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

  // --- TAB 1: DAILY RITUAL ---
  function renderDailyView() {
    const d = getTodayDaily();
    const dueCount = getDueCards('All').length;
    const streak = getDailyStreak();
    const modsDone = MODULES.filter(m => getModuleStats(m).complete).length;

    const ritualDone = [d.speakDone, d.readDone, d.postureCue, d.reviseDone].filter(Boolean).length;
    const pct = Math.round((ritualDone / 4) * 100);
    const prompt = PROMPTS[state.promptIdx % PROMPTS.length];

    // Recent saved 3-sentence macro briefs
    const briefDates = Object.keys(state.daily)
      .filter(k => state.daily[k]?.macroBrief?.trim())
      .sort().reverse().slice(0, 5);
    const briefsHtml = briefDates.length === 0
      ? '<div class="mod-meta">Write your first 3-sentence geopolitics/macro brief above to build sharp recall.</div>'
      : briefDates.map(k => `
          <div style="padding:8px 0;border-top:1px solid var(--border-subtle);">
            <div style="font-size:11.5px;font-weight:700;color:var(--gold-text);">${formatShortDate(k)}</div>
            <div style="font-size:13px;color:var(--text-secondary);margin-top:2px;white-space:pre-line;">${escapeHtml(state.daily[k].macroBrief)}</div>
          </div>
        `).join('');

    return `
      <section class="hero-card">
        <div class="hero-top">
          <h2 class="hero-title">Daily 25-Min Sharpening</h2>
          <span class="badge b-gold">High-Level Habit</span>
        </div>
        <p class="hero-sub">Build vocal command, executive clarity, and global sharpness without eating into coding or gym hours.</p>
        <div class="stat-grid">
          <div class="stat-box">
            <div class="stat-val">${streak}d</div>
            <div class="stat-lbl">Active Streak</div>
          </div>
          <div class="stat-box">
            <div class="stat-val">${dueCount}</div>
            <div class="stat-lbl">Cards Due</div>
          </div>
          <div class="stat-box">
            <div class="stat-val">${modsDone}/${MODULES.length}</div>
            <div class="stat-lbl">Modules Done</div>
          </div>
        </div>
        <div class="progress-wrap">
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="progress-label">${ritualDone} / 4 today</div>
        </div>
      </section>

      <div class="section-label"><span>Today’s Presence Cue</span><span>Carry All Day</span></div>
      <div class="cue-banner">${escapeHtml(DAILY_CUES[cueIndex])}</div>

      <div class="section-label"><span>Daily 4-Step Checklist</span><span>~25 Mins Total</span></div>
      <article class="card ${ritualDone === 4 ? 'completed-card' : ''}">
        <div class="check-item ${d.speakDone ? 'done-item' : ''}">
          <button type="button" class="check-btn daily-chk ${d.speakDone ? 'checked' : ''}" data-field="speakDone">${checkSvg}</button>
          <div>
            <div class="item-text"><strong>1. 2-Min Impromptu Speaking Drill</strong></div>
            <div class="item-sub">Answer the prompt below out loud using PREP or BLUF. No filler words.</div>
          </div>
        </div>

        <div class="check-item ${d.readDone ? 'done-item' : ''}">
          <button type="button" class="check-btn daily-chk ${d.readDone ? 'checked' : ''}" data-field="readDone">${checkSvg}</button>
          <div>
            <div class="item-text"><strong>2. 10-Min World / Macro / Finance Brief</strong></div>
            <div class="item-sub">Read 1 serious analysis (Geopolitics, Gulf/India economy, or Tech) and write the 3-line summary below.</div>
          </div>
        </div>

        <div class="check-item ${d.reviseDone ? 'done-item' : ''}">
          <button type="button" class="check-btn daily-chk ${d.reviseDone ? 'checked' : ''}" data-field="reviseDone">${checkSvg}</button>
          <div>
            <div class="item-text"><strong>3. 5-Min Active Recall Revision</strong> (${dueCount} due)</div>
            <div class="item-sub">Flip 5–10 cards in the Revise tab so frameworks &amp; geopolitics become automatic.</div>
          </div>
        </div>

        <div class="check-item ${d.postureCue ? 'done-item' : ''}">
          <button type="button" class="check-btn daily-chk ${d.postureCue ? 'checked' : ''}" data-field="postureCue">${checkSvg}</button>
          <div>
            <div class="item-text"><strong>4. Composure, Voice &amp; Grooming Check</strong></div>
            <div class="item-sub">2-second pause before replying, calm downward vocal tone, tall posture, clean grooming.</div>
          </div>
        </div>
      </article>

      <div class="section-label"><span>Live Impromptu Speaking Drill</span><span>Mirror / Walk Practice</span></div>
      <article class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span class="badge b-blue">${escapeHtml(prompt.cat)}</span>
          <button type="button" class="secondary-btn" id="nextPromptBtn" style="height:30px;font-size:12px;">Shuffle Prompt ↻</button>
        </div>
        <div class="prompt-box">
          <div class="prompt-q">“${escapeHtml(prompt.q)}”</div>
          <div class="prompt-hint"><strong>Coach Hint:</strong> ${escapeHtml(prompt.hint)}</div>
        </div>
        <div class="btn-row" style="margin-bottom:10px;">
          <button type="button" class="primary-btn start-speak-btn" data-sec="60">Start 60s</button>
          <button type="button" class="secondary-btn start-speak-btn" data-sec="90">Start 90s</button>
          <button type="button" class="secondary-btn start-speak-btn" data-sec="120">Start 2m</button>
        </div>
        <div class="mod-meta" style="margin-bottom:6px;">Self-audit after speaking:</div>
        <div class="btn-row">
          <button type="button" class="phase-pill self-audit-btn ${d.noFillers ? 'active' : ''}" data-field="noFillers">${d.noFillers ? '✓ ' : ''}Zero Fillers</button>
          <button type="button" class="phase-pill self-audit-btn ${d.downTone ? 'active' : ''}" data-field="downTone">${d.downTone ? '✓ ' : ''}Calm Tone</button>
          <button type="button" class="phase-pill self-audit-btn ${d.clearStruct ? 'active' : ''}" data-field="clearStruct">${d.clearStruct ? '✓ ' : ''}BLUF / PREP</button>
        </div>
      </article>

      <div class="section-label"><span>Today’s 3-Line World / Macro Brief</span><span>Active Thinking</span></div>
      <article class="card">
        <div class="mod-meta">Format: 1) What happened · 2) Underlying interest · 3) Who wins/loses</div>
        <textarea class="notes-area" id="macroBriefInp" placeholder="1. Event:
2. Real driver:
3. Second-order impact:">${escapeHtml(d.macroBrief || '')}</textarea>
      </article>

      <div class="section-label"><span>Recent World Briefs Log</span></div>
      <article class="card">${briefsHtml}</article>
    `;
  }

  // --- TAB 2: 24 SELF-PACED MODULES ---
  function renderModulesView() {
    let totalItems = 0, doneItems = 0, completedMods = 0;
    MODULES.forEach(m => {
      const s = getModuleStats(m);
      totalItems += s.total;
      doneItems += s.done;
      if (s.complete) completedMods++;
    });
    const pct = totalItems ? Math.round((doneItems / totalItems) * 100) : 0;

    let html = `
      <section class="hero-card">
        <div class="hero-top">
          <h2 class="hero-title">24 High-Level Modules</h2>
          <span class="badge b-gold">Self-Paced</span>
        </div>
        <p class="hero-sub">Read 1 module every 2–3 days, do the real-world drill, and lock it in with the Revise deck.</p>
        <div class="progress-wrap">
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="progress-label">${completedMods}/${MODULES.length} modules (${pct}%)</div>
        </div>
      </section>

      <div class="phase-strip">
        ${PILLARS.map(p => `<button type="button" class="phase-pill ${activePillar === p.id ? 'active' : ''}" data-pillar="${p.id}">${p.label}</button>`).join('')}
      </div>
    `;

    const list = activePillar === 'all' ? MODULES : MODULES.filter(m => m.pillar === activePillar);

    list.forEach(mod => {
      const st = getModuleStats(mod);
      const isOpen = state.openMod === mod.id;

      const ptsHtml = mod.points.map((pt, idx) => {
        const key = `${mod.id}_p${idx}`;
        const checked = !!state.modChecks[key];
        return `
          <div class="check-item ${checked ? 'done-item' : ''}">
            <button type="button" class="check-btn mod-chk ${checked ? 'checked' : ''}" data-key="${key}">${checkSvg}</button>
            <div class="item-text">${escapeHtml(pt)}</div>
          </div>
        `;
      }).join('');

      const dKey = `${mod.id}_d`;
      const dDone = !!state.modChecks[dKey];

      html += `
        <article class="card ${st.complete ? 'completed-card' : ''}">
          <div class="mod-header" data-toggle="${mod.id}">
            <div>
              <div class="mod-num">Module ${String(mod.num).padStart(2, '0')}</div>
              <h3 class="mod-title">${escapeHtml(mod.title)}</h3>
              <div class="mod-meta">${escapeHtml(mod.goal)}</div>
              <div class="badge-row">
                <span class="badge ${mod.bclass}">${escapeHtml(mod.badge)}</span>
                ${st.complete ? '<span class="badge b-green">Mastered</span>' : ''}
              </div>
            </div>
            <div class="mod-right">
              <div class="mod-count">${st.done}/${st.total}</div>
              <span style="font-size:12px;color:var(--text-muted)">${isOpen ? '▲' : '▼'}</span>
            </div>
          </div>

          <div class="mod-body ${isOpen ? 'open' : ''}">
            <div class="sub-head">Core Principles</div>
            ${ptsHtml}

            <div class="sub-head">Real-World Practice Drill</div>
            <div class="check-item ${dDone ? 'done-item' : ''}">
              <button type="button" class="check-btn mod-chk ${dDone ? 'checked' : ''}" data-key="${dKey}">${checkSvg}</button>
              <div class="item-text"><strong>Action:</strong> ${escapeHtml(mod.drill)}</div>
            </div>

            <div class="cue-banner" style="margin-top:10px;"><strong>High-Level Rule:</strong> ${escapeHtml(mod.rule)}</div>

            <div class="sub-head">Personal Notes / Examples</div>
            <textarea class="notes-area mod-note" data-mod="${mod.id}" placeholder="Save your own stories, numbers, or phrases here...">${escapeHtml(state.modNotes[mod.id] || '')}</textarea>
          </div>
        </article>
      `;
    });

    return html;
  }

  // --- TAB 3: SPACED-REPETITION REVISION DECK ---
  function renderReviseView() {
    const revCategories = ['All', 'Speaking', 'Presentations', 'Negotiation', 'Geopolitics', 'Business', 'Character'];
    const dueCards = getDueCards(revPillar);
    const totalDueAll = getDueCards('All').length;
    const mastered = getMasteredCount();

    // Pick current card stably
    let card = dueCards.find(c => c.id === currentCardId) || dueCards[0] || null;
    currentCardId = card ? card.id : null;

    let cardSection = '';
    if (!card) {
      cardSection = `
        <article class="card completed-card" style="text-align:center;padding:28px 16px;">
          <h3 class="mod-title">All caught up${revPillar !== 'All' ? ' in ' + revPillar : ''}!</h3>
          <p class="hero-sub" style="margin:6px 0 14px;">Every card is scheduled for its next optimal spaced-repetition interval. Come back tomorrow—or review a random card for extra polish.</p>
          <button type="button" class="secondary-btn" id="practiceRandomCardBtn">Practice Random Card Anyway</button>
        </article>
      `;
    } else {
      const rec = state.srs[card.id] || { interval: 0, reps: 0 };
      const goodDays = rec.interval >= 3 ? Math.min(21, Math.round(rec.interval * 2)) : 3;
      const easyDays = rec.interval >= 7 ? Math.min(30, Math.round(rec.interval * 2.5)) : 7;

      cardSection = `
        <div class="flashcard">
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span class="badge b-gold">${escapeHtml(card.pillar)}</span>
              <span class="mod-meta">${dueCards.length} left in queue</span>
            </div>
            <div class="fc-q">${escapeHtml(card.q)}</div>
            ${cardRevealed ? `<div class="fc-ans">${escapeHtml(card.a)}</div>` : ''}
          </div>

          ${!cardRevealed ? `
            <button type="button" class="primary-btn" id="revealCardBtn" style="width:100%;margin-top:16px;">Say Answer Aloud → Reveal</button>
          ` : `
            <div>
              <div class="mod-meta" style="margin-top:12px;">How cleanly did you recall it?</div>
              <div class="srs-grid">
                <button type="button" class="srs-btn srs-again" data-rate="again">Again<span>Today</span></button>
                <button type="button" class="srs-btn srs-hard" data-rate="hard">Hard<span>1 day</span></button>
                <button type="button" class="srs-btn srs-good" data-rate="good">Good<span>${goodDays}d</span></button>
                <button type="button" class="srs-btn srs-easy" data-rate="easy">Easy<span>${easyDays}d</span></button>
              </div>
            </div>
          `}
        </div>
      `;
    }

    return `
      <section class="hero-card">
        <div class="hero-top">
          <h2 class="hero-title">Active-Recall Revision</h2>
          <span class="badge b-green">${mastered}/${CARDS.length} Solid</span>
        </div>
        <p class="hero-sub">Answer aloud in 1–2 crisp sentences before revealing. Spaced repetition brings back weak concepts automatically.</p>
        <div class="stat-grid">
          <div class="stat-box">
            <div class="stat-val">${totalDueAll}</div>
            <div class="stat-lbl">Due Today</div>
          </div>
          <div class="stat-box">
            <div class="stat-val">${mastered}</div>
            <div class="stat-lbl">Mastered (7d+)</div>
          </div>
          <div class="stat-box">
            <div class="stat-val">${CARDS.length}</div>
            <div class="stat-lbl">Total Cards</div>
          </div>
        </div>
      </section>

      <div class="phase-strip">
        ${revCategories.map(cat => `<button type="button" class="phase-pill rev-cat-pill ${revPillar === cat ? 'active' : ''}" data-rcat="${cat}">${cat}</button>`).join('')}
      </div>

      ${cardSection}
    `;
  }

  function renderMain() {
    const main = document.getElementById('appMain');
    if (activeTab === 'daily') {
      main.innerHTML = renderDailyView();
      bindDailyEvents();
    } else if (activeTab === 'modules') {
      main.innerHTML = renderModulesView();
      bindModulesEvents();
    } else {
      main.innerHTML = renderReviseView();
      bindReviseEvents();
    }
  }

  function bindDailyEvents() {
    const d = getTodayDaily();

    document.querySelectorAll('.daily-chk').forEach(btn => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.field;
        d[f] = !d[f];
        saveState();
        renderMain();
      });
    });

    document.querySelectorAll('.self-audit-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.field;
        d[f] = !d[f];
        if (d.noFillers && d.downTone && d.clearStruct) d.speakDone = true;
        saveState();
        renderMain();
      });
    });

    document.getElementById('nextPromptBtn')?.addEventListener('click', () => {
      state.promptIdx = (state.promptIdx + 1) % PROMPTS.length;
      saveState();
      renderMain();
    });

    document.querySelectorAll('.start-speak-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const sec = parseInt(btn.dataset.sec, 10);
        startTimer(sec, `Speaking Drill (${sec}s)`);
      });
    });

    const ta = document.getElementById('macroBriefInp');
    if (ta) {
      ta.addEventListener('input', () => {
        d.macroBrief = ta.value;
        saveState();
      });
    }
  }

  function bindModulesEvents() {
    document.querySelectorAll('.phase-pill[data-pillar]').forEach(btn => {
      btn.addEventListener('click', () => {
        activePillar = btn.dataset.pillar;
        renderMain();
      });
    });

    document.querySelectorAll('.mod-header').forEach(hdr => {
      hdr.addEventListener('click', () => {
        const id = hdr.dataset.toggle;
        state.openMod = state.openMod === id ? null : id;
        saveState();
        renderMain();
      });
    });

    document.querySelectorAll('.mod-chk').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const k = btn.dataset.key;
        state.modChecks[k] = !state.modChecks[k];
        saveState();
        renderMain();
      });
    });

    document.querySelectorAll('.mod-note').forEach(ta => {
      ta.addEventListener('input', () => {
        state.modNotes[ta.dataset.mod] = ta.value;
        saveState();
      });
    });
  }

  function bindReviseEvents() {
    document.querySelectorAll('.rev-cat-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        revPillar = btn.dataset.rcat;
        cardRevealed = false;
        currentCardId = null;
        renderMain();
      });
    });

    document.getElementById('revealCardBtn')?.addEventListener('click', () => {
      cardRevealed = true;
      renderMain();
    });

    document.querySelectorAll('.srs-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!currentCardId) return;
        const rate = btn.dataset.rate;
        const prev = state.srs[currentCardId] || { interval: 0, reps: 0 };
        let nextInterval = 1;
        let nextDue = todayKey;

        if (rate === 'again') {
          nextInterval = 0;
          nextDue = todayKey;
        } else if (rate === 'hard') {
          nextInterval = 1;
          nextDue = addDaysKey(todayKey, 1);
        } else if (rate === 'good') {
          nextInterval = prev.interval >= 3 ? Math.min(21, Math.round(prev.interval * 2)) : 3;
          nextDue = addDaysKey(todayKey, nextInterval);
        } else if (rate === 'easy') {
          nextInterval = prev.interval >= 7 ? Math.min(30, Math.round(prev.interval * 2.5)) : 7;
          nextDue = addDaysKey(todayKey, nextInterval);
        }

        state.srs[currentCardId] = { due: nextDue, interval: nextInterval, reps: prev.reps + 1 };

        // Auto-mark daily revision complete once they review cards
        const d = getTodayDaily();
        if (rate !== 'again') d.reviseDone = true;

        saveState();
        cardRevealed = false;

        // If 'again', cycle to another due card so it doesn't freeze on same card when >1 exist
        const remaining = getDueCards(revPillar);
        if (rate === 'again' && remaining.length > 1) {
          const others = remaining.filter(c => c.id !== currentCardId);
          currentCardId = others[0].id;
        } else {
          currentCardId = null;
        }
        renderMain();
      });
    });

    document.getElementById('practiceRandomCardBtn')?.addEventListener('click', () => {
      const pool = revPillar === 'All' ? CARDS : CARDS.filter(c => c.pillar === revPillar);
      if (!pool.length) return;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      state.srs[pick.id] = { ...(state.srs[pick.id] || { interval: 1, reps: 0 }), due: todayKey };
      saveState();
      currentCardId = pick.id;
      cardRevealed = false;
      renderMain();
    });
  }

  // --- Settings Modal ---
  const modal = document.getElementById('settingsModal');
  const openModal = () => modal.classList.add('open');
  const closeModal = () => modal.classList.remove('open');

  document.getElementById('settingsBtn').addEventListener('click', openModal);
  document.getElementById('closeSettingsBtn').addEventListener('click', closeModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });

  document.querySelectorAll('.preset-timer-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      startTimer(parseInt(btn.dataset.sec, 10), btn.dataset.label);
      closeModal();
    });
  });

  document.getElementById('exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gravitas-backup-${todayKey}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup downloaded');
  });

  document.getElementById('copyBackupBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state));
      showToast('Backup JSON copied');
    } catch (e) {
      showToast('Use Download Backup instead');
    }
  });

  const fileInp = document.getElementById('importFileInput');
  document.getElementById('importTriggerBtn').addEventListener('click', () => fileInp.click());
  fileInp.addEventListener('change', () => {
    const file = fileInp.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed || typeof parsed !== 'object' || !parsed.daily) throw new Error('Invalid');
        state = {
          daily: parsed.daily || {},
          modChecks: parsed.modChecks || {},
          modNotes: parsed.modNotes || {},
          srs: parsed.srs || {},
          openMod: parsed.openMod || 'g01',
          promptIdx: typeof parsed.promptIdx === 'number' ? parsed.promptIdx : 0
        };
        saveState();
        renderMain();
        showToast('Backup restored');
      } catch (err) {
        showToast('Invalid backup file');
      }
      fileInp.value = '';
    };
    reader.readAsText(file);
  });

  document.getElementById('resetDataBtn').addEventListener('click', () => {
    if (confirm('Erase all saved Gravitas streaks, notes, and spaced-repetition history?')) {
      localStorage.removeItem(STORAGE_KEY);
      state = { daily: {}, modChecks: {}, modNotes: {}, srs: {}, openMod: 'g01', promptIdx: 0 };
      cardRevealed = false;
      currentCardId = null;
      renderMain();
      closeModal();
      showToast('All data cleared');
    }
  });

  renderMain();
})();
