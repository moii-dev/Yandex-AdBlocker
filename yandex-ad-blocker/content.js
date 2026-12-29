// Контент-скрипт работает прямо на странице поиска: ищет рекламные признаки в DOM и скрывает найденные блоки.
(function() {
    'use strict';

    // Атрибут нужен как CSS-хук и как защита от повторного подсчета одного и того же блока.
    const BLOCKED_ATTR = 'data-yandex-ad-blocked';

    // Эти контейнеры можно скрывать целиком: внутри обычно лежит отдельный результат выдачи или рекламный виджет.
    const RESULT_CONTAINER_SELECTOR = [
        '.serp-item',
        '.organic',
        '.serp-adv',
        '.serp-adv__item',
        '.serp-adv__wrapper',
        '.direct-item',
        '.direct-wrapper'
    ].join(', ');

    // Явные рекламные классы Яндекса. Если такой узел найден внутри результата, скрываем весь результат.
    const DIRECT_AD_SELECTORS = [
        '.serp-adv',
        '.serp-adv__item',
        '.serp-adv__wrapper',
        '.serp-adv__link',
        '.direct-item',
        '.direct-wrapper'
    ];

    const DIRECT = DIRECT_AD_SELECTORS.join(',');
    const TARGET = RESULT_CONTAINER_SELECTOR + ', .serp-adv__link';
    const LABEL = '.label,.organic__label,.organic__subtitle,.serp-item__label';
    const CONTENT = 'h1,h2,h3,h4,[role="heading"],.organic__title,.organic__text,.text-container,.snippet,p';
    const SIGNAL = [DIRECT, LABEL, 'span', 'small', 'div', 'a[href]', '[aria-label]', '[title]', '[data-cid]', '[data-bem]', '.organic'].join(',');
    const AD_HOST = /^(?:(?:an|awaps|yabs)\.yandex\.(?:ru|com|kz|by|uz|com\.tr)|(?:[\w-]+\.)*yandexadexchange\.(?:net|ru|com))\.?$/i;

    // Интерфейс поиска не скрываем, даже если внутри Яндекс использует похожие классы или data-атрибуты.
    const SEARCH_UI_SELECTOR = [
        'header',
        'nav',
        'form',
        '[role="search"]',
        '.search-input',
        '.search-input__text',
        '.search-input__button',
        '.search3',
        '.mini-suggest',
        '.navigation'
    ].join(', ');

    // Только короткие рекламные метки. Сниппеты и заголовки результатов проходят отдельную защиту по длине.
    const AD_LABELS = new Set([
        'реклама',
        'на правах рекламы',
        'промо',
        'ad',
        'ads',
        'promo',
        'sponsored',
        'advertisement',
        'advertising'
    ]);

    let blockedCount = 0;
    let observer = null;
    let scanTimer = null;
    let totalStatsTimer = null;
    let pendingTotalIncrement = 0;

    const counted = new WeakSet();
    const dirty = new Set();

    function checkBlock(element, banner = false) {
        const hide = !shouldKeepVisible(element) && (banner || hasSignal(element) ||
            Array.prototype.some.call(element.querySelectorAll(SIGNAL), hasSignal));
        if (!hide) {
            element.removeAttribute(BLOCKED_ATTR);
            return;
        }
        element.setAttribute(BLOCKED_ATTR, 'true');
        if (!counted.has(element)) {
            counted.add(element);
            recordBlockedElement();
        }
    }

    function recordBlockedElement() {
        blockedCount += 1;
        pendingTotalIncrement += 1;
        scheduleTotalStatsFlush();
    }

    function scheduleTotalStatsFlush() {
        if (totalStatsTimer || !canUseChromeStorage()) {
            return;
        }

        // За один проход может скрыться несколько блоков, поэтому пишем статистику пачкой.
        totalStatsTimer = setTimeout(flushTotalStats, 250);
    }

    function flushTotalStats() {
        const increment = pendingTotalIncrement;
        pendingTotalIncrement = 0;
        totalStatsTimer = null;

        if (!increment || !canUseChromeStorage()) {
            return;
        }

        chrome.storage.local.get(['totalBlocked'], result => {
            const currentTotal = Number(result.totalBlocked) || 0;
            chrome.storage.local.set({ totalBlocked: currentTotal + increment });
        });
    }

    function shouldKeepVisible(element) {
        if (element.closest(SEARCH_UI_SELECTOR)) {
            return true;
        }

        // Если рекламный признак поднялся до родителя с полем поиска, лучше пропустить блок, чем сломать страницу.
        return Boolean(element.querySelector([
            'input[type="search"]',
            'input[name="text"]',
            'textarea',
            '.search-input__text',
            '.search3__input'
        ].join(', ')));
    }

    function hasAdToken(value) {
        if (!value) {
            return false;
        }

        // Ищем отдельный рекламный токен, а не совпадение внутри "adapter", "Adobe" или похожих слов.
        return /(^|[^a-z0-9])(ad|ads|adv|advert|serp-adv)([^a-z0-9]|$)/i.test(value);
    }

    function hasAdClass(value) {
        if (!value) {
            return false;
        }

        // В className разделителями часто бывают пробел, дефис и подчеркивание.
        return /(^|[\s_-])(adv|advert|serp-adv|direct-item|direct-wrapper)([\s_-]|$)/i.test(value);
    }

    function hasSignal(node) {
        if (node.matches(DIRECT)) return true;
        if (node.matches(RESULT_CONTAINER_SELECTOR) && hasAdAttributes(node)) return true;
        if (node.matches('a[href]')) {
            try {
                const url = new URL(node.getAttribute('href'), document.baseURI);
                if (/^https?:$/.test(url.protocol) && AD_HOST.test(url.hostname)) return true;
            } catch {
                // У ссылки может быть некорректный адрес.
            }
        }
        if (isRatedMarker(node)) return true;
        if (node.closest(CONTENT)) return false;
        const label = node.matches(LABEL);
        if (!label && node.closest('a,button')) return false;
        if (isAdLabel(node.getAttribute('aria-label')) || isAdLabel(node.getAttribute('title'))) return true;
        if (label) return isAdLabel(node.textContent);
        return node.matches('span,small,div') && !node.childElementCount &&
            AD_LABELS.has(normalize(node.textContent));
    }

    function normalize(value) {
        return value.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    function isAdLabel(value) {
        if (!value) {
            return false;
        }

        const text = normalize(value);

        if (!text || text.length > 80) {
            return false;
        }

        return AD_LABELS.has(text) ||
            text.startsWith('реклама:') ||
            text.startsWith('промо:');
    }

    function hasAdAttributes(container) {
        return hasAdToken(container.getAttribute('data-cid')) ||
            hasAdToken(container.getAttribute('data-bem')) ||
            hasAdClass(container.className);
    }

    const MARKER = 'span,div,small,aside,[aria-label],[title]';
    const MEDIA = 'video,iframe,picture,canvas,[style*="background-image"],img';
    const RATED = /^реклама\s*[·•|,–—-]?\s*(?:0|6|12|16|18)\s*\+$/;
    const banners = new Set();

    function isRatedMarker(node) {
        if (node.childElementCount > 4) return false;
        const matches = value => value && value.length < 65 && RATED.test(normalize(value));
        if (!matches(node.getAttribute('aria-label')) && !matches(node.getAttribute('title'))) {
            // Не читаем textContent целых веток выдачи.
            if (node.childElementCount && !Array.from(node.childNodes).some(child =>
                child.nodeType === Node.TEXT_NODE ? /реклам|\+/.test(child.textContent.toLowerCase()) :
                    child.nodeType === Node.ELEMENT_NODE && !child.childElementCount && /реклам|\+/i.test(child.textContent)
            )) return false;
            if (!matches(node.textContent)) return false;
        }
        return !node.closest('h1,h2,h3,[role="heading"],.organic__text,.snippet');
    }

    function findBanner(marker) {
        if (!isRatedMarker(marker) || marker.closest(TARGET)) return;
        let box = marker;
        for (let depth = 0; box && depth < 9; depth++, box = box.parentElement) {
            if (box.matches('html,body,main,[role="main"],#search-result') ||
                box.querySelector(TARGET + ',form,nav,main,[role="search"]')) return;
            const media = Array.prototype.some.call(box.querySelectorAll(MEDIA), item =>
                !item.matches('img') || item.width >= 160 || item.naturalWidth >= 300);
            if (media && box.textContent.length < 1200) {
                banners.add(box);
                dirty.add(box);
                return;
            }
        }
    }

    function queueBlock(node) {
        let block = node.closest(TARGET);
        if (!block) return;
        // Вложенные .organic и метка относятся к одной карточке выдачи.
        block = block.closest('.serp-item') || block;
        dirty.add(block);
    }

    function collect(root) {
        if (root.nodeType !== Node.ELEMENT_NODE) return;
        queueBlock(root);
        root.querySelectorAll(TARGET).forEach(queueBlock);
        if (root.matches(MEDIA) && !root.closest(TARGET)) {
            let parent = root.parentElement;
            for (let i = 0; parent && i < 5 && !parent.matches("body,main,html") && !parent.querySelector(TARGET); i++, parent = parent.parentElement) {
                parent.querySelectorAll(MARKER).forEach(findBanner);
            }
        }
        findBanner(root);
        root.querySelectorAll(MARKER).forEach(findBanner);
    }

    function flush() {
        scanTimer = null;
        for (const block of dirty) {
            if (!block.isConnected) continue;
            if ((!block.matches(TARGET) && !banners.has(block)) || block.parentElement?.closest('[' + BLOCKED_ATTR + ']')) {
                block.removeAttribute(BLOCKED_ATTR);
            } else {
                checkBlock(block, banners.has(block));
            }
        }
        dirty.clear();
        banners.clear();
    }

    function startBlocking() {
        document.addEventListener("load", event => {
            const item = event.target;
            if (!item.matches?.(MEDIA) || item.closest(TARGET)) return;
            let box = item.parentElement;
            for (let i = 0; box && i < 5 && !box.matches("body,main,html") && !box.querySelector(TARGET); i++, box = box.parentElement) {
                box.querySelectorAll(MARKER).forEach(findBanner);
                if (banners.size) break;
            }
            if (dirty.size && !scanTimer) scanTimer = setTimeout(flush, 60);
        }, true);
        collect(document.documentElement);
        flush();
        observer = new MutationObserver(records => {
            for (const record of records) {
                const node = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
                if (!node?.isConnected) continue;
                if (node.hasAttribute(BLOCKED_ATTR)) dirty.add(node);
                queueBlock(node);
                const hidden = node.closest('[' + BLOCKED_ATTR + ']');
                if (hidden && !hidden.matches(TARGET)) {
                    dirty.add(hidden);
                    collect(hidden);
                }
                if (!node.closest(TARGET)) {
                    findBanner(node);
                    if (node.parentElement) findBanner(node.parentElement);
                }
                record.addedNodes.forEach(collect);
                if (record.attributeName === 'class' && !node.matches(TARGET)) {
                    node.querySelectorAll(TARGET).forEach(queueBlock);
                }
            }
            if (dirty.size && !scanTimer) scanTimer = setTimeout(flush, 60);
        });
        observer.observe(document.documentElement, {
            childList: true, subtree: true, characterData: true,
            attributeFilter: ['class', 'href', 'aria-label', 'title', 'data-cid', 'data-bem', 'role', 'name', 'type']
        });
    }

    function setupMessages() {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) {
            return;
        }

        // Попап не видит DOM страницы, поэтому запрашивает счетчик у контент-скрипта активной вкладки.
        chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
            if (request && request.action === 'getStats') {
                sendResponse({ blockedCount });
            }
        });
    }

    function canUseChromeStorage() {
        return Boolean(typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local);
    }

    function init() {
        setupMessages();

        if (!canUseChromeStorage()) {
            startBlocking();
            return;
        }

        // Ключом остается полный URL: пользователь отключает блокировку для конкретной страницы выдачи.
        chrome.storage.local.get([window.location.href], result => {
            if (result[window.location.href] !== false) {
                startBlocking();
            }
        });
    }

    init();
})();
