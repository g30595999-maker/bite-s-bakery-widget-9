(() => {
  'use strict';

  // V7: shared care state lives in Supabase. Only the sound preference remains local.
  const SOUND_KEY = 'mochi-little-room-sound-v7';
  const FEED_CAPACITY = 4;
  const DEFAULTS = {
    hunger: 78, happiness: 86, cleanliness: 92, energy: 74,
    food: 4, soundEnabled: true, playCount: 0, careCount: 0, lastAction: 'welcome'
  };
  const SUPABASE_URL = 'https://wxtqzrmmcdalbddqlysj.supabase.co';
  const SUPABASE_KEY = 'sb_publishable__NSFX-VOvXc8HuSHmss4Fg_E767hU_T';
  const supabaseClient = window.supabase?.createClient
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;
  let sharedDiary = [];
  let isSyncing = false;
  let syncChannel = null;

  const $ = (id) => document.getElementById(id);
  const sprite = $('mochiSprite');
  const hitbox = $('petMochi');
  const speech = $('speech');
  const reactionLayer = $('reactionLayer');
  const bowlImage = $('foodBowlImage');
  const foodCount = $('foodCount');
  const bowlProp = $('bowlProp');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Let a host page/Notion embed force a theme with ?theme=light or ?theme=dark.
  // Otherwise, follow the embed/browser color-scheme preference.
  const themeParam = new URLSearchParams(window.location.search).get('theme');
  if (themeParam === 'light' || themeParam === 'dark') {
    document.documentElement.dataset.theme = themeParam;
  } else {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const setTheme = () => { document.documentElement.dataset.theme = media.matches ? 'dark' : 'light'; };
    setTheme();
    media.addEventListener?.('change', setTheme);
  }

  const sequences = {
    idle: { frames: Array.from({length: 10}, (_, i) => `assets/cat/idle/frame-${String(i).padStart(2,'0')}.png`), interval: 165 },
    box: { frames: Array.from({length: 4}, (_, i) => `assets/cat/box/frame-${String(i).padStart(2,'0')}.png`), interval: 185 },
    dracula: { frames: Array.from({length: 6}, (_, i) => `assets/cat/dracula/frame-${String(i).padStart(2,'0')}.png`), interval: 155 }
  };

  // Preload every individual frame. The visible <img> is always the same fixed 32x32 sprite box.
  Object.values(sequences).forEach(sequence => sequence.frames.forEach(src => { const image = new Image(); image.src = src; }));

  let state = loadState();
  let frameTimer = null;
  let reactionTimer = null;
  let toastTimer = null;
  let speechTimer = null;
  let currentSequence = 'idle';

  function clamp(value) { return Math.max(0, Math.min(100, Math.round(value))); }

  function loadState() {
    let soundEnabled = true;
    try { soundEnabled = localStorage.getItem(SOUND_KEY) !== 'off'; } catch (_) {}
    return { ...DEFAULTS, soundEnabled };
  }

  function saveState() {
    try { localStorage.setItem(SOUND_KEY, state.soundEnabled ? 'on' : 'off'); } catch (_) {}
  }

  function applySharedState(cat) {
    if (!cat) return;
    state.hunger = Number(cat.hunger ?? DEFAULTS.hunger);
    state.happiness = Number(cat.happiness ?? DEFAULTS.happiness);
    state.cleanliness = Number(cat.cleanliness ?? DEFAULTS.cleanliness);
    state.energy = Number(cat.energy ?? DEFAULTS.energy);
    state.food = Math.max(0, Math.min(FEED_CAPACITY, Number(cat.food ?? DEFAULTS.food)));
    state.playCount = Number(cat.play_count ?? 0);
    state.careCount = Number(cat.care_count ?? 0);
  }

  function renderDiary(entries = sharedDiary) {
    const list = $('diaryFeed');
    if (!list) return;
    list.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'diary-entry';
      empty.textContent = 'A tiny note from home…';
      list.appendChild(empty);
      $('diaryDate').textContent = 'today';
      return;
    }
    entries.slice(0, 8).forEach(entry => {
      const item = document.createElement('article');
      item.className = `diary-note diary-note-${entry.entry_kind || 'activity'}`;
      const date = document.createElement('time');
      date.className = 'diary-note-date';
      const parsed = new Date(entry.created_at);
      date.textContent = Number.isNaN(parsed.getTime()) ? 'recently' : parsed.toLocaleDateString([], { month: 'short', day: 'numeric' });
      const body = document.createElement('p');
      body.className = 'diary-entry';
      body.textContent = entry.entry_text || '';
      item.append(date, body);
      list.appendChild(item);
    });
    const latest = new Date(entries[0].created_at);
    $('diaryDate').textContent = Number.isNaN(latest.getTime()) ? 'shared journal' : latest.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  async function refreshSharedState(showError = false) {
    if (!supabaseClient || isSyncing) return;
    isSyncing = true;
    try {
      const { data, error } = await supabaseClient.rpc('get_shared_cat_state');
      if (error) throw error;
      applySharedState(data?.cat);
      sharedDiary = Array.isArray(data?.diary) ? data.diary : [];
      renderDiary();
      render();
    } catch (error) {
      console.error('Shared cat sync failed:', error);
      if (showError) toast('I could not reach our little home. Please try again in a moment.');
    } finally {
      isSyncing = false;
    }
  }

  function connectSharedUpdates() {
    if (!supabaseClient) {
      toast('The shared home could not connect. Please check the connection settings.');
      return;
    }
    syncChannel = supabaseClient.channel('shared-cat-live-v7')
      // Diary inserts are the event signal for the main care actions. We do not
      // subscribe to shared_cat updates because the read RPC also advances last_tick.
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'cat_diary' }, () => refreshSharedState())
      .subscribe();
    // Short fallback also synchronizes quiet actions (pet/refill) without diary spam.
    setInterval(() => refreshSharedState(), 10000);
  }

  async function sendSharedAction(action) {
    if (!supabaseClient) throw new Error('The shared home is not connected.');
    const { data, error } = await supabaseClient.rpc('perform_shared_cat_action', { p_action: action });
    if (error) throw error;
    applySharedState(data?.cat);
    if (data?.diary_entry) {
      sharedDiary = [data.diary_entry, ...sharedDiary].slice(0, 12);
      renderDiary();
    }
    render();
    return data;
  }

  function moodKey() {
    if (state.hunger < 28) return 'hungry';
    if (state.energy < 27) return 'sleepy';
    if (state.happiness < 32) return 'lonely';
    if (state.happiness > 82 && state.hunger > 45 && state.energy > 30) return 'happy';
    return 'cozy';
  }

  function moodText() {
    const labels = {
      hungry: 'a little peckish', sleepy: 'ready for a snooze',
      lonely: 'missing some company', happy: 'feeling very loved', cozy: 'feeling cozy'
    };
    return labels[moodKey()];
  }

  const moodLines = {
    hungry: ['my tummy is making tiny noises…', 'do you think it might be snack o’clock?', 'I can smell something delicious. is it for me?'],
    sleepy: ['just resting my eyes… promise.', 'the bed is looking extra fluffy today.', 'one little nap, then maybe more adventures.'],
    lonely: ['it gets quiet when everyone is out.', 'could you stay a little while?', 'I saved you a spot beside me.'],
    happy: ['this is a very good day to be a cat.', 'I think I might be the luckiest little cat.', 'a happy purr for my favourite visitor ♡'],
    cozy: ['I like it when the room feels this peaceful.', 'I heard a familiar voice earlier. home is nice.', 'shall we just enjoy a quiet little moment?']
  };
  let lastMoodLine = '';
  let lastMoodKey = '';
  function speakForMood(force = false) {
    const key = moodKey();
    if (!force && key === lastMoodKey) return;
    const choices = moodLines[key];
    let line = choices[Math.floor(Math.random() * choices.length)];
    if (choices.length > 1 && line === lastMoodLine) line = choices[(choices.indexOf(line) + 1) % choices.length];
    lastMoodLine = line;
    lastMoodKey = key;
    say(line, 0);
  }

  function render() {
    const meters = [
      ['hunger', 'hunger'], ['happiness', 'happy'],
      ['cleanliness', 'clean'], ['energy', 'energy']
    ];
    for (const [key, id] of meters) {
      const value = clamp(state[key]);
      $(`${id}Value`).textContent = `${value}%`;
      $(`${id}Bar`).style.width = `${value}%`;
      $(`${id}Bar`).setAttribute('aria-valuenow', String(value));
    }
    $('mood').textContent = moodText();
    const empty = state.food <= 0;
    foodCount.textContent = empty ? 'EMPTY' : `${state.food}`;
    bowlProp.classList.toggle('is-empty', empty);
    bowlImage.src = empty ? 'assets/room/food-bowl-empty.png' : 'assets/room/food-bowl.png';
    bowlProp.setAttribute('aria-label', empty ? 'Refill the empty food bowl' : `Feed the cat (${state.food} portions left)`);
    $('bowlLabel').textContent = empty ? 'refill bowl' : 'snack time';
    $('feedActionTitle').textContent = empty ? 'REFILL' : 'FEED';
    $('feedActionSubtitle').textContent = empty ? 'fill up the food bowl' : `${state.food} ${state.food === 1 ? 'snack' : 'snacks'} left`;
    $('feedActionButton').classList.toggle('is-refill', empty);
    const sound = $('soundToggle');
    sound.setAttribute('aria-pressed', String(state.soundEnabled));
    sound.setAttribute('aria-label', state.soundEnabled ? 'Mute sound effects' : 'Enable sound effects');
    sound.title = state.soundEnabled ? 'Mute sound effects' : 'Enable sound effects';
    sound.textContent = state.soundEnabled ? '♪' : '×';
  }

  function say(message, duration = 2600) {
    speech.textContent = message;
    speech.classList.remove('speech-pop');
    void speech.offsetWidth;
    speech.classList.add('speech-pop');
    clearTimeout(speechTimer);
    if (duration > 0) speechTimer = setTimeout(() => speech.classList.remove('speech-pop'), duration);
  }

  function toast(message) {
    const element = $('toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('show'), 1900);
  }

  function playSequence(name, loops = 1, finalSequence = 'idle') {
    clearInterval(frameTimer);
    currentSequence = name;
    const sequence = sequences[name];
    if (!sequence) return;
    if (reducedMotion) {
      sprite.src = sequence.frames[0];
      if (finalSequence) setTimeout(() => playSequence(finalSequence, Infinity, null), 700);
      return;
    }
    let frame = 0;
    let completedLoops = 0;
    sprite.src = sequence.frames[0];
    if (loops === Infinity) {
      frameTimer = setInterval(() => {
        frame = (frame + 1) % sequence.frames.length;
        sprite.src = sequence.frames[frame];
      }, sequence.interval);
      return;
    }
    frameTimer = setInterval(() => {
      frame += 1;
      if (frame >= sequence.frames.length) {
        frame = 0;
        completedLoops += 1;
        if (completedLoops >= loops) {
          clearInterval(frameTimer);
          frameTimer = null;
          if (finalSequence) playSequence(finalSequence, Infinity, null);
          return;
        }
      }
      sprite.src = sequence.frames[frame];
    }, sequence.interval);
  }

  function floatie(symbol, x, y, type = '') {
    const el = document.createElement('span');
    el.className = `floatie ${type}`.trim();
    el.textContent = symbol;
    el.style.left = `${x}%`;
    el.style.top = `${y}%`;
    reactionLayer.appendChild(el);
    setTimeout(() => el.remove(), 1150);
  }

  function littleReaction(type) {
    if (type === 'feed') {
      floatie('✦', 72, 55, 'sparkle');
      floatie('·', 76, 62, 'crumb');
      floatie('♡', 55, 42, 'heart');
    } else if (type === 'play') {
      floatie('✦', 49, 43, 'sparkle');
      floatie('♡', 55, 38, 'heart');
      floatie('✧', 61, 48, 'sparkle');
    } else if (type === 'groom') {
      floatie('✧', 47, 42, 'sparkle');
      floatie('✦', 57, 50, 'sparkle');
      floatie('♡', 53, 37, 'heart');
    } else if (type === 'rest') {
      floatie('z', 57, 38, 'zzz');
      floatie('Z', 61, 32, 'zzz');
    } else if (type === 'pet') {
      floatie('♡', 51, 35, 'heart');
      floatie('♡', 59, 42, 'heart');
    }
  }

  function animateCat(type) {
    clearTimeout(reactionTimer);
    hitbox.classList.remove('is-bounce', 'is-purr', 'is-groom', 'is-rest');
    void hitbox.offsetWidth;
    const className = type === 'feed' ? 'is-bounce' : type === 'groom' ? 'is-groom' : type === 'rest' ? 'is-rest' : 'is-purr';
    hitbox.classList.add(className);
    reactionTimer = setTimeout(() => hitbox.classList.remove(className), 1700);
  }

  // Tiny original chiptune-style UI sounds. Nothing plays until a visitor interacts.
  let audioContext = null;
  function playSfx(kind) {
    if (!state.soundEnabled) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      if (!audioContext) audioContext = new AudioContextClass();
      if (audioContext.state === 'suspended') audioContext.resume();
      const ctx = audioContext;
      const base = ctx.currentTime + 0.012;
      const tone = (frequency, start, duration, volume = 0.035, wave = 'sine', endFrequency = null) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = wave;
        oscillator.frequency.setValueAtTime(frequency, base + start);
        if (endFrequency) oscillator.frequency.exponentialRampToValueAtTime(endFrequency, base + start + duration);
        gain.gain.setValueAtTime(0.0001, base + start);
        gain.gain.exponentialRampToValueAtTime(volume, base + start + Math.min(0.025, duration * 0.25));
        gain.gain.exponentialRampToValueAtTime(0.0001, base + start + duration);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(base + start);
        oscillator.stop(base + start + duration + 0.015);
      };
      const patterns = {
        feed:    [[587,0,.13,.027],[784,.11,.15,.027],[988,.23,.21,.025]],
        play:    [[440,0,.18,.035,'triangle',720],[660,.13,.16,.028,'triangle',880],[880,.26,.12,.022]],
        groom:   [[1046,0,.18,.021],[1318,.10,.22,.020],[1568,.22,.28,.018]],
        rest:    [[523,0,.24,.018],[392,.18,.29,.016],[330,.42,.38,.014]],
        pet:     [[660,0,.12,.022],[880,.10,.19,.019]],
        refill:  [[392,0,.13,.027],[523,.12,.14,.026],[659,.25,.17,.024],[784,.39,.23,.021]]
      };
      (patterns[kind] || patterns.pet).forEach(args => tone(...args));
    } catch (_) { /* Sound is optional; gameplay must never depend on audio support. */ }
  }

  function chaseYarn(sequenceName = 'box', loops = 2) {
    const sequence = sequences[sequenceName];
    const yarn = $('yarnProp');
    const duration = sequence.interval * sequence.frames.length * loops;
    yarn.classList.remove('is-chasing');
    yarn.style.setProperty('--chase-duration', `${duration}ms`);
    void yarn.offsetWidth;
    yarn.classList.add('is-chasing');
    setTimeout(() => yarn.classList.remove('is-chasing'), duration + 80);
  }

  function specialTreatMoment() {
    say('a tiny thank-you, just for you ♡', 2400);
    toast('You made this little home extra happy. ♡');
    floatie('♡', 49, 34, 'treat');
    floatie('✦', 57, 28, 'treat-star');
    floatie('♡', 64, 39, 'treat');
    floatie('✧', 43, 43, 'treat-star');
  }

  async function refillFood() {
    if (state.food >= FEED_CAPACITY) {
      say('my bowl is already full ♡');
      toast('The food bowl is all stocked up.');
      return;
    }
    try {
      await sendSharedAction('refill');
      playSfx('refill');
      $('bowlProp').classList.add('prop-active');
      setTimeout(() => $('bowlProp').classList.remove('prop-active'), 700);
      say('oh! a fresh bowl. thank you ♡');
      toast('Food bowl refilled — four little snacks ready for everyone.');
      floatie('✦', 84, 54, 'sparkle');
      floatie('♡', 88, 48, 'heart');
    } catch (error) {
      toast(error.message || 'The bowl could not be refilled. Please try again.');
    }
  }

  async function runAction(action) {
    if (!['feed','play','groom','rest','pet'].includes(action)) return;
    if (action === 'feed' && state.food <= 0) { await refillFood(); return; }
    if (action === 'feed' && state.hunger >= 96) {
      say('my tummy is already full ♡');
      toast('The cat is full — save the snack for later.');
      return;
    }
    if (action === 'play' && state.energy < 15) {
      say('too sleepy for zoomies…');
      toast('A little nap before playtime would help.');
      return;
    }

    try {
      const result = await sendSharedAction(action);
      const messages = {
        feed: ['nom nom… thank you!', 'A little snack for a happy tummy.'],
        play: ['the yarn is mine!', 'Playtime! A little joy, a little zoom.'],
        groom: ['all fluffy and fancy ♡', 'A gentle brush and a few sparkles.'],
        rest: ['mmm… cozy dreams', 'A soft little rest in the pink bed.'],
        pet: ['purrrr… that is nice', 'The cat appreciates the gentle pets.']
      };
      const [message, line] = messages[action];
      if (action === 'feed' || action === 'play' || action === 'groom' || action === 'rest' || action === 'pet') animateCat(action);
      if (action === 'play') {
        const playSequenceName = state.playCount % 3 === 0 ? 'dracula' : 'box';
        playSequence(playSequenceName, 2, 'idle');
        chaseYarn(playSequenceName, 2);
      }
      say(message);
      littleReaction(action);
      toast(line);
      playSfx(action);
      if (state.careCount > 0 && state.careCount % 4 === 0) setTimeout(specialTreatMoment, 620);
      if (action === 'rest') {
        const bed = $('bedProp'); bed.classList.add('prop-active');
        setTimeout(() => bed.classList.remove('prop-active'), 900);
      }
      if (action === 'feed') {
        const bowl = $('bowlProp'); bowl.classList.add('prop-active');
        setTimeout(() => bowl.classList.remove('prop-active'), 650);
      }
      if (action === 'play') {
        const yarn = $('yarnProp'); yarn.classList.add('prop-active');
        setTimeout(() => yarn.classList.remove('prop-active'), 650);
      }
    } catch (error) {
      console.error('Shared cat action failed:', error);
      toast(error.message || 'That action did not go through. Please try again.');
      await refreshSharedState();
    }
  }

  document.querySelectorAll('[data-action]').forEach(button => {
    button.addEventListener('click', () => runAction(button.dataset.action));
  });
  $('bedProp').addEventListener('click', () => runAction('rest'));
  $('bowlProp').addEventListener('click', () => state.food <= 0 ? refillFood() : runAction('feed'));
  $('yarnProp').addEventListener('click', () => runAction('play'));
  hitbox.addEventListener('click', () => runAction('pet'));

  $('soundToggle').addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    saveState();
    render();
    if (state.soundEnabled) playSfx('pet');
    toast(state.soundEnabled ? 'Little sound effects are on ♡' : 'Sound effects muted.');
  });

  function updateClock() {
    $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  render();
  renderDiary([]);
  updateClock();
  playSequence('idle', Infinity, null);
  say('mrrp! connecting to our little home…', 0);
  refreshSharedState(true).then(() => {
    connectSharedUpdates();
    speakForMood(true);
  });
  setInterval(() => speakForMood(true), 42000);
  setInterval(() => {
    updateClock();
    if (moodKey() !== lastMoodKey) speakForMood(true);
  }, 60000);
})();
