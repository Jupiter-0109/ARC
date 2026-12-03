/**
 * ARC - Economy, Daily Penalty & Custom Reward Shop Engine (LifeUp Pro Style)
 * Manages Coin balance, Task/Focus rewards, Midnight Daily Penalty audits,
 * user-created Shop Items, Inventory Bag, and Coin Audit Ledger.
 */

import { store } from './store.js';
import {
  getLocalDateString,
  getAllTasks,
  saveTask,
  getAllShopItems,
  saveShopItem,
  deleteShopItem,
  getAllShopPurchases,
  saveShopPurchase,
  deleteShopPurchase,
  getAllCoinLedger,
  saveCoinLedgerEntry
} from './db.js';
import { playSound, ensureAudioContext } from './sound.js';
import { DIFFICULTIES, grantExp, healHp, damageHp, evaluateAchievements } from './rpg.js';

const BALANCE_STORAGE_KEY = 'arc_coin_balance';
const ECONOMY_CONFIG_KEY = 'arc_economy_config';

const DEFAULT_ECONOMY_CONFIG = {
  taskReward: 10,
  focusReward: 20,
  penaltyEnabled: true,
  missedTaskPenalty: 10,
  idlePenaltyEnabled: true,
  idleDayPenalty: 15,
  allowNegative: false,
  lastAuditDate: null
};

const QUICK_SHOP_TEMPLATES = [
  { icon: '🧪', title: 'Health Potion (+30 HP)', price: 25, description: 'Restores 30 Hero HP immediately on use', repeatable: true, effect: 'heal_hp' },
  { icon: '📦', title: 'Mystery Coin Chest', price: 35, description: 'Randomly drops 15 to 80 bonus coins!', repeatable: true, effect: 'mystery_coins' },
  { icon: '📘', title: 'EXP Tome (+35 EXP)', price: 40, description: 'Grants +35 EXP toward your next Level', repeatable: true, effect: 'bonus_exp' },
  { icon: '🎮', title: '30m Gaming Session', price: 40, description: 'Guilt-free gaming break', repeatable: true, effect: 'none' },
  { icon: '☕', title: 'Favorite Coffee / Treat', price: 25, description: 'Grab a special drink or snack', repeatable: true, effect: 'none' }
];

let activeShopSubtab = 'store'; // 'store' | 'bag' | 'ledger'
let activeUiHelpers = {
  showToast: () => {},
  openModal: () => {},
  closeModal: () => {},
  confirmAction: (_, cb) => cb()
};

export function registerEconomyUIHelpers(helpers) {
  activeUiHelpers = { ...activeUiHelpers, ...helpers };
}

function getYesterdayDateStr(baseDate = new Date()) {
  const d = new Date(baseDate);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 1);
  return getLocalDateString(d);
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return getLocalDateString(d);
}

// ============================================================================
// COIN BALANCE & CONFIG PERSISTENCE
// ============================================================================

export function getCoinBalance() {
  const fromStore = store.get('coins');
  if (typeof fromStore === 'number' && !Number.isNaN(fromStore)) return fromStore;

  const raw = localStorage.getItem(BALANCE_STORAGE_KEY);
  const parsed = raw !== null ? parseInt(raw, 10) : 0;
  const val = Number.isNaN(parsed) ? 0 : parsed;
  store.set('coins', val, { broadcast: false, notify: false });
  return val;
}

export function setCoinBalance(newVal, { broadcast = true } = {}) {
  const config = getEconomyConfig();
  const numeric = parseInt(newVal, 10) || 0;
  const clamped = config.allowNegative ? numeric : Math.max(0, numeric);
  localStorage.setItem(BALANCE_STORAGE_KEY, String(clamped));
  store.set('coins', clamped, { broadcast });
  updateCoinBalanceBadges(clamped);
  return clamped;
}

export function getEconomyConfig() {
  const fromStore = store.get('economyConfig');
  if (fromStore) return fromStore;

  try {
    const raw = localStorage.getItem(ECONOMY_CONFIG_KEY);
    if (!raw) {
      const def = {
        ...DEFAULT_ECONOMY_CONFIG,
        lastAuditDate: getYesterdayDateStr()
      };
      localStorage.setItem(ECONOMY_CONFIG_KEY, JSON.stringify(def));
      store.set('economyConfig', def, { broadcast: false, notify: false });
      return def;
    }
    const parsed = { ...DEFAULT_ECONOMY_CONFIG, ...JSON.parse(raw) };
    if (!parsed.lastAuditDate) {
      parsed.lastAuditDate = getYesterdayDateStr();
    }
    store.set('economyConfig', parsed, { broadcast: false, notify: false });
    return parsed;
  } catch (e) {
    const def = {
      ...DEFAULT_ECONOMY_CONFIG,
      lastAuditDate: getYesterdayDateStr()
    };
    store.set('economyConfig', def, { broadcast: false, notify: false });
    return def;
  }
}

