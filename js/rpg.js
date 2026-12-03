/**
 * ARC - LifeUp Pro RPG Engine
 * Manages Hero Level, EXP, HP, 5 Attributes/Skills, Built-in & Custom Achievements,
 * and Daily Feelings / Journal check-ins.
 */

import { store } from './store.js';
import {
  getLocalDateString,
  getAllTasks,
  getAllFocusSessions,
  getAllShopPurchases,
  getAllAchievements,
  saveAchievement,
  deleteAchievement,
  getAllFeelings,
  saveFeeling,
  deleteFeeling
} from './db.js';
import { playSound, ensureAudioContext } from './sound.js';
import { calculateStreak } from './streak.js';

const RPG_STORAGE_KEY = 'arc_rpg_profile';

export const DIFFICULTIES = Object.freeze({
  easy: { label: 'EASY', mult: 0.7, exp: 10, hpPenalty: 5 },
  normal: { label: 'NORMAL', mult: 1.0, exp: 20, hpPenalty: 10 },
  hard: { label: 'HARD', mult: 1.5, exp: 35, hpPenalty: 15 },
  epic: { label: 'EPIC', mult: 2.5, exp: 60, hpPenalty: 25 }
});

export const SKILL_DEFS = Object.freeze({
  discipline: { name: 'Discipline', icon: '⚔️' },
  focus: { name: 'Focus', icon: '🎯' },
  knowledge: { name: 'Knowledge', icon: '📘' },
  vitality: { name: 'Vitality', icon: '❤️' },
  creativity: { name: 'Creativity', icon: '✨' }
});

const BUILTIN_ACHIEVEMENTS = [
  {
    id: 'builtin_first_task',
    title: 'First Step',
    description: 'Complete your very first task.',
    icon: '✅',
    coinReward: 15,
    expReward: 25,
    conditionType: 'tasks_completed',
    targetCount: 1,
    isCustom: false
  },
  {
    id: 'builtin_task_5',
    title: 'Task Crusher',
    description: 'Complete 5 tasks total.',
    icon: '⚔️',
    coinReward: 30,
    expReward: 50,
    conditionType: 'tasks_completed',
    targetCount: 5,
    isCustom: false
  },
  {
    id: 'builtin_task_25',
    title: 'Quest Master',
    description: 'Complete 25 tasks total.',
    icon: '👑',
    coinReward: 100,
    expReward: 150,
    conditionType: 'tasks_completed',
    targetCount: 25,
    isCustom: false
  },
  {
    id: 'builtin_focus_1',
    title: 'Deep Worker',
    description: 'Finish 1 clean Focus session.',
    icon: '⏱️',
    coinReward: 20,
    expReward: 30,
    conditionType: 'focus_completed',
    targetCount: 1,
    isCustom: false
  },
  {
    id: 'builtin_focus_5',
    title: 'Monk Mode',
    description: 'Finish 5 clean Focus sessions.',
    icon: '🧘',
    coinReward: 60,
    expReward: 80,
    conditionType: 'focus_completed',
    targetCount: 5,
    isCustom: false
  },
  {
    id: 'builtin_streak_3',
    title: '3-Day Flame',
    description: 'Reach a 3-day productivity streak.',
    icon: '🔥',
    coinReward: 50,
    expReward: 75,
    conditionType: 'best_streak',
    targetCount: 3,
    isCustom: false
  },
  {
    id: 'builtin_shop_1',
    title: 'Treat Yourself',
    description: 'Buy your first item from the Reward Shop.',
    icon: '🛍️',
    coinReward: 20,
    expReward: 30,
    conditionType: 'shop_purchases',
    targetCount: 1,
    isCustom: false
  },
  {
    id: 'builtin_level_3',
    title: 'Rising Hero',
    description: 'Reach Hero Level 3.',
    icon: '⭐',
    coinReward: 50,
    expReward: 50,
    conditionType: 'hero_level',
    targetCount: 3,
    isCustom: false
  }
];

