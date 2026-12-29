// Попап показывает состояние активной вкладки. Поиск и скрытие рекламы выполняются в content.js.
document.addEventListener('DOMContentLoaded', function() {
    'use strict';

    const format = new Intl.NumberFormat('ru-RU');
    const statusText = document.getElementById('statusText');
    const blockedCount = document.getElementById('blockedCount');
    const totalBlocked = document.getElementById('totalBlocked');
    const toggleButton = document.getElementById('toggleButton');

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.totalBlocked) {
            loadTotalStats();
            if (isSupportedSearchPage(activeTab?.url)) loadPageStats(activeTab.id);
        }
    });

    let activeTab = null;

    chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
        activeTab = tabs[0] || null;

        if (!activeTab || !isSupportedSearchPage(activeTab.url)) {
            showUnsupportedPageState();
            return;
        }

        loadPageStats(activeTab.id);
        loadTotalStats();
        loadPageStatus(activeTab.url);
    });

    toggleButton.addEventListener('click', function() {
        if (!activeTab || !isSupportedSearchPage(activeTab.url)) {
            return;
        }

        chrome.storage.local.get([activeTab.url], function(result) {
            const isDisabled = result[activeTab.url] === false;
            const nextEnabledState = isDisabled;

            // Значение false запрещает запуск контент-скрипта после перезагрузки вкладки. true или пустой ключ считаются включенным состоянием.
            chrome.storage.local.set({ [activeTab.url]: nextEnabledState }, function() {
                updateStatus(nextEnabledState);
                chrome.tabs.reload(activeTab.id);
            });
        });
    });

    function isSupportedSearchPage(url) {
        if (!url) {
            return false;
        }

        try {
            const parsedUrl = new URL(url);
            const host = parsedUrl.hostname;
            const isYandexHost = host === 'yandex.ru' ||
                host.endsWith('.yandex.ru') ||
                host === 'yandex.com' ||
                host.endsWith('.yandex.com') ||
                host === 'ya.ru' ||
                host.endsWith('.ya.ru');

            return isYandexHost && parsedUrl.pathname.startsWith('/search');
        } catch (error) {
            return false;
        }
    }

    function loadPageStats(tabId) {
        chrome.tabs.sendMessage(tabId, { action: 'getStats' }, function(response) {
            if (chrome.runtime.lastError || !response) {
                blockedCount.textContent = '—';
                return;
            }

            blockedCount.classList.toggle('compact', response.blockedCount >= 100);
            blockedCount.textContent = format.format(response.blockedCount || 0);
        });
    }

    function loadTotalStats() {
        chrome.storage.local.get(['totalBlocked'], function(result) {
            totalBlocked.textContent = format.format(result.totalBlocked || 0);
        });
    }

    function loadPageStatus(url) {
        chrome.storage.local.get([url], function(result) {
            updateStatus(result[url] !== false);
        });
    }

    function showUnsupportedPageState() {
        document.body.dataset.state = 'unsupported';
        statusText.textContent = 'Откройте поиск Яндекса';
        blockedCount.textContent = '—';
        loadTotalStats();
        toggleButton.disabled = true;
    }

    function updateStatus(isEnabled) {
        document.body.dataset.state = isEnabled ? 'on' : 'off';
        statusText.textContent = isEnabled ? 'Поиск Яндекса · Включено' : 'Поиск Яндекса · Выключено';
        toggleButton.disabled = false;
        toggleButton.setAttribute('aria-checked', String(isEnabled));
        toggleButton.title = isEnabled ? 'Отключить на этой странице' : 'Включить на этой странице';
    }
});
document.addEventListener('DOMContentLoaded', async () => {
    if (!chrome.permissions) return;
    const input = document.getElementById('google');
    const status = document.getElementById('mixStatus');
    const access = { origins: ['https://www.google.com/*'] };
    input.checked = !!(await chrome.storage.local.get('mixGoogle')).mixGoogle &&
        await chrome.permissions.contains(access);
    document.getElementById('mix').hidden = false;
    input.onchange = async () => {
        input.disabled = true;
        try {
            if (input.checked && !await chrome.permissions.request(access)) {
                input.checked = false;
                status.textContent = 'Доступ к Google не предоставлен.';
                return;
            }
            await chrome.storage.local.set({ mixGoogle: input.checked });
            if (!input.checked) await chrome.permissions.remove(access);
            status.textContent = input.checked ? 'Включено для поиска Яндекса' : '';
        } catch {
            input.checked = !!(await chrome.storage.local.get('mixGoogle')).mixGoogle;
            status.textContent = 'Не удалось изменить настройку.';
        } finally {
            input.disabled = false;
        }
    };
});