export function saveEconomyConfig(partial) {
  const current = getEconomyConfig();
  const updated = {
    taskReward: Math.max(1, parseInt(partial.taskReward, 10) || current.taskReward),
    focusReward: Math.max(1, parseInt(partial.focusReward, 10) || current.focusReward),
    penaltyEnabled: typeof partial.penaltyEnabled === 'boolean' ? partial.penaltyEnabled : current.penaltyEnabled,
    missedTaskPenalty: Math.max(0, parseInt(partial.missedTaskPenalty, 10) ?? current.missedTaskPenalty),
    idlePenaltyEnabled: typeof partial.idlePenaltyEnabled === 'boolean' ? partial.idlePenaltyEnabled : current.idlePenaltyEnabled,
    idleDayPenalty: Math.max(0, parseInt(partial.idleDayPenalty, 10) ?? current.idleDayPenalty),
    allowNegative: typeof partial.allowNegative === 'boolean' ? partial.allowNegative : current.allowNegative,
    lastAuditDate: partial.lastAuditDate !== undefined ? partial.lastAuditDate : current.lastAuditDate
  };
  localStorage.setItem(ECONOMY_CONFIG_KEY, JSON.stringify(updated));
  store.set('economyConfig', updated);
  return updated;
}

export function exportEconomyState() {
  return {
    balance: getCoinBalance(),
    config: getEconomyConfig()
  };
}

export function importEconomyState(state) {
  if (!state) return;
  if (state.config) saveEconomyConfig(state.config);
  if (typeof state.balance === 'number') setCoinBalance(state.balance);
}

export function resetEconomyLocalStorage() {
  localStorage.removeItem(BALANCE_STORAGE_KEY);
  localStorage.removeItem(ECONOMY_CONFIG_KEY);
  const def = { ...DEFAULT_ECONOMY_CONFIG, lastAuditDate: getYesterdayDateStr() };
  localStorage.setItem(ECONOMY_CONFIG_KEY, JSON.stringify(def));
  store.set('economyConfig', def, { broadcast: false, notify: false });
  setCoinBalance(0);
}

// ============================================================================
// LEDGER & COIN MUTATIONS
// ============================================================================

export async function recordCoinTransaction(delta, { type = 'adjust', reason = '', refId = null, date = null, silent = false } = {}) {
  const current = getCoinBalance();
  const config = getEconomyConfig();
  let next = current + delta;
  if (!config.allowNegative && next < 0) {
    next = 0;
  }
  const actualDelta = next - current;

  setCoinBalance(next);

  await saveCoinLedgerEntry({
    timestamp: Date.now(),
    date: date || getLocalDateString(),
    type,
    amount: actualDelta,
    balanceAfter: next,
    reason,
    refId
  });

  if (!silent && actualDelta !== 0) {
    ensureAudioContext();
    playSound(actualDelta > 0 ? 'coin' : 'penalty');
  }

  store.emit('economy_changed');
  return { balance: next, delta: actualDelta };
}

export function getNextRepeatDate(fromDateStr, repeatType) {
  if (!repeatType || repeatType === 'none') return null;
  const d = new Date((fromDateStr || getLocalDateString()) + 'T00:00:00');
  if (repeatType === 'daily') {
    d.setDate(d.getDate() + 1);
    return getLocalDateString(d);
  }
  if (repeatType === 'weekdays') {
    do {
      d.setDate(d.getDate() + 1);
    } while (d.getDay() === 0 || d.getDay() === 6);
    return getLocalDateString(d);
  }
  if (repeatType === 'weekly') {
    d.setDate(d.getDate() + 7);
    return getLocalDateString(d);
  }
  return null;
}

export async function spawnNextRepeatOccurrence(task) {
  if (!task || !task.repeat || task.repeat === 'none' || task.repeatSpawned) return null;
  const nextDate = getNextRepeatDate(task.date || getLocalDateString(), task.repeat);
  if (!nextDate) return null;

  const all = await getAllTasks();
  const exists = all.some(
    (t) => t.date === nextDate && t.title.toLowerCase() === task.title.toLowerCase() && !t.completed
  );
  if (exists) return null;

  task.repeatSpawned = true;
  await saveTask(task);

  const nextTask = {
    title: task.title,
    date: nextDate,
    time: task.time || '',
    goalId: task.goalId || null,
    reminder: null,
    coinReward: task.coinReward || null,
    difficulty: task.difficulty || 'normal',
    skill: task.skill || 'discipline',
    repeat: task.repeat,
    targetCount: task.targetCount || 1,
    currentCount: 0,
    completed: false
  };
  return saveTask(nextTask);
}