let uiHelpers = {
  showToast: () => {},
  openModal: () => {},
  closeModal: () => {},
  confirmAction: (_, cb) => cb(),
  grantBonusCoins: async () => {}
};

export function registerRpgHelpers(helpers) {
  uiHelpers = { ...uiHelpers, ...helpers };
}

function createDefaultProfile() {
  const skills = {};
  Object.entries(SKILL_DEFS).forEach(([k, def]) => {
    skills[k] = { name: def.name, icon: def.icon, exp: 0, level: 1 };
  });
  return {
    level: 1,
    exp: 0,
    hp: 100,
    maxHp: 100,
    skills
  };
}

export function expRequiredForLevel(level) {
  return Math.max(100, level * 100);
}

// ============================================================================
// RPG PROFILE PERSISTENCE
// ============================================================================

export function getRpgProfile() {
  const fromStore = store.get('rpgProfile');
  if (fromStore) return fromStore;

  try {
    const raw = localStorage.getItem(RPG_STORAGE_KEY);
    if (!raw) {
      const def = createDefaultProfile();
      localStorage.setItem(RPG_STORAGE_KEY, JSON.stringify(def));
      store.set('rpgProfile', def, { broadcast: false, notify: false });
      return def;
    }
    const parsed = JSON.parse(raw);
    const merged = { ...createDefaultProfile(), ...parsed };
    merged.skills = { ...createDefaultProfile().skills, ...(parsed.skills || {}) };
    store.set('rpgProfile', merged, { broadcast: false, notify: false });
    return merged;
  } catch (e) {
    const def = createDefaultProfile();
    store.set('rpgProfile', def, { broadcast: false, notify: false });
    return def;
  }
}

export function saveRpgProfile(profile) {
  localStorage.setItem(RPG_STORAGE_KEY, JSON.stringify(profile));
  store.set('rpgProfile', profile);
  renderHeroHud(profile);
  return profile;
}

export function resetRpgProfile() {
  localStorage.removeItem(RPG_STORAGE_KEY);
  const def = createDefaultProfile();
  localStorage.setItem(RPG_STORAGE_KEY, JSON.stringify(def));
  store.set('rpgProfile', def, { broadcast: false, notify: false });
  renderHeroHud(def);
  return def;
}

// ============================================================================
// EXP, SKILLS & HP LOGIC
// ============================================================================

export function grantExp(amount, skillKey = 'discipline') {
  const pts = Math.max(0, parseInt(amount, 10) || 0);
  if (pts === 0) return { leveledUp: false, profile: getRpgProfile() };

  const profile = getRpgProfile();
  profile.exp += pts;

  let leveledUp = false;
  while (profile.exp >= expRequiredForLevel(profile.level)) {
    profile.exp -= expRequiredForLevel(profile.level);
    profile.level += 1;
    profile.maxHp = 100 + (profile.level - 1) * 10;
    profile.hp = profile.maxHp; // Full heal on level up!
    leveledUp = true;
  }

  let skillLeveledUp = false;
  if (skillKey && profile.skills[skillKey]) {
    const sk = profile.skills[skillKey];
    sk.exp += pts;
    const needed = Math.max(50, sk.level * 50);
    while (sk.exp >= Math.max(50, sk.level * 50)) {
      sk.exp -= Math.max(50, sk.level * 50);
      sk.level += 1;
      skillLeveledUp = true;
    }
  }

  saveRpgProfile(profile);

  if (leveledUp) {
    ensureAudioContext();
    playSound('retro');
    uiHelpers.showToast(`LEVEL UP! HERO IS NOW LVL ${profile.level} (FULL HP!)`);
  } else if (skillLeveledUp && skillKey && profile.skills[skillKey]) {
    uiHelpers.showToast(`${profile.skills[skillKey].icon} ${profile.skills[skillKey].name.toUpperCase()} LVL ${profile.skills[skillKey].level}!`);
  }

  return { leveledUp, skillLeveledUp, profile };
}

