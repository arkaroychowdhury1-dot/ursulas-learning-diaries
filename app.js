/* ==========================================================================
   Ursula's Learning Diaries — Interactive Bilingual Folklore Learning App
   ========================================================================== */

(function () {
  "use strict";

  const DATA = window.FOLKLORE_DATA;
  const STORAGE_KEY = "maerchen_tales_state_v1";

  const DEFAULT_STATE = {
    direction: "both",       // "both" | "learn-de" | "learn-en"
    readerMode: "side",      // "side" | "interlinear" | "de" | "en"
    speechRate: 0.9,
    originFilter: "all",
    levelFilter: "all",
    savedWords: [
      "bremen-wald",
      "rr-maedchen",
      "bs-wolken",
      "tp-holz",
      "rh-bruecke",
      "fp-versprechen"
    ],
    masteredWords: [],
    completedStories: [],
    quizScores: {}
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_STATE };
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_STATE,
        ...parsed,
        savedWords: Array.isArray(parsed.savedWords) ? parsed.savedWords : [...DEFAULT_STATE.savedWords],
        masteredWords: Array.isArray(parsed.masteredWords) ? parsed.masteredWords : [],
        completedStories: Array.isArray(parsed.completedStories) ? parsed.completedStories : [],
        quizScores: parsed.quizScores && typeof parsed.quizScores === "object" ? parsed.quizScores : {}
      };
    } catch {
      return { ...DEFAULT_STATE };
    }
  }

  let state = loadState();
  let currentView = "library";
  let currentStoryId = null;
  let revealedSentences = new Set();
  let quizAnswers = {};
  let activePopoverWordId = null;

  // Narration state
  let narration = {
    active: false,
    langMode: "de", // "de" | "en" | "both"
    index: -1,
    stepInBoth: 0,
    token: 0
  };

  // Flashcards state
  let fc = {
    deckFilter: "saved", // "saved" | "all" | "articles" | story.id
    frontLang: "de",     // "de" | "en"
    index: 0,
    flipped: false
  };

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage errors (private mode, etc.)
    }
  }

  /* ---------- Utilities ---------- */
  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function getAllVocab() {
    const list = [];
    for (const story of DATA.stories) {
      for (const word of story.vocabulary) {
        list.push({ ...word, storyId: story.id, storyTitleEn: story.titleEn, storyTitleDe: story.titleDe });
      }
    }
    return list;
  }

  function findVocabById(id) {
    for (const story of DATA.stories) {
      const found = story.vocabulary.find((w) => w.id === id);
      if (found) return { ...found, storyId: story.id, storyTitleEn: story.titleEn, storyTitleDe: story.titleDe };
    }
    return null;
  }

  function showToast(message) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.hidden = true;
    }, 2400);
  }

  function speakerSvg() {
    return '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M9.5 4.2 5.7 7.5H3.5A1 1 0 0 0 2.5 8.5v3a1 1 0 0 0 1 1h2.2l3.8 3.3a.8.8 0 0 0 1.3-.6V4.8a.8.8 0 0 0-1.3-.6ZM13.5 6.8a.75.75 0 0 1 1.06 0 4.5 4.5 0 0 1 0 6.4.75.75 0 1 1-1.06-1.06 3 3 0 0 0 0-4.28.75.75 0 0 1 0-1.06Z"/></svg>';
  }

  function updateSavedBadge() {
    const badge = document.getElementById("savedCountBadge");
    if (badge) badge.textContent = String(state.savedWords.length);
  }

  /* ---------- Speech Synthesis ---------- */
  let cachedVoices = [];
  function refreshVoices() {
    if ("speechSynthesis" in window) {
      cachedVoices = window.speechSynthesis.getVoices() || [];
    }
  }
  refreshVoices();
  if ("speechSynthesis" in window && typeof window.speechSynthesis.onvoiceschanged !== "undefined") {
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }

  function pickVoice(lang) {
    if (!cachedVoices.length) refreshVoices();
    const target = lang === "de" ? "de" : "en";
    const preferred = lang === "de"
      ? ["de-DE", "de-AT", "de-CH"]
      : ["en-GB", "en-US", "en-AU"];
    for (const code of preferred) {
      const exact = cachedVoices.find((v) => v.lang && v.lang.toLowerCase() === code.toLowerCase());
      if (exact) return exact;
    }
    return cachedVoices.find((v) => v.lang && v.lang.toLowerCase().startsWith(target)) || null;
  }

  function speakText(text, lang, onEnd) {
    if (!("speechSynthesis" in window)) {
      showToast("Speech audio is not supported in this browser.");
      if (onEnd) onEnd();
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang === "de" ? "de-DE" : "en-GB";
    utter.rate = Number(state.speechRate) || 0.9;
    const voice = pickVoice(lang);
    if (voice) utter.voice = voice;
    if (onEnd) {
      utter.onend = onEnd;
      utter.onerror = onEnd;
    }
    window.speechSynthesis.speak(utter);
  }

  function stopNarration() {
    narration.active = false;
    narration.index = -1;
    narration.token += 1;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    document.querySelectorAll(".sentence-row.speaking").forEach((el) => el.classList.remove("speaking"));
    updateNarratorButtons();
  }

  function updateNarratorButtons() {
    document.querySelectorAll("[data-narrate]").forEach((btn) => {
      const mode = btn.getAttribute("data-narrate");
      const isThis = narration.active && narration.langMode === mode;
      btn.classList.toggle("playing", isThis);
      if (isThis) {
        btn.textContent = "■ Stop";
      } else if (mode === "de") {
        btn.textContent = "▶ Read DE";
      } else if (mode === "en") {
        btn.textContent = "▶ Read EN";
      } else {
        btn.textContent = "▶ Both";
      }
    });
  }

  function highlightSpeakingRow(idx) {
    document.querySelectorAll(".sentence-row.speaking").forEach((el) => el.classList.remove("speaking"));
    const row = document.querySelector(`.sentence-row[data-sentence-idx="${idx}"]`);
    if (row) {
      row.classList.add("speaking");
      row.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function startNarration(mode) {
    const story = DATA.stories.find((s) => s.id === currentStoryId);
    if (!story) return;

    if (narration.active && narration.langMode === mode) {
      stopNarration();
      return;
    }

    stopNarration();
    narration.active = true;
    narration.langMode = mode;
    narration.index = 0;
    narration.stepInBoth = 0;
    const myToken = ++narration.token;
    updateNarratorButtons();

    function next() {
      if (!narration.active || narration.token !== myToken) return;
      if (narration.index >= story.sentences.length) {
        stopNarration();
        showToast("Finished reading the story!");
        return;
      }
      const pair = story.sentences[narration.index];
      highlightSpeakingRow(narration.index);

      if (mode === "de") {
        speakText(pair.de, "de", () => {
          if (narration.token !== myToken) return;
          narration.index += 1;
          setTimeout(next, 260);
        });
      } else if (mode === "en") {
        speakText(pair.en, "en", () => {
          if (narration.token !== myToken) return;
          narration.index += 1;
          setTimeout(next, 260);
        });
      } else {
        const firstLang = state.direction === "learn-en" ? "en" : "de";
        const secondLang = firstLang === "de" ? "en" : "de";
        const lang = narration.stepInBoth === 0 ? firstLang : secondLang;
        speakText(pair[lang], lang, () => {
          if (narration.token !== myToken) return;
          if (narration.stepInBoth === 0) {
            narration.stepInBoth = 1;
            setTimeout(next, 220);
          } else {
            narration.stepInBoth = 0;
            narration.index += 1;
            setTimeout(next, 360);
          }
        });
      }
    }

    next();
  }

  /* ---------- Safe Vocabulary Token Highlighting ---------- */
  function highlightVocabInSentence(text, vocabList, lang) {
    const pairs = [];
    for (const word of vocabList) {
      const forms = lang === "de" ? word.matchDe : word.matchEn;
      for (const form of forms || []) {
        if (form) pairs.push({ form, word });
      }
    }
    if (!pairs.length) return escapeHtml(text);

    // Sort longest first so compound forms match cleanly
    pairs.sort((a, b) => b.form.length - a.form.length);

    // Deduplicate identical forms
    const map = new Map();
    for (const p of pairs) {
      const key = p.form.toLowerCase();
      if (!map.has(key)) map.set(key, p.word);
    }
    const pattern = Array.from(map.keys()).map(escapeRegex).join("|");
    // Unicode letter boundary check so ä, ö, ü, ß work properly
    const regex = new RegExp(`(?<![\\p{L}])(${pattern})(?![\\p{L}])`, "giu");

    let out = "";
    let lastIndex = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      out += escapeHtml(text.slice(lastIndex, match.index));
      const matched = match[0];
      const word = map.get(matched.toLowerCase());
      if (word) {
        const genderClass = lang === "de" && word.article ? ` gender-${word.article}` : "";
        out += `<button type="button" class="vocab-word${genderClass}" data-word-id="${escapeHtml(word.id)}" data-word-lang="${lang}">${escapeHtml(matched)}</button>`;
      } else {
        out += escapeHtml(matched);
      }
      lastIndex = regex.lastIndex;
    }
    out += escapeHtml(text.slice(lastIndex));
    return out;
  }

  /* ---------- Word Popover ---------- */
  function openWordPopover(wordId, anchorEl) {
    const word = findVocabById(wordId);
    if (!word) return;
    activePopoverWordId = wordId;

    const pop = document.getElementById("wordPopover");
    const artEl = document.getElementById("popoverArticle");
    const wordEl = document.getElementById("popoverWord");
    const posEl = document.getElementById("popoverPos");
    const transEl = document.getElementById("popoverTranslation");
    const pronDeEl = document.getElementById("popoverPronDe");
    const pronEnEl = document.getElementById("popoverPronEn");
    const exDeEl = document.getElementById("popoverExampleDe");
    const exEnEl = document.getElementById("popoverExampleEn");
    const saveBtn = document.getElementById("popoverSaveBtn");

    if (word.article) {
      artEl.textContent = word.article;
      artEl.className = `article-pill article-${word.article}`;
      artEl.hidden = false;
    } else {
      artEl.hidden = true;
    }

    wordEl.textContent = word.de;
    posEl.textContent = word.pos;
    transEl.textContent = word.en;
    pronDeEl.textContent = `/${word.pronDe}/`;
    pronEnEl.textContent = `/${word.pronEn}/`;
    exDeEl.textContent = word.exampleDe;
    exEnEl.textContent = word.exampleEn;

    const isSaved = state.savedWords.includes(wordId);
    saveBtn.textContent = isSaved ? "✓ Saved in Flashcards" : "+ Save to Flashcards";
    saveBtn.classList.toggle("saved", isSaved);

    pop.hidden = false;

    // Position near anchor inside viewport
    if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - popRect.width / 2;
      left = Math.max(12, Math.min(left, window.innerWidth - popRect.width - 12));

      let top = rect.bottom + 8;
      if (top + popRect.height > window.innerHeight - 12) {
        top = Math.max(12, rect.top - popRect.height - 8);
      }
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    }
  }

  function closeWordPopover() {
    const pop = document.getElementById("wordPopover");
    if (pop) pop.hidden = true;
    activePopoverWordId = null;
  }

  function toggleSaveWord(wordId) {
    const idx = state.savedWords.indexOf(wordId);
    let saved;
    if (idx === -1) {
      state.savedWords.push(wordId);
      saved = true;
      showToast("Saved word to Flashcards!");
    } else {
      state.savedWords.splice(idx, 1);
      state.masteredWords = state.masteredWords.filter((id) => id !== wordId);
      saved = false;
      showToast("Removed word from Flashcards.");
    }
    saveState();
    updateSavedBadge();

    // Update popover button if open
    if (activePopoverWordId === wordId) {
      const saveBtn = document.getElementById("popoverSaveBtn");
      if (saveBtn) {
        saveBtn.textContent = saved ? "✓ Saved in Flashcards" : "+ Save to Flashcards";
        saveBtn.classList.toggle("saved", saved);
      }
    }

    // Update any inline vocab list button
    document.querySelectorAll(`.save-mini-btn[data-save-word="${wordId}"]`).forEach((btn) => {
      btn.classList.toggle("saved", saved);
      btn.textContent = saved ? "✓ Saved" : "+ Save";
    });
  }

  /* ---------- Navigation ---------- */
  function switchView(viewName, storyId) {
    closeWordPopover();
    stopNarration();
    currentView = viewName;

    document.querySelectorAll(".view").forEach((el) => {
      el.classList.toggle("active", el.id === `view-${viewName}`);
    });
    document.querySelectorAll(".nav-link").forEach((btn) => {
      const btnView = btn.getAttribute("data-view");
      btn.classList.toggle("active", btnView === viewName || (viewName === "reader" && btnView === "library"));
    });

    if (viewName === "library") {
      renderLibrary();
    } else if (viewName === "reader" && storyId) {
      currentStoryId = storyId;
      revealedSentences = new Set();
      quizAnswers = {};
      renderReader(storyId);
    } else if (viewName === "flashcards") {
      renderFlashcards();
    } else if (viewName === "basics") {
      renderBasics();
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ---------- Library View ---------- */
  function renderLibrary() {
    const progressEl = document.getElementById("libraryProgressCard");
    const totalStories = DATA.stories.length;
    const completed = state.completedStories.length;
    const pct = Math.round((completed / totalStories) * 100);
    const totalWords = getAllVocab().length;

    progressEl.innerHTML = `
      <div class="progress-card-title">
        <span>Your Reading Journey</span>
        <span>${pct}%</span>
      </div>
      <div class="progress-bar-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
        <div class="progress-bar-fill" style="width:${pct}%"></div>
      </div>
      <div class="progress-stats">
        <div class="stat-box">
          <span class="stat-value">${completed}/${totalStories}</span>
          <span class="stat-label">Stories Read</span>
        </div>
        <div class="stat-box">
          <span class="stat-value">${state.savedWords.length}</span>
          <span class="stat-label">Saved Words</span>
        </div>
        <div class="stat-box">
          <span class="stat-value">${state.masteredWords.length}</span>
          <span class="stat-label">Mastered</span>
        </div>
      </div>
      <p style="margin:10px 0 0;font-size:0.78rem;color:var(--ink-faint);text-align:center;">
        ${totalWords} folklore vocabulary words available to collect
      </p>
    `;

    // Sync filter pills
    document.querySelectorAll("#originFilters .pill").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-origin") === state.originFilter);
    });
    document.querySelectorAll("#levelFilters .pill").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-level") === state.levelFilter);
    });

    const filtered = DATA.stories.filter((s) => {
      const originOk = state.originFilter === "all" || s.origin === state.originFilter;
      const levelOk = state.levelFilter === "all" || s.level === state.levelFilter;
      return originOk && levelOk;
    });

    const grid = document.getElementById("storyGrid");
    if (!filtered.length) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <h3>No stories match those filters</h3>
          <p>Try switching back to All Stories or All Levels.</p>
          <button class="btn-secondary" id="resetFiltersBtn" type="button">Reset Filters</button>
        </div>
      `;
      document.getElementById("resetFiltersBtn").addEventListener("click", () => {
        state.originFilter = "all";
        state.levelFilter = "all";
        saveState();
        renderLibrary();
      });
      return;
    }

    grid.innerHTML = filtered.map((story) => {
      const isDone = state.completedStories.includes(story.id);
      const bestQuiz = state.quizScores[story.id];
      const primaryTitle = state.direction === "learn-de" ? story.titleDe : story.titleEn;
      const secondaryTitle = state.direction === "learn-de" ? story.titleEn : story.titleDe;
      const summary = state.direction === "learn-en" ? story.summaryDe : story.summaryEn;
      const originClass = story.origin === "german" ? "badge-german" : "badge-english";
      const initials = story.titleEn.split(" ").slice(0, 2).map((w) => w[0]).join("");

      return `
        <button class="story-card" type="button" data-open-story="${escapeHtml(story.id)}">
          <div class="story-media">
            <img
              src="${escapeHtml(story.image)}"
              alt="${escapeHtml(story.titleEn)} illustration"
              loading="lazy"
              onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'story-fallback-art',textContent:'${escapeHtml(initials)}'}))"
            />
            <div class="story-badges">
              <span class="badge ${originClass}">${escapeHtml(story.originLabel)}</span>
              <span class="badge badge-level">${escapeHtml(story.level)}</span>
            </div>
            ${isDone ? '<span class="story-completed-ribbon">✓ Read</span>' : ""}
          </div>
          <div class="story-body">
            <h2 class="story-title-primary">${escapeHtml(primaryTitle)}</h2>
            <p class="story-title-secondary">${escapeHtml(secondaryTitle)}</p>
            <p class="story-summary">${escapeHtml(summary)}</p>
            <div class="story-meta">
              <span>${story.readMinutes} min · ${story.vocabulary.length} words${bestQuiz !== undefined ? ` · Quiz ${bestQuiz}/${story.quiz.length}` : ""}</span>
              <span class="story-cta">${isDone ? "Re-read →" : "Read →"}</span>
            </div>
          </div>
        </button>
      `;
    }).join("");

    grid.querySelectorAll("[data-open-story]").forEach((card) => {
      card.addEventListener("click", () => {
        switchView("reader", card.getAttribute("data-open-story"));
      });
    });
  }

  /* ---------- Reader View ---------- */
  function renderReader(storyId) {
    const story = DATA.stories.find((s) => s.id === storyId);
    if (!story) return;

    const storyIdx = DATA.stories.findIndex((s) => s.id === storyId);
    const nextStory = DATA.stories[(storyIdx + 1) % DATA.stories.length];
    const isCompleted = state.completedStories.includes(story.id);
    const mode = state.readerMode;
    const container = document.getElementById("readerContainer");

    const originClass = story.origin === "german" ? "badge-german" : "badge-english";

    // Build sentence rows
    const showSideHeader = mode === "side";
    const leftLang = state.direction === "learn-en" ? "de" : "en";
    const rightLang = leftLang === "de" ? "en" : "de";
    const langLabel = { en: "English", de: "Deutsch (German)" };

    const sentencesHtml = story.sentences.map((pair, idx) => {
      const enHtml = highlightVocabInSentence(pair.en, story.vocabulary, "en");
      const deHtml = highlightVocabInSentence(pair.de, story.vocabulary, "de");

      if (mode === "side") {
        const firstHtml = leftLang === "de" ? deHtml : enHtml;
        const secondHtml = rightLang === "de" ? deHtml : enHtml;
        return `
          <div class="sentence-row mode-side" data-sentence-idx="${idx}">
            <div class="sentence-col">
              <span class="sentence-num">${idx + 1}</span>
              <p class="sentence-text">${firstHtml}</p>
              <button class="speak-btn" type="button" data-speak-idx="${idx}" data-speak-lang="${leftLang}" aria-label="Listen in ${leftLang === "de" ? "German" : "English"}">${speakerSvg()}</button>
            </div>
            <div class="sentence-col">
              <p class="sentence-text">${secondHtml}</p>
              <button class="speak-btn" type="button" data-speak-idx="${idx}" data-speak-lang="${rightLang}" aria-label="Listen in ${rightLang === "de" ? "German" : "English"}">${speakerSvg()}</button>
            </div>
          </div>
        `;
      }

      if (mode === "interlinear") {
        const primaryLang = state.direction === "learn-en" ? "en" : "de";
        const secondaryLang = primaryLang === "de" ? "en" : "de";
        const pHtml = primaryLang === "de" ? deHtml : enHtml;
        const sHtml = secondaryLang === "de" ? deHtml : enHtml;
        return `
          <div class="sentence-row mode-interlinear" data-sentence-idx="${idx}">
            <div class="sentence-col">
              <span class="sentence-num">${idx + 1}</span>
              <p class="sentence-text">${pHtml}</p>
              <button class="speak-btn" type="button" data-speak-idx="${idx}" data-speak-lang="${primaryLang}" aria-label="Listen in ${primaryLang === "de" ? "German" : "English"}">${speakerSvg()}</button>
            </div>
            <div class="sentence-col" style="padding-left:28px;">
              <p class="sentence-text lang-secondary">${sHtml}</p>
              <button class="speak-btn" type="button" data-speak-idx="${idx}" data-speak-lang="${secondaryLang}" aria-label="Listen in ${secondaryLang === "de" ? "German" : "English"}">${speakerSvg()}</button>
            </div>
          </div>
        `;
      }

      // Single language mode ("de" or "en") with reveal toggle
      const activeLang = mode;
      const otherLang = mode === "de" ? "en" : "de";
      const activeHtml = activeLang === "de" ? deHtml : enHtml;
      const otherText = pair[otherLang];
      const isRevealed = revealedSentences.has(idx);

      return `
        <div class="sentence-row" data-sentence-idx="${idx}">
          <div class="sentence-col">
            <span class="sentence-num">${idx + 1}</span>
            <p class="sentence-text">${activeHtml}</p>
            <button class="speak-btn" type="button" data-speak-idx="${idx}" data-speak-lang="${activeLang}" aria-label="Listen">${speakerSvg()}</button>
          </div>
          ${isRevealed ? `<div class="single-reveal-box">${escapeHtml(otherText)}</div>` : ""}
          <button class="reveal-toggle-btn" type="button" data-reveal-idx="${idx}">
            ${isRevealed ? "Hide translation" : `Show ${otherLang === "de" ? "German" : "English"} translation`}
          </button>
        </div>
      `;
    }).join("");

    // Vocabulary list
    const vocabHtml = story.vocabulary.map((word) => {
      const saved = state.savedWords.includes(word.id);
      return `
        <div class="vocab-item">
          <div class="vocab-item-top">
            <div class="vocab-item-words">
              ${word.article ? `<span class="article-pill article-${word.article}">${escapeHtml(word.article)}</span>` : ""}
              <span class="vocab-de">${escapeHtml(word.de)}</span>
              <span style="color:var(--ink-faint);">—</span>
              <span class="vocab-en">${escapeHtml(word.en)}</span>
            </div>
            <div class="vocab-item-actions">
              <button class="speak-btn" type="button" data-speak-text="${escapeHtml((word.article ? word.article + " " : "") + word.de)}" data-speak-lang="de" aria-label="Listen to ${escapeHtml(word.de)}">${speakerSvg()}</button>
              <button class="save-mini-btn${saved ? " saved" : ""}" type="button" data-save-word="${escapeHtml(word.id)}">
                ${saved ? "✓ Saved" : "+ Save"}
              </button>
            </div>
          </div>
          <div class="vocab-pron">
            DE: /${escapeHtml(word.pronDe)}/ · EN: /${escapeHtml(word.pronEn)}/ · <em>${escapeHtml(word.pos)}</em>
          </div>
        </div>
      `;
    }).join("");

    // Quiz section
    const quizHtml = story.quiz.map((q, qIdx) => {
      const chosen = quizAnswers[qIdx];
      const answered = chosen !== undefined;
      return `
        <div class="quiz-question">
          <p class="quiz-q-en">${qIdx + 1}. ${escapeHtml(q.questionEn)}</p>
          <p class="quiz-q-de">${escapeHtml(q.questionDe)}</p>
          <div class="quiz-options">
            ${q.options.map((opt, optIdx) => {
              let cls = "quiz-opt";
              if (answered) {
                if (optIdx === q.correct) cls += " correct";
                else if (optIdx === chosen && chosen !== q.correct) cls += " wrong";
              }
              return `<button class="${cls}" type="button" data-q-idx="${qIdx}" data-opt-idx="${optIdx}" ${answered ? "disabled" : ""}>${escapeHtml(opt)}</button>`;
            }).join("")}
          </div>
          ${answered ? `<div class="quiz-feedback">${chosen === q.correct ? "✓ Correct! " : "Not quite. "}${escapeHtml(q.explainEn)}</div>` : ""}
        </div>
      `;
    }).join("");

    const totalAnswered = Object.keys(quizAnswers).length;
    const correctCount = story.quiz.reduce((acc, q, i) => acc + (quizAnswers[i] === q.correct ? 1 : 0), 0);

    container.innerHTML = `
      <div class="reader-topbar">
        <button class="btn-ghost" type="button" id="backToLibraryBtn">← Back to Stories</button>
        <button class="btn-primary${isCompleted ? " success" : ""}" type="button" id="markCompleteBtn">
          ${isCompleted ? "✓ Story Completed" : "Mark as Read"}
        </button>
      </div>

      <div class="reader-hero">
        <img
          class="reader-hero-img"
          src="${escapeHtml(story.image)}"
          alt="${escapeHtml(story.titleEn)}"
          onerror="this.style.display='none'"
        />
        <div class="reader-hero-body">
          <div class="reader-tags">
            <span class="badge ${originClass}">${escapeHtml(story.originLabel)}</span>
            <span class="badge badge-level">${escapeHtml(story.level)}</span>
            <span class="badge" style="background:var(--bg-soft);color:var(--ink-muted);">${story.readMinutes} min read</span>
          </div>
          <h1 class="reader-title-en">${escapeHtml(story.titleEn)}</h1>
          <p class="reader-title-de">${escapeHtml(story.titleDe)}</p>
          <p class="reader-source">Origin: ${escapeHtml(story.source)}</p>
        </div>
      </div>

      <div class="reader-toolbar">
        <div class="mode-tabs" role="tablist" aria-label="Reading mode">
          <button class="mode-tab${mode === "side" ? " active" : ""}" data-mode="side" type="button">Side by Side</button>
          <button class="mode-tab${mode === "interlinear" ? " active" : ""}" data-mode="interlinear" type="button">Stacked</button>
          <button class="mode-tab${mode === "de" ? " active" : ""}" data-mode="de" type="button">Deutsch Only</button>
          <button class="mode-tab${mode === "en" ? " active" : ""}" data-mode="en" type="button">English Only</button>
        </div>

        <div class="audio-controls">
          <button class="play-story-btn" data-narrate="de" type="button">▶ Read DE</button>
          <button class="play-story-btn" data-narrate="en" type="button">▶ Read EN</button>
          <button class="play-story-btn" data-narrate="both" type="button" style="background:var(--ink);">▶ Both</button>
          <select class="speed-select" id="speedSelect" aria-label="Audio speed">
            <option value="0.7"${Number(state.speechRate) === 0.7 ? " selected" : ""}>0.7×</option>
            <option value="0.85"${Number(state.speechRate) === 0.85 ? " selected" : ""}>0.85×</option>
            <option value="0.9"${Number(state.speechRate) === 0.9 ? " selected" : ""}>0.9×</option>
            <option value="1"${Number(state.speechRate) === 1 ? " selected" : ""}>1.0×</option>
          </select>
        </div>
      </div>

      <p class="reader-tip">
        <span>Tap any dotted word to see its meaning &amp; save to flashcards.</span>
        <span><span class="legend-dot" style="background:var(--der-fg);"></span><strong>der</strong> (masc.)</span>
        <span><span class="legend-dot" style="background:var(--die-fg);"></span><strong>die</strong> (fem./pl.)</span>
        <span><span class="legend-dot" style="background:var(--das-fg);"></span><strong>das</strong> (neut.)</span>
      </p>

      <div class="story-sheet">
        ${showSideHeader ? `<div class="sheet-header"><span>${langLabel[leftLang]}</span><span>${langLabel[rightLang]}</span></div>` : ""}
        ${sentencesHtml}
      </div>

      <div class="cultural-note">
        <h3>Folklore &amp; Language Note · Kulturhinweis</h3>
        <p>${escapeHtml(story.culturalNoteEn)}</p>
        <p style="font-style:italic;">${escapeHtml(story.culturalNoteDe)}</p>
      </div>

      <div class="section-panel">
        <h2 class="section-heading">Key Story Vocabulary (${story.vocabulary.length})</h2>
        <p class="section-sub">Listen to pronunciation or save words directly to your Flashcards deck.</p>
        <div class="vocab-grid">
          ${vocabHtml}
        </div>
      </div>

      <div class="section-panel">
        <h2 class="section-heading">Quick Check Quiz</h2>
        <p class="section-sub">Test your understanding in both English and German.</p>
        ${quizHtml}
        ${totalAnswered === story.quiz.length ? `
          <div class="quiz-summary">
            <div>
              <strong>Quiz Complete: ${correctCount} / ${story.quiz.length}</strong>
              ${correctCount === story.quiz.length ? " — Wunderbar! Perfect score!" : " — Great practice!"}
            </div>
            <button class="btn-secondary" id="retryQuizBtn" type="button">Try Again</button>
          </div>
        ` : ""}
      </div>

      <div class="reader-footer-actions">
        <button class="btn-secondary" type="button" id="footerBackBtn">← All Folklore Stories</button>
        <button class="btn-primary" type="button" id="nextStoryBtn">Next Story: ${escapeHtml(nextStory.titleEn)} →</button>
      </div>
    `;

    // Wire reader events
    document.getElementById("backToLibraryBtn").addEventListener("click", () => switchView("library"));
    document.getElementById("footerBackBtn").addEventListener("click", () => switchView("library"));
    document.getElementById("nextStoryBtn").addEventListener("click", () => switchView("reader", nextStory.id));

    document.getElementById("markCompleteBtn").addEventListener("click", () => {
      const idx = state.completedStories.indexOf(story.id);
      if (idx === -1) {
        state.completedStories.push(story.id);
        showToast("Story marked as read!");
      } else {
        state.completedStories.splice(idx, 1);
      }
      saveState();
      renderReader(story.id);
    });

    container.querySelectorAll(".mode-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.readerMode = tab.getAttribute("data-mode");
        saveState();
        renderReader(story.id);
      });
    });

    container.querySelectorAll("[data-narrate]").forEach((btn) => {
      btn.addEventListener("click", () => startNarration(btn.getAttribute("data-narrate")));
    });

    document.getElementById("speedSelect").addEventListener("change", (e) => {
      state.speechRate = Number(e.target.value) || 0.9;
      saveState();
    });

    container.querySelectorAll("[data-speak-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopNarration();
        const i = Number(btn.getAttribute("data-speak-idx"));
        const lang = btn.getAttribute("data-speak-lang");
        const row = btn.closest(".sentence-row");
        if (row) row.classList.add("speaking");
        speakText(story.sentences[i][lang], lang, () => {
          if (row) row.classList.remove("speaking");
        });
      });
    });

    container.querySelectorAll("[data-speak-text]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopNarration();
        speakText(btn.getAttribute("data-speak-text"), btn.getAttribute("data-speak-lang"));
      });
    });

    container.querySelectorAll("[data-reveal-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.getAttribute("data-reveal-idx"));
        if (revealedSentences.has(i)) revealedSentences.delete(i);
        else revealedSentences.add(i);
        renderReader(story.id);
      });
    });

    container.querySelectorAll(".vocab-word").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openWordPopover(btn.getAttribute("data-word-id"), btn);
      });
    });

    container.querySelectorAll(".save-mini-btn").forEach((btn) => {
      btn.addEventListener("click", () => toggleSaveWord(btn.getAttribute("data-save-word")));
    });

    container.querySelectorAll(".quiz-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qIdx = Number(btn.getAttribute("data-q-idx"));
        const optIdx = Number(btn.getAttribute("data-opt-idx"));
        quizAnswers[qIdx] = optIdx;
        if (Object.keys(quizAnswers).length === story.quiz.length) {
          const score = story.quiz.reduce((acc, q, i) => acc + (quizAnswers[i] === q.correct ? 1 : 0), 0);
          const prev = state.quizScores[story.id];
          if (prev === undefined || score > prev) {
            state.quizScores[story.id] = score;
          }
          if (!state.completedStories.includes(story.id)) {
            state.completedStories.push(story.id);
          }
          saveState();
        }
        renderReader(story.id);
      });
    });

    const retryBtn = document.getElementById("retryQuizBtn");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => {
        quizAnswers = {};
        renderReader(story.id);
      });
    }

    updateNarratorButtons();
  }

  /* ---------- Flashcards View ---------- */
  function getActiveDeck() {
    const all = getAllVocab();
    if (fc.deckFilter === "saved") {
      return all.filter((w) => state.savedWords.includes(w.id));
    }
    if (fc.deckFilter === "all") {
      return all;
    }
    if (fc.deckFilter === "articles") {
      return all.filter((w) => Boolean(w.article));
    }
    return all.filter((w) => w.storyId === fc.deckFilter);
  }

  function renderFlashcards() {
    const container = document.getElementById("flashcardsContainer");
    const deck = getActiveDeck();
    if (fc.index >= deck.length) fc.index = 0;

    const storyOptions = DATA.stories.map(
      (s) => `<option value="${escapeHtml(s.id)}"${fc.deckFilter === s.id ? " selected" : ""}>Story: ${escapeHtml(s.titleEn)}</option>`
    ).join("");

    const controlsHtml = `
      <div class="view-header">
        <h1>Vocabulary Flashcards</h1>
        <p>Practice English &amp; German words collected from folklore tales. Press <strong>Space</strong> to flip or <strong>← / →</strong> to move.</p>
      </div>
      <div class="flashcard-controls">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <label for="deckSelect" style="font-weight:600;font-size:0.9rem;">Deck:</label>
          <select id="deckSelect" class="speed-select" style="padding:7px 12px;font-size:0.9rem;">
            <option value="saved"${fc.deckFilter === "saved" ? " selected" : ""}>My Saved Words (${state.savedWords.length})</option>
            <option value="all"${fc.deckFilter === "all" ? " selected" : ""}>All Story Words (${getAllVocab().length})</option>
            <option value="articles"${fc.deckFilter === "articles" ? " selected" : ""}>German Nouns (der / die / das)</option>
            ${storyOptions}
          </select>
        </div>

        <div class="mode-tabs" role="group" aria-label="Flashcard front language">
          <button class="mode-tab${fc.frontLang === "de" ? " active" : ""}" data-fc-lang="de" type="button">DE → EN</button>
          <button class="mode-tab${fc.frontLang === "en" ? " active" : ""}" data-fc-lang="en" type="button">EN → DE</button>
        </div>
      </div>
    `;

    if (!deck.length) {
      container.innerHTML = `
        ${controlsHtml}
        <div class="empty-state">
          <h3>No cards in this deck yet</h3>
          <p>Tap dotted vocabulary words while reading any story to save them here, or practice all story words.</p>
          <button class="btn-primary" type="button" id="switchAllDeckBtn">Practice All Story Words</button>
        </div>
      `;
      bindFlashcardControls();
      document.getElementById("switchAllDeckBtn").addEventListener("click", () => {
        fc.deckFilter = "all";
        fc.index = 0;
        fc.flipped = false;
        renderFlashcards();
      });
      return;
    }

    const card = deck[fc.index];
    const isMastered = state.masteredWords.includes(card.id);
    const isSaved = state.savedWords.includes(card.id);
    const frontIsDe = fc.frontLang === "de";

    const frontMain = frontIsDe ? card.de : card.en;
    const frontPron = frontIsDe ? `/${card.pronDe}/` : `/${card.pronEn}/`;
    const frontArticle = frontIsDe && card.article ? `<span class="article-pill article-${card.article}" style="font-size:0.9rem;padding:4px 12px;">${escapeHtml(card.article)}</span>` : "";

    const backMain = frontIsDe ? card.en : card.de;
    const backPron = frontIsDe ? `/${card.pronEn}/` : `/${card.pronDe}/`;
    const backArticle = !frontIsDe && card.article ? `<span class="article-pill article-${card.article}" style="font-size:0.9rem;padding:4px 12px;">${escapeHtml(card.article)}</span>` : "";

    const masteredInDeck = deck.filter((w) => state.masteredWords.includes(w.id)).length;

    container.innerHTML = `
      ${controlsHtml}
      <div class="deck-stage">
        <div class="deck-meta">
          <span>Card ${fc.index + 1} of ${deck.length} · ${escapeHtml(card.storyTitleEn)}</span>
          <span>${masteredInDeck} / ${deck.length} mastered</span>
        </div>

        <div class="flashcard-scene">
          <div class="flashcard-3d${fc.flipped ? " flipped" : ""}" id="flashcardEl" role="button" tabindex="0" aria-label="Flip flashcard">
            <div class="card-face card-front">
              <div class="card-corner-top">
                <span>${frontIsDe ? "Deutsch" : "English"} · ${escapeHtml(card.pos)}</span>
                <span>${isMastered ? "✓ Mastered" : ""}</span>
              </div>
              ${frontArticle}
              <div class="card-main-word">${escapeHtml(frontMain)}</div>
              <div class="card-pron">${escapeHtml(frontPron)}</div>
              <button class="audio-chip" type="button" id="fcSpeakFrontBtn">
                <span>Listen</span>
                ${speakerSvg()}
              </button>
              <span class="card-hint">Tap card to reveal translation</span>
            </div>

            <div class="card-face card-back">
              <div class="card-corner-top">
                <span>${frontIsDe ? "English" : "Deutsch"} · ${escapeHtml(card.pos)}</span>
                <span>${isSaved ? "★ Saved" : ""}</span>
              </div>
              ${backArticle}
              <div class="card-main-word">${escapeHtml(backMain)}</div>
              <div class="card-pron">${escapeHtml(backPron)}</div>
              <button class="audio-chip" type="button" id="fcSpeakBackBtn">
                <span>Listen</span>
                ${speakerSvg()}
              </button>
              <div class="card-example">
                <div><strong>${escapeHtml(card.exampleDe)}</strong></div>
                <div>${escapeHtml(card.exampleEn)}</div>
              </div>
            </div>
          </div>
        </div>

        <div class="deck-actions">
          <button class="btn-secondary" type="button" id="fcLearningBtn">Still Learning</button>
          <button class="btn-primary${isMastered ? " success" : ""}" type="button" id="fcKnowBtn">
            ${isMastered ? "✓ Mastered" : "✓ I Know This!"}
          </button>
          <button class="btn-ghost" type="button" id="fcToggleSaveBtn">
            ${isSaved ? "Remove from Saved" : "+ Save Word"}
          </button>
        </div>

        <div class="deck-nav-row">
          <button class="btn-secondary" type="button" id="fcPrevBtn">← Previous</button>
          <button class="btn-secondary" type="button" id="fcNextBtn">Next →</button>
        </div>
      </div>
    `;

    bindFlashcardControls();

    const cardEl = document.getElementById("flashcardEl");
    cardEl.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      fc.flipped = !fc.flipped;
      cardEl.classList.toggle("flipped", fc.flipped);
    });

    document.getElementById("fcSpeakFrontBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      const spoken = frontIsDe ? (card.article ? card.article + " " : "") + card.de : card.en;
      speakText(spoken, frontIsDe ? "de" : "en");
    });

    document.getElementById("fcSpeakBackBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      const spoken = !frontIsDe ? (card.article ? card.article + " " : "") + card.de : card.en;
      speakText(spoken, !frontIsDe ? "de" : "en");
    });

    document.getElementById("fcLearningBtn").addEventListener("click", () => {
      state.masteredWords = state.masteredWords.filter((id) => id !== card.id);
      saveState();
      fc.flipped = false;
      fc.index = (fc.index + 1) % deck.length;
      renderFlashcards();
    });

    document.getElementById("fcKnowBtn").addEventListener("click", () => {
      if (!state.masteredWords.includes(card.id)) {
        state.masteredWords.push(card.id);
      }
      if (!state.savedWords.includes(card.id)) {
        state.savedWords.push(card.id);
        updateSavedBadge();
      }
      saveState();
      showToast("Marked as mastered!");
      fc.flipped = false;
      fc.index = (fc.index + 1) % deck.length;
      renderFlashcards();
    });

    document.getElementById("fcToggleSaveBtn").addEventListener("click", () => {
      toggleSaveWord(card.id);
      renderFlashcards();
    });

    document.getElementById("fcPrevBtn").addEventListener("click", () => {
      fc.flipped = false;
      fc.index = (fc.index - 1 + deck.length) % deck.length;
      renderFlashcards();
    });

    document.getElementById("fcNextBtn").addEventListener("click", () => {
      fc.flipped = false;
      fc.index = (fc.index + 1) % deck.length;
      renderFlashcards();
    });
  }

  function bindFlashcardControls() {
    const sel = document.getElementById("deckSelect");
    if (sel) {
      sel.addEventListener("change", (e) => {
        fc.deckFilter = e.target.value;
        fc.index = 0;
        fc.flipped = false;
        renderFlashcards();
      });
    }
    document.querySelectorAll("[data-fc-lang]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fc.frontLang = btn.getAttribute("data-fc-lang");
        fc.flipped = false;
        renderFlashcards();
      });
    });
  }

  /* ---------- Quick Basics View ---------- */
  function renderBasics() {
    const b = DATA.basics;
    const container = document.getElementById("basicsContainer");

    container.innerHTML = `
      <div class="view-header">
        <h1>English &amp; German Basics</h1>
        <p>Essential everyday phrases, color-coded German articles, core story verbs, question words, and numbers — click any speaker icon to listen.</p>
      </div>

      <div class="basics-grid">
        <div class="basics-card">
          <h2>Everyday Phrases &amp; Greetings</h2>
          <p>Useful phrases for daily life and opening fairy tales.</p>
          <div class="phrase-list">
            ${b.greetings.map((item) => `
              <div class="phrase-row">
                <div>
                  <span class="phrase-primary">${escapeHtml(item.de)}</span>
                  <span class="phrase-pron">/${escapeHtml(item.pronDe)}/</span>
                </div>
                <div class="phrase-secondary">
                  ${escapeHtml(item.en)}
                  <span class="phrase-pron">/${escapeHtml(item.pronEn)}/</span>
                </div>
                <button class="speak-btn" type="button" data-basic-speak="${escapeHtml(item.de)}" data-basic-lang="de" aria-label="Listen to ${escapeHtml(item.de)}">${speakerSvg()}</button>
              </div>
            `).join("")}
          </div>
        </div>

        <div class="basics-card">
          <h2>Story Question Words (W-Fragen)</h2>
          <p>Notice how both English "wh-" and German "w-" start nearly every question word!</p>
          <div class="phrase-list">
            ${b.questions.map((q) => `
              <div class="phrase-row">
                <div>
                  <span class="phrase-primary">${escapeHtml(q.de)}</span>
                  <span class="phrase-pron">/${escapeHtml(q.pronDe)}/</span>
                </div>
                <div class="phrase-secondary">
                  <strong>${escapeHtml(q.en)}</strong>
                  <span class="phrase-pron">${escapeHtml(q.example)}</span>
                </div>
                <button class="speak-btn" type="button" data-basic-speak="${escapeHtml(q.de)}" data-basic-lang="de" aria-label="Listen to ${escapeHtml(q.de)}">${speakerSvg()}</button>
              </div>
            `).join("")}
          </div>
        </div>

        <div class="basics-card full">
          <h2>The Three German Articles: der, die, das</h2>
          <p>English uses <strong>"the"</strong> for everything, while German nouns carry one of three articles. Learning the color with every story word helps you remember!</p>
          <div class="gender-cards">
            ${b.articles.map((a) => `
              <div class="gender-box ${escapeHtml(a.art)}">
                <h3 class="gender-title">${escapeHtml(a.art)}</h3>
                <div style="font-weight:700;font-size:0.9rem;margin-bottom:4px;">${escapeHtml(a.name)}</div>
                <div style="font-size:0.86rem;color:var(--ink-muted);">${escapeHtml(a.tip)}</div>
                <ul>
                  ${a.examples.map((ex) => `<li>${escapeHtml(ex)}</li>`).join("")}
                </ul>
              </div>
            `).join("")}
          </div>
        </div>

        <div class="basics-card">
          <h2>Core Story Verbs (Present Tense)</h2>
          <p>Five verbs that appear in almost every English and German tale.</p>
          <div style="overflow-x:auto;">
            <table class="verb-table">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>be / sein</th>
                  <th>have / haben</th>
                  <th>go / gehen</th>
                  <th>say / sagen</th>
                </tr>
              </thead>
              <tbody>
                ${b.verbs.map((row) => `
                  <tr>
                    <td><strong>${escapeHtml(row.pronounEn)}</strong> / ${escapeHtml(row.pronounDe)}</td>
                    <td>${escapeHtml(row.be)}</td>
                    <td>${escapeHtml(row.have)}</td>
                    <td>${escapeHtml(row.go)}</td>
                    <td>${escapeHtml(row.say)}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="basics-card">
          <h2>Numbers 1–12 (Zahlen)</h2>
          <p>Tap any number tile to hear it spoken in German.</p>
          <div class="numbers-grid">
            ${b.numbers.map((num) => `
              <button class="num-tile" type="button" data-basic-speak="${escapeHtml(num.de)}" data-basic-lang="de">
                <span class="num-digit">${num.n}</span>
                <span class="num-de">${escapeHtml(num.de)}</span>
                <span class="num-en">${escapeHtml(num.en)}</span>
              </button>
            `).join("")}
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll("[data-basic-speak]").forEach((btn) => {
      btn.addEventListener("click", () => {
        speakText(btn.getAttribute("data-basic-speak"), btn.getAttribute("data-basic-lang"));
      });
    });
  }

  /* ---------- Global Wiring ---------- */
  function init() {
    updateSavedBadge();

    // Sync direction buttons
    document.querySelectorAll(".dir-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-dir") === state.direction);
      btn.addEventListener("click", () => {
        state.direction = btn.getAttribute("data-dir");
        saveState();
        document.querySelectorAll(".dir-btn").forEach((b) => b.classList.toggle("active", b === btn));
        if (currentView === "library") renderLibrary();
        else if (currentView === "reader" && currentStoryId) renderReader(currentStoryId);
      });
    });

    // Brand & Nav
    document.getElementById("brandBtn").addEventListener("click", () => switchView("library"));
    document.querySelectorAll(".nav-link").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
    });

    // Library Filters
    document.querySelectorAll("#originFilters .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.originFilter = btn.getAttribute("data-origin");
        saveState();
        renderLibrary();
      });
    });
    document.querySelectorAll("#levelFilters .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.levelFilter = btn.getAttribute("data-level");
        saveState();
        renderLibrary();
      });
    });

    // Popover controls
    document.getElementById("closePopoverBtn").addEventListener("click", closeWordPopover);
    document.getElementById("popoverListenDe").addEventListener("click", () => {
      const w = activePopoverWordId ? findVocabById(activePopoverWordId) : null;
      if (w) speakText((w.article ? w.article + " " : "") + w.de, "de");
    });
    document.getElementById("popoverListenEn").addEventListener("click", () => {
      const w = activePopoverWordId ? findVocabById(activePopoverWordId) : null;
      if (w) speakText(w.en, "en");
    });
    document.getElementById("popoverSaveBtn").addEventListener("click", () => {
      if (activePopoverWordId) toggleSaveWord(activePopoverWordId);
    });

    document.addEventListener("click", (e) => {
      const pop = document.getElementById("wordPopover");
      if (pop && !pop.hidden && !pop.contains(e.target) && !e.target.closest(".vocab-word")) {
        closeWordPopover();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeWordPopover();
        return;
      }
      if (currentView === "flashcards" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) {
        const deck = getActiveDeck();
        if (!deck.length) return;
        if (e.key === " ") {
          e.preventDefault();
          fc.flipped = !fc.flipped;
          const cardEl = document.getElementById("flashcardEl");
          if (cardEl) cardEl.classList.toggle("flipped", fc.flipped);
        } else if (e.key === "ArrowRight") {
          fc.flipped = false;
          fc.index = (fc.index + 1) % deck.length;
          renderFlashcards();
        } else if (e.key === "ArrowLeft") {
          fc.flipped = false;
          fc.index = (fc.index - 1 + deck.length) % deck.length;
          renderFlashcards();
        } else if (e.key.toLowerCase() === "a") {
          const card = deck[fc.index];
          const speakDe = (fc.frontLang === "de" && !fc.flipped) || (fc.frontLang === "en" && fc.flipped);
          const text = speakDe ? (card.article ? card.article + " " : "") + card.de : card.en;
          speakText(text, speakDe ? "de" : "en");
        }
      }
    });

    renderLibrary();
  }

  init();
})();
