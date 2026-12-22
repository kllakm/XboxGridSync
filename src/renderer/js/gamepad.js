/**
 * Xbox Grid Sync - Handheld & Windows Controller Navigation Engine
 * Provides native gamepad navigation, spatial focus, faint glows, cursor hiding,
 * and context-sensitive HUD button hints for Windows 11, Flydigi Vader, Xbox controllers,
 * and handheld gaming PCs (ROG Ally, Legion Go, Claw, etc.).
 */

class ControllerNavigationManager {
  constructor() {
    this.isControllerMode = false;
    this.currentFocusedElement = null;
    this.initialRepeatDelay = 250; // ms before repeating direction
    this.repeatInterval = 130; // ms between continuous steps
    this.directionHoldStart = 0;
    this.lastDirectionTime = 0;
    this.activeDirection = null; // 'UP', 'DOWN', 'LEFT', 'RIGHT'

    // Multi-gamepad button state tracking (slot index -> boolean array)
    this.prevButtonsMap = new Map();

    // Mouse tracking to detect intentional mouse moves vs gyro/accidental jitter
    this.lastMouseX = -1;
    this.lastMouseY = -1;

    this.hudElement = null;

    this.init();
  }

  init() {
    this.createHudOverlay();
    this.setupMouseListeners();
    this.setupGamepadListeners();
    this.setupKeyboardListeners();
    this.startPollingLoop();

    // Automatically enter controller mode if launched in FSE mode or if gamepads are connected
    setTimeout(() => {
      try {
        const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
        const hasConnected = Array.from(gamepads).some(g => g && g.connected);
        if (document.body.classList.contains('fse-mode') || hasConnected) {
          this.enterControllerMode();
        }
      } catch (e) {}
    }, 350);
  }