export function healHp(amount) {
  const pts = Math.max(0, parseInt(amount, 10) || 0);
  const profile = getRpgProfile();
  const prev = profile.hp;
  profile.hp = Math.min(profile.maxHp, profile.hp + pts);
  saveRpgProfile(profile);
  return { healed: profile.hp - prev, hp: profile.hp, maxHp: profile.maxHp };
}

export function damageHp(amount) {
  const pts = Math.max(0, parseInt(amount, 10) || 0);
  const profile = getRpgProfile();
  profile.hp -= pts;
  let knockedOut = false;

  if (profile.hp <= 0) {
    knockedOut = true;
    profile.hp = Math.round(profile.maxHp * 0.5); // Revive at 50% HP
  }

  saveRpgProfile(profile);
  return { knockedOut, hp: profile.hp, maxHp: profile.maxHp };
}

// ============================================================================
// HERO HUD RENDERING
// ============================================================================

export function renderHeroHud(profile = getRpgProfile()) {
  const lvlEl = document.getElementById('hero-level-badge');
  const expTextEl = document.getElementById('hero-exp-text');
  const expBarEl = document.getElementById('hero-exp-bar');
  const hpTextEl = document.getElementById('hero-hp-text');
  const hpBarEl = document.getElementById('hero-hp-bar');

  const needed = expRequiredForLevel(profile.level);
  const expPct = Math.min(100, Math.round((profile.exp / needed) * 100));
  const hpPct = Math.min(100, Math.max(0, Math.round((profile.hp / profile.maxHp) * 100)));

  if (lvlEl) lvlEl.textContent = `LVL ${profile.level}`;
  if (expTextEl) expTextEl.textContent = `${profile.exp}/${needed} EXP`;
  if (expBarEl) expBarEl.style.width = `${expPct}%`;
  if (hpTextEl) hpTextEl.textContent = `${profile.hp}/${profile.maxHp} HP`;
  if (hpBarEl) {
    hpBarEl.style.width = `${hpPct}%`;
    hpBarEl.style.backgroundColor = hpPct <= 30 ? 'var(--tomato)' : 'var(--teal)';
  }
}

export function renderSkillsModal() {
  const profile = getRpgProfile();
  const listEl = document.getElementById('rpg-skills-list');
  if (!listEl) return;

  listEl.innerHTML = Object.entries(profile.skills)
    .map(([key, sk]) => {
      const needed = Math.max(50, sk.level * 50);
      const pct = Math.min(100, Math.round((sk.exp / needed) * 100));
      return `
        <div class="skill-stat-row">
          <div class="skill-stat-head">
            <span>${escapeHTML(sk.icon)} <strong>${escapeHTML(sk.name.toUpperCase())}</strong></span>
            <span class="streak-status-badge met">LVL ${sk.level}</span>
          </div>
          <div class="pixel-bar-container" style="height:12px;">
            <div class="pixel-bar-fill" style="width:${pct}%; background-color:var(--mustard);"></div>
          </div>
          <div style="font-size:14px; color:var(--ink-dim); text-align:right;">
            ${sk.exp} / ${needed} EXP
          </div>
        </div>
      `;
    })
    .join('');
}

// ============================================================================
// ACHIEVEMENTS (BUILT-IN + CUSTOM MILESTONES)
// ============================================================================

export async function ensureBuiltinAchievements() {
  const existing = await getAllAchievements();
  const existingIds = new Set(existing.map((a) => a.id));

  for (const b of BUILTIN_ACHIEVEMENTS) {
    if (!existingIds.has(b.id)) {
      await saveAchievement({
        ...b,
        unlocked: false,
        unlockedAt: null
      });
    }
  }
}

