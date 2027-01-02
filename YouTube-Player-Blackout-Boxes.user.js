// ==UserScript==
// @name         YouTube Player Blackout Boxes
// @namespace    https://github.com/Retifuga
// @version      1.0
// @description  Hide parts of the YouTube video feed with draggable, resizable blackout boxes, per-channel presets, and JSON backup.
// @author       Retifuga / Gemini
// @match        https://youtube.com/*
// @match        https://www.youtube.com/*
// @grant        GM_registerMenuCommand
// ==/UserScript==

(function() {
    'use strict';

    const STORAGE_PREFIX = 'yt_blocker_boxes_';
    const PRESETS_STORAGE_PREFIX = 'yt_blocker_channel_presets_';
    const LOCK_STORAGE_KEY = 'yt_blocker_windows_locked';
    const COVER_OVERLAYS_STORAGE_KEY = 'yt_blocker_cover_overlays';
    const CYCLE_KEY = '\\';
    const BOX_FILL_COLOR = '#000000';
    const SNAP_THRESHOLD_PX = 10;
    const EDGE_GRAB_PX = 8;
    const MIN_BOX_SIZE_PX = 10;
    const EDGE_BLEED_TOLERANCE_PCT = 0.4;

    let currentChannel = null;
    let lastHref = window.location.href;
    let isNavigating = false;
    let isUserInteracting = false;
    let activeInteraction = null;
    let selectedBox = null;
    let syncScheduled = false;
    let activeModalClose = null;
    let isWindowsLocked = localStorage.getItem(LOCK_STORAGE_KEY) === 'true';
    let isCoverOverlaysEnabled = localStorage.getItem(COVER_OVERLAYS_STORAGE_KEY) === 'true';
    let isLoadingChannel = false;

    function getOverlayRoot() {
        return document.fullscreenElement || document.mozFullScreenElement || document.webkitFullscreenElement || document.body;
    }

    function isSupportedWatchPage() {
        const path = window.location.pathname.toLowerCase();
        if (path.startsWith('/shorts/') || path.startsWith('/embed/')) return false;
        return path === '/watch' || path.startsWith('/live/');
    }

    function normalizeChannelHref(href) {
        if (!href) return null;
        const clean = href.split('?')[0].split('#')[0];
        const parts = clean.split('/').filter(Boolean);
        if (parts.length === 0) return null;

        if (parts[0].startsWith('@')) {
            return parts[0].toLowerCase();
        }
        if ((parts[0] === 'channel' || parts[0] === 'c' || parts[0] === 'user') && parts[1]) {
            return `${parts[0].toLowerCase()}_${parts[1].toLowerCase()}`;
        }
        return null;
    }

    function getChannelName() {
        if (!isSupportedWatchPage() || isNavigating) return null;

        const ownerSelectors = [
            'ytd-watch-metadata ytd-video-owner-renderer ytd-channel-name a[href]',
            '#above-the-fold ytd-video-owner-renderer a[href^="/@"]',
            '#above-the-fold ytd-video-owner-renderer a[href^="/channel/"]',
            'ytd-watch-flexy ytd-video-owner-renderer a[href]'
        ];

        for (const sel of ownerSelectors) {
            const links = document.querySelectorAll(sel);
            for (const link of links) {
                if (link.closest('[hidden]')) continue;
                const candidate = normalizeChannelHref(link.getAttribute('href'));
                if (candidate) return candidate;
            }
        }

        const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
        for (const s of ldScripts) {
            try {
                const data = JSON.parse(s.textContent);
                const items = Array.isArray(data) ? data : [data];
                for (const item of items) {
                    const authorUrl = (item.author && item.author.url) || '';
                    const m = authorUrl.match(/youtube\.com(\/[@a-zA-Z0-9_.-]+|\/channel\/[a-zA-Z0-9_-]+)/i);
                    if (m && m[1]) {
                        const candidate = normalizeChannelHref(m[1]);
                        if (candidate) return candidate;
                    }
                }
            } catch (_) {}
        }

        return null;
    }


    function getActivePlayerAndVideo() {
        const moviePlayer = document.querySelector('#movie_player.html5-video-player') || document.querySelector('.html5-video-player');
        if (!moviePlayer) return { playerContainer: null, video: null };

        const video = moviePlayer.querySelector('video.html5-main-video') || moviePlayer.querySelector('video');
        if (!video) return { playerContainer: null, video: null };

        return { playerContainer: moviePlayer, video };
    }

    function getVideoBoxInStage(stage, video) {
        const stageRect = stage.getBoundingClientRect();
        const stageW = stageRect.width || stage.clientWidth;
        const stageH = stageRect.height || stage.clientHeight;

        if (!video) {
            return { x: 0, y: 0, width: stageW, height: stageH };
        }

        const vidRect = video.getBoundingClientRect();
        const vidW = vidRect.width;
        const vidH = vidRect.height;

        if (vidW === 0 || vidH === 0) {
            return { x: 0, y: 0, width: stageW, height: stageH };
        }

        const baseOffsetX = vidRect.left - stageRect.left;
        const baseOffsetY = vidRect.top - stageRect.top;

        if (!video.videoWidth || !video.videoHeight) {
            return { x: baseOffsetX, y: baseOffsetY, width: vidW, height: vidH };
        }

        const videoRatio = video.videoWidth / video.videoHeight;
        const boxRatio = vidW / vidH;

        let activeWidth, activeHeight, letterboxX, letterboxY;

        if (boxRatio > videoRatio) {
            activeHeight = vidH;
            activeWidth = activeHeight * videoRatio;
            letterboxX = (vidW - activeWidth) / 2;
            letterboxY = 0;
        } else {
            activeWidth = vidW;
            activeHeight = activeWidth / videoRatio;
            letterboxX = 0;
            letterboxY = (vidH - activeHeight) / 2;
        }

        return {
            x: baseOffsetX + letterboxX,
            y: baseOffsetY + letterboxY,
            width: activeWidth,
            height: activeHeight
        };
    }

    function selectBlockerBox(box) {
        if (selectedBox && selectedBox !== box && selectedBox.isConnected) {
            selectedBox.classList.remove('is-selected');
            selectedBox.style.borderColor = 'transparent';
        }
        if (box && box.isConnected && !isWindowsLocked) {
            selectedBox = box;
            box.classList.add('is-selected');
            box.style.borderColor = '#ff0033';
        } else {
            selectedBox = null;
        }
    }

    function applyWindowsLockState(announce = false) {
        if (document.body) {
            document.body.classList.toggle('yt-blocker-locked', isWindowsLocked);
        }
        if (isWindowsLocked) {
            activeInteraction = null;
            isUserInteracting = false;
            selectBlockerBox(null);
            closeBoxContextMenu();
        }
        document.querySelectorAll('.custom-yt-blocker').forEach(box => {
            box.style.pointerEvents = isWindowsLocked ? 'none' : 'auto';
            box.style.cursor = isWindowsLocked ? 'default' : 'move';
            if (isWindowsLocked) {
                box.classList.remove('is-selected');
                box.style.borderColor = 'transparent';
                if (box.title) {
                    box.dataset.savedTitle = box.title;
                    box.removeAttribute('title');
                }
            } else if (box.dataset.savedTitle && !box.title) {
                box.title = box.dataset.savedTitle;
            }
        });
        updatePlayerButtonIndicator();
        if (announce) {
            showToast(isWindowsLocked ? 'Windows locked (click-through enabled)' : 'Windows unlocked');
        }
    }

    function toggleWindowsLock() {
        isWindowsLocked = !isWindowsLocked;
        localStorage.setItem(LOCK_STORAGE_KEY, String(isWindowsLocked));
        applyWindowsLockState(true);
    }

    function applyCoverOverlaysState(announce = false) {
        if (document.body) {
            document.body.classList.toggle('yt-blocker-cover-overlays', isCoverOverlaysEnabled);
        }
        if (announce) {
            showToast(isCoverOverlaysEnabled ? 'Cover YouTube Overlays ON' : 'Cover YouTube Overlays OFF');
        }
    }

    function toggleCoverOverlays() {
        isCoverOverlaysEnabled = !isCoverOverlaysEnabled;
        localStorage.setItem(COVER_OVERLAYS_STORAGE_KEY, String(isCoverOverlaysEnabled));
        applyCoverOverlaysState(true);
    }

    function injectLayeringStyles() {
        const existing = document.getElementById('yt-blocker-layer-styles');
        if (!isSupportedWatchPage()) {
            if (existing) existing.remove();
            return;
        }
        if (existing) return;

        const style = document.createElement('style');
        style.id = 'yt-blocker-layer-styles';
        style.textContent = `
            /* Keep captions, paid-content badges, and error screens above boxes */
            .ytp-caption-window-container,
            .ytp-paid-content-overlay,
            .ytp-error,
            .ytp-offline-slate {
                z-index: 55 !important;
            }
            /* Endscreen cards & info cards: above normal boxes (15), covered when Cover Overlays is ON (48) */
            .ytp-ce-element,
            .ytp-cards-teaser,
            .ytp-cards-button {
                z-index: 35 !important;
            }
            /* Keep bottom player controls, seekbar, and settings menus on top of everything */
            .ytp-chrome-bottom,
            .ytp-gradient-bottom,
            .ytp-progress-bar-container,
            .ytp-settings-menu,
            .ytp-popup,
            .ytp-tooltip {
                z-index: 60 !important;
            }
            .custom-yt-blocker {
                z-index: 15 !important;
            }
            body.yt-blocker-cover-overlays .custom-yt-blocker {
                z-index: 48 !important;
            }
            .custom-yt-blocker.is-selected {
                border-color: #ff0033 !important;
                box-shadow: 0 0 0 1px rgba(255, 0, 51, 0.55);
            }
            body.yt-blocker-locked .custom-yt-blocker {
                pointer-events: none !important;
                border-color: transparent !important;
                box-shadow: none !important;
                cursor: default !important;
            }
            #yt-blocker-player-btn {
                display: inline-flex !important;
                align-items: center;
                justify-content: center;
                vertical-align: top;
                position: relative;
                opacity: 0.9;
                transition: opacity 0.15s ease, color 0.15s ease;
            }
            #yt-blocker-player-btn:hover {
                opacity: 1;
            }
            #yt-blocker-player-btn.has-active-boxes {
                color: #ff4e45 !important;
                opacity: 1;
            }
        `;
        document.head.appendChild(style);
        applyWindowsLockState(false);
        applyCoverOverlaysState(false);
    }

    function getVideoStage(playerContainer, video) {
        const target = playerContainer || (video && video.parentElement);
        if (target && getComputedStyle(target).position === 'static') {
            target.style.position = 'relative';
        }
        return target;
    }

    function updatePlayerButtonIndicator() {
        const btn = document.getElementById('yt-blocker-player-btn');
        if (!btn) return;
        const count = document.querySelectorAll('.custom-yt-blocker').length;
        btn.classList.toggle('has-active-boxes', count > 0);
        const lockSuffix = isWindowsLocked ? ' [Locked]' : '';
        btn.title = count > 0
            ? `Stream Blocker Overlays (${count} active)${lockSuffix}`
            : `Stream Blocker Overlays${lockSuffix}`;
    }

    function showToast(message) {
        const root = getOverlayRoot();
        if (!root) return;

        const existing = document.getElementById('yt-blocker-toast');
        if (existing) existing.remove();

        const isBody = root === document.body;
        const toast = document.createElement('div');
        toast.id = 'yt-blocker-toast';
        toast.textContent = message;
        Object.assign(toast.style, {
            position: isBody ? 'fixed' : 'absolute',
            bottom: '64px',
            left: '24px',
            backgroundColor: 'rgba(15, 15, 15, 0.95)',
            color: '#f1f1f1',
            border: '1px solid #ff0033',
            borderRadius: '6px',
            padding: '8px 14px',
            fontSize: '12.5px',
            fontFamily: 'Roboto, Arial, sans-serif',
            fontWeight: '500',
            zIndex: '2147483647',
            pointerEvents: 'none',
            opacity: '1',
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.6)',
            transition: 'opacity 0.25s ease'
        });

        root.appendChild(toast);
        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 260);
        }, 1800);
    }

    function closeBoxContextMenu() {
        const existing = document.getElementById('yt-blocker-context-menu');
        if (existing) existing.remove();
    }

    function openBoxContextMenu(clientX, clientY, targetBox) {
        if (isWindowsLocked) return;
        closeBoxContextMenu();
        closePlayerQuickMenu();

        const { playerContainer } = getActivePlayerAndVideo();
        const root = getOverlayRoot();
        const host = (playerContainer && root.contains(playerContainer)) ? playerContainer : root;
        if (!host) return;

        if (getComputedStyle(host).position === 'static') {
            host.style.position = 'relative';
        }

        const menu = document.createElement('div');
        menu.id = 'yt-blocker-context-menu';
        Object.assign(menu.style, {
            position: 'absolute',
            left: '0px',
            top: '0px',
            backgroundColor: '#212121',
            color: '#f1f1f1',
            border: '1px solid #3f3f3f',
            borderRadius: '8px',
            padding: '4px',
            minWidth: '150px',
            zIndex: '2147483647',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.75)',
            fontFamily: 'Roboto, Arial, sans-serif',
            fontSize: '13px',
            userSelect: 'none'
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.textContent = 'Delete Window';
        Object.assign(deleteBtn.style, {
            display: 'flex',
            alignItems: 'center',
            width: '100%',
            padding: '7px 12px',
            border: 'none',
            borderRadius: '6px',
            backgroundColor: 'transparent',
            color: '#ff6b6b',
            fontWeight: '500',
            fontSize: '13px',
            textAlign: 'left',
            cursor: 'pointer'
        });

        deleteBtn.addEventListener('mouseenter', () => {
            deleteBtn.style.backgroundColor = 'rgba(255, 107, 107, 0.14)';
        });
        deleteBtn.addEventListener('mouseleave', () => {
            deleteBtn.style.backgroundColor = 'transparent';
        });

        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeBoxContextMenu();
            if (activeInteraction && activeInteraction.box === targetBox) {
                activeInteraction = null;
            }
            if (selectedBox === targetBox) {
                selectedBox = null;
            }
            isUserInteracting = false;
            if (targetBox && targetBox.isConnected) {
                targetBox.remove();
                saveBoxes();
                updatePlayerButtonIndicator();
            }
        });

        menu.appendChild(deleteBtn);
        host.appendChild(menu);

        const hostRect = host.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();

        let posX = clientX - hostRect.left;
        let posY = clientY - hostRect.top;

        if (posX + menuRect.width > hostRect.width - 8) {
            posX = Math.max(8, hostRect.width - menuRect.width - 8);
        }
        if (posY + menuRect.height > hostRect.height - 8) {
            posY = Math.max(8, hostRect.height - menuRect.height - 8);
        }

        menu.style.left = `${posX}px`;
        menu.style.top = `${posY}px`;
    }

    function closePlayerQuickMenu() {
        const existing = document.getElementById('yt-blocker-player-menu');
        if (existing) existing.remove();
    }

    function openPlayerQuickMenu(anchorBtn) {
        const existing = document.getElementById('yt-blocker-player-menu');
        if (existing) {
            closePlayerQuickMenu();
            return;
        }
        closeBoxContextMenu();

        const { playerContainer } = getActivePlayerAndVideo();
        const root = getOverlayRoot();
        const host = (playerContainer && root.contains(playerContainer)) ? playerContainer : root;
        if (!host) return;

        if (getComputedStyle(host).position === 'static') {
            host.style.position = 'relative';
        }

        const menu = document.createElement('div');
        menu.id = 'yt-blocker-player-menu';
        Object.assign(menu.style, {
			position: 'absolute',
			left: '0px',
			top: '0px',
			maxHeight: `${Math.max(160, host.getBoundingClientRect().height - 64)}px`,
			overflowY: 'auto',
            backgroundColor: '#212121',
            color: '#f1f1f1',
            border: '1px solid #3f3f3f',
            borderRadius: '8px',
            padding: '6px',
            minWidth: '235px',
            zIndex: '2147483647',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.85)',
            fontFamily: 'Roboto, Arial, sans-serif',
            fontSize: '13px',
            userSelect: 'none'
        });

        const channel = getChannelName();
        const header = document.createElement('div');
        header.textContent = channel ? `Blocker Overlays • ${channel}` : 'Blocker Overlays';
        Object.assign(header.style, {
            padding: '5px 10px 7px',
            fontSize: '11px',
            fontWeight: '700',
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            color: '#aaaaaa',
            borderBottom: '1px solid #383838',
            marginBottom: '4px'
        });
        menu.appendChild(header);

        const actions = [
            { label: 'Create Blocking Window', shortcut: '', action: () => createBlockerBox() },
            { label: 'Lock Windows', getToggleState: () => isWindowsLocked, action: () => toggleWindowsLock() },
            { label: 'Cover YouTube Overlays', getToggleState: () => isCoverOverlaysEnabled, action: () => toggleCoverOverlays() },
            { divider: true },
            { label: 'Save Layout as Preset...', shortcut: '', action: () => saveCurrentAsChannelPreset() },
            { label: 'Load Preset...', shortcut: '', action: () => loadChannelPreset() },
            { label: 'Cycle Next Preset', shortcut: '\\', action: () => cycleChannelPreset() },
            { label: 'Delete Preset...', shortcut: '', action: () => deleteChannelPreset() },
            { divider: true },
            { label: 'Clear All Windows', shortcut: '', danger: true, action: () => clearCurrentChannelBoxes() }
        ];

        actions.forEach(item => {
            if (item.divider) {
                const sep = document.createElement('div');
                Object.assign(sep.style, {
                    height: '1px',
                    backgroundColor: '#383838',
                    margin: '4px 0'
                });
                menu.appendChild(sep);
                return;
            }

            const btn = document.createElement('button');
            btn.type = 'button';
            Object.assign(btn.style, {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                padding: '7px 10px',
                border: 'none',
                borderRadius: '6px',
                backgroundColor: 'transparent',
                color: item.danger ? '#ff6b6b' : '#f1f1f1',
                fontWeight: '400',
                fontSize: '13px',
                textAlign: 'left',
                cursor: 'pointer'
            });

            const labelSpan = document.createElement('span');
            labelSpan.textContent = item.label;
            btn.appendChild(labelSpan);

            let pill = null;
            const updatePill = (state) => {
                if (!pill) return;
                pill.textContent = state ? 'ON' : 'OFF';
                Object.assign(pill.style, {
                    backgroundColor: state ? '#ff0033' : '#303030',
                    color: state ? '#ffffff' : '#aaaaaa',
                    border: state ? '1px solid #ff4e45' : '1px solid #484848'
                });
            };

            if (typeof item.getToggleState === 'function') {
                pill = document.createElement('span');
                Object.assign(pill.style, {
                    fontSize: '10.5px',
                    fontWeight: '700',
                    padding: '2px 6px',
                    borderRadius: '10px'
                });
                updatePill(item.getToggleState());
                btn.appendChild(pill);
            } else if (item.shortcut) {
                const kbd = document.createElement('kbd');
                kbd.textContent = item.shortcut;
                Object.assign(kbd.style, {
                    fontSize: '11px',
                    padding: '1px 5px',
                    borderRadius: '3px',
                    backgroundColor: '#303030',
                    border: '1px solid #484848',
                    color: '#aaaaaa',
                    fontFamily: 'monospace'
                });
                btn.appendChild(kbd);
            }

            btn.addEventListener('mouseenter', () => {
                btn.style.backgroundColor = item.danger
                    ? 'rgba(255, 107, 107, 0.14)'
                    : 'rgba(255, 255, 255, 0.1)';
            });
            btn.addEventListener('mouseleave', () => {
                btn.style.backgroundColor = 'transparent';
            });

            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (typeof item.getToggleState === 'function') {
                    item.action();
                    updatePill(item.getToggleState());
                } else {
                    closePlayerQuickMenu();
                    item.action();
                }
            });

            menu.appendChild(btn);
        });

        host.appendChild(menu);

        const hostRect = host.getBoundingClientRect();
        const btnRect = anchorBtn.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();

        let posX = btnRect.right - hostRect.left - menuRect.width;
        let posY = btnRect.top - hostRect.top - menuRect.height - 10;

        if (posX < 8) posX = 8;
        if (posX + menuRect.width > hostRect.width - 8) {
            posX = Math.max(8, hostRect.width - menuRect.width - 8);
        }
        if (posY < 8) {
            posY = Math.min(hostRect.height - menuRect.height - 8, btnRect.bottom - hostRect.top + 8);
        }

        menu.style.left = `${posX}px`;
        menu.style.top = `${posY}px`;
    }

    function ensurePlayerControlButton() {
        if (!isSupportedWatchPage()) {
            const existingBtn = document.getElementById('yt-blocker-player-btn');
            if (existingBtn) existingBtn.remove();
            return;
        }

        const { playerContainer } = getActivePlayerAndVideo();
        if (!playerContainer) return;

        // Target YouTube's new .ytp-right-controls-right container (next to Theater Mode) or fallback to .ytp-right-controls
        const rightGroup = playerContainer.querySelector('.ytp-right-controls-right')
            || playerContainer.querySelector('.ytp-right-controls');
        if (!rightGroup) return;

        const sizeBtn = rightGroup.querySelector('.ytp-size-button');

        let btn = document.getElementById('yt-blocker-player-btn');
        if (btn) {
            if (!rightGroup.contains(btn)) {
                if (sizeBtn) {
                    rightGroup.insertBefore(btn, sizeBtn);
                } else {
                    rightGroup.prepend(btn);
                }
            }
            updatePlayerButtonIndicator();
            return;
        }

        injectLayeringStyles();

        btn = document.createElement('button');
        btn.id = 'yt-blocker-player-btn';
        btn.className = 'ytp-button';
        btn.type = 'button';
        btn.setAttribute('data-priority', '11');
        btn.setAttribute('aria-label', 'Stream Blocker Overlays');
        Object.assign(btn.style, {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '48px',
            height: '100%',
            padding: '0',
            cursor: 'pointer'
        });

        const svgNS = 'http://www.' + 'w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('width', '28');
        svg.setAttribute('height', '28');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'currentColor');
        svg.style.pointerEvents = 'none';

        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M4 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5zm2 1v12h12V6H6zm3 3h6v6H9V9z');
        svg.appendChild(path);
        btn.appendChild(svg);

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openPlayerQuickMenu(btn);
        });

        if (sizeBtn) {
            rightGroup.insertBefore(btn, sizeBtn);
        } else {
            rightGroup.prepend(btn);
        }
        updatePlayerButtonIndicator();
    }

    document.addEventListener('mousedown', (e) => {
        const ctxMenu = document.getElementById('yt-blocker-context-menu');
        if (ctxMenu && !ctxMenu.contains(e.target)) {
            closeBoxContextMenu();
        }
        const playerMenu = document.getElementById('yt-blocker-player-menu');
        const playerBtn = document.getElementById('yt-blocker-player-btn');
        if (playerMenu && !playerMenu.contains(e.target) && (!playerBtn || !playerBtn.contains(e.target))) {
            closePlayerQuickMenu();
        }
        if (selectedBox && !e.target.closest?.('.custom-yt-blocker') && (!ctxMenu || !ctxMenu.contains(e.target))) {
            selectBlockerBox(null);
        }
    });

    function closeCustomModal() {
        if (typeof activeModalClose === 'function') {
            activeModalClose();
        }
    }

    function reorderChannelPresets(channel, fromIdx, toIdx) {
        if (fromIdx === toIdx) return;
        const store = getChannelPresetStore(channel);
        if (
            fromIdx < 0 || fromIdx >= store.presets.length ||
            toIdx < 0 || toIdx >= store.presets.length
        ) return;

        const activePresetObj = store.activeIndex >= 0 ? store.presets[store.activeIndex] : null;
        const [moved] = store.presets.splice(fromIdx, 1);
        store.presets.splice(toIdx, 0, moved);

        if (activePresetObj) {
            store.activeIndex = store.presets.indexOf(activePresetObj);
        }
        setChannelPresetStore(channel, store);
    }

    function openCustomModal({
        title,
        message = '',
        inputDefault = null,
        items = null,
        confirmText = 'Confirm',
        cancelText = 'Cancel',
        danger = false,
        onReorder = null
    }) {
        return new Promise((resolve) => {
            closeBoxContextMenu();
            closePlayerQuickMenu();
            closeCustomModal();

            const root = getOverlayRoot();
            if (!root) {
                resolve(null);
                return;
            }

            const existing = document.getElementById('yt-blocker-modal-backdrop');
            if (existing) existing.remove();

            const isBody = root === document.body;
            const backdrop = document.createElement('div');
            backdrop.id = 'yt-blocker-modal-backdrop';
            Object.assign(backdrop.style, {
                position: isBody ? 'fixed' : 'absolute',
                inset: '0',
                backgroundColor: 'rgba(0, 0, 0, 0.72)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: '2147483647',
                fontFamily: 'Roboto, Arial, sans-serif'
            });

            const dialog = document.createElement('div');
            Object.assign(dialog.style, {
                backgroundColor: '#212121',
                color: '#efeff1',
                border: '1px solid #3a3a3d',
                borderRadius: '8px',
                padding: '18px 20px',
                width: '360px',
                maxWidth: '90vw',
                maxHeight: '85vh',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '0 12px 32px rgba(0, 0, 0, 0.75)',
                boxSizing: 'border-box'
            });

            const titleEl = document.createElement('div');
            titleEl.textContent = title;
            Object.assign(titleEl.style, {
                fontSize: '15px',
                fontWeight: '700',
                marginBottom: message ? '8px' : '12px',
                color: '#ffffff',
                flexShrink: '0'
            });
            dialog.appendChild(titleEl);

            if (message) {
                const msgEl = document.createElement('div');
                msgEl.textContent = message;
                Object.assign(msgEl.style, {
                    fontSize: '12.5px',
                    color: '#adadb8',
                    whiteSpace: 'pre-line',
                    lineHeight: '1.45',
                    marginBottom: '12px',
                    flexShrink: '0'
                });
                dialog.appendChild(msgEl);
            }

            let inputEl = null;
            if (inputDefault !== null) {
                inputEl = document.createElement('input');
                inputEl.type = 'text';
                inputEl.value = inputDefault;
                Object.assign(inputEl.style, {
                    width: '100%',
                    padding: '8px 10px',
                    fontSize: '13px',
                    backgroundColor: '#0e0e10',
                    color: '#efeff1',
                    border: '1px solid #ff0033',
                    borderRadius: '4px',
                    outline: 'none',
                    boxSizing: 'border-box',
                    marginBottom: '14px',
                    flexShrink: '0'
                });
                dialog.appendChild(inputEl);
            }

            const cleanupAndResolve = (val) => {
                if (activeModalClose === cancelModal) {
                    activeModalClose = null;
                }
                document.removeEventListener('keydown', onKeyDown, true);
                backdrop.remove();
                resolve(val);
            };
            const cancelModal = () => cleanupAndResolve(null);
            activeModalClose = cancelModal;

            if (Array.isArray(items) && items.length > 0) {
                const listEl = document.createElement('div');
                Object.assign(listEl.style, {
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    overflowY: 'auto',
                    marginBottom: '14px',
                    paddingRight: '2px'
                });

                const canReorder = typeof onReorder === 'function' && items.length > 1;
                const rowElements = [];

                const refreshRowNumbers = () => {
                    rowElements.forEach((row, idx) => {
                        const textEl = row.querySelector('.preset-row-label');
                        if (textEl) {
                            textEl.textContent = textEl.textContent.replace(/^\d+\.\s*/, `${idx + 1}. `);
                        }
                        if (typeof row.dataset.numericValue !== 'undefined') {
                            row.dataset.currentValue = String(idx);
                        }
                    });
                };

                items.forEach((item, initialIdx) => {
                    const itemBtn = document.createElement('div');
                    itemBtn.setAttribute('role', 'button');
                    itemBtn.tabIndex = 0;
                    if (typeof item.value === 'number') {
                        itemBtn.dataset.numericValue = '1';
                        itemBtn.dataset.currentValue = String(initialIdx);
                    } else {
                        itemBtn.dataset.currentValue = String(item.value);
                    }

                    Object.assign(itemBtn.style, {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: '4px',
                        border: item.active ? '1px solid #ff0033' : '1px solid #2f2f35',
                        backgroundColor: item.active ? 'rgba(255, 0, 51, 0.18)' : '#0e0e10',
                        color: '#efeff1',
                        fontSize: '13px',
                        cursor: 'pointer',
                        userSelect: 'none',
                        transition: 'background-color 0.12s ease, transform 0.1s ease'
                    });

                    if (canReorder) {
                        const grip = document.createElement('span');
                        grip.textContent = '⋮⋮';
                        grip.title = 'Drag to reorder';
                        Object.assign(grip.style, {
                            color: '#848494',
                            fontSize: '13px',
                            lineHeight: '1',
                            cursor: 'grab',
                            padding: '0 2px',
                            flexShrink: '0'
                        });
                        itemBtn.appendChild(grip);
                    }

                    const labelSpan = document.createElement('span');
                    labelSpan.className = 'preset-row-label';
                    labelSpan.textContent = item.label;
                    labelSpan.style.flex = '1';
                    itemBtn.appendChild(labelSpan);

                    let wasDragged = false;

                    itemBtn.addEventListener('mouseenter', () => {
                        itemBtn.style.backgroundColor = danger
                            ? 'rgba(235, 4, 0, 0.25)'
                            : 'rgba(255, 255, 255, 0.1)';
                    });
                    itemBtn.addEventListener('mouseleave', () => {
                        itemBtn.style.backgroundColor = item.active
                            ? 'rgba(255, 0, 51, 0.18)'
                            : '#0e0e10';
                    });

                    if (canReorder) {
                        itemBtn.addEventListener('mousedown', (e) => {
                            if (e.button !== 0) return;
                            const startY = e.clientY;
                            let dragging = false;
                            let startIdx = rowElements.indexOf(itemBtn);

                            const onMove = (moveEvt) => {
                                if (!dragging && Math.abs(moveEvt.clientY - startY) > 5) {
                                    dragging = true;
                                    wasDragged = true;
                                    itemBtn.style.opacity = '0.75';
                                    itemBtn.style.outline = '1px dashed #ff0033';
                                }
                                if (!dragging) return;

                                const currentIdx = rowElements.indexOf(itemBtn);
                                for (let i = 0; i < rowElements.length; i++) {
                                    if (i === currentIdx) continue;
                                    const rect = rowElements[i].getBoundingClientRect();
                                    const midY = rect.top + rect.height / 2;
                                    if (moveEvt.clientY < midY && i < currentIdx) {
                                        listEl.insertBefore(itemBtn, rowElements[i]);
                                        rowElements.splice(currentIdx, 1);
                                        rowElements.splice(i, 0, itemBtn);
                                        refreshRowNumbers();
                                        break;
                                    } else if (moveEvt.clientY > midY && i > currentIdx) {
                                        listEl.insertBefore(itemBtn, rowElements[i].nextSibling);
                                        rowElements.splice(currentIdx, 1);
                                        rowElements.splice(i, 0, itemBtn);
                                        refreshRowNumbers();
                                        break;
                                    }
                                }
                            };

                            const onUp = () => {
                                document.removeEventListener('mousemove', onMove, true);
                                document.removeEventListener('mouseup', onUp, true);
                                itemBtn.style.opacity = '1';
                                itemBtn.style.outline = 'none';

                                if (dragging) {
                                    const endIdx = rowElements.indexOf(itemBtn);
                                    if (startIdx !== -1 && endIdx !== -1 && startIdx !== endIdx) {
                                        onReorder(startIdx, endIdx);
                                    }
                                    setTimeout(() => { wasDragged = false; }, 0);
                                }
                            };

                            document.addEventListener('mousemove', onMove, true);
                            document.addEventListener('mouseup', onUp, true);
                        });
                    }

                    itemBtn.addEventListener('click', () => {
                        if (wasDragged) return;
                        const finalVal = typeof item.value === 'number'
                            ? Number(itemBtn.dataset.currentValue)
                            : item.value;
                        cleanupAndResolve(finalVal);
                    });

                    rowElements.push(itemBtn);
                    listEl.appendChild(itemBtn);
                });

                dialog.appendChild(listEl);
            }

            const btnRow = document.createElement('div');
            Object.assign(btnRow.style, {
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '8px',
                flexShrink: '0'
            });

            if (cancelText) {
                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.textContent = cancelText;
                Object.assign(cancelBtn.style, {
                    padding: '6px 12px',
                    fontSize: '12.5px',
                    fontWeight: '600',
                    backgroundColor: '#2f2f35',
                    color: '#efeff1',
                    border: 'none',
                    borderRadius: '4px',
                    cursor: 'pointer'
                });
                cancelBtn.addEventListener('click', cancelModal);
                btnRow.appendChild(cancelBtn);
            }

            if (confirmText) {
                const confirmBtn = document.createElement('button');
                confirmBtn.type = 'button';
                confirmBtn.textContent = confirmText;
                Object.assign(confirmBtn.style, {
                    padding: '6px 14px',
                    fontSize: '12.5px',
                    fontWeight: '600',
                    backgroundColor: danger ? '#eb0400' : '#ff0033',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '4px',
                    cursor: 'pointer'
                });
                confirmBtn.addEventListener('click', () => {
                    cleanupAndResolve(inputEl ? inputEl.value : true);
                });
                btnRow.appendChild(confirmBtn);
            }

            dialog.appendChild(btnRow);
            backdrop.appendChild(dialog);
            root.appendChild(backdrop);

            backdrop.addEventListener('mousedown', (e) => {
                if (e.target === backdrop) cancelModal();
            });

            const onKeyDown = (e) => {
                e.stopPropagation();
                if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelModal();
                } else if (e.key === 'Enter' && inputEl) {
                    e.preventDefault();
                    cleanupAndResolve(inputEl.value);
                }
            };
            document.addEventListener('keydown', onKeyDown, true);

            if (inputEl) {
                setTimeout(() => {
                    inputEl.focus();
                    inputEl.select();
                }, 0);
            }
        });
    }

    function renderBoxFromDataset(box, stage, video) {
        const vLeft = parseFloat(box.dataset.vLeft);
        const vTop = parseFloat(box.dataset.vTop);
        const vWidth = parseFloat(box.dataset.vWidth);
        const vHeight = parseFloat(box.dataset.vHeight);

        if ([vLeft, vTop, vWidth, vHeight].some(isNaN)) return;

        const vBox = getVideoBoxInStage(stage, video);
        if (vBox.width === 0 || vBox.height === 0) return;

        let pxLeft = vBox.x + (vLeft / 100) * vBox.width;
        let pxTop = vBox.y + (vTop / 100) * vBox.height;
        let pxRight = vBox.x + ((vLeft + vWidth) / 100) * vBox.width;
        let pxBottom = vBox.y + ((vTop + vHeight) / 100) * vBox.height;

        if (vLeft <= EDGE_BLEED_TOLERANCE_PCT) pxLeft -= 1;
        if (vTop <= EDGE_BLEED_TOLERANCE_PCT) pxTop -= 1;
        if ((vLeft + vWidth) >= (100 - EDGE_BLEED_TOLERANCE_PCT)) pxRight += 1;
        if ((vTop + vHeight) >= (100 - EDGE_BLEED_TOLERANCE_PCT)) pxBottom += 1;

        box.style.left = `${pxLeft}px`;
        box.style.top = `${pxTop}px`;
        box.style.width = `${Math.max(1, pxRight - pxLeft)}px`;
        box.style.height = `${Math.max(1, pxBottom - pxTop)}px`;
    }

    function repositionAllBoxes() {
        if (isUserInteracting) return;

        const { playerContainer, video } = getActivePlayerAndVideo();
        if (!playerContainer) return;

        const stage = getVideoStage(playerContainer, video);
        if (!stage) return;

        document.querySelectorAll('.custom-yt-blocker').forEach(box => {
            if (box.parentElement !== stage) {
                stage.appendChild(box);
            }
            renderBoxFromDataset(box, stage, video);
        });
    }

    function nudgeSelectedBox(dxPx, dyPx) {
        if (isWindowsLocked || !selectedBox || !selectedBox.isConnected) return false;

        const { playerContainer, video } = getActivePlayerAndVideo();
        if (!playerContainer) return false;

        const stage = getVideoStage(playerContainer, video);
        if (!stage) return false;

        const vBox = getVideoBoxInStage(stage, video);
        if (vBox.width <= 0 || vBox.height <= 0) return false;

        const vLeft = parseFloat(selectedBox.dataset.vLeft) || 0;
        const vTop = parseFloat(selectedBox.dataset.vTop) || 0;
        const vWidth = parseFloat(selectedBox.dataset.vWidth) || 20;
        const vHeight = parseFloat(selectedBox.dataset.vHeight) || 15;

        const curLeft = vBox.x + (vLeft / 100) * vBox.width;
        const curTop = vBox.y + (vTop / 100) * vBox.height;
        const curWidth = (vWidth / 100) * vBox.width;
        const curHeight = (vHeight / 100) * vBox.height;

        const minX = vBox.x;
        const maxX = vBox.x + vBox.width;
        const minY = vBox.y;
        const maxY = vBox.y + vBox.height;

        const nextLeft = Math.max(minX, Math.min(maxX - curWidth, curLeft + dxPx));
        const nextTop = Math.max(minY, Math.min(maxY - curHeight, curTop + dyPx));

        selectedBox.dataset.vLeft = Math.max(0, Math.min(100, ((nextLeft - minX) / vBox.width) * 100));
        selectedBox.dataset.vTop = Math.max(0, Math.min(100, ((nextTop - minY) / vBox.height) * 100));

        renderBoxFromDataset(selectedBox, stage, video);
        saveBoxes();
        return true;
    }

    function getSnapTargets(stage, video, excludeBox) {
        const vBox = getVideoBoxInStage(stage, video);
        const minX = vBox.x;
        const maxX = vBox.x + vBox.width;
        const minY = vBox.y;
        const maxY = vBox.y + vBox.height;

        const xTargets = [minX, maxX];
        const yTargets = [minY, maxY];

        const otherBoxes = Array.from(document.querySelectorAll('.custom-yt-blocker'))
            .filter(b => b !== excludeBox);

        for (const other of otherBoxes) {
            const left = parseFloat(other.style.left) || 0;
            const top = parseFloat(other.style.top) || 0;
            const width = parseFloat(other.style.width) || 0;
            const height = parseFloat(other.style.height) || 0;

            xTargets.push(left, left + width);
            yTargets.push(top, top + height);
        }

        return { xTargets, yTargets, minX, maxX, minY, maxY };
    }

    function getCurrentBoxesData() {
        return Array.from(document.querySelectorAll('.custom-yt-blocker')).map(box => ({
            left: parseFloat(box.dataset.vLeft) || 0,
            top: parseFloat(box.dataset.vTop) || 0,
            width: parseFloat(box.dataset.vWidth) || 20,
            height: parseFloat(box.dataset.vHeight) || 15
        }));
    }

    function saveBoxes() {
        const channel = getChannelName();
        if (!channel) return;

        const boxes = getCurrentBoxesData();
        if (boxes.length === 0) {
            localStorage.removeItem(STORAGE_PREFIX + channel);
            return;
        }
        localStorage.setItem(STORAGE_PREFIX + channel, JSON.stringify(boxes));
    }

    function getChannelPresetStore(channel) {
        if (!channel) return { activeIndex: -1, presets: new Array() };
        try {
            const raw = localStorage.getItem(PRESETS_STORAGE_PREFIX + channel);
            if (!raw) return { activeIndex: -1, presets: new Array() };
            const parsed = JSON.parse(raw);
            return {
                activeIndex: typeof parsed.activeIndex === 'number' ? parsed.activeIndex : -1,
                presets: Array.isArray(parsed.presets) ? parsed.presets : new Array()
            };
        } catch (err) {
            console.error('YouTube Blocker: Failed to read channel presets', err);
            return { activeIndex: -1, presets: new Array() };
        }
    }

    function setChannelPresetStore(channel, store) {
        if (!channel) return;
        if (!store || !Array.isArray(store.presets) || store.presets.length === 0) {
            localStorage.removeItem(PRESETS_STORAGE_PREFIX + channel);
            return;
        }
        localStorage.setItem(PRESETS_STORAGE_PREFIX + channel, JSON.stringify(store));
    }

    function formatExportJson(payload) {
        return JSON.stringify(payload, (key, value) => {
            if (key === 'presets' && Array.isArray(value)) {
                return value.map(p => `__PRESET_LINE__${JSON.stringify(p)}__PRESET_LINE__`);
            }
            return value;
        }, 2).replace(/"__PRESET_LINE__(.*?)__PRESET_LINE__"/g, (_, inner) => JSON.parse(`"${inner}"`));
    }

    function exportPresetsToJsonFile() {
        const entries = {};
        let channelCount = 0;

        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (
                key.startsWith(PRESETS_STORAGE_PREFIX) ||
                key === LOCK_STORAGE_KEY ||
                key === COVER_OVERLAYS_STORAGE_KEY
            ) {
                let parsedVal = localStorage.getItem(key);
                while (typeof parsedVal === 'string') {
                    try {
                        const next = JSON.parse(parsedVal);
                        if (next === parsedVal) break;
                        parsedVal = next;
                    } catch (_) {
                        break;
                    }
                }

                if (key.startsWith(PRESETS_STORAGE_PREFIX)) {
                    if (!parsedVal || !Array.isArray(parsedVal.presets) || parsedVal.presets.length === 0) {
                        localStorage.removeItem(key);
                        continue;
                    }
                    channelCount += 1;
                }

                entries[key] = parsedVal;
            }
        }

        if (Object.keys(entries).length === 0) {
            showToast('No saved presets found to export');
            return;
        }

        const payload = {
            app: 'YouTube Player Blackout Boxes',
            version: '1.0',
            exportedAt: new Date().toISOString(),
            data: entries
        };

        const blob = new Blob([formatExportJson(payload)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const dateStamp = new Date().toISOString().slice(0, 10);

        const a = document.createElement('a');
        a.href = url;
        a.download = `youtube-blocker-presets-${dateStamp}.json`;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        showToast(`Exported presets for ${channelCount} channel${channelCount === 1 ? '' : 's'}`);
    }

    function processImportedJsonText(jsonText) {
        try {
            const parsed = JSON.parse(String(jsonText || ''));
            const rawMap = (parsed && typeof parsed.data === 'object' && parsed.data !== null)
                ? parsed.data
                : parsed;

            if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
                showToast('Invalid preset backup file');
                return;
            }

            let importedKeys = 0;
            let importedChannels = 0;

            for (const [rawKey, val] of Object.entries(rawMap)) {
                if (typeof rawKey !== 'string') continue;

                const key = rawKey.replace(/^(twitch|kick|youtube)_blocker_/i, 'yt_blocker_');

                if (
                    key.startsWith(PRESETS_STORAGE_PREFIX) ||
                    key.startsWith(STORAGE_PREFIX) ||
                    key === LOCK_STORAGE_KEY ||
                    key === COVER_OVERLAYS_STORAGE_KEY
                ) {
                    const serialized = typeof val === 'string' ? val : JSON.stringify(val);
                    localStorage.setItem(key, serialized);
                    importedKeys += 1;

                    if (key.startsWith(PRESETS_STORAGE_PREFIX)) {
                        importedChannels += 1;
                        const channelId = key.slice(PRESETS_STORAGE_PREFIX.length);
                        const storeObj = typeof val === 'string' ? JSON.parse(val) : val;
                        if (
                            storeObj &&
                            Array.isArray(storeObj.presets) &&
                            typeof storeObj.activeIndex === 'number' &&
                            storeObj.presets[storeObj.activeIndex] &&
                            Array.isArray(storeObj.presets[storeObj.activeIndex].boxes)
                        ) {
                            const activeBoxes = storeObj.presets[storeObj.activeIndex].boxes;
                            if (activeBoxes.length > 0) {
                                localStorage.setItem(STORAGE_PREFIX + channelId, JSON.stringify(activeBoxes));
                            } else {
                                localStorage.removeItem(STORAGE_PREFIX + channelId);
                            }
                        }
                    }
                }
            }

            if (importedKeys === 0) {
                showToast('No valid blocker presets found in file');
                return;
            }

            isWindowsLocked = localStorage.getItem(LOCK_STORAGE_KEY) === 'true';
            isCoverOverlaysEnabled = localStorage.getItem(COVER_OVERLAYS_STORAGE_KEY) === 'true';
            applyWindowsLockState(false);
            applyCoverOverlaysState(false);

            if (getChannelName() && getActivePlayerAndVideo().playerContainer) {
                loadBoxesForChannel();
            }

            showToast(`Imported presets for ${importedChannels} channel${importedChannels === 1 ? '' : 's'}`);
        } catch (err) {
            console.error('YouTube Blocker: Failed to import JSON backup', err);
            showToast('Failed to read JSON file');
        }
    }

    function importPresetsFromJsonFile() {
        closeBoxContextMenu();
        closePlayerQuickMenu();
        closeCustomModal();

        const root = getOverlayRoot();
        if (!root) return;

        const isBody = root === document.body;
        const backdrop = document.createElement('div');
        backdrop.id = 'yt-blocker-modal-backdrop';
        Object.assign(backdrop.style, {
            position: isBody ? 'fixed' : 'absolute',
            inset: '0',
            backgroundColor: 'rgba(0, 0, 0, 0.75)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: '2147483647',
            fontFamily: 'Roboto, Arial, sans-serif'
        });

        const dialog = document.createElement('div');
        Object.assign(dialog.style, {
            backgroundColor: '#212121',
            color: '#f1f1f1',
            border: '1px solid #3f3f3f',
            borderRadius: '10px',
            padding: '18px 20px',
            width: '360px',
            maxWidth: '90vw',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.8)',
            boxSizing: 'border-box'
        });

        const titleEl = document.createElement('div');
        titleEl.textContent = 'Import Presets (.json)';
        Object.assign(titleEl.style, {
            fontSize: '15px',
            fontWeight: '700',
            marginBottom: '8px',
            color: '#ffffff'
        });

        const msgEl = document.createElement('div');
        msgEl.textContent = 'Select a backup .json file or drag and drop it below:';
        Object.assign(msgEl.style, {
            fontSize: '12.5px',
            color: '#aaaaaa',
            marginBottom: '12px'
        });

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.json,application/json';
        Object.assign(fileInput.style, {
            width: '100%',
            padding: '10px',
            fontSize: '12.5px',
            backgroundColor: '#121212',
            color: '#f1f1f1',
            border: '1px dashed #ff0033',
            borderRadius: '6px',
            boxSizing: 'border-box',
            marginBottom: '14px',
            cursor: 'pointer'
        });

        const cleanup = () => {
            if (activeModalClose === cleanup) activeModalClose = null;
            document.removeEventListener('keydown', onKeyDown, true);
            backdrop.remove();
        };
        activeModalClose = cleanup;

        const handleFile = (file) => {
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                cleanup();
                processImportedJsonText(reader.result);
            };
            reader.onerror = () => {
                cleanup();
                showToast('Error reading selected file');
            };
            reader.readAsText(file);
        };

        fileInput.addEventListener('change', () => {
            handleFile(fileInput.files && fileInput.files[0]);
        });

        dialog.addEventListener('dragover', (e) => {
            e.preventDefault();
            fileInput.style.backgroundColor = 'rgba(255, 0, 51, 0.14)';
        });
        dialog.addEventListener('dragleave', () => {
            fileInput.style.backgroundColor = '#121212';
        });
        dialog.addEventListener('drop', (e) => {
            e.preventDefault();
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            handleFile(file);
        });

        const btnRow = document.createElement('div');
        Object.assign(btnRow.style, {
            display: 'flex',
            justifyContent: 'flex-end'
        });

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.textContent = 'Cancel';
        Object.assign(cancelBtn.style, {
            padding: '6px 12px',
            fontSize: '12.5px',
            fontWeight: '600',
            backgroundColor: '#383838',
            color: '#f1f1f1',
            border: 'none',
            borderRadius: '6px',
            cursor: 'pointer'
        });
        cancelBtn.addEventListener('click', cleanup);

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cleanup();
            }
        };
        document.addEventListener('keydown', onKeyDown, true);
        backdrop.addEventListener('mousedown', (e) => {
            if (e.target === backdrop) cleanup();
        });

        btnRow.appendChild(cancelBtn);
        dialog.appendChild(titleEl);
        dialog.appendChild(msgEl);
        dialog.appendChild(fileInput);
        dialog.appendChild(btnRow);
        backdrop.appendChild(dialog);
        root.appendChild(backdrop);
    }

    function applyBoxesList(boxesList) {
        const { playerContainer } = getActivePlayerAndVideo();
        if (!playerContainer) return;

        injectLayeringStyles();
        closeBoxContextMenu();
        closePlayerQuickMenu();
        selectBlockerBox(null);
        document.querySelectorAll('.custom-yt-blocker').forEach(el => el.remove());
        activeInteraction = null;
        isUserInteracting = false;

        boxesList.forEach(boxData => createBlockerBox(boxData));
        saveBoxes();
        updatePlayerButtonIndicator();
    }

    async function saveCurrentAsChannelPreset() {
        const channel = getChannelName();
        if (!channel) {
            showToast('Could not detect YouTube channel on this page');
            return;
        }

        const boxes = getCurrentBoxesData();
        const store = getChannelPresetStore(channel);
        const isFirstPresetSave = store.presets.length === 0;

        const items = store.presets.map((p, idx) => ({
            label: `Overwrite "${p.name}" (${p.boxes.length} box${p.boxes.length === 1 ? '' : 'es'})`,
            value: p.name,
            active: idx === store.activeIndex
        }));

        const defaultName = boxes.length === 0 ? 'none' : 'Preset 1';
        const countLabel = boxes.length === 0 ? '0 windows (empty/clear layout)' : `${boxes.length} window${boxes.length === 1 ? '' : 's'}`;
        const subtext = items.length > 0
            ? `Current layout: ${countLabel}\nType a new preset name below or click an existing preset to overwrite:`
            : `Current layout: ${countLabel}\nEnter a name for this preset:`;

        const name = await openCustomModal({
            title: `Save Preset for ${channel}`,
            message: subtext,
            inputDefault: defaultName,
            items,
            confirmText: 'Save Preset',
            onReorder: (fromIdx, toIdx) => reorderChannelPresets(channel, fromIdx, toIdx)			
        });

        if (!name || !name.trim()) return;
        const cleanName = name.trim();

        if (isFirstPresetSave && cleanName.toLowerCase() !== 'none') {
            store.presets.push({ name: 'none', boxes: new Array() });
        }

        const existingIdx = store.presets.findIndex(p => p.name.toLowerCase() === cleanName.toLowerCase());
        if (existingIdx !== -1) {
            store.presets[existingIdx] = { name: cleanName, boxes };
            store.activeIndex = existingIdx;
        } else {
            store.presets.push({ name: cleanName, boxes });
            store.activeIndex = store.presets.length - 1;
        }

        setChannelPresetStore(channel, store);
        saveBoxes();

        if (isFirstPresetSave && cleanName.toLowerCase() !== 'none') {
            showToast(`Saved "${cleanName}" + auto-created "none" preset`);
        } else {
            showToast(`Saved preset "${cleanName}" (${boxes.length} box${boxes.length === 1 ? '' : 'es'})`);
        }
    }

    async function loadChannelPreset() {
        const channel = getChannelName();
        if (!channel) {
            showToast('Could not detect YouTube channel on this page');
            return;
        }

        const store = getChannelPresetStore(channel);
        if (store.presets.length === 0) {
            showToast(`No saved presets found for ${channel}`);
            return;
        }

        const items = store.presets.map((p, i) => ({
            label: `${i + 1}. ${p.name} (${p.boxes.length} box${p.boxes.length === 1 ? '' : 'es'})${i === store.activeIndex ? ' [Active]' : ''}`,
            value: i,
            active: i === store.activeIndex
        }));

        const targetIdx = await openCustomModal({
            title: `Load Preset for ${channel}`,
            message: 'Select a preset to apply:',
            items,
            confirmText: null,
            cancelText: 'Close',
            onReorder: (fromIdx, toIdx) => reorderChannelPresets(channel, fromIdx, toIdx)
        });

        if (targetIdx === null || typeof targetIdx !== 'number') return;

        store.activeIndex = targetIdx;
        setChannelPresetStore(channel, store);
        applyBoxesList(store.presets[targetIdx].boxes);
        showToast(`Preset (${targetIdx + 1}/${store.presets.length}): ${store.presets[targetIdx].name}`);
    }

    async function deleteChannelPreset() {
        const channel = getChannelName();
        if (!channel) {
            showToast('Could not detect YouTube channel on this page');
            return;
        }

        const store = getChannelPresetStore(channel);
        if (store.presets.length === 0) {
            showToast(`No saved presets to delete for ${channel}`);
            return;
        }

        const items = store.presets.map((p, i) => ({
            label: `${i + 1}. ${p.name} (${p.boxes.length} box${p.boxes.length === 1 ? '' : 'es'})`,
            value: i,
            active: false
        }));

        const targetIdx = await openCustomModal({
            title: `Delete Preset for ${channel}`,
            message: 'Click a preset to delete it:',
            items,
            confirmText: null,
            cancelText: 'Cancel',
            danger: true,
            onReorder: (fromIdx, toIdx) => reorderChannelPresets(channel, fromIdx, toIdx)
        });

        if (targetIdx === null || typeof targetIdx !== 'number') return;

        const removedName = store.presets[targetIdx].name;
        const wasActive = targetIdx === store.activeIndex;

        store.presets.splice(targetIdx, 1);

        // If the only remaining preset is the auto-created "none" preset, remove it too
        const autoRemovedNone =
            removedName.toLowerCase() !== 'none' &&
            store.presets.length === 1 &&
            store.presets[0].name.toLowerCase() === 'none';

        if (autoRemovedNone) {
            store.presets = [];
            store.activeIndex = -1;
        } else if (store.presets.length === 0 || wasActive) {
            store.activeIndex = -1;
        } else if (targetIdx < store.activeIndex) {
            store.activeIndex -= 1;
        }

        setChannelPresetStore(channel, store);
        showToast(
            autoRemovedNone
                ? `Deleted preset "${removedName}" (and empty "none" preset)`
                : `Deleted preset "${removedName}"`
        );
    }

    function cycleChannelPreset() {
        const channel = getChannelName();
        if (!channel) {
            showToast('Could not detect YouTube channel on this page');
            return;
        }

        const store = getChannelPresetStore(channel);
        if (store.presets.length === 0) {
            showToast(`No saved presets for ${channel}`);
            return;
        }

        const nextIndex = (store.activeIndex + 1) % store.presets.length;
        store.activeIndex = nextIndex;
        setChannelPresetStore(channel, store);

        const chosen = store.presets[nextIndex];
        applyBoxesList(chosen.boxes);
        showToast(`Preset (${nextIndex + 1}/${store.presets.length}): ${chosen.name}`);
    }

    function getResizeDirection(e, box) {
        const rect = box.getBoundingClientRect();
        const grabX = Math.min(EDGE_GRAB_PX, Math.max(2, Math.floor(rect.width / 3)));
        const grabY = Math.min(EDGE_GRAB_PX, Math.max(2, Math.floor(rect.height / 3)));

        const nearLeft = (e.clientX - rect.left) <= grabX;
        const nearRight = (rect.right - e.clientX) <= grabX;
        const nearTop = (e.clientY - rect.top) <= grabY;
        const nearBottom = (rect.bottom - e.clientY) <= grabY;

        let dir = '';
        if (nearTop) dir += 'n';
        else if (nearBottom) dir += 's';

        if (nearLeft) dir += 'w';
        else if (nearRight) dir += 'e';

        return dir;
    }

    function getCursorForDirection(dir) {
        switch (dir) {
            case 'n':
            case 's':
                return 'ns-resize';
            case 'e':
            case 'w':
                return 'ew-resize';
            case 'nw':
            case 'se':
                return 'nwse-resize';
            case 'ne':
            case 'sw':
                return 'nesw-resize';
            default:
                return 'move';
        }
    }

    function createBlockerBox(savedData = null) {
        if (!isSupportedWatchPage()) return;

        const { playerContainer, video } = getActivePlayerAndVideo();
        if (!playerContainer) return;

        injectLayeringStyles();

        const box = document.createElement('div');
        box.className = 'custom-yt-blocker';
        box.dataset.vLeft = savedData ? savedData.left : 20;
        box.dataset.vTop = savedData ? savedData.top : 20;
        box.dataset.vWidth = savedData ? savedData.width : 20;
        box.dataset.vHeight = savedData ? savedData.height : 15;

        const defaultTooltip = 'Click to select (Arrow keys nudge 1px, D or Esc to deselect) • Drag center to move • Drag edge/corner to resize (Alt bypasses snap) • Right-click to delete';
        box.dataset.savedTitle = defaultTooltip;
        if (!isWindowsLocked) {
            box.title = defaultTooltip;
        }

        Object.assign(box.style, {
            position: 'absolute',
            backgroundColor: BOX_FILL_COLOR,
            border: '1px solid transparent',
            borderRadius: '0px',
            pointerEvents: isWindowsLocked ? 'none' : 'auto',
            cursor: isWindowsLocked ? 'default' : 'move',
            boxSizing: 'border-box',
            opacity: '1',
            userSelect: 'none',
            transition: 'border-color 0.15s ease'
        });

        const stage = getVideoStage(playerContainer, video);
        stage.appendChild(box);
        renderBoxFromDataset(box, stage, video);

        box.addEventListener('mouseenter', () => {
            if (isWindowsLocked) return;
            box.style.borderColor = '#ff0033';
        });

        box.addEventListener('mouseleave', () => {
            if ((!activeInteraction || activeInteraction.box !== box) && selectedBox !== box) {
                box.style.borderColor = 'transparent';
            }
        });

        box.addEventListener('mousemove', (e) => {
            if (isWindowsLocked || activeInteraction) return;
            const dir = getResizeDirection(e, box);
            box.style.cursor = getCursorForDirection(dir);
        });

        box.addEventListener('contextmenu', (e) => {
            if (isWindowsLocked) return;
            e.preventDefault();
            e.stopPropagation();
            selectBlockerBox(box);
            openBoxContextMenu(e.clientX, e.clientY, box);
        });

        box.addEventListener('mousedown', (e) => {
            if (isWindowsLocked || e.button !== 0) return;

            closeBoxContextMenu();
            closePlayerQuickMenu();
            selectBlockerBox(box);
            const dir = getResizeDirection(e, box);
            activeInteraction = {
                box,
                mode: dir ? 'resize' : 'drag',
                dir,
                startX: e.clientX,
                startY: e.clientY,
                initialLeft: parseFloat(box.style.left) || 0,
                initialTop: parseFloat(box.style.top) || 0,
                initialWidth: parseFloat(box.style.width) || 100,
                initialHeight: parseFloat(box.style.height) || 100
            };

            isUserInteracting = true;
            e.preventDefault();
            e.stopPropagation();
        });

        box.addEventListener('click', (e) => {
            if (isWindowsLocked) return;
            e.preventDefault();
            e.stopPropagation();
        });

        if (video) {
            video.addEventListener('loadedmetadata', repositionAllBoxes, { once: true });
        }

        if (!savedData) {
            if (!isWindowsLocked) {
                selectBlockerBox(box);
            }
            saveBoxes();
            updatePlayerButtonIndicator();
        }
    }

    document.addEventListener('mousemove', (e) => {
        if (!activeInteraction) return;

        const { box, mode, dir, startX, startY, initialLeft, initialTop, initialWidth, initialHeight } = activeInteraction;

        if (isWindowsLocked || !box.isConnected) {
            activeInteraction = null;
            isUserInteracting = false;
            return;
        }

        const active = getActivePlayerAndVideo();
        if (!active.playerContainer) return;

        const activeStage = getVideoStage(active.playerContainer, active.video);
        const { xTargets, yTargets, minX, maxX, minY, maxY } = getSnapTargets(activeStage, active.video, box);
        const videoWidth = maxX - minX;
        const videoHeight = maxY - minY;
        if (videoWidth <= 0 || videoHeight <= 0) return;

        const disableSnap = e.altKey;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        let finalLeft = initialLeft;
        let finalTop = initialTop;
        let finalWidth = initialWidth;
        let finalHeight = initialHeight;

        if (mode === 'drag') {
            const clampedWidth = Math.min(initialWidth, videoWidth);
            const clampedHeight = Math.min(initialHeight, videoHeight);
            let proposedLeft = initialLeft + dx;
            let proposedTop = initialTop + dy;

            if (!disableSnap) {
                let bestXDiff = SNAP_THRESHOLD_PX + 1;
                let snappedLeft = proposedLeft;

                for (const targetX of xTargets) {
                    const diffLeft = Math.abs(proposedLeft - targetX);
                    if (diffLeft < bestXDiff) {
                        bestXDiff = diffLeft;
                        snappedLeft = targetX;
                    }
                    const diffRight = Math.abs((proposedLeft + clampedWidth) - targetX);
                    if (diffRight < bestXDiff) {
                        bestXDiff = diffRight;
                        snappedLeft = targetX - clampedWidth;
                    }
                }
                proposedLeft = snappedLeft;

                let bestYDiff = SNAP_THRESHOLD_PX + 1;
                let snappedTop = proposedTop;

                for (const targetY of yTargets) {
                    const diffTop = Math.abs(proposedTop - targetY);
                    if (diffTop < bestYDiff) {
                        bestYDiff = diffTop;
                        snappedTop = targetY;
                    }
                    const diffBottom = Math.abs((proposedTop + clampedHeight) - targetY);
                    if (diffBottom < bestYDiff) {
                        bestYDiff = diffBottom;
                        snappedTop = targetY - clampedHeight;
                    }
                }
                proposedTop = snappedTop;
            }

            finalLeft = Math.max(minX, Math.min(maxX - clampedWidth, proposedLeft));
            finalTop = Math.max(minY, Math.min(maxY - clampedHeight, proposedTop));
            finalWidth = clampedWidth;
            finalHeight = clampedHeight;

        } else if (mode === 'resize') {
            let newLeft = Math.max(minX, initialLeft);
            let newTop = Math.max(minY, initialTop);
            let newRight = Math.min(maxX, initialLeft + initialWidth);
            let newBottom = Math.min(maxY, initialTop + initialHeight);

            if (dir.includes('w')) {
                newLeft = Math.min(newRight - MIN_BOX_SIZE_PX, Math.max(minX, initialLeft + dx));
                if (!disableSnap) {
                    let bestDiff = SNAP_THRESHOLD_PX + 1;
                    for (const targetX of xTargets) {
                        const diff = Math.abs(newLeft - targetX);
                        if (diff < bestDiff && targetX >= minX && targetX <= newRight - MIN_BOX_SIZE_PX) {
                            bestDiff = diff;
                            newLeft = targetX;
                        }
                    }
                }
            } else if (dir.includes('e')) {
                newRight = Math.max(newLeft + MIN_BOX_SIZE_PX, Math.min(maxX, initialLeft + initialWidth + dx));
                if (!disableSnap) {
                    let bestDiff = SNAP_THRESHOLD_PX + 1;
                    for (const targetX of xTargets) {
                        const diff = Math.abs(newRight - targetX);
                        if (diff < bestDiff && targetX <= maxX && targetX >= newLeft + MIN_BOX_SIZE_PX) {
                            bestDiff = diff;
                            newRight = targetX;
                        }
                    }
                }
            }

            if (dir.includes('n')) {
                newTop = Math.min(newBottom - MIN_BOX_SIZE_PX, Math.max(minY, initialTop + dy));
                if (!disableSnap) {
                    let bestDiff = SNAP_THRESHOLD_PX + 1;
                    for (const targetY of yTargets) {
                        const diff = Math.abs(newTop - targetY);
                        if (diff < bestDiff && targetY >= minY && targetY <= newBottom - MIN_BOX_SIZE_PX) {
                            bestDiff = diff;
                            newTop = targetY;
                        }
                    }
                }
            } else if (dir.includes('s')) {
                newBottom = Math.max(newTop + MIN_BOX_SIZE_PX, Math.min(maxY, initialTop + initialHeight + dy));
                if (!disableSnap) {
                    let bestDiff = SNAP_THRESHOLD_PX + 1;
                    for (const targetY of yTargets) {
                        const diff = Math.abs(newBottom - targetY);
                        if (diff < bestDiff && targetY <= maxY && targetY >= newTop + MIN_BOX_SIZE_PX) {
                            bestDiff = diff;
                            newBottom = targetY;
                        }
                    }
                }
            }

            finalLeft = newLeft;
            finalTop = newTop;
            finalWidth = newRight - newLeft;
            finalHeight = newBottom - newTop;
        }

        box.style.left = `${finalLeft}px`;
        box.style.top = `${finalTop}px`;
        box.style.width = `${finalWidth}px`;
        box.style.height = `${finalHeight}px`;

        box.dataset.vLeft = Math.max(0, Math.min(100, ((finalLeft - minX) / videoWidth) * 100));
        box.dataset.vTop = Math.max(0, Math.min(100, ((finalTop - minY) / videoHeight) * 100));
        box.dataset.vWidth = Math.max(0, Math.min(100, (finalWidth / videoWidth) * 100));
        box.dataset.vHeight = Math.max(0, Math.min(100, (finalHeight / videoHeight) * 100));
    });

    document.addEventListener('mouseup', () => {
        if (!activeInteraction) return;

        const { box } = activeInteraction;
        activeInteraction = null;
        isUserInteracting = false;

        if (box.isConnected) {
            if (!box.matches(':hover') && selectedBox !== box) {
                box.style.borderColor = 'transparent';
            }
            const active = getActivePlayerAndVideo();
            if (active.playerContainer) {
                renderBoxFromDataset(box, getVideoStage(active.playerContainer, active.video), active.video);
            }
            saveBoxes();
        }
    });

    function loadBoxesForChannel() {
        if (isLoadingChannel) return;

        const channel = getChannelName();
        const { playerContainer } = getActivePlayerAndVideo();
        if (!channel || !playerContainer) return;

        isLoadingChannel = true;
        try {
            injectLayeringStyles();
            closeBoxContextMenu();
            closePlayerQuickMenu();
            selectBlockerBox(null);
            document.querySelectorAll('.custom-yt-blocker').forEach(el => el.remove());
            activeInteraction = null;
            isUserInteracting = false;

            const rawData = localStorage.getItem(STORAGE_PREFIX + channel);
            if (rawData) {
                const boxes = JSON.parse(rawData);
                if (Array.isArray(boxes)) {
                    boxes.forEach(boxData => createBlockerBox(boxData));
                }
            }
            currentChannel = channel;
        } catch (err) {
            console.error('YouTube Blocker: Failed to parse saved boxes', err);
        } finally {
            isLoadingChannel = false;
            updatePlayerButtonIndicator();
        }
    }

    function clearCurrentChannelBoxes() {
        const channel = getChannelName();
        if (!channel) return;
        localStorage.removeItem(STORAGE_PREFIX + channel);
        closeBoxContextMenu();
        closePlayerQuickMenu();
        selectBlockerBox(null);
        document.querySelectorAll('.custom-yt-blocker').forEach(el => el.remove());
        activeInteraction = null;
        isUserInteracting = false;
        updatePlayerButtonIndicator();
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeBoxContextMenu();
            closePlayerQuickMenu();
            selectBlockerBox(null);
            return;
        }

        const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
        const isEditable = document.activeElement && (
            activeTag === 'input' ||
            activeTag === 'textarea' ||
            document.activeElement.isContentEditable ||
            document.activeElement.getAttribute('role') === 'textbox'
        );
        if (isEditable) return;

        // Press 'D' to deselect the currently selected blocker box
        if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.altKey && !e.metaKey) {
            if (selectedBox && selectedBox.isConnected) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                selectBlockerBox(null);
                return;
            }
        }
		
        if (!isWindowsLocked && selectedBox && selectedBox.isConnected && !e.ctrlKey && !e.altKey && !e.metaKey) {
            let dx = 0;
            let dy = 0;
            if (e.key === 'ArrowLeft') dx = -1;
            else if (e.key === 'ArrowRight') dx = 1;
            else if (e.key === 'ArrowUp') dy = -1;
            else if (e.key === 'ArrowDown') dy = 1;

            if (dx !== 0 || dy !== 0) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                nudgeSelectedBox(dx, dy);
                return;
            }
        }

        if (e.key !== CYCLE_KEY || e.ctrlKey || e.altKey || e.metaKey) return;

        const channel = getChannelName();
        const { playerContainer } = getActivePlayerAndVideo();
        if (!channel || !playerContainer) return;

        e.preventDefault();
        e.stopPropagation();
        cycleChannelPreset();
    }, true);

    let observedVideo = null;
    let observedStage = null;
    const playerResizeObserver = new ResizeObserver(() => {
        if (!isUserInteracting) {
            repositionAllBoxes();
        }
    });

    function clearActiveDomBoxesOnly() {
        closeBoxContextMenu();
        closePlayerQuickMenu();
        closeCustomModal();
        selectBlockerBox(null);
        document.querySelectorAll('.custom-yt-blocker').forEach(el => el.remove());
        activeInteraction = null;
        isUserInteracting = false;
        updatePlayerButtonIndicator();
    }

    function handleRouteChangeIfNeeded() {
        const newHref = window.location.href;
        if (newHref === lastHref) return;

        lastHref = newHref;
        currentChannel = null;
        clearActiveDomBoxesOnly();
    }

    function runTransitionSyncBurst() {
        closeBoxContextMenu();
        closePlayerQuickMenu();
        closeCustomModal();
        const startTime = performance.now();
        function step(now) {
            if (!isUserInteracting) {
                repositionAllBoxes();
            }
            if (now - startTime < 800) {
                requestAnimationFrame(step);
            }
        }
        requestAnimationFrame(step);
        setTimeout(() => {
            if (!isUserInteracting) repositionAllBoxes();
        }, 1000);
    }

    function syncPlayerAndChannel() {
        handleRouteChangeIfNeeded();

        if (!isSupportedWatchPage()) {
            injectLayeringStyles();
            ensurePlayerControlButton();
            clearActiveDomBoxesOnly();
            currentChannel = null;
            return;
        }

        const channel = getChannelName();
        const { playerContainer, video } = getActivePlayerAndVideo();

        if (playerContainer && video) {
            ensurePlayerControlButton();
            const stage = getVideoStage(playerContainer, video);
            if (video !== observedVideo) {
                if (observedVideo) {
                    playerResizeObserver.unobserve(observedVideo);
                    observedVideo.removeEventListener('resize', repositionAllBoxes);
                }
                observedVideo = video;
                playerResizeObserver.observe(video);
                video.addEventListener('resize', repositionAllBoxes);
            }
            if (stage && stage !== observedStage) {
                if (observedStage) playerResizeObserver.unobserve(observedStage);
                observedStage = stage;
                playerResizeObserver.observe(stage);
            }
            if (!isUserInteracting) {
                repositionAllBoxes();
            }
        }

        if (channel && playerContainer && !isLoadingChannel) {
            const hasBoxesInDom = Boolean(document.querySelector('.custom-yt-blocker'));
            let savedBoxesCount = 0;
            try {
                const rawData = localStorage.getItem(STORAGE_PREFIX + channel);
                if (rawData) {
                    const parsed = JSON.parse(rawData);
                    if (Array.isArray(parsed)) savedBoxesCount = parsed.length;
                }
            } catch (_) {}

            if (channel !== currentChannel || (!hasBoxesInDom && savedBoxesCount > 0)) {
                loadBoxesForChannel();
            }
        } else if (!channel) {
            currentChannel = null;
        }
    }

    function scheduleSync() {
        if (syncScheduled) return;
        syncScheduled = true;
        requestAnimationFrame(() => {
            syncScheduled = false;
            syncPlayerAndChannel();
        });
    }

    function isRelevantNode(node) {
        if (node.nodeType !== Node.ELEMENT_NODE) return false;
        if (node.classList.contains('custom-yt-blocker') || node.id.startsWith('yt-blocker-')) {
            return false;
        }
        if (node.tagName === 'VIDEO' || node.tagName === 'YTD-WATCH-METADATA' || node.tagName === 'YTD-VIDEO-OWNER-RENDERER') {
            return true;
        }
        return Boolean(
            node.matches?.('#movie_player, ytd-watch-metadata, ytd-video-owner-renderer, .ytp-right-controls') ||
            node.querySelector?.('video, #movie_player, ytd-watch-metadata, ytd-video-owner-renderer, .ytp-right-controls')
        );
    }

    function isChatOrCommentsMutation(target) {
        return Boolean(
            target.closest?.('yt-live-chat-app, #chat, ytd-comments, #comments')
        );
    }

    window.addEventListener('yt-navigate-start', () => {
        isNavigating = true;
        currentChannel = null;
        clearActiveDomBoxesOnly();
    });

    window.addEventListener('yt-navigate-finish', () => {
        isNavigating = false;
        scheduleSync();
        runTransitionSyncBurst();
    });

    window.addEventListener('yt-set-theater-mode-enabled', runTransitionSyncBurst);
    window.addEventListener('popstate', () => {
        isNavigating = false;
        scheduleSync();
    });
    window.addEventListener('resize', runTransitionSyncBurst);

    const domObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            if (isChatOrCommentsMutation(mutation.target)) continue;
            for (const node of mutation.addedNodes) {
                if (isRelevantNode(node)) {
                    scheduleSync();
                    return;
                }
            }
            for (const node of mutation.removedNodes) {
                if (isRelevantNode(node)) {
                    scheduleSync();
                    return;
                }
            }
        }
    });

    if (document.body) {
        domObserver.observe(document.body, { childList: true, subtree: true });
    } else {
        window.addEventListener('DOMContentLoaded', () => {
            domObserver.observe(document.body, { childList: true, subtree: true });
            scheduleSync();
        }, { once: true });
    }

	if (typeof GM_registerMenuCommand === 'function') {
		GM_registerMenuCommand('Create Blocking Window', () => createBlockerBox());
		GM_registerMenuCommand('Export Presets (.json)...', () => exportPresetsToJsonFile());
		GM_registerMenuCommand('Import Presets (.json)...', () => importPresetsFromJsonFile());
	}

    scheduleSync();
})();