  createHudOverlay() {
    let hud = document.getElementById('controllerHudOverlay');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'controllerHudOverlay';
      hud.className = 'controller-hud-overlay';
      document.body.appendChild(hud);
    }
    this.hudElement = hud;
    this.updateHudHints();
  }

  setupGamepadListeners() {
    window.addEventListener('gamepadconnected', (e) => {
      console.log(`[Gamepad] Connected at slot ${e.gamepad.index}: ${e.gamepad.id} (${e.gamepad.mapping || 'raw'})`);
      this.enterControllerMode();
      this.updateHudHints();
    });

    window.addEventListener('gamepaddisconnected', (e) => {
      console.log(`[Gamepad] Disconnected from slot ${e.gamepad.index}: ${e.gamepad.id}`);
      this.prevButtonsMap.delete(e.gamepad.index);
      this.updateHudHints();
    });
  }

  setupKeyboardListeners() {
    window.addEventListener('keydown', (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && document.activeElement && document.activeElement.classList.contains('switch')) {
        e.preventDefault();
        const input = document.activeElement.querySelector('input[type="checkbox"]');
        if (input) {
          input.checked = !input.checked;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          this.updateHudHints();
        }
      }
    });
  }

  setupMouseListeners() {
    window.addEventListener('mousemove', (e) => {
      if (this.lastMouseX === -1) {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        return;
      }

      const dx = Math.abs(e.clientX - this.lastMouseX);
      const dy = Math.abs(e.clientY - this.lastMouseY);

      // Require intentional mouse move (> 25px) before switching to mouse mode
      // This prevents controller gyros (Flydigi/DualSense) or table vibrations from cancelling controller mode
      if (dx > 25 || dy > 25) {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        if (this.isControllerMode) {
          this.exitControllerMode();
        }
      }
    });

    window.addEventListener('mousedown', () => {
      this.clearFocusTooltip();
      if (this.isControllerMode) {
        this.exitControllerMode();
      }
    });

    window.addEventListener('blur', () => {
      this.clearFocusTooltip();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.clearFocusTooltip();
      }
    });
  }

  clearFocusTooltip() {
    if (this._tooltipTimer) {
      clearTimeout(this._tooltipTimer);
      this._tooltipTimer = null;
    }
    const existingTip = document.getElementById('xboxFocusTooltip');
    if (existingTip) existingTip.remove();
  }

  enterControllerMode() {
    if (this.isControllerMode) return;
    this.isControllerMode = true;
    document.body.classList.add('controller-mode');

    // Ensure we have a focused element
    if (!this.currentFocusedElement || !document.body.contains(this.currentFocusedElement) || !this.isElementVisible(this.currentFocusedElement)) {
      this.focusDefaultElement();
    } else {
      this.setFocus(this.currentFocusedElement, { suppressTooltip: true });
    }

    this.updateHudHints();
    if (window.updateToastPosition) window.updateToastPosition();
  }

  exitControllerMode() {
    this.clearFocusTooltip();
    if (!this.isControllerMode) return;
    this.isControllerMode = false;
    document.body.classList.remove('controller-mode');

    if (this.currentFocusedElement) {
      this.currentFocusedElement.classList.remove('controller-focused');
    }
    if (window.updateToastPosition) window.updateToastPosition();
  }

  startPollingLoop() {
    const poll = () => {
      this.pollGamepads();
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }

  pollGamepads() {
    if (!navigator.getGamepads) return;
    const gamepads = navigator.getGamepads();
    if (!gamepads) return;

    const now = performance.now();
    let anyActiveDirection = null;

    // Check ALL connected gamepads (Flydigi Vader creates virtual controller at index 0, physical controller at index 1+)
    for (let i = 0; i < gamepads.length; i++) {
      const gp = gamepads[i];
      if (!gp || !gp.connected) continue;

      const dir = this.processGamepadInput(gp, i, now);
      if (dir) anyActiveDirection = dir;
    }

    // Directional navigation repeat handling across active controller
    if (anyActiveDirection !== null) {
      if (this.activeDirection !== anyActiveDirection) {
        this.activeDirection = anyActiveDirection;
        this.directionHoldStart = now;
        this.lastDirectionTime = now;
        this.navigateDirection(anyActiveDirection);
      } else {
        const holdTime = now - this.directionHoldStart;
        if (holdTime > this.initialRepeatDelay) {
          if (now - this.lastDirectionTime > this.repeatInterval) {
            this.lastDirectionTime = now;
            this.navigateDirection(anyActiveDirection);
          }
        }
      }
    } else {
      this.activeDirection = null;
    }
  }

  processGamepadInput(gp, slotIndex, now) {
    // 1. Stick & D-Pad directional input
    const stickX = (gp.axes && gp.axes.length > 0) ? gp.axes[0] : 0;
    const stickY = (gp.axes && gp.axes.length > 1) ? gp.axes[1] : 0;

    let dpadUp = gp.buttons[12] && (gp.buttons[12].pressed || gp.buttons[12].value > 0.5);
    let dpadDown = gp.buttons[13] && (gp.buttons[13].pressed || gp.buttons[13].value > 0.5);
    let dpadLeft = gp.buttons[14] && (gp.buttons[14].pressed || gp.buttons[14].value > 0.5);
    let dpadRight = gp.buttons[15] && (gp.buttons[15].pressed || gp.buttons[15].value > 0.5);

    // Support DirectInput POV hat switch or secondary axes if D-pad buttons are not mapped to 12-15
    if (!dpadUp && !dpadDown && !dpadLeft && !dpadRight && gp.axes && gp.axes.length > 4) {
      for (let ax = 4; ax < gp.axes.length; ax++) {
        const val = gp.axes[ax];
        if (Math.abs(val) > 0.45) {
          if (ax % 2 === 0) {
            if (val < -0.45) dpadLeft = true;
            else if (val > 0.45) dpadRight = true;
          } else {
            if (val < -0.45) dpadUp = true;
            else if (val > 0.45) dpadDown = true;
          }
        }
      }
    }

    let dir = null;
    const deadzone = 0.35;

    if (dpadUp || stickY < -deadzone) dir = 'UP';
    else if (dpadDown || stickY > deadzone) dir = 'DOWN';
    else if (dpadLeft || stickX < -deadzone) dir = 'LEFT';
    else if (dpadRight || stickX > deadzone) dir = 'RIGHT';

    // 2. Check if any button or stick is deflected to activate controller mode
    let anyButtonPressed = false;
    for (let b = 0; b < gp.buttons.length; b++) {
      if (gp.buttons[b] && (gp.buttons[b].pressed || gp.buttons[b].value > 0.5)) {
        anyButtonPressed = true;
        break;
      }
    }

    if (dir !== null || anyButtonPressed) {
      if (!this.isControllerMode) {
        this.enterControllerMode();
      }
    }

    // 3. Process button presses (fresh down trigger per slot)
    const prevButtons = this.prevButtonsMap.get(slotIndex) || [];
    const isNewPress = (btnIndex) => {
      const isPressed = gp.buttons[btnIndex] && (gp.buttons[btnIndex].pressed || gp.buttons[btnIndex].value > 0.5);
      const wasPressed = prevButtons[btnIndex];
      return isPressed && !wasPressed;
    };

    // Button A (0): Select / Confirm / Edit
    if (isNewPress(0)) this.handleButtonA();

    // Button B (1): Back / Cancel / Close
    if (isNewPress(1)) this.handleButtonB();

    // Button X (2): Quick Sync
    if (isNewPress(2)) this.handleButtonX();

    // Button Y (3): Change Cover / Details / Search
    if (isNewPress(3)) this.handleButtonY();

    // LB (4), RB (5), View (8), Start (9), and Guide (16) are intentionally unassigned
    // so main-page Category / Settings / Guide shortcuts do not trigger accidentally.

    // Store button states for this gamepad
    this.prevButtonsMap.set(slotIndex, gp.buttons.map(b => b ? (b.pressed || b.value > 0.5) : false));

    return dir;
  }

  // Find all focusable elements in current active scope
  getFocusableElements() {
    // 1. If any acrylic modal backdrop is open, constrain focus strictly to that modal
    const openModals = Array.from(document.querySelectorAll('.modal-backdrop')).filter(m => {
      return m.classList.contains('open') || m.style.display === 'flex';
    });

    if (openModals.length > 0) {
      const topModal = openModals[openModals.length - 1];
      if (topModal.id === 'tutorialModal') {
        const tutorialSelector = [
          '#btnCloseTutorialModal',
          '#btnTutorialPrev:not([disabled])',
          '#btnTutorialNext',
          '#btnGetStartedTutorial',
          '.onboarding-slide.active #chkDontShowTutorialAgain'
        ].join(',');
        return Array.from(topModal.querySelectorAll(tutorialSelector)).filter(el => this.isElementVisible(el));
      }
      const modalSelector = [
        'button:not([disabled])',
        'input:not([disabled])',
        'select:not([disabled])',
        '.clickable',
        '.protection-option-card',
        '.tutorial-step-card'
      ].join(',');
      return Array.from(topModal.querySelectorAll(modalSelector)).filter(el => this.isElementVisible(el));
    }

    const titlebar = document.getElementById('appTitlebar');
    const overrideView = document.getElementById('overrideView');
    const settingsView = document.getElementById('settingsView');
    const libraryView = document.getElementById('libraryView');

    const focusables = [];

    // Titlebar items (available across all views: PC/FSE toggle, Buy Me a Coffee)
    if (titlebar) {
      const titlebarBtns = Array.from(titlebar.querySelectorAll('#btnToggleFse, #btnTitlebarDonate')).filter(el => this.isElementVisible(el));
      focusables.push(...titlebarBtns);
    }

    // 2. Artwork Override / Studio View
    if (overrideView && overrideView.style.display !== 'none' && overrideView.style.display !== '') {
      const studioSelector = [
        '#btnBackFromOverride',
        '#btnRestoreOriginalCover',
        '#btnDeleteCustomTitle',
        '#btnCancelOverridePage',
        '#btnApplyOverridePage',
        '#btnZoomOut',
        '#cropZoomSlider',
        '#btnZoomIn',
        '#btnAlignTop',
        '#btnAlignCenter',
        '#btnAlignBottom',
        '#btnFitBest',
        '#btnResetCrop',
        '#btnToggleGrid',
        '.btn-source-filter',
        '#overrideSearchInput',
        '#btnSearchAlternatives',
        '.match-item', // Artwork search results selectable via controller
        '#btnBrowseLocalCover',
        '#overrideUrlInput',
        '#btnLoadUrl'
      ].join(',');
      const studioElements = Array.from(overrideView.querySelectorAll(studioSelector)).filter(el => this.isElementVisible(el));
      focusables.push(...studioElements);
      return focusables;
    }

    // 3. Settings View
    if (settingsView && this.isElementVisible(settingsView)) {
      const settingsSelector = [
        '.settings-sidebar .settings-nav-item',
        '.settings-main #btnCloseSettingsX',
        '.settings-main .settings-section.active .switch',
        '.settings-main .settings-section.active button:not([disabled])'
      ].join(',');
      const settingsElements = Array.from(settingsView.querySelectorAll(settingsSelector)).filter(el => this.isElementVisible(el));
      focusables.push(...settingsElements);
      const updateBanner = document.getElementById('updateBanner');
      if (this.isElementVisible(updateBanner)) {
        const updateBtns = Array.from(updateBanner.querySelectorAll('#btnUpdateDownload, #btnUpdateDismiss, #btnUpdateCloseX')).filter(el => this.isElementVisible(el));
        focusables.push(...updateBtns);
      }
      return focusables;
    }

    // 4. Game Library View
    if (libraryView && libraryView.style.display !== 'none') {
      // If a Sort or View dropdown menu is currently open, trap focus inside its options
      const openMenu = Array.from(document.querySelectorAll('.xbox-dropdown-menu')).find(m => this.isElementVisible(m));
      if (openMenu) {
        const opts = Array.from(openMenu.querySelectorAll('.xbox-dropdown-option')).filter(el => this.isElementVisible(el));
        if (opts.length > 0) return opts;
      }

      // Top-of-page titlebar & FSE navigation controls (outside #libraryView in DOM)
      const topControlsSelector = [
        '#btnToggleSidebar',
        '#fseShieldIcon',
        '#searchGamesInput',
        '.fse-nav-icon-btn',
        '#btnTitlebarDonate',
        '#btnToggleFse'
      ].join(',');
      const topControls = Array.from(document.querySelectorAll(topControlsSelector)).filter(el => this.isElementVisible(el));
      focusables.push(...topControls);

      // Header actions, rail & filters inside #libraryView
      const libraryControls = [
        '.xbox-rail-btn',
        '.segmented-tab',
        '#btnAddCustomQuick',
        '.filter-pill',
        '#btnFilterToggle',
        '#btnSortDropdown',
        '#btnViewModeToggle',
        '#emptyState button'
      ].join(',');
      const controls = Array.from(libraryView.querySelectorAll(libraryControls)).filter(el => this.isElementVisible(el));
      focusables.push(...controls);

      // Game cards only (EXCLUDE inner overlay buttons so left/right navigation stays cleanly on game cards)
      const cards = Array.from(libraryView.querySelectorAll('.game-card')).filter(el => this.isElementVisible(el));
      focusables.push(...cards);

      const updateBanner = document.getElementById('updateBanner');
      if (this.isElementVisible(updateBanner)) {
        const updateBtns = Array.from(updateBanner.querySelectorAll('#btnUpdateDownload, #btnUpdateDismiss, #btnUpdateCloseX')).filter(el => this.isElementVisible(el));
        focusables.push(...updateBtns);
      }
      return focusables;
    }

    return focusables;
  }

  isElementVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (style.opacity === '0' && !el.classList.contains('switch')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  focusDefaultElement() {
    const focusables = this.getFocusableElements();
    if (focusables.length === 0) return;

    // 0. If onboarding tutorial is open, focus Next (or Get Started on the final slide)
    const openModals = Array.from(document.querySelectorAll('.modal-backdrop')).filter(m => {
      return m.classList.contains('open') || m.style.display === 'flex';
    });
    if (openModals.some(m => m.id === 'tutorialModal')) {
      const primary = focusables.find(el => el.id === 'btnTutorialNext') ||
        focusables.find(el => el.id === 'btnGetStartedTutorial') ||
        focusables[0];
      if (primary) {
        this.setFocus(primary, { suppressTooltip: true });
        return;
      }
    }

    // 0B. If Settings View is open (and no modal backdrop is trapping focus), land on the active left-menu category
    const settingsView = document.getElementById('settingsView');
    if (openModals.length === 0 && settingsView && settingsView.style.display !== 'none' && settingsView.style.display !== '') {
      const activeCat = focusables.find(el => el.classList.contains('settings-nav-item') && el.classList.contains('active')) ||
        focusables.find(el => el.classList.contains('settings-nav-item'));
      if (activeCat) {
        this.setFocus(activeCat, { suppressTooltip: true });
        return;
      }
    }

    // 1. Prefer first game card if in library
    const firstGame = focusables.find(el => el.classList.contains('game-card'));
    if (firstGame) {
      this.setFocus(firstGame, { suppressTooltip: true });
      return;
    }

    // 2. Prefer segmented tab (even while library scan is populating)
    const activeTab = focusables.find(el => el.classList.contains('segmented-tab') && el.classList.contains('active')) ||
      focusables.find(el => el.classList.contains('segmented-tab'));
    if (activeTab) {
      this.setFocus(activeTab, { suppressTooltip: true });
      return;
    }

    // 3. Prefer filter pill
    const firstFilterPill = focusables.find(el => el.classList.contains('filter-pill'));
    if (firstFilterPill) {
      this.setFocus(firstFilterPill, { suppressTooltip: true });
      return;
    }

    // 4. In settings/modal, prefer primary button
    const primaryBtn = focusables.find(el => el.classList.contains('btn-primary'));
    if (primaryBtn) {
      this.setFocus(primaryBtn, { suppressTooltip: true });
      return;
    }

    // 5. In studio, prefer first match item
    const matchItem = focusables.find(el => el.classList.contains('match-item'));
    if (matchItem) {
      this.setFocus(matchItem, { suppressTooltip: true });
      return;
    }

    // 6. Avoid landing initial focus on top-bar tooltip icons (such as #fseShieldIcon) when other controls exist
    const nonTopControl = focusables.find(el =>
      el.id !== 'fseShieldIcon' &&
      !el.classList.contains('fse-nav-icon-btn') &&
      el.id !== 'btnToggleSidebar' &&
      el.id !== 'btnToggleFse' &&
      el.id !== 'btnTitlebarDonate'
    );
    this.setFocus(nonTopControl || focusables[0], { suppressTooltip: true });
  }

  setFocus(el, options = {}) {
    if (!el) return;

    if (this.currentFocusedElement && this.currentFocusedElement !== el) {
      this.currentFocusedElement.classList.remove('controller-focused');
    }

    this.currentFocusedElement = el;
    el.classList.add('controller-focused');

    // Auto-dismiss FSE search overlay when navigating off the search item/input
    if (document.body.classList.contains('fse-mode') && document.body.classList.contains('fse-search-open')) {
      if (el.id !== 'fseNavSearch' && el.id !== 'searchGamesInput') {
        document.body.classList.remove('fse-search-open');
      }
    }

    // Delayed tooltip under top menu items when controller explicitly navigates onto them
    this.clearFocusTooltip();

    const isTopItem = el.classList.contains('fse-nav-icon-btn') ||
      el.id === 'fseShieldIcon' ||
      el.id === 'btnToggleFse' ||
      el.id === 'btnToggleSidebar' ||
      el.id === 'btnTitlebarDonate';
    const tipText = el.getAttribute('title') || el.getAttribute('aria-label');
    if (!options.suppressTooltip && this.isControllerMode && isTopItem && tipText) {
      this._tooltipTimer = setTimeout(() => {
        if (!this.isControllerMode || this.currentFocusedElement !== el || !this.isElementVisible(el)) return;
        const tip = document.createElement('div');
        tip.id = 'xboxFocusTooltip';
        tip.className = 'xbox-focus-tooltip';
        tip.textContent = tipText;
        document.body.appendChild(tip);
        const r = el.getBoundingClientRect();
        const tipW = tip.offsetWidth;
        const left = Math.max(12, Math.min(window.innerWidth - tipW - 12, r.left + r.width / 2 - tipW / 2));
        tip.style.left = `${left}px`;
        tip.style.top = `${r.bottom + 8}px`;
      }, 450);
    }

    try {
      el.focus({ preventScroll: true });
    } catch (e) {}

    // Precise container-aware scrolling: ensures full padding and zero clipping
    const libraryScroll = el.closest('.xbox-main-column') || el.closest('.library-scroll-area');
    const settingsScroll = el.closest('.settings-scroll-content');
    const isFse = document.body.classList.contains('fse-mode');

    if (libraryScroll && el.classList.contains('game-card')) {
      const cards = Array.from(libraryScroll.querySelectorAll('.game-card'));
      if (cards.length > 0) {
        const firstCard = cards[0];
        const lastCard = cards[cards.length - 1];

        const isTopRow = Math.abs(el.offsetTop - firstCard.offsetTop) < 15;
        const isBottomRow = Math.abs(el.offsetTop - lastCard.offsetTop) < 15;

        if (isTopRow) {
          // Navigating to top row: scroll ALL the way to the top so top header & padding are visible
          libraryScroll.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (isBottomRow) {
          // Navigating to last row: scroll ALL the way to the bottom so bottom padding is fully visible
          libraryScroll.scrollTo({ top: libraryScroll.scrollHeight, behavior: 'smooth' });
        } else {
          // Middle rows: keep clear of sticky FSE header & ensure borders/halos are never clipped
          const containerRect = libraryScroll.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const topMargin = isFse ? 104 : 36;
          const bottomMargin = 36;

          if (elRect.top < containerRect.top + topMargin) {
            libraryScroll.scrollBy({
              top: elRect.top - (containerRect.top + topMargin),
              behavior: 'smooth'
            });
          } else if (elRect.bottom > containerRect.bottom - bottomMargin) {
            libraryScroll.scrollBy({
              top: elRect.bottom - containerRect.bottom + bottomMargin,
              behavior: 'smooth'
            });
          }
        }
      }
    } else if (libraryScroll) {
      // Header tabs/filters/sort controls inside scrolling .xbox-main-column: bring back into view cleanly
      const containerRect = libraryScroll.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const topMargin = isFse ? 88 : 16;
      if (elRect.top < containerRect.top + topMargin) {
        libraryScroll.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (elRect.bottom > containerRect.bottom - 24) {
        libraryScroll.scrollBy({
          top: elRect.bottom - containerRect.bottom + 24,
          behavior: 'smooth'
        });
      }
    } else if (settingsScroll) {
      const containerRect = settingsScroll.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const margin = 32;

      if (el.id === 'btnBackToLibrary') {
        settingsScroll.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (elRect.top < containerRect.top + margin) {
        settingsScroll.scrollBy({
          top: elRect.top - containerRect.top - margin,
          behavior: 'smooth'
        });
      } else if (elRect.bottom > containerRect.bottom - margin) {
        settingsScroll.scrollBy({
          top: elRect.bottom - containerRect.bottom + margin,
          behavior: 'smooth'
        });
      }
    } else {
      try {
        el.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest'
        });
      } catch (e) {}
    }

    this.updateHudHints();
  }

  navigateSettingsView(dir, settingsView, focusables) {
    const sidebar = settingsView.querySelector('.settings-sidebar');
    const main = settingsView.querySelector('.settings-main');
    const titlebar = document.getElementById('appTitlebar');
    const updateBanner = document.getElementById('updateBanner');

    const sidebarEls = focusables.filter(el => sidebar && sidebar.contains(el));
    const mainEls = focusables.filter(el => (main && main.contains(el)) || (updateBanner && updateBanner.contains(el)));
    const titlebarEls = focusables.filter(el => titlebar && titlebar.contains(el));

    const current = this.currentFocusedElement;
    const inSidebar = sidebar && sidebar.contains(current);
    const inTitlebar = titlebar && titlebar.contains(current);

    const pickActiveSectionEntry = () => {
      const activeSec = main ? main.querySelector('.settings-section.active') : null;
      if (activeSec) {
        const firstInSection = mainEls.find(el => activeSec.contains(el));
        if (firstInSection) return firstInSection;
      }
      return mainEls[0] || null;
    };

    const pickActiveSidebarItem = () => {
      return sidebarEls.find(el => el.classList.contains('active')) || sidebarEls[0] || null;
    };

    // A. Navigation inside Left Sidebar: UP/DOWN strictly within sidebarEls; RIGHT enters active page
    if (inSidebar) {
      const idx = sidebarEls.indexOf(current);
      if (dir === 'DOWN') {
        if (idx >= 0 && idx < sidebarEls.length - 1) this.setFocus(sidebarEls[idx + 1]);
      } else if (dir === 'UP') {
        if (idx > 0) this.setFocus(sidebarEls[idx - 1]);
      } else if (dir === 'RIGHT') {
        const target = pickActiveSectionEntry();
        if (target) this.setFocus(target);
      }
      return true;
    }

    // B. Navigation inside Titlebar while Settings is open
    if (inTitlebar) {
      const idx = titlebarEls.indexOf(current);
      if (dir === 'DOWN') {
        const target = pickActiveSectionEntry();
        if (target) this.setFocus(target);
      } else if (dir === 'LEFT') {
        if (idx > 0) this.setFocus(titlebarEls[idx - 1]);
      } else if (dir === 'RIGHT') {
        if (idx >= 0 && idx < titlebarEls.length - 1) this.setFocus(titlebarEls[idx + 1]);
      }
      return true;
    }

    // C. Navigation inside Right Main Pane (or floating update banner):
    // UP/DOWN stay strictly inside mainEls (never jump back into left sidebar).
    // LEFT moves left within the same row in mainEls, or returns to active sidebar item when at left edge.
    const currentRect = current.getBoundingClientRect();
    const currentCenter = {
      x: currentRect.left + currentRect.width / 2,
      y: currentRect.top + currentRect.height / 2
    };

    if (dir === 'UP' || dir === 'DOWN') {
      const candidates = mainEls
        .filter(el => el !== current)
        .map(el => {
          const rect = el.getBoundingClientRect();
          return { el, rect, center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
        })
        .filter(c => (dir === 'DOWN' ? c.center.y > currentCenter.y + 6 : c.center.y < currentCenter.y - 6));

      if (candidates.length > 0) {
        let targetTierY = dir === 'DOWN' ? Infinity : -Infinity;
        for (const c of candidates) {
          if (dir === 'DOWN') {
            if (c.center.y < targetTierY) targetTierY = c.center.y;
          } else {
            if (c.center.y > targetTierY) targetTierY = c.center.y;
          }
        }
        const tierCandidates = candidates.filter(c => Math.abs(c.center.y - targetTierY) <= 45);
        let best = null;
        let minDx = Infinity;
        for (const c of tierCandidates) {
          const dist = Math.abs(c.center.x - currentCenter.x);
          if (dist < minDx) {
            minDx = dist;
            best = c.el;
          }
        }
        if (best) this.setFocus(best);
      } else if (dir === 'UP' && titlebarEls.length > 0) {
        // Pick horizontally closest titlebar button (never sidebar)
        let best = null;
        let minDx = Infinity;
        for (const el of titlebarEls) {
          const rect = el.getBoundingClientRect();
          const dist = Math.abs(rect.left + rect.width / 2 - currentCenter.x);
          if (dist < minDx) {
            minDx = dist;
            best = el;
          }
        }
        if (best) this.setFocus(best);
      }
      return true;
    }

    if (dir === 'RIGHT') {
      const sameRowRight = mainEls
        .filter(el => el !== current)
        .map(el => {
          const rect = el.getBoundingClientRect();
          return { el, center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
        })
        .filter(c => Math.abs(c.center.y - currentCenter.y) <= 45 && c.center.x > currentCenter.x + 6)
        .sort((a, b) => a.center.x - b.center.x);

      if (sameRowRight.length > 0) {
        this.setFocus(sameRowRight[0].el);
      }
      return true;
    }

    if (dir === 'LEFT') {
      const sameRowLeft = mainEls
        .filter(el => el !== current)
        .map(el => {
          const rect = el.getBoundingClientRect();
          return { el, center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
        })
        .filter(c => Math.abs(c.center.y - currentCenter.y) <= 45 && c.center.x < currentCenter.x - 6)
        .sort((a, b) => b.center.x - a.center.x);

      if (sameRowLeft.length > 0) {
        this.setFocus(sameRowLeft[0].el);
      } else {
        const backToSidebar = pickActiveSidebarItem();
        if (backToSidebar) this.setFocus(backToSidebar);
      }
      return true;
    }

    return true;
  }

  navigateLibraryView(dir, libraryView, focusables) {
    const rail = document.getElementById('xboxNavRail');
    const railVisible = !!(rail && this.isElementVisible(rail));
    const railEls = railVisible ? focusables.filter(el => rail.contains(el)) : [];
    const nonRailEls = railVisible ? focusables.filter(el => !rail.contains(el)) : focusables;
    const current = this.currentFocusedElement;
    const inRail = railVisible && rail.contains(current);

    // A. Desktop Mode Left Sidebar (#xboxNavRail): strict UP/DOWN isolation
    if (inRail && railEls.length > 0) {
      const idx = railEls.indexOf(current);
      if (dir === 'DOWN') {
        if (idx >= 0 && idx < railEls.length - 1) this.setFocus(railEls[idx + 1]);
      } else if (dir === 'UP') {
        if (idx > 0) this.setFocus(railEls[idx - 1]);
      } else if (dir === 'RIGHT') {
        const mainCol = libraryView.querySelector('.xbox-main-column');
        const mainEls = nonRailEls.filter(el => !mainCol || mainCol.contains(el));
        if (mainEls.length > 0) {
          const curRect = current.getBoundingClientRect();
          const curY = curRect.top + curRect.height / 2;
          const sameBand = mainEls
            .map(el => {
              const r = el.getBoundingClientRect();
              return { el, x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })
            .filter(c => Math.abs(c.y - curY) <= 60)
            .sort((a, b) => a.x - b.x);

          if (sameBand.length > 0) {
            this.setFocus(sameBand[0].el);
          } else {
            const fallback =
              mainEls.find(el => el.classList.contains('segmented-tab') && el.classList.contains('active')) ||
              mainEls.find(el => el.classList.contains('game-card')) ||
              mainEls[0];
            if (fallback) this.setFocus(fallback);
          }
        }
      }
      // LEFT is a no-op inside the sidebar
      return { handled: true, focusables };
    }

    // B. FSE Top Navigation Bar / Titlebar Controls:
    // DOWN always lands logically on active .segmented-tab (default "My games"), never jumping to "Protected".
    const fseTopNav = document.getElementById('fseTopNav');
    const titlebar = document.getElementById('appTitlebar');
    const isTopBarItem = !!(
      (fseTopNav && fseTopNav.contains(current)) ||
      (titlebar && titlebar.contains(current)) ||
      current.classList.contains('fse-nav-icon-btn') ||
      current.id === 'fseShieldIcon' ||
      current.id === 'btnToggleFse' ||
      current.id === 'btnTitlebarDonate'
    );

    if (isTopBarItem) {
      if (dir === 'DOWN') {
        const tabs = Array.from(libraryView.querySelectorAll('.segmented-tab')).filter(el => this.isElementVisible(el));
        const activeTab = tabs.find(el => el.classList.contains('active')) || tabs[0];
        if (activeTab) {
          this.setFocus(activeTab);
          return { handled: true, focusables };
        }
      } else if (dir === 'LEFT' || dir === 'RIGHT') {
        const topBarEls = focusables
          .filter(el => (titlebar && titlebar.contains(el)) || (fseTopNav && fseTopNav.contains(el)) || el.classList.contains('fse-nav-icon-btn'))
          .map(el => {
            const r = el.getBoundingClientRect();
            return { el, x: r.left + r.width / 2 };
          })
          .sort((a, b) => a.x - b.x)
          .map(item => item.el);
        const idx = topBarEls.indexOf(current);
        if (idx !== -1) {
          if (dir === 'RIGHT' && idx < topBarEls.length - 1) this.setFocus(topBarEls[idx + 1]);
          if (dir === 'LEFT' && idx > 0) this.setFocus(topBarEls[idx - 1]);
          return { handled: true, focusables };
        }
      }
    }

    // B2. FSE Quick Tabs Row ("My games", "Pending sync", "Protected", "+"):
    // Pressing UP always goes directly to Library (#fseNavLibrary), NEVER to #fseShieldIcon.
    const fseTopNavEl = document.getElementById('fseTopNav');
    const quickTabs = document.getElementById('libraryQuickTabs');
    const isInQuickTabsRow = !!(
      (quickTabs && quickTabs.contains(current)) ||
      current.classList.contains('segmented-tab') ||
      current.id === 'btnAddCustomQuick'
    );
    if (dir === 'UP' && isInQuickTabsRow && fseTopNavEl && this.isElementVisible(fseTopNavEl)) {
      const navLib = document.getElementById('fseNavLibrary') ||
        fseTopNavEl.querySelector('.fse-nav-icon-btn.active') ||
        fseTopNavEl.querySelector('.fse-nav-icon-btn');
      if (navLib && this.isElementVisible(navLib)) {
        this.setFocus(navLib);
        return { handled: true, focusables };
      }
    }

    // C. Outside sidebar: UP/DOWN must NEVER jump sideways into #xboxNavRail
    if (railVisible && (dir === 'UP' || dir === 'DOWN')) {
      return { handled: false, focusables: nonRailEls };
    }

    return { handled: false, focusables };
  }

  navigateDirection(dir) {
    let focusables = this.getFocusableElements();
    if (focusables.length === 0) return;

    if (!this.currentFocusedElement || !document.body.contains(this.currentFocusedElement) || !this.isElementVisible(this.currentFocusedElement)) {
      this.focusDefaultElement();
      return;
    }

    // Strict pane-isolated navigation for all Settings pages (when no modal backdrop is open)
    const openModals = Array.from(document.querySelectorAll('.modal-backdrop')).filter(m => {
      return m.classList.contains('open') || m.style.display === 'flex';
    });
    const settingsView = document.getElementById('settingsView');
    if (openModals.length === 0 && settingsView && this.isElementVisible(settingsView)) {
      if (this.navigateSettingsView(dir, settingsView, focusables)) {
        return;
      }
    }

    // Strict pane-isolated navigation for Desktop sidebar (#xboxNavRail) & FSE top nav on main library page
    const libraryView = document.getElementById('libraryView');
    if (openModals.length === 0 && libraryView && this.isElementVisible(libraryView)) {
      const openMenu = Array.from(document.querySelectorAll('.xbox-dropdown-menu')).find(m => this.isElementVisible(m));
      if (!openMenu) {
        const libNav = this.navigateLibraryView(dir, libraryView, focusables);
        if (libNav.handled) return;
        focusables = libNav.focusables;
      }
    }

    const currentRect = this.currentFocusedElement.getBoundingClientRect();
    const currentCenter = {
      x: currentRect.left + currentRect.width / 2,
      y: currentRect.top + currentRect.height / 2
    };

    let bestCandidate = null;

    // Filter strictly candidates in direction
    const candidates = [];
    for (const el of focusables) {
      if (el === this.currentFocusedElement) continue;

      const rect = el.getBoundingClientRect();
      const center = {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      };

      const dx = center.x - currentCenter.x;
      const dy = center.y - currentCenter.y;

      let isStrictlyInDirection = false;
      switch (dir) {
        case 'UP':
          if (center.y < currentCenter.y - 6) isStrictlyInDirection = true;
          break;
        case 'DOWN':
          if (center.y > currentCenter.y + 6) isStrictlyInDirection = true;
          break;
        case 'LEFT':
          if (center.x < currentCenter.x - 6) isStrictlyInDirection = true;
          break;
        case 'RIGHT':
          if (center.x > currentCenter.x + 6) isStrictlyInDirection = true;
          break;
      }

      if (isStrictlyInDirection) {
        candidates.push({ el, rect, center, dx, dy });
      }
    }

    if (candidates.length > 0) {
      if (dir === 'DOWN' || dir === 'UP') {
        // Group candidates into the closest vertical row tier
        let targetTierY = dir === 'DOWN' ? Infinity : -Infinity;
        for (const c of candidates) {
          if (dir === 'DOWN') {
            if (c.center.y < targetTierY) targetTierY = c.center.y;
          } else {
            if (c.center.y > targetTierY) targetTierY = c.center.y;
          }
        }

        // Candidates within the immediate closest row tier (45px vertical band)
        const tierCandidates = candidates.filter(c => Math.abs(c.center.y - targetTierY) <= 45);

        // Pick the element in that row tier with the smallest horizontal distance
        let minDx = Infinity;
        for (const c of tierCandidates) {
          const dist = Math.abs(c.center.x - currentCenter.x);
          if (dist < minDx) {
            minDx = dist;
            bestCandidate = c.el;
          }
        }
      } else if (dir === 'LEFT' || dir === 'RIGHT') {
        // First check candidates in the same row (within 40px vertically)
        const sameRowCandidates = candidates.filter(c => Math.abs(c.center.y - currentCenter.y) <= 40);
        if (sameRowCandidates.length > 0) {
          let closestX = dir === 'RIGHT' ? Infinity : -Infinity;
          for (const c of sameRowCandidates) {
            if (dir === 'RIGHT') {
              if (c.center.x < closestX) {
                closestX = c.center.x;
                bestCandidate = c.el;
              }
            } else {
              if (c.center.x > closestX) {
                closestX = c.center.x;
                bestCandidate = c.el;
              }
            }
          }
        } else {
          // Cross-tier horizontal move (with weighted score)
          let minScore = Infinity;
          for (const c of candidates) {
            const score = Math.abs(c.dx) + (Math.abs(c.dy) * 1.5);
            if (score < minScore) {
              minScore = score;
              bestCandidate = c.el;
            }
          }
        }
      }
    }

    // Grid edge wrapping for horizontal navigation (like console dashboards)
    if (!bestCandidate) {
      if (dir === 'RIGHT') {
        // Find next row down, pick leftmost element
        let nextRowMinY = Infinity;
        for (const el of focusables) {
          const rect = el.getBoundingClientRect();
          const cy = rect.top + rect.height / 2;
          if (cy > currentCenter.y + 15 && cy < nextRowMinY) {
            nextRowMinY = cy;
          }
        }
        if (nextRowMinY !== Infinity) {
          let leftmostInNextRow = null;
          let minX = Infinity;
          for (const el of focusables) {
            const rect = el.getBoundingClientRect();
            const cy = rect.top + rect.height / 2;
            const cx = rect.left + rect.width / 2;
            if (Math.abs(cy - nextRowMinY) < 25 && cx < minX) {
              minX = cx;
              leftmostInNextRow = el;
            }
          }
          if (leftmostInNextRow) bestCandidate = leftmostInNextRow;
        }
      } else if (dir === 'LEFT') {
        // Find previous row up, pick rightmost element
        let prevRowMaxY = -Infinity;
        for (const el of focusables) {
          const rect = el.getBoundingClientRect();
          const cy = rect.top + rect.height / 2;
          if (cy < currentCenter.y - 15 && cy > prevRowMaxY) {
            prevRowMaxY = cy;
          }
        }
        if (prevRowMaxY !== -Infinity) {
          let rightmostInPrevRow = null;
          let maxX = -Infinity;
          for (const el of focusables) {
            const rect = el.getBoundingClientRect();
            const cy = rect.top + rect.height / 2;
            const cx = rect.left + rect.width / 2;
            if (Math.abs(cy - prevRowMaxY) < 25 && cx > maxX) {
              maxX = cx;
              rightmostInPrevRow = el;
            }
          }
          if (rightmostInPrevRow) bestCandidate = rightmostInPrevRow;
        }
      }
    }

    if (bestCandidate) {
      this.setFocus(bestCandidate);
    }
  }

  handleButtonA() {
    if (!this.currentFocusedElement) return;
    this.clearFocusTooltip();

    const el = this.currentFocusedElement;

    // Checkboxes / Toggles
    if (el.tagName === 'INPUT' && el.type === 'checkbox') {
      el.checked = !el.checked;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      this.updateHudHints();
      return;
    }

    if (el.classList.contains('switch')) {
      const input = el.querySelector('input[type="checkbox"]');
      if (input) {
        input.checked = !input.checked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        this.updateHudHints();
        return;
      }
    }

    // Match item in search results: click it to select artwork
    if (el.classList.contains('match-item')) {
      el.click();
      this.updateHudHints();
      return;
    }

    // Game card: opens studio directly
    if (el.classList.contains('game-card')) {
      const editBtn = el.querySelector('.btn-override');
      if (editBtn) {
        editBtn.click();
      } else {
        el.click();
      }
      this.updateHudHints();
      return;
    }

    // Default: simulate click
    const parentDropdown = el.closest('.xbox-dropdown-wrapper');
    el.click();

    if (el.id === 'btnSortDropdown' || el.id === 'btnViewModeToggle') {
      const menu = parentDropdown && parentDropdown.querySelector('.xbox-dropdown-menu');
      if (menu && this.isElementVisible(menu)) {
        const firstOpt = menu.querySelector('.xbox-dropdown-option.selected') || menu.querySelector('.xbox-dropdown-option');
        if (firstOpt) this.setFocus(firstOpt);
      }
    } else if (el.classList.contains('xbox-dropdown-option') && parentDropdown) {
      const trigger = parentDropdown.querySelector('#btnSortDropdown, #btnViewModeToggle');
      if (trigger) this.setFocus(trigger);
    }

    this.updateHudHints();
  }

  handleButtonB() {
    // 0. If an Xbox dropdown menu (Sort / View) is open, close it and refocus its trigger
    const openMenu = Array.from(document.querySelectorAll('.xbox-dropdown-menu')).find(m => this.isElementVisible(m));
    if (openMenu) {
      openMenu.style.display = 'none';
      const wrapper = openMenu.closest('.xbox-dropdown-wrapper');
      const trigger = wrapper && wrapper.querySelector('#btnSortDropdown, #btnViewModeToggle');
      if (trigger) {
        trigger.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
        this.setFocus(trigger);
      }
      return;
    }
    // 1. If tutorial modal is open, close it
    const tutorialModal = document.getElementById('tutorialModal');
    if (tutorialModal && (tutorialModal.classList.contains('open') || tutorialModal.style.display === 'flex')) {
      if (window.ModalManager && window.ModalManager.closeTutorialModal) {
        window.ModalManager.closeTutorialModal();
      } else {
        tutorialModal.classList.remove('open');
        tutorialModal.style.display = 'none';
      }
      this.focusDefaultElement();
      return;
    }

    // 2. If add custom game modal is open, close it
    const addGameModal = document.getElementById('addGameModal');
    if (addGameModal && (addGameModal.classList.contains('open') || addGameModal.style.display === 'flex')) {
      if (window.ModalManager && window.ModalManager.closeAddGameModal) {
        window.ModalManager.closeAddGameModal();
      } else {
        addGameModal.classList.remove('open');
      }
      this.focusDefaultElement();
      return;
    }

    // 3. If override/cover studio view is open, return to Library
    const overrideView = document.getElementById('overrideView');
    if (overrideView && overrideView.style.display !== 'none' && overrideView.style.display !== '') {
      if (window.ModalManager && window.ModalManager.closeOverridePage) {
        window.ModalManager.closeOverridePage();
      } else {
        const backBtn = document.getElementById('btnBackFromOverride') || document.getElementById('btnCancelOverridePage');
        if (backBtn) backBtn.click();
      }
      this.focusDefaultElement();
      return;
    }

    // 4. If in Settings view, return to Library view
    const settingsView = document.getElementById('settingsView');
    if (settingsView && settingsView.style.display !== 'none' && settingsView.style.display !== '') {
      const backBtn = document.getElementById('btnBackToLibrary');
      if (backBtn) backBtn.click();
      this.focusDefaultElement();
      return;
    }

    // 5. If focusing a game card down in the library, jump focus to the active filter pill
    if (this.currentFocusedElement && this.currentFocusedElement.classList.contains('game-card')) {
      const activeFilter = document.querySelector('.filter-pill.active') || document.querySelector('.filter-pill');
      if (activeFilter) {
        this.setFocus(activeFilter);
        const libraryScroll = document.querySelector('.xbox-main-column') || document.querySelector('.library-scroll-area');
        if (libraryScroll) libraryScroll.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  }

  handleButtonX() {
    if (!this.currentFocusedElement) return;

    // If a game card is focused, execute Quick Sync for this specific game
    if (this.currentFocusedElement.classList.contains('game-card')) {
      const syncBtn = this.currentFocusedElement.querySelector('.btn-quick-sync');
      if (syncBtn) {
        syncBtn.click();
        if (window.showToast) {
          window.showToast('Syncing Artwork', 'Pushed artwork to Xbox App cache folder.', 'success');
        }
      }
      return;
    }

    // If on library view outside game card, trigger "Sync All Artwork"
    const syncAllBtn = document.getElementById('btnSyncAll');
    if (syncAllBtn && this.isElementVisible(syncAllBtn)) {
      syncAllBtn.click();
    }
  }

  handleButtonY() {
    if (!this.currentFocusedElement) return;

    // If in studio, focus overrideSearchInput
    const overrideSearch = document.getElementById('overrideSearchInput');
    const overrideView = document.getElementById('overrideView');
    if (overrideView && overrideView.style.display !== 'none' && overrideSearch && this.isElementVisible(overrideSearch)) {
      this.setFocus(overrideSearch);
      overrideSearch.focus();
      return;
    }

    // If game card, open studio dialog directly
    if (this.currentFocusedElement.classList.contains('game-card')) {
      const editBtn = this.currentFocusedElement.querySelector('.btn-override');
      if (editBtn) {
        editBtn.click();
      } else {
        this.currentFocusedElement.click();
      }
      return;
    }

    // Otherwise focus the Search Input
    const searchInput = document.getElementById('searchGamesInput');
    if (searchInput && this.isElementVisible(searchInput)) {
      this.setFocus(searchInput);
      searchInput.focus();
    }
  }

  cycleFilterTab(direction) {
    const tutorialModal = document.getElementById('tutorialModal');
    if (tutorialModal && (tutorialModal.classList.contains('open') || tutorialModal.style.display === 'flex')) {
      if (window.ModalManager && window.ModalManager.stepTutorialSlide) {
        window.ModalManager.stepTutorialSlide(direction);
      }
      return;
    }

    const filters = Array.from(document.querySelectorAll('.filter-pill'));
    if (filters.length === 0) return;

    let activeIndex = filters.findIndex(b => b.classList.contains('active'));
    if (activeIndex === -1) activeIndex = 0;

    let nextIndex = activeIndex + direction;
    if (nextIndex < 0) nextIndex = filters.length - 1;
    if (nextIndex >= filters.length) nextIndex = 0;

    filters[nextIndex].click();
    this.setFocus(filters[nextIndex]);
  }

  toggleTutorial() {
    const tutorialModal = document.getElementById('tutorialModal');
    if (tutorialModal && tutorialModal.classList.contains('open')) {
      if (window.ModalManager && window.ModalManager.closeTutorialModal) {
        window.ModalManager.closeTutorialModal();
      }
    } else {
      if (window.ModalManager && window.ModalManager.openTutorialModal) {
        window.ModalManager.openTutorialModal();
      }
    }
    this.updateHudHints();
  }

  toggleSettings() {
    const settingsView = document.getElementById('settingsView');
    if (settingsView && settingsView.style.display !== 'none' && settingsView.style.display !== '') {
      // Close settings
      const backBtn = document.getElementById('btnBackToLibrary');
      if (backBtn) backBtn.click();
    } else {
      // Open settings
      const settingsBtn = document.getElementById('btnSettings');
      if (settingsBtn) settingsBtn.click();
    }
    setTimeout(() => {
      this.focusDefaultElement();
    }, 100);
  }

  updateHudHints() {
    if (!this.hudElement) return;

    // Detect context
    const openModals = Array.from(document.querySelectorAll('.modal-backdrop')).filter(m => {
      return m.classList.contains('open') || m.style.display === 'flex';
    });

    const isModalOpen = openModals.length > 0;
    const overrideView = document.getElementById('overrideView');
    const isOverride = overrideView && overrideView.style.display !== 'none' && overrideView.style.display !== '';
    const settingsView = document.getElementById('settingsView');
    const isSettings = settingsView && settingsView.style.display !== 'none' && settingsView.style.display !== '';
    const isCardFocused = this.currentFocusedElement && this.currentFocusedElement.classList.contains('game-card');
    const isMatchFocused = this.currentFocusedElement && this.currentFocusedElement.classList.contains('match-item');
    const isFseBtnFocused = this.currentFocusedElement && this.currentFocusedElement.id === 'btnToggleFse';

    let hintsHtml = '';

    const tutorialOpen = openModals.some(m => m.id === 'tutorialModal');
    if (tutorialOpen) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Continue</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-pill">LB/RB</span> Slide</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Skip</div>
      `;
    } else if (isModalOpen) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Select</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Close</div>
      `;
    } else if (isMatchFocused) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Use Cover</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-y">Y</span> Search</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Back to Library</div>
      `;
    } else if (isOverride) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Select / Crop</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-y">Y</span> Search</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Back to Library</div>
      `;
    } else if (isSettings) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Toggle / Select</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Back to Library</div>
      `;
    } else if (isFseBtnFocused) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Toggle Desktop / FSE</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Back to Library</div>
      `;
    } else if (isCardFocused) {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Edit Cover</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-x">X</span> Sync Tile</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-b">B</span> Filters</div>
      `;
    } else {
      hintsHtml = `
        <div class="controller-hud-item"><span class="btn-badge btn-badge-a">A</span> Select</div>
        <div class="controller-hud-item"><span class="btn-badge btn-badge-x">X</span> Sync All</div>
      `;
    }

    this.hudElement.innerHTML = hintsHtml;
    if (window.updateToastPosition) window.updateToastPosition();
  }
}

// Instantiate and expose globally
window.ControllerNav = new ControllerNavigationManager();