export async function awardCoinsForTaskToggle(task) {
  if (!task) return { delta: 0, exp: 0, balance: getCoinBalance() };
  const config = getEconomyConfig();
  const diff = DIFFICULTIES[task.difficulty] || DIFFICULTIES.normal;

  if (task.completed) {
    const baseCoin = parseInt(task.coinReward, 10) || Math.round(config.taskReward * diff.mult);
    const reward = Math.max(1, baseCoin);
    const expGain = diff.exp;
    const skillKey = task.skill || 'discipline';

    task.coinsAwarded = reward;
    const shouldGrantExp = !task.expAwarded;
    if (shouldGrantExp) task.expAwarded = expGain;
    await saveTask(task);

    const res = await recordCoinTransaction(reward, {
      type: 'earn_task',
      reason: `Task (${diff.label}): ${task.title}`,
      refId: task.id
    });

    if (shouldGrantExp) {
      grantExp(expGain, skillKey);
    }

    if (task.repeat && task.repeat !== 'none') {
      await spawnNextRepeatOccurrence(task);
    }

    await evaluateAchievements();
    return { ...res, exp: shouldGrantExp ? expGain : 0 };
  } else {
    const prevAwarded = parseInt(task.coinsAwarded, 10) || 0;
    task.coinsAwarded = 0;
    await saveTask(task);
    if (prevAwarded > 0) {
      const res = await recordCoinTransaction(-prevAwarded, {
        type: 'adjust',
        reason: `Unchecked task: ${task.title}`,
        refId: task.id,
        silent: true
      });
      return { ...res, exp: 0 };
    }
    return { delta: 0, exp: 0, balance: getCoinBalance() };
  }
}

export async function awardCoinsForFocusSession(session) {
  if (!session || session.isBroken) return { delta: 0, balance: getCoinBalance() };
  const config = getEconomyConfig();
  const reward = config.focusReward;
  const res = await recordCoinTransaction(reward, {
    type: 'earn_focus',
    reason: `Focus session (${session.duration || 25} min)`,
    refId: session.id
  });
  grantExp(30, 'focus');
  await evaluateAchievements();
  return res;
}

// ============================================================================
// DAILY PENALTY AUDIT ENGINE
// ============================================================================

/**
 * Checks completed past days since lastAuditDate up through yesterday.
 * Applies penalties for missed unfinished tasks (or idle days with 0 tasks done).
 * Returns report if any penalty occurred.
 */
export async function runDailyPenaltyAudit({ showModalIfPenalized = true } = {}) {
  const config = getEconomyConfig();
  const yesterdayStr = getYesterdayDateStr();

  if (!config.lastAuditDate) {
    saveEconomyConfig({ lastAuditDate: yesterdayStr });
    return null;
  }

  if (config.lastAuditDate >= yesterdayStr) {
    return null;
  }

  // Cap catch-up window at 7 days so long absences don't overwhelm the user
  let scanDate = addDays(config.lastAuditDate, 1);
  const minScanDate = addDays(yesterdayStr, -6);
  if (scanDate < minScanDate) {
    scanDate = minScanDate;
  }

  if (!config.penaltyEnabled) {
    saveEconomyConfig({ lastAuditDate: yesterdayStr });
    return null;
  }

  const allTasks = await getAllTasks();
  const breakdown = [];
  let totalPenalty = 0;
  let totalHpLost = 0;

  while (scanDate <= yesterdayStr) {
    const dayTasks = allTasks.filter((t) => t.date === scanDate);
    const completedCount = dayTasks.filter((t) => t.completed).length;
    const missedTasks = dayTasks.filter((t) => !t.completed && !t.penaltyApplied);

    let dayPenalty = 0;
    let dayHpLost = 0;
    let idleApplied = false;

    if (missedTasks.length > 0 && config.missedTaskPenalty > 0) {
      for (const mt of missedTasks) {
        const diff = DIFFICULTIES[mt.difficulty] || DIFFICULTIES.normal;
        dayPenalty += Math.max(1, Math.round(config.missedTaskPenalty * diff.mult));
        dayHpLost += diff.hpPenalty;
        mt.penaltyApplied = true;
        await saveTask(mt);
      }
    } else if (config.idlePenaltyEnabled && completedCount === 0 && config.idleDayPenalty > 0) {
      dayPenalty += config.idleDayPenalty;
      dayHpLost += 15;
      idleApplied = true;
    }

    if (dayPenalty > 0 || dayHpLost > 0) {
      totalPenalty += dayPenalty;
      totalHpLost += dayHpLost;
      breakdown.push({
        date: scanDate,
        missedCount: missedTasks.length,
        missedIds: missedTasks.map((t) => t.id),
        missedTitles: missedTasks.map((t) => t.title),
        idleApplied,
        amount: dayPenalty,
        hpLost: dayHpLost
      });

      const reason =
        missedTasks.length > 0
          ? `Penalty (${scanDate}): ${missedTasks.length} missed task${missedTasks.length === 1 ? '' : 's'} (-${dayHpLost} HP)`
          : `Penalty (${scanDate}): 0 tasks completed (-${dayHpLost} HP)`;

      await recordCoinTransaction(-dayPenalty, {
        type: 'penalty',
        reason,
        date: scanDate,
        silent: true
      });
    }

    scanDate = addDays(scanDate, 1);
  }

  saveEconomyConfig({ lastAuditDate: yesterdayStr });

  let hpResult = { knockedOut: false, hp: 100, maxHp: 100 };
  if (totalHpLost > 0) {
    hpResult = damageHp(totalHpLost);
    if (hpResult.knockedOut) {
      await recordCoinTransaction(-20, {
        type: 'penalty',
        reason: 'HP hit 0 — Emergency Revive Fee',
        silent: true
      });
      totalPenalty += 20;
    }
  }

  if (totalPenalty > 0 || totalHpLost > 0) {
    ensureAudioContext();
    playSound('penalty');
    const report = {
      totalPenalty,
      totalHpLost,
      knockedOut: hpResult.knockedOut,
      breakdown,
      balanceAfter: getCoinBalance()
    };

    if (showModalIfPenalized) {
      showPenaltyReportModal(report);
    }
    store.emit('economy_changed');
    return report;
  }

  return null;
}

