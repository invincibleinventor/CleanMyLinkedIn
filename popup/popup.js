document.addEventListener('DOMContentLoaded', async () => {
    const enableToggle = document.getElementById('enableToggle');
    const thresholdSlider = document.getElementById('thresholdSlider');
    const thresholdValue = document.getElementById('thresholdValue');
    const modeBtns = document.querySelectorAll('.mode-btn');
    const applyFilterBtn = document.getElementById('applyFilterBtn');
    const batchSummarizeBtn = document.getElementById('batchSummarizeBtn');
    const batchSummary = document.getElementById('batchSummary');
    const openOptionsLink = document.getElementById('openOptions');
    const apiStatus = document.getElementById('apiStatus');
    const hideJobsToggle = document.getElementById('hideJobs');
    const hideCertsToggle = document.getElementById('hideCerts');
    const hideMilestonesToggle = document.getElementById('hideMilestones');
    const pauseStatus = document.getElementById('pauseStatus');
    const pauseLabel = document.getElementById('pauseLabel');
    const pauseBtn = document.getElementById('pauseBtn');

    let isPaused = false;

    const settings = await chrome.storage.local.get([
        'enabled',
        'threshold',
        'filterMode',
        'apiKey',
        'hideJobAnnouncements',
        'hideCertificates',
        'hideMilestones'
    ]);

    const pauseState = await chrome.runtime.sendMessage({ type: 'GET_PAUSE_STATE' });
    isPaused = pauseState?.isPaused || false;
    updatePauseUI();

    enableToggle.checked = settings.enabled !== false;
    thresholdSlider.value = settings.threshold || 40;
    thresholdValue.textContent = settings.threshold || 40;

    const activeMode = settings.filterMode || 'dim';
    modeBtns.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === activeMode);
    });

    hideJobsToggle.checked = settings.hideJobAnnouncements || false;
    hideCertsToggle.checked = settings.hideCertificates || false;
    hideMilestonesToggle.checked = settings.hideMilestones || false;

    if (settings.apiKey) {
        apiStatus.textContent = 'API Connected';
        apiStatus.classList.add('connected');
    }

    function updatePauseUI() {
        if (isPaused) {
            pauseStatus.classList.remove('active');
            pauseStatus.classList.add('paused');
            pauseLabel.classList.remove('active');
            pauseLabel.classList.add('paused');
            pauseLabel.textContent = '// PAUSED';
            pauseBtn.classList.remove('pause');
            pauseBtn.classList.add('resume');
            pauseBtn.textContent = 'Resume';
        } else {
            pauseStatus.classList.remove('paused');
            pauseStatus.classList.add('active');
            pauseLabel.classList.remove('paused');
            pauseLabel.classList.add('active');
            pauseLabel.textContent = '// SCANNING';
            pauseBtn.classList.remove('resume');
            pauseBtn.classList.add('pause');
            pauseBtn.textContent = 'Pause';
        }
    }

    pauseBtn.addEventListener('click', async () => {
        isPaused = !isPaused;
        await chrome.runtime.sendMessage({ type: 'SET_PAUSE_STATE', isPaused });
        updatePauseUI();
    });

    enableToggle.addEventListener('change', () => {
        chrome.storage.local.set({ enabled: enableToggle.checked });
    });

    thresholdSlider.addEventListener('input', () => {
        thresholdValue.textContent = thresholdSlider.value;
        chrome.storage.local.set({ threshold: parseInt(thresholdSlider.value) });
    });

    modeBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            modeBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            chrome.storage.local.set({ filterMode: btn.dataset.mode });
        });
    });

    hideJobsToggle.addEventListener('change', () => {
        chrome.storage.local.set({ hideJobAnnouncements: hideJobsToggle.checked });
    });

    hideCertsToggle.addEventListener('change', () => {
        chrome.storage.local.set({ hideCertificates: hideCertsToggle.checked });
    });

    hideMilestonesToggle.addEventListener('change', () => {
        chrome.storage.local.set({ hideMilestones: hideMilestonesToggle.checked });
    });

    applyFilterBtn.addEventListener('click', async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) {
            chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_CLEAN' });
        }
        window.close();
    });

    batchSummarizeBtn.addEventListener('click', async () => {
        batchSummarizeBtn.disabled = true;
        batchSummarizeBtn.textContent = 'Loading...';

        try {
            const result = await chrome.runtime.sendMessage({ type: 'GET_SESSION_SUMMARY' });

            if (result && result.summary) {
                batchSummary.innerHTML = `
          <div class="batch-header">
            <span>// Session Stats</span>
            <button class="batch-close">×</button>
          </div>
          <div style="white-space: pre-wrap;">${result.summary}</div>
        `;
                batchSummary.style.display = 'block';

                batchSummary.querySelector('.batch-close').addEventListener('click', () => {
                    batchSummary.style.display = 'none';
                });
            }
        } catch (err) {
            console.error('Summary error:', err);
        }

        batchSummarizeBtn.disabled = false;
        batchSummarizeBtn.textContent = 'Session Summary';
    });

    openOptionsLink.addEventListener('click', (e) => {
        e.preventDefault();
        chrome.runtime.openOptionsPage();
    });
});