export async function evaluateAchievements() {
  await ensureBuiltinAchievements();
  const [achievements, allTasks, allSessions, allPurchases] = await Promise.all([
    getAllAchievements(),
    getAllTasks(),
    getAllFocusSessions(),
    getAllShopPurchases()
  ]);

  const completedTasks = allTasks.filter((t) => t.completed).length;
  const cleanSessions = allSessions.filter((s) => !s.isBroken).length;
  const streakStats = calculateStreak(allTasks, allSessions);
  const profile = getRpgProfile();

  const metrics = {
    tasks_completed: completedTasks,
    focus_completed: cleanSessions,
    best_streak: streakStats.bestStreak,
    shop_purchases: allPurchases.length,
    hero_level: profile.level
  };

  let newlyUnlocked = 0;

  for (const ach of achievements) {
    if (ach.unlocked || ach.isCustom) continue;
    const currentVal = metrics[ach.conditionType] || 0;
    if (currentVal >= (ach.targetCount || 1)) {
      ach.unlocked = true;
      ach.unlockedAt = Date.now();
      await saveAchievement(ach);
      newlyUnlocked++;

      if (ach.coinReward > 0) {
        await uiHelpers.grantBonusCoins(ach.coinReward, `Achievement: ${ach.title}`, ach.id);
      }
      if (ach.expReward > 0) {
        grantExp(ach.expReward, 'discipline');
      }

      ensureAudioContext();
      playSound('retro');
      uiHelpers.showToast(`ACHIEVEMENT UNLOCKED: ${ach.icon} ${ach.title.toUpperCase()}!`);
    }
  }

  return newlyUnlocked;
}