export function showPenaltyReportModal(report) {
  const modal = document.getElementById('modal-penalty-report');
  const summaryEl = document.getElementById('penalty-report-summary');
  const listEl = document.getElementById('penalty-report-list');
  const rescueBtn = document.getElementById('penalty-rescue-tasks-btn');

  if (!modal || !summaryEl || !listEl) return;

  const hpNote = report.totalHpLost ? ` &bull; <strong style="color:var(--tomato);">-${report.totalHpLost} HP</strong>` : '';
  const koNote = report.knockedOut ? ' (REVIVED AT 50% HP!)' : '';
  summaryEl.innerHTML = `DEDUCTED <strong style="color:var(--tomato);">-${report.totalPenalty} COINS</strong>${hpNote}${koNote} &bull; BAL: <strong>${report.balanceAfter}</strong>`;

  const allMissedIds = [];
  listEl.innerHTML = report.breakdown
    .map((day) => {
      allMissedIds.push(...day.missedIds);
      if (day.missedCount > 0) {
        return `
          <div class="penalty-day-row">
            <div class="penalty-day-head">
              <strong>${escapeHTML(day.date)}</strong>
              <span style="color:var(--tomato); font-weight:bold;">-${day.amount} 🪙 / -${day.hpLost} HP</span>
            </div>
            <div style="font-size:15px; color:var(--ink-dim);">
              Missed ${day.missedCount} task${day.missedCount === 1 ? '' : 's'}: ${day.missedTitles.map(escapeHTML).join(', ')}
            </div>
          </div>
        `;
      }
      return `
        <div class="penalty-day-row">
          <div class="penalty-day-head">
            <strong>${escapeHTML(day.date)}</strong>
            <span style="color:var(--tomato); font-weight:bold;">-${day.amount} 🪙 / -${day.hpLost} HP</span>
          </div>
          <div style="font-size:15px; color:var(--ink-dim);">No tasks completed for the day.</div>
        </div>
      `;
    })
    .join('');

  if (rescueBtn) {
    if (allMissedIds.length > 0) {
      rescueBtn.style.display = 'inline-flex';
      rescueBtn.onclick = async () => {
        const todayStr = getLocalDateString();
        const tasks = await getAllTasks();
        let moved = 0;
        for (const t of tasks) {
          if (allMissedIds.includes(t.id) && !t.completed) {
            t.date = todayStr;
            await saveTask(t);
            moved++;
          }
        }
        activeUiHelpers.closeModal('modal-penalty-report');
        activeUiHelpers.showToast(`MOVED ${moved} OVERDUE TASK${moved === 1 ? '' : 'S'} TO TODAY`);
        store.emit('tasks_changed');
      };
    } else {
      rescueBtn.style.display = 'none';
    }
  }

  activeUiHelpers.openModal('modal-penalty-report');
}

// ============================================================================
// UI SYNC: BADGES & RISK INDICATOR
// ============================================================================

export function updateCoinBalanceBadges(balance = getCoinBalance()) {
  const topCount = document.getElementById('top-coin-count');
  const shopBalance = document.getElementById('shop-wallet-balance');

  if (topCount) topCount.textContent = String(balance);
  if (shopBalance) shopBalance.textContent = String(balance);
}

