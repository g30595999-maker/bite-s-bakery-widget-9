(() => {
  'use strict';

  const SAVE_KEY = 'mochi-little-room-save-v3'; // keep the existing key so current care progress is preserved
  const LEGACY_KEYS = ['calico-companion-save-v2', 'calico-companion-save-v1'];
  const NOW = () => Date.now();
  const DEFAULTS = {
    hunger: 78, happiness: 86, cleanliness: 92, energy: 74,
    food: 4, soundEnabled: true, lastTick: NOW(), playCount: 0, careCount: 0, diaryDate: '', diaryText: '', diaryKind: 'daily', diaryMilestones: [], pendingDiaryEvents: [], visitDates: [], lastAction: 'welcome'
  };

  const $ = (id) => document.getElementById(id);
  const sprite = $('mochiSprite');
  const hitbox = $('petMochi');
  const speech = $('speech');
  const reactionLayer = $('reactionLayer');
  const bowlImage = $('foodBowlImage');
  const foodCount = $('foodCount');
  const bowlProp = $('bowlProp');
  const FEED_CAPACITY = 4;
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

  function safeRead(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }

  function loadState() {
    const current = safeRead(SAVE_KEY);
    if (current && typeof current === 'object') {
      return {
        ...DEFAULTS,
        ...current,
        food: Number.isFinite(Number(current.food)) ? Math.max(0, Math.min(FEED_CAPACITY, Math.round(Number(current.food)))) : DEFAULTS.food,
        soundEnabled: current.soundEnabled !== false
      };
    }
    for (const key of LEGACY_KEYS) {
      const legacy = safeRead(key);
      if (legacy && typeof legacy === 'object') {
        const migrated = {
          ...DEFAULTS,
          hunger: clamp(legacy.hunger ?? DEFAULTS.hunger),
          happiness: clamp(legacy.happiness ?? DEFAULTS.happiness),
          cleanliness: clamp(legacy.cleanliness ?? DEFAULTS.cleanliness),
          energy: clamp(legacy.energy ?? DEFAULTS.energy),
          food: DEFAULTS.food,
          soundEnabled: true,
          lastTick: Number(legacy.lastTick) || NOW(),
          playCount: Number(legacy.playCount) || 0
        };
        try { localStorage.setItem(SAVE_KEY, JSON.stringify(migrated)); } catch (_) {}
        return migrated;
      }
    }
    return { ...DEFAULTS };
  }

  function saveState() {
    state.lastTick = NOW();
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (_) { /* Storage may be blocked in some embed contexts. */ }
  }

  function decayWhileAway() {
    const now = NOW();
    const elapsedHours = Math.min(36, Math.max(0, (now - (Number(state.lastTick) || now)) / 3600000));
    if (elapsedHours <= 0) return;
    state.hunger = clamp(state.hunger - elapsedHours * 2.0);
    state.happiness = clamp(state.happiness - elapsedHours * 0.8);
    state.cleanliness = clamp(state.cleanliness - elapsedHours * 0.7);
    state.energy = clamp(state.energy - elapsedHours * 1.0);
    state.lastTick = now;
    saveState();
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

  // Everyday diary notes stay within the story: Rover is temporarily away,
  // and the cat is keeping Luuk company until Rover comes home.
  const diaryEntries = [
    'Luuk left his coat over the chair again. I have appointed myself its guardian until he gets back.',
    'Rover is away for a little while, but Luuk still tells me when the house will feel busy again.',
    'I kept one ear turned toward the door today. Just in case Rover comes home a little earlier.',
    'The doctor came home smelling faintly of warm baked treats. I conducted a very careful sleeve inspection.',
    'A patch of sunshine found the rug. I supervised it from a very important position.',
    'The yarn moved about three inches today. A very productive afternoon, if I do say so myself.',
    'Luuk read beside me for a while. I listened closely, even when the story was not about cats.',
    'Rover’s place is still here. I like knowing it will be used again when they come home.',
    'I heard Luuk humming while he tidied up. I think the house sounds nicer with a little music.',
    'I practiced my most welcoming face in case someone familiar walks through the door.',
    'The bed was especially soft today. I left a little warm spot for when Rover returns.',
    'Luuk checked on me between things. He always remembers the important things.',
    'I watched the doorway for a while, then decided a nap was a very sensible use of my time.',
    'The house was quiet, but not lonely. Luuk was nearby, and I had my little routines.',
    'I tucked the yarn beside my paws so it would be ready for the next visitor.',
    'I think I am getting quite good at keeping Luuk company until Rover is back.'
  ];

  const diaryMilestoneEntries = {
    firstVisit: 'A new visitor found my little corner today. Luuk says it is nice to have company while Rover is away.',
    firstFeed: 'My first snack from you! I think we are going to get along very well.',
    firstPlay: 'You rolled the yarn just for me. I almost forgot to look dignified.',
    firstGroom: 'You helped me get all tidy. Luuk says I look very presentable.',
    firstRest: 'I tried the little bed after you tucked me in. I saved the warmest spot for when Rover comes home.',
    firstPet: 'You gave me a gentle little pat. I think I shall remember you.',
    returnVisit: 'You came back! I am getting used to having a kind visitor while Rover is away.'
  };

  function localDateKey(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  }

  function seasonalDiaryEntry(date) {
    const month = date.getMonth() + 1;
    const day = date.getDate();
    if (month === 1 && day === 1) return 'A brand-new year. Luuk says there will be more little adventures when Rover comes home.';
    if (month === 2 && day === 14) return 'There is a little extra love in the air today. I am keeping some safe for Rover’s return.';
    if (month === 10 && day === 31) return 'Something rustled outside the window. I was brave about it for at least three whole seconds.';
    if (month === 12 && (day === 24 || day === 25)) return 'The house feels extra cosy today. I hope Rover gets to share a peaceful holiday with us soon.';
    if (month === 12 && day === 31) return 'One more quiet evening before the year turns. I hope the next one brings familiar footsteps home.';
    if (date.getDay() === 0 || date.getDay() === 6) return 'It feels like a slower kind of day. Luuk is home a little more, and I am making the most of it.';
    // Gentle month/season notes are calendar-based, not claims about the visitor’s local weather.
    if ([3, 4, 5].includes(month)) return 'The days are changing a little. I found a new favourite patch of light on the floor.';
    if ([6, 7, 8].includes(month)) return 'A slow afternoon suits me just fine. Luuk says there is no rush; Rover will be home when the time is right.';
    if ([9, 10, 11].includes(month)) return 'The year is getting cosier. I have been keeping the softest corner ready for Rover.';
    return '';
  }

  function saveDiaryNote(text, kind) {
    state.diaryDate = localDateKey();
    state.diaryText = text;
    state.diaryKind = kind;
    $('diaryEntry').textContent = text;
    const date = new Date();
    $('diaryDate').textContent = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    $('diaryDate').title = kind === 'memory' ? 'A little memory from your time together' : kind === 'seasonal' ? 'A little seasonal note' : 'Today’s diary note';
    saveState();
  }

  function queueDiaryMilestone(key) {
    state.diaryMilestones = Array.isArray(state.diaryMilestones) ? state.diaryMilestones : [];
    state.pendingDiaryEvents = Array.isArray(state.pendingDiaryEvents) ? state.pendingDiaryEvents : [];
    if (state.diaryMilestones.includes(key) || !diaryMilestoneEntries[key]) return;
    state.diaryMilestones.push(key);
    const event = { key, text: diaryMilestoneEntries[key] };
    // If today’s note is still a regular daily/seasonal note, let the new memory appear now.
    if (state.diaryDate === localDateKey() && state.diaryKind !== 'memory') {
      saveDiaryNote(event.text, 'memory');
    } else {
      state.pendingDiaryEvents.push(event);
      saveState();
    }
  }

  function updateDiary() {
    const today = localDateKey();
    state.diaryMilestones = Array.isArray(state.diaryMilestones) ? state.diaryMilestones : [];
    state.pendingDiaryEvents = Array.isArray(state.pendingDiaryEvents) ? state.pendingDiaryEvents : [];
    state.visitDates = Array.isArray(state.visitDates) ? state.visitDates : [];

    // Existing v5 saves already had a diary date. Treat that as a prior visit
    // rather than showing a misleading “new visitor” memory after upgrading.
    if (!state.visitDates.length && state.diaryDate && state.diaryText) {
      state.visitDates.push(state.diaryDate);
      if (!state.diaryMilestones.includes('firstVisit')) state.diaryMilestones.push('firstVisit');
    }

    if (!state.visitDates.includes(today)) {
      state.visitDates.push(today);
      // Keep a compact visit history; only the most recent year is useful for this widget.
      state.visitDates = state.visitDates.slice(-366);
      if (!state.diaryMilestones.includes('firstVisit')) queueDiaryMilestone('firstVisit');
      else if (state.visitDates.length === 2) queueDiaryMilestone('returnVisit');
    }

    if (state.diaryDate !== today || !state.diaryText) {
      if (state.pendingDiaryEvents.length) {
        const event = state.pendingDiaryEvents.shift();
        saveDiaryNote(event.text, 'memory');
      } else {
        const date = new Date();
        const seasonal = seasonalDiaryEntry(date);
        const seed = Number(today.replaceAll('-', ''));
        saveDiaryNote(seasonal || diaryEntries[seed % diaryEntries.length], seasonal ? 'seasonal' : 'daily');
      }
    } else {
      const date = new Date();
      $('diaryDate').textContent = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
      $('diaryDate').title = state.diaryKind === 'memory' ? 'A little memory from your time together' : state.diaryKind === 'seasonal' ? 'A little seasonal note' : 'Today’s diary note';
      $('diaryEntry').textContent = state.diaryText;
    }
    saveState();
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

  function refillFood() {
    if (state.food >= FEED_CAPACITY) {
      say('my bowl is already full ♡');
      toast('The food bowl is all stocked up.');
      return;
    }
    state.food = FEED_CAPACITY;
    state.lastAction = 'refill';
    saveState();
    render();
    playSfx('refill');
    $('bowlProp').classList.add('prop-active');
    setTimeout(() => $('bowlProp').classList.remove('prop-active'), 700);
    say('oh! a fresh bowl. thank you ♡');
    toast('Food bowl refilled — four little snacks ready.');
    floatie('✦', 84, 54, 'sparkle');
    floatie('♡', 88, 48, 'heart');
  }

  function runAction(action) {
    let message = '';
    let line = '';

    if (action === 'feed') {
      if (state.food <= 0) {
        refillFood();
        return;
      }
      if (state.hunger >= 96) {
        say('my tummy is already full ♡');
        toast('The cat is full — save the snack for later.');
        return;
      }
      state.food -= 1;
      state.hunger = clamp(state.hunger + 23);
      state.happiness = clamp(state.happiness + 4);
      message = 'nom nom… thank you!';
      line = 'A little snack for a happy tummy.';
      animateCat('feed');
    } else if (action === 'play') {
      if (state.energy < 15) {
        say('too sleepy for zoomies…');
        toast('A little nap before playtime would help.');
        return;
      }
      state.happiness = clamp(state.happiness + 18);
      state.energy = clamp(state.energy - 11);
      state.hunger = clamp(state.hunger - 5);
      state.playCount += 1;
      message = 'the yarn is mine!';
      line = 'Playtime! A little joy, a little zoom.';
      animateCat('play');
      // A tiny costume surprise every third play: the supplied six-frame Dracula cat.
      const playSequenceName = state.playCount % 3 === 0 ? 'dracula' : 'box';
      playSequence(playSequenceName, 2, 'idle');
      chaseYarn(playSequenceName, 2);
    } else if (action === 'groom') {
      state.cleanliness = clamp(state.cleanliness + 24);
      state.happiness = clamp(state.happiness + 5);
      message = 'all fluffy and fancy ♡';
      line = 'A gentle brush and a few sparkles.';
      animateCat('groom');
    } else if (action === 'rest') {
      state.energy = clamp(state.energy + 25);
      state.happiness = clamp(state.happiness + 3);
      message = 'mmm… cozy dreams';
      line = 'A soft little rest in the pink bed.';
      animateCat('rest');
    } else if (action === 'pet') {
      state.happiness = clamp(state.happiness + 7);
      message = 'purrrr… that is nice';
      line = 'The cat appreciates the gentle pets.';
      animateCat('pet');
    } else {
      return;
    }

    state.lastAction = action;
    const milestoneKey = ({ feed: 'firstFeed', play: 'firstPlay', groom: 'firstGroom', rest: 'firstRest', pet: 'firstPet' })[action];
    if (milestoneKey) queueDiaryMilestone(milestoneKey);
    state.careCount = (Number(state.careCount) || 0) + 1;
    saveState();
    render();
    say(message);
    littleReaction(action);
    toast(line);
    playSfx(action);
    if (state.careCount % 4 === 0) setTimeout(specialTreatMoment, 620);
    if (action === 'rest') {
      const bed = $('bedProp');
      bed.classList.add('prop-active');
      setTimeout(() => bed.classList.remove('prop-active'), 900);
    }
    if (action === 'feed') {
      const bowl = $('bowlProp');
      bowl.classList.add('prop-active');
      setTimeout(() => bowl.classList.remove('prop-active'), 650);
    }
    if (action === 'play') {
      const yarn = $('yarnProp');
      yarn.classList.add('prop-active');
      setTimeout(() => yarn.classList.remove('prop-active'), 650);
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

  decayWhileAway();
  updateDiary();
  render();
  updateClock();
  playSequence('idle', Infinity, null);
  speakForMood(true);
  setInterval(() => speakForMood(true), 42000);
  setInterval(() => {
    decayWhileAway();
    updateDiary();
    render();
    updateClock();
    if (moodKey() !== lastMoodKey) speakForMood(true);
  }, 60000);
})();