export async function renderAchievementsModal() {
  await ensureBuiltinAchievements();
  const listEl = document.getElementById('achievements-list');
  if (!listEl) return;

  const achievements = await getAllAchievements();
  const sorted = [...achievements].sort((a, b) => Number(b.unlocked) - Number(a.unlocked));

  listEl.innerHTML = '';
  sorted.forEach((ach) => {
    const row = document.createElement('div');
    row.className = `achievement-row ${ach.unlocked ? 'unlocked' : ''}`;
    row.innerHTML = `
      <div class="achievement-main">
        <span class="achievement-icon">${escapeHTML(ach.icon || '🏆')}</span>
        <div class="achievement-info">
          <div class="achievement-title">${escapeHTML(ach.title)}</div>
          <div class="achievement-desc">${escapeHTML(ach.description || '')}</div>
          <div class="achievement-rewards">+${ach.coinReward || 0} 🪙 &bull; +${ach.expReward || 0} EXP</div>
        </div>
      </div>
      <div class="achievement-actions">
        ${
          ach.unlocked
            ? `<span class="streak-status-badge met">UNLOCKED</span>`
            : ach.isCustom
            ? `<button class="btn btn-sm btn-primary claim-ach-btn">CLAIM</button>`
            : `<span class="streak-status-badge">LOCKED</span>`
        }
        ${ach.isCustom ? `<button class="btn btn-sm btn-icon del-ach-btn" title="Delete">&#x2715;</button>` : ''}
      </div>
    `;

    row.querySelector('.claim-ach-btn')?.addEventListener('click', async () => {
      ach.unlocked = true;
      ach.unlockedAt = Date.now();
      await saveAchievement(ach);
      if (ach.coinReward > 0) {
        await uiHelpers.grantBonusCoins(ach.coinReward, `Achievement: ${ach.title}`, ach.id);
      }
      if (ach.expReward > 0) {
        grantExp(ach.expReward, 'discipline');
      }
      ensureAudioContext();
      playSound('retro');
      uiHelpers.showToast(`CLAIMED: ${ach.title.toUpperCase()}!`);
      renderAchievementsModal();
    });

    row.querySelector('.del-ach-btn')?.addEventListener('click', async () => {
      await deleteAchievement(ach.id);
      renderAchievementsModal();
    });

    listEl.appendChild(row);
  });
}

// ============================================================================
// FEELINGS / REFLECTION CHECK-IN JOURNAL
// ============================================================================

export async function renderFeelingsModal() {
  const listEl = document.getElementById('feelings-list');
  if (!listEl) return;

  const entries = await getAllFeelings();
  const sorted = [...entries].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 20);

  if (sorted.length === 0) {
    listEl.innerHTML = `<div class="retro-empty-state">NO REFLECTIONS YET. LOG YOUR MOOD FOR +5 EXP!</div>`;
    return;
  }

  listEl.innerHTML = '';
  sorted.forEach((f) => {
    const row = document.createElement('div');
    row.className = 'feeling-entry-row';
    const timeStr = new Date(f.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `
      <div class="feeling-entry-top">
        <span><strong>${escapeHTML(f.mood)}</strong> &bull; ${escapeHTML(f.date)} ${timeStr}</span>
        <button class="btn btn-sm btn-icon del-feeling-btn" title="Delete entry">&#x2715;</button>
      </div>
      <div class="feeling-entry-text">${escapeHTML(f.text)}</div>
    `;
    row.querySelector('.del-feeling-btn')?.addEventListener('click', async () => {
      await deleteFeeling(f.id);
      renderFeelingsModal();
    });
    listEl.appendChild(row);
  });
}

export function setupRpgBindings() {
  renderHeroHud();

  const openSkillsBtn = document.getElementById('open-skills-btn');
  const openAchBtn = document.getElementById('open-achievements-btn');
  const openFeelingsBtn = document.getElementById('open-feelings-btn');

  if (openSkillsBtn) {
    openSkillsBtn.addEventListener('click', () => {
      renderSkillsModal();
      uiHelpers.openModal('modal-rpg-skills');
    });
  }

  if (openAchBtn) {
    openAchBtn.addEventListener('click', async () => {
      await renderAchievementsModal();
      uiHelpers.openModal('modal-achievements');
    });
  }

  if (openFeelingsBtn) {
    openFeelingsBtn.addEventListener('click', async () => {
      await renderFeelingsModal();
      uiHelpers.openModal('modal-feelings');
    });
  }

  // Custom Achievement Add Form
  const addAchBtn = document.getElementById('add-custom-ach-btn');
  if (addAchBtn) {
    addAchBtn.addEventListener('click', async () => {
      const titleInput = document.getElementById('custom-ach-title');
      const coinInput = document.getElementById('custom-ach-coins');
      const expInput = document.getElementById('custom-ach-exp');
      const title = (titleInput?.value || '').trim();
      if (!title) {
        uiHelpers.showToast('ACHIEVEMENT TITLE REQUIRED');
        return;
      }

      await saveAchievement({
        title,
        description: 'Custom milestone',
        icon: '🏆',
        coinReward: Math.max(5, parseInt(coinInput?.value, 10) || 25),
        expReward: Math.max(5, parseInt(expInput?.value, 10) || 30),
        isCustom: true,
        unlocked: false,
        unlockedAt: null
      });

      if (titleInput) titleInput.value = '';
      uiHelpers.showToast('CUSTOM ACHIEVEMENT ADDED');
      renderAchievementsModal();
    });
  }

  // Save Feeling / Reflection Check-in
  const saveFeelingBtn = document.getElementById('save-feeling-btn');
  if (saveFeelingBtn) {
    saveFeelingBtn.addEventListener('click', async () => {
      const moodSelect = document.getElementById('feeling-mood-select');
      const textInput = document.getElementById('feeling-text-input');
      const text = (textInput?.value || '').trim();
      if (!text) {
        uiHelpers.showToast('WRITE A QUICK THOUGHT FIRST');
        return;
      }

      await saveFeeling({
        mood: moodSelect?.value || '🔥 Motivated',
        text,
        date: getLocalDateString(),
        timestamp: Date.now()
      });

      if (textInput) textInput.value = '';
      grantExp(5, 'creativity');
      uiHelpers.showToast('LOGGED FEELING! +5 CREATIVITY EXP');
      renderFeelingsModal();
    });
  }

  store.subscribe('rpgProfile', (profile) => {
    if (profile) renderHeroHud(profile);
  });
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