export function renderTodayPenaltyHint(todayTasks = []) {
  const hintEl = document.getElementById('today-penalty-hint');
  if (!hintEl) return;

  const config = getEconomyConfig();
  if (!config.penaltyEnabled) {
    hintEl.style.display = 'none';
    return;
  }

  const pending = todayTasks.filter((t) => !t.completed);
  const completed = todayTasks.filter((t) => t.completed);

  hintEl.style.display = 'flex';
  if (pending.length > 0 && config.missedTaskPenalty > 0) {
    const risk = pending.length * config.missedTaskPenalty;
    hintEl.className = 'penalty-hint warning';
    hintEl.innerHTML = `<span>&#x26A0; ${pending.length} PENDING &bull; -${risk} COINS IF MISSED TODAY</span>`;
  } else if (completed.length > 0) {
    hintEl.className = 'penalty-hint safe';
    hintEl.innerHTML = `<span>&#x2714; ALL TODAY'S TASKS CLEAR &bull; NO PENALTY RISK</span>`;
  } else if (config.idlePenaltyEnabled && config.idleDayPenalty > 0) {
    hintEl.className = 'penalty-hint';
    hintEl.innerHTML = `<span>&#x1FA99; COMPLETE 1+ TASK TODAY TO AVOID -${config.idleDayPenalty} IDLE PENALTY</span>`;
  } else {
    hintEl.style.display = 'none';
  }
}

// ============================================================================
// SHOP TAB UI RENDERING & ACTIONS (LIFEUP PRO STYLE)
// ============================================================================

export async function renderShopView() {
  const balance = getCoinBalance();
  updateCoinBalanceBadges(balance);

  const [items, purchases, ledger] = await Promise.all([
    getAllShopItems(),
    getAllShopPurchases(),
    getAllCoinLedger()
  ]);

  // Update summary totals
  let totalEarned = 0;
  let totalSpent = 0;
  let totalPenalties = 0;
  ledger.forEach((entry) => {
    if (entry.type === 'earn_task' || entry.type === 'earn_focus') {
      totalEarned += Math.max(0, entry.amount || 0);
    } else if (entry.type === 'spend_shop') {
      totalSpent += Math.abs(entry.amount || 0);
    } else if (entry.type === 'penalty') {
      totalPenalties += Math.abs(entry.amount || 0);
    }
  });

  const earnedEl = document.getElementById('shop-stat-earned');
  const spentEl = document.getElementById('shop-stat-spent');
  const penaltyEl = document.getElementById('shop-stat-penalties');
  if (earnedEl) earnedEl.textContent = `+${totalEarned}`;
  if (spentEl) spentEl.textContent = `-${totalSpent}`;
  if (penaltyEl) penaltyEl.textContent = `-${totalPenalties}`;

  const unusedBagCount = purchases.filter((p) => !p.used).length;
  const bagTabBtn = document.getElementById('shop-subtab-bag');
  if (bagTabBtn) {
    bagTabBtn.textContent = `MY BAG (${unusedBagCount})`;
  }

  // Show active subtab panel
  const storePanel = document.getElementById('shop-panel-store');
  const bagPanel = document.getElementById('shop-panel-bag');
  const ledgerPanel = document.getElementById('shop-panel-ledger');

  if (storePanel) storePanel.style.display = activeShopSubtab === 'store' ? 'flex' : 'none';
  if (bagPanel) bagPanel.style.display = activeShopSubtab === 'bag' ? 'flex' : 'none';
  if (ledgerPanel) ledgerPanel.style.display = activeShopSubtab === 'ledger' ? 'flex' : 'none';

  document.querySelectorAll('.shop-subtab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-subtab') === activeShopSubtab);
  });

  renderShopItemsGrid(items, balance);
  renderShopBagList(purchases);
  renderCoinLedgerList(ledger);
}

function renderShopItemsGrid(items, balance) {
  const listEl = document.getElementById('shop-items-list');
  const emptyEl = document.getElementById('shop-empty-state');
  if (!listEl) return;

  listEl.innerHTML = '';

  const sorted = [...items].sort((a, b) => (a.price || 0) - (b.price || 0));

  if (sorted.length === 0) {
    if (emptyEl) emptyEl.style.display = 'flex';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';

  sorted.forEach((item) => {
    const price = Math.max(1, parseInt(item.price, 10) || 10);
    const outOfStock = !item.repeatable && typeof item.stock === 'number' && item.stock <= 0;
    const canAfford = balance >= price && !outOfStock;

    const card = document.createElement('div');
    card.className = `shop-item-card ${outOfStock ? 'sold-out' : ''}`;
    card.setAttribute('role', 'listitem');

    const stockLabel = item.repeatable
      ? `BOUGHT ${item.purchaseCount || 0}x`
      : outOfStock
      ? 'SOLD OUT'
      : `${item.stock} LEFT`;

    card.innerHTML = `
      <div class="shop-item-main">
        <div class="shop-item-icon" aria-hidden="true">${escapeHTML(item.icon || '🎁')}</div>
        <div class="shop-item-info">
          <div class="shop-item-title">${escapeHTML(item.title)}</div>
          ${item.description ? `<div class="shop-item-desc">${escapeHTML(item.description)}</div>` : ''}
          <div class="shop-item-meta">
            <span class="shop-stock-badge">${stockLabel}</span>
          </div>
        </div>
      </div>
      <div class="shop-item-actions">
        <button class="btn btn-sm ${canAfford ? 'btn-primary' : ''} buy-shop-item-btn" data-id="${item.id}" ${outOfStock ? 'disabled' : ''}>
          &#x1FA99; ${price} ${outOfStock ? 'OUT' : 'BUY'}
        </button>
        <div class="shop-item-manage">
          <button class="btn btn-sm btn-icon edit-shop-item-btn" data-id="${item.id}" aria-label="Edit shop item" title="Edit reward"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.5 0l4.5 4.5-9.5 9.5H2v-4.5l9.5-9.5zM1 15h14v1H1v-1z"/></svg></button>
          <button class="btn btn-sm btn-icon delete-shop-item-btn" data-id="${item.id}" aria-label="Delete shop item" title="Delete reward">&#x2715;</button>
        </div>
      </div>
    `;

    card.querySelector('.buy-shop-item-btn')?.addEventListener('click', () => buyShopItem(item));
    card.querySelector('.edit-shop-item-btn')?.addEventListener('click', () => openShopItemModal(item));
    card.querySelector('.delete-shop-item-btn')?.addEventListener('click', () => {
      activeUiHelpers.confirmAction(`DELETE REWARD "${item.title.toUpperCase()}"?`, async () => {
        await deleteShopItem(item.id);
        activeUiHelpers.showToast('SAVED: REWARD REMOVED');
        store.emit('economy_changed');
      });
    });

    listEl.appendChild(card);
  });
}

async function buyShopItem(item) {
  const price = Math.max(1, parseInt(item.price, 10) || 10);
  const balance = getCoinBalance();

  if (!item.repeatable && typeof item.stock === 'number' && item.stock <= 0) {
    activeUiHelpers.showToast('ITEM SOLD OUT');
    return;
  }

  if (balance < price) {
    const needed = price - balance;
    activeUiHelpers.showToast(`NEED ${needed} MORE COIN${needed === 1 ? '' : 'S'}!`);
    ensureAudioContext();
    playSound('penalty');
    return;
  }

  await recordCoinTransaction(-price, {
    type: 'spend_shop',
    reason: `Bought: ${item.title}`,
    refId: item.id,
    silent: true
  });

  item.purchaseCount = (item.purchaseCount || 0) + 1;
  if (!item.repeatable && typeof item.stock === 'number') {
    item.stock = Math.max(0, item.stock - 1);
  }
  await saveShopItem(item);

  await saveShopPurchase({
    itemId: item.id,
    title: item.title,
    icon: item.icon || '🎁',
    price,
    effect: item.effect || 'none',
    purchasedAt: Date.now(),
    used: false,
    usedAt: null
  });

  await evaluateAchievements();

  ensureAudioContext();
  playSound('coin');
  activeUiHelpers.showToast(`BOUGHT ${item.icon || ''} ${item.title.toUpperCase()}! CHECK MY BAG`);
  store.emit('economy_changed');
}

function renderShopBagList(purchases) {
  const bagListEl = document.getElementById('shop-bag-list');
  const bagEmptyEl = document.getElementById('shop-bag-empty');
  if (!bagListEl) return;

  bagListEl.innerHTML = '';

  const unused = purchases.filter((p) => !p.used).sort((a, b) => (b.purchasedAt || 0) - (a.purchasedAt || 0));
  const used = purchases.filter((p) => p.used).sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0)).slice(0, 10);

  if (unused.length === 0 && used.length === 0) {
    if (bagEmptyEl) bagEmptyEl.style.display = 'block';
    return;
  }
  if (bagEmptyEl) bagEmptyEl.style.display = 'none';

  unused.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'bag-item-row';
    const boughtDate = new Date(p.purchasedAt).toLocaleDateString();
    row.innerHTML = `
      <div class="bag-item-info">
        <span class="bag-item-icon">${escapeHTML(p.icon || '🎁')}</span>
        <div class="bag-item-text">
          <strong>${escapeHTML(p.title)}</strong>
          <span>Bought ${boughtDate} &bull; ${p.price} &#x1FA99;</span>
        </div>
      </div>
      <div class="bag-item-actions">
        <button class="btn btn-sm btn-success use-bag-item-btn">USE NOW</button>
        <button class="btn btn-sm btn-icon remove-bag-item-btn" title="Discard">&#x2715;</button>
      </div>
    `;

    row.querySelector('.use-bag-item-btn').addEventListener('click', async () => {
      p.used = true;
      p.usedAt = Date.now();
      await saveShopPurchase(p);
      ensureAudioContext();

      if (p.effect === 'heal_hp') {
        const res = healHp(30);
        playSound('coin');
        activeUiHelpers.showToast(`HEALED +${res.healed} HP! (${res.hp}/${res.maxHp} HP)`);
      } else if (p.effect === 'bonus_exp') {
        grantExp(35, 'discipline');
        playSound('retro');
        activeUiHelpers.showToast(`USED ${p.title.toUpperCase()}! +35 EXP`);
      } else if (p.effect === 'mystery_coins') {
        const bonus = Math.floor(Math.random() * 66) + 15; // 15..80 coins
        await recordCoinTransaction(bonus, {
          type: 'earn_task',
          reason: `Mystery Chest: ${p.title}`,
          refId: p.id
        });
        activeUiHelpers.showToast(`MYSTERY CHEST OPENED! WON +${bonus} COINS!`);
      } else {
        playSound('retro');
        activeUiHelpers.showToast(`ENJOYED: ${p.title.toUpperCase()}!`);
      }

      store.emit('economy_changed');
    });

    row.querySelector('.remove-bag-item-btn').addEventListener('click', async () => {
      await deleteShopPurchase(p.id);
      store.emit('economy_changed');
    });

    bagListEl.appendChild(row);
  });

  if (used.length > 0) {
    const heading = document.createElement('div');
    heading.className = 'bag-history-heading';
    heading.textContent = 'RECENTLY REDEEMED';
    bagListEl.appendChild(heading);

    used.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'bag-item-row used';
      const usedDate = new Date(p.usedAt || p.purchasedAt).toLocaleDateString();
      row.innerHTML = `
        <div class="bag-item-info">
          <span class="bag-item-icon">${escapeHTML(p.icon || '🎁')}</span>
          <div class="bag-item-text">
            <strong>${escapeHTML(p.title)}</strong>
            <span>Used on ${usedDate}</span>
          </div>
        </div>
        <span class="streak-status-badge met">USED</span>
      `;
      bagListEl.appendChild(row);
    });
  }
}

function renderCoinLedgerList(ledger) {
  const listEl = document.getElementById('shop-ledger-list');
  const emptyEl = document.getElementById('shop-ledger-empty');
  if (!listEl) return;

  listEl.innerHTML = '';

  const recent = [...ledger].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 40);
  if (recent.length === 0) {
    if (emptyEl) emptyEl.style.display = 'block';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';

  recent.forEach((entry) => {
    const isPositive = entry.amount >= 0;
    const row = document.createElement('div');
    row.className = 'ledger-row';
    const timeStr = new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `
      <div class="ledger-info">
        <div class="ledger-reason">${escapeHTML(entry.reason || entry.type.toUpperCase())}</div>
        <div class="ledger-meta">${escapeHTML(entry.date)} &bull; ${timeStr} &bull; BAL: ${entry.balanceAfter}</div>
      </div>
      <div class="ledger-amount ${isPositive ? 'positive' : 'negative'}">
        ${isPositive ? '+' : ''}${entry.amount} &#x1FA99;
      </div>
    `;
    listEl.appendChild(row);
  });
}

// ============================================================================
// SHOP MODAL & EVENT SETUP
// ============================================================================

export function openShopItemModal(item = null) {
  const idInput = document.getElementById('modal-shop-id');
  const iconInput = document.getElementById('modal-shop-icon');
  const titleInput = document.getElementById('modal-shop-title-input');
  const priceInput = document.getElementById('modal-shop-price-input');
  const descInput = document.getElementById('modal-shop-desc-input');
  const effectSelect = document.getElementById('modal-shop-effect');
  const repeatableInput = document.getElementById('modal-shop-repeatable');
  const stockGroup = document.getElementById('modal-shop-stock-group');
  const stockInput = document.getElementById('modal-shop-stock-input');
  const deleteBtn = document.getElementById('delete-shop-modal-btn');

  if (item) {
    if (idInput) idInput.value = item.id;
    if (iconInput) iconInput.value = item.icon || '🎁';
    if (titleInput) titleInput.value = item.title || '';
    if (priceInput) priceInput.value = item.price || 25;
    if (descInput) descInput.value = item.description || '';
    if (effectSelect) effectSelect.value = item.effect || 'none';
    if (repeatableInput) repeatableInput.checked = item.repeatable !== false;
    if (stockInput) stockInput.value = typeof item.stock === 'number' ? item.stock : 1;
    if (stockGroup) stockGroup.style.display = item.repeatable === false ? 'flex' : 'none';
    if (deleteBtn) {
      deleteBtn.style.display = 'inline-flex';
      deleteBtn.onclick = () => {
        activeUiHelpers.confirmAction('DELETE THIS SHOP REWARD?', async () => {
          await deleteShopItem(item.id);
          activeUiHelpers.closeModal('modal-shop-item');
          activeUiHelpers.showToast('SAVED: REWARD DELETED');
          store.emit('economy_changed');
        });
      };
    }
  } else {
    if (idInput) idInput.value = '';
    if (iconInput) iconInput.value = '🎁';
    if (titleInput) titleInput.value = '';
    if (priceInput) priceInput.value = '30';
    if (descInput) descInput.value = '';
    if (effectSelect) effectSelect.value = 'none';
    if (repeatableInput) repeatableInput.checked = true;
    if (stockInput) stockInput.value = '1';
    if (stockGroup) stockGroup.style.display = 'none';
    if (deleteBtn) deleteBtn.style.display = 'none';
  }

  document.querySelectorAll('.icon-choice-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.textContent.trim() === (iconInput?.value || '🎁'));
  });

  activeUiHelpers.openModal('modal-shop-item');
}

export function setupShopBindings() {
  // Top bar coin pill jumps to Shop tab
  const topCoinPill = document.getElementById('top-coin-pill');
  if (topCoinPill) {
    topCoinPill.addEventListener('click', () => {
      document.getElementById('tab-btn-shop')?.click();
    });
  }

  // Subtabs
  document.querySelectorAll('.shop-subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeShopSubtab = btn.getAttribute('data-subtab') || 'store';
      renderShopView();
    });
  });

  // Add item buttons
  const addBtn = document.getElementById('add-shop-item-btn');
  const emptyAddBtn = document.getElementById('empty-add-shop-btn');
  if (addBtn) addBtn.addEventListener('click', () => openShopItemModal(null));
  if (emptyAddBtn) emptyAddBtn.addEventListener('click', () => openShopItemModal(null));

  // Quick starter template chips
  const templatesContainer = document.getElementById('shop-quick-templates');
  if (templatesContainer) {
    templatesContainer.innerHTML = '';
    QUICK_SHOP_TEMPLATES.forEach((tpl) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm';
      btn.textContent = `+ ${tpl.icon} ${tpl.title} (${tpl.price})`;
      btn.addEventListener('click', async () => {
        await saveShopItem({
          title: tpl.title,
          icon: tpl.icon,
          price: tpl.price,
          description: tpl.description,
          effect: tpl.effect || 'none',
          repeatable: tpl.repeatable,
          stock: null,
          purchaseCount: 0
        });
        activeUiHelpers.showToast(`ADDED: ${tpl.title.toUpperCase()}`);
        store.emit('economy_changed');
      });
      templatesContainer.appendChild(btn);
    });
  }

  // Modal icon choices
  const iconInput = document.getElementById('modal-shop-icon');
  document.querySelectorAll('.icon-choice-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const icon = btn.textContent.trim();
      if (iconInput) iconInput.value = icon;
      document.querySelectorAll('.icon-choice-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // Quick price preset chips
  const priceInput = document.getElementById('modal-shop-price-input');
  document.querySelectorAll('.price-preset-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if (priceInput) priceInput.value = btn.getAttribute('data-price') || '25';
    });
  });

  // Repeatable toggle reveals limited stock count
  const repeatableInput = document.getElementById('modal-shop-repeatable');
  const stockGroup = document.getElementById('modal-shop-stock-group');
  if (repeatableInput && stockGroup) {
    repeatableInput.addEventListener('change', () => {
      stockGroup.style.display = repeatableInput.checked ? 'none' : 'flex';
    });
  }

  // Save Shop Item
  const saveShopBtn = document.getElementById('save-shop-item-btn');
  if (saveShopBtn) {
    saveShopBtn.addEventListener('click', async () => {
      const id = document.getElementById('modal-shop-id')?.value || '';
      const icon = (document.getElementById('modal-shop-icon')?.value || '🎁').trim() || '🎁';
      const title = (document.getElementById('modal-shop-title-input')?.value || '').trim();
      const price = Math.max(1, parseInt(document.getElementById('modal-shop-price-input')?.value, 10) || 25);
      const description = (document.getElementById('modal-shop-desc-input')?.value || '').trim();
      const effect = document.getElementById('modal-shop-effect')?.value || 'none';
      const repeatable = document.getElementById('modal-shop-repeatable')?.checked !== false;
      const stockVal = Math.max(1, parseInt(document.getElementById('modal-shop-stock-input')?.value, 10) || 1);

      if (!title) {
        activeUiHelpers.showToast('REWARD NAME REQUIRED');
        return;
      }

      let existing = null;
      if (id) {
        const all = await getAllShopItems();
        existing = all.find((x) => x.id === id) || null;
      }

      await saveShopItem({
        id: id || undefined,
        icon,
        title,
        price,
        description,
        effect,
        repeatable,
        stock: repeatable ? null : stockVal,
        purchaseCount: existing ? existing.purchaseCount || 0 : 0,
        createdAt: existing ? existing.createdAt : undefined
      });

      activeUiHelpers.closeModal('modal-shop-item');
      activeUiHelpers.showToast(id ? 'SAVED: REWARD UPDATED' : 'SAVED: REWARD CREATED');
      store.emit('economy_changed');
    });
  }

  // Reactive sync
  store.subscribe('coins', (val) => {
    updateCoinBalanceBadges(val);
  });

  store.on('economy_changed', () => {
    renderShopView();
  });

  updateCoinBalanceBadges();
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
